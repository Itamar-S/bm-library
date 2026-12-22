-- A third code, for mapping shelves. Opening the library always meant mapping without a code; it is now
-- called opening the mapping. While mapping is locked, mapping needs the mapping code (or the librarian):
-- the library code is for choosing a name and borrowing, and no longer maps, not even on a library computer.
-- Mapping sessions are kept apart from the others, so a mapping code can never open anything else.

alter table app.secrets drop constraint secrets_kind_check;
alter table app.secrets add constraint secrets_kind_check check (kind in ('library', 'librarian', 'mapping'));

create table app.mapping_sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  label text not null default '',
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  expires_at timestamptz not null
);
alter table app.mapping_sessions enable row level security;

create or replace function app.set_code(p_kind text, p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  if p_kind not in ('library', 'librarian', 'mapping') then raise exception 'unknown kind'; end if;
  if length(trim(coalesce(p_code, ''))) < (case p_kind when 'librarian' then 6 else 4 end)
     or octet_length(trim(p_code)) > 72 then
    raise exception 'code length';
  end if;
  insert into app.secrets (kind, hash)
  values (p_kind, extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)))
  on conflict (kind) do update set hash = excluded.hash, updated_at = now();
end $$;

-- The mapping session behind a token, or a row of nulls
create function app.mapping_session_of(p_token text) returns app.mapping_sessions
language plpgsql set search_path = '' as $$
declare m app.mapping_sessions;
begin
  update app.mapping_sessions set last_seen = now()
  where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256') and expires_at > now()
  returning * into m;
  return m;
end $$;

-- Whoever may map: the librarian, whoever entered the mapping code, or anyone while mapping is open.
-- A row of nulls means the mapping code is needed.
create or replace function app.visitor_of(p_token text) returns app.sessions
language plpgsql set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); m app.mapping_sessions;
begin
  if s.role = 'librarian' then return s; end if;
  m := app.mapping_session_of(p_token);
  s := null;
  if m.id is not null then
    s.id := m.id;
    s.role := 'mapping';
    s.label := m.label;
  elsif (select open from app.settings) then
    s.role := 'mapping';
    s.label := 'ללא קוד';
  end if;
  return s;
end $$;

create or replace function public.sign_in(p_kind text, p_code text, p_label text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_headers json := nullif(current_setting('request.headers', true), '')::json;
  v_ip bytea := extensions.digest(
    coalesce(v_headers ->> 'cf-connecting-ip', split_part(v_headers ->> 'x-forwarded-for', ',', 1), 'unknown'), 'sha256');
  v_hash text;
  v_token text;
begin
  if p_kind is null or p_kind not in ('library', 'librarian', 'mapping') then return '{"error":"bad_request"}'; end if;
  -- One check at a time per address, so parallel guesses cannot slip past the limit
  perform pg_advisory_xact_lock(hashtext(encode(v_ip, 'hex')));
  delete from app.attempts where at < now() - interval '1 day';
  if (select count(*) from app.attempts where ip_hash = v_ip and at > now() - interval '15 minutes') >= 10
     or (select count(*) from app.attempts where at > now() - interval '15 minutes') >= 300 then
    return '{"error":"too_many"}';
  end if;
  select hash into v_hash from app.secrets where kind = p_kind;
  if v_hash is null then return '{"error":"not_set"}'; end if;
  if octet_length(coalesce(p_code, '')) > 200 or extensions.crypt(trim(coalesce(p_code, '')), v_hash) <> v_hash then
    insert into app.attempts (ip_hash) values (v_ip);
    return '{"error":"wrong_code"}';
  end if;
  delete from app.sessions where expires_at < now();
  if p_kind = 'mapping' then
    delete from app.mapping_sessions where expires_at < now();
    v_token := encode(extensions.gen_random_bytes(32), 'hex');
    insert into app.mapping_sessions (token_hash, label, expires_at)
    values (extensions.digest(v_token, 'sha256'), left(trim(coalesce(p_label, '')), 40), now() + interval '1 year');
    return jsonb_build_object('role', 'mapping', 'token', v_token);
  end if;
  return jsonb_build_object('role', p_kind, 'token', app.open_session(
    p_kind, p_label, false, case p_kind when 'librarian' then interval '12 hours' else interval '1 year' end));
end $$;

create or replace function public.whoami(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); m app.mapping_sessions;
begin
  if s.id is null then
    m := app.mapping_session_of(p_token);
    if m.id is not null then s.role := 'mapping'; s.label := m.label; end if;
  end if;
  return jsonb_build_object('role', s.role, 'kiosk', coalesce(s.kiosk, false), 'label', coalesce(s.label, ''),
    'open', (select open from app.settings));
end $$;

create or replace function public.sign_out(p_token text) returns void
language sql security definer set search_path = '' as $$
  delete from app.sessions where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256');
  delete from app.mapping_sessions where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256');
$$;

create or replace function public.change_code(p_token text, p_kind text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  begin
    perform app.set_code(p_kind, p_code);
  exception when raise_exception then return '{"error":"bad_code"}';
  end;
  -- Whoever entered with the old code has to enter the new one. Library computers stay signed in,
  -- but a new mapping code is needed everywhere.
  delete from app.sessions where role = p_kind and not kiosk and id <> s.id;
  if p_kind = 'mapping' then delete from app.mapping_sessions where id is not null; end if;
  perform app.log(s, 'change_code', jsonb_build_object('kind', p_kind));
  return '{"ok":true}';
end $$;

create or replace function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'mapping_code_set', exists (select 1 from app.secrets where kind = 'mapping'),
    'open', (select open from app.settings),
    'books', (select count(*) from public.books where deleted_at is null),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
      where a.removed_at is null and (p_before is null or a.id < p_before) order by a.id desc limit 50) l));
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
