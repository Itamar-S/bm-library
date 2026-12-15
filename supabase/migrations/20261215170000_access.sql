-- Stage 0: library code, librarian password, shared computers and an action log.
--
-- Visitors hold a random token (only its hash is stored). Every write goes through a function in
-- `public` that checks the token first. The tables behind them live in schema `app`, which the API
-- does not expose. Codes are set from the librarian page; the first time, in the SQL editor:
--   select app.set_code('librarian', '...');   select app.set_code('library', '...');

create table if not exists public.shelf_submissions (
  id uuid primary key default gen_random_uuid(),
  column_id text not null,
  shelf_num integer not null,
  status text not null check (status in ('indexed', 'empty', 'unindexed')),
  start_code text,
  start_vol integer,
  end_code text,
  end_vol integer,
  session_id text not null,
  created_at timestamptz default now()
);
alter table public.shelf_submissions enable row level security;

-- Anyone may read where books stand. Nobody writes to the table directly any more.
drop policy if exists insert_subs on public.shelf_submissions;
drop policy if exists read_subs on public.shelf_submissions;
create policy read_subs on public.shelf_submissions for select to anon, authenticated using (true);
revoke all on public.shelf_submissions from anon, authenticated;
grant select on public.shelf_submissions to anon, authenticated;
do $$ begin
  if not exists (select 1 from pg_publication_tables
                 where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shelf_submissions') then
    alter publication supabase_realtime add table public.shelf_submissions;
  end if;
end $$;

create schema if not exists app;
revoke all on schema app from public, anon, authenticated;

create table app.secrets (
  kind text primary key check (kind in ('library', 'librarian')),
  hash text not null,
  updated_at timestamptz not null default now()
);

create table app.sessions (
  id uuid primary key default gen_random_uuid(),
  token_hash bytea not null unique,
  role text not null check (role in ('library', 'librarian')),
  kiosk boolean not null default false,
  label text not null default '',
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  expires_at timestamptz not null
);

create table app.attempts (
  id bigint generated always as identity primary key,
  ip_hash bytea not null,
  at timestamptz not null default now()
);
create index on app.attempts (at);

create table app.audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  session_id uuid,
  role text not null,
  device text not null default '',
  action text not null,
  detail jsonb not null default '{}',
  undone_at timestamptz
);

alter table app.secrets enable row level security;
alter table app.sessions enable row level security;
alter table app.attempts enable row level security;
alter table app.audit enable row level security;

-- ------------------------------------------------------------------ internals

create function app.set_code(p_kind text, p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  if p_kind not in ('library', 'librarian') then raise exception 'unknown kind'; end if;
  if length(trim(coalesce(p_code, ''))) < (case p_kind when 'librarian' then 10 else 6 end)
     or octet_length(trim(p_code)) > 72 then
    raise exception 'code length';
  end if;
  insert into app.secrets (kind, hash)
  values (p_kind, extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)))
  on conflict (kind) do update set hash = excluded.hash, updated_at = now();
end $$;

create function app.open_session(p_role text, p_label text, p_kiosk boolean, p_life interval) returns text
language plpgsql set search_path = '' as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex');
begin
  insert into app.sessions (token_hash, role, label, kiosk, expires_at)
  values (extensions.digest(v_token, 'sha256'), p_role, left(trim(coalesce(p_label, '')), 40), p_kiosk, now() + p_life);
  return v_token;
end $$;

-- The live session behind a token, or a row of nulls. A librarian is signed out after 30 idle minutes.
create function app.session_of(p_token text) returns app.sessions
language plpgsql set search_path = '' as $$
declare s app.sessions;
begin
  update app.sessions set last_seen = now()
  where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256')
    and expires_at > now()
    and (role <> 'librarian' or last_seen > now() - interval '30 minutes')
  returning * into s;
  return s;
end $$;

create function app.log(s app.sessions, p_action text, p_detail jsonb) returns void
language sql set search_path = '' as $$
  insert into app.audit (session_id, role, device, action, detail)
  values (s.id, s.role, s.label, p_action, p_detail);
$$;

revoke all on all functions in schema app from public, anon, authenticated;

-- ------------------------------------------------------------------ signing in
-- Failures are returned, not raised: raising would also roll back the count of wrong attempts.

create function public.sign_in(p_kind text, p_code text, p_label text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_headers json := nullif(current_setting('request.headers', true), '')::json;
  v_ip bytea := extensions.digest(
    coalesce(v_headers ->> 'cf-connecting-ip', split_part(v_headers ->> 'x-forwarded-for', ',', 1), 'unknown'), 'sha256');
  v_hash text;
begin
  if p_kind is null or p_kind not in ('library', 'librarian') then return '{"error":"bad_request"}'; end if;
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
  return jsonb_build_object('role', p_kind, 'token', app.open_session(
    p_kind, p_label, false, case p_kind when 'librarian' then interval '12 hours' else interval '1 year' end));
end $$;

create function public.whoami(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"role":null}'; end if;
  return jsonb_build_object('role', s.role, 'kiosk', s.kiosk, 'label', s.label);
end $$;

create function public.sign_out(p_token text) returns void
language sql security definer set search_path = '' as $$
  delete from app.sessions where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256');
$$;

-- ------------------------------------------------------------------ shelves

create function public.save_shelves(p_token text, p_column text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s app.sessions := app.session_of(p_token);
  v_saved jsonb;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if p_column is null or p_column !~ '^[a-z]\d{1,2}(_\d{1,2})?$'
     or jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 20 then
    return '{"error":"bad_request"}';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_rows)
      as r(shelf_num int, status text, start_code text, start_vol int, end_code text, end_vol int)
    where r.shelf_num is null or r.shelf_num not between 1 and 20
      or r.status is null or r.status not in ('indexed', 'empty', 'unindexed')
      or (r.status = 'indexed' and not coalesce(
        r.start_code ~ '^\d{3}(\.\d{1,6})?$' and r.end_code ~ '^\d{3}(\.\d{1,6})?$'
        and coalesce(r.start_vol, 1) > 0 and coalesce(r.end_vol, 1) > 0, false))
  ) then return '{"error":"bad_request"}'; end if;
  if exists (
    select 1 from jsonb_to_recordset(p_rows) as r(status text, start_code text, start_vol int, end_code text, end_vol int)
    where r.status = 'indexed' and (r.start_code::numeric > r.end_code::numeric
      or (r.start_code::numeric = r.end_code::numeric and r.end_vol is not null and coalesce(r.start_vol, 0) > r.end_vol))
  ) then return '{"error":"bad_request"}'; end if;

  with saved as (
    insert into public.shelf_submissions
      (column_id, shelf_num, status, start_code, start_vol, end_code, end_vol, session_id)
    select p_column, r.shelf_num, r.status,
      case when r.status = 'indexed' then r.start_code end, case when r.status = 'indexed' then r.start_vol end,
      case when r.status = 'indexed' then r.end_code end, case when r.status = 'indexed' then r.end_vol end, s.id::text
    from jsonb_to_recordset(p_rows)
      as r(shelf_num int, status text, start_code text, start_vol int, end_code text, end_vol int)
    returning *
  )
  select jsonb_agg(to_jsonb(saved) order by shelf_num) into v_saved from saved;
  perform app.log(s, 'save_shelves', jsonb_build_object('column', p_column, 'rows', v_saved));
  return jsonb_build_object('rows', v_saved);
end $$;

-- ------------------------------------------------------------------ librarian

create function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
      where p_before is null or a.id < p_before order by a.id desc limit 50) l));
end $$;

create function public.change_code(p_token text, p_kind text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  begin
    perform app.set_code(p_kind, p_code);
  exception when raise_exception then return '{"error":"bad_code"}';
  end;
  -- Whoever entered with the old code has to enter the new one. Library computers stay signed in.
  delete from app.sessions where role = p_kind and not kiosk and id <> s.id;
  perform app.log(s, 'change_code', jsonb_build_object('kind', p_kind));
  return '{"ok":true}';
end $$;

create function public.register_computer(p_token text, p_label text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if trim(coalesce(p_label, '')) = '' then return '{"error":"bad_request"}'; end if;
  perform app.log(s, 'register_computer', jsonb_build_object('label', left(trim(p_label), 40)));
  return jsonb_build_object('token', app.open_session('library', p_label, true, interval '10 years'));
end $$;

create function public.remove_device(p_token text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_label text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  delete from app.sessions where id = p_id and role = 'library' returning label into v_label;
  if not found then return '{"error":"not_found"}'; end if;
  perform app.log(s, 'remove_device', jsonb_build_object('label', v_label));
  return '{"ok":true}';
end $$;

-- Undoing a save removes exactly the rows it added, so the rows before them count again.
create function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); a app.audit;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select * into a from app.audit where id = p_id for update;
  if a.id is null or a.action <> 'save_shelves' then return '{"error":"not_found"}'; end if;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.action = 'save_shelves' and b.undone_at is null
             and b.detail ->> 'column' = a.detail ->> 'column') then
    return '{"error":"newer_change"}';
  end if;
  delete from public.shelf_submissions
  where id in (select (r ->> 'id')::uuid from jsonb_array_elements(a.detail -> 'rows') r);
  update app.audit set undone_at = now() where id = a.id;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'column', a.detail ->> 'column'));
  return '{"ok":true}';
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'sign_in(text,text,text)', 'whoami(text)', 'sign_out(text)', 'save_shelves(text,text,jsonb)',
    'librarian_overview(text,bigint)', 'change_code(text,text,text)', 'register_computer(text,text)',
    'remove_device(text,uuid)', 'undo_action(text,bigint)'
  ] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
