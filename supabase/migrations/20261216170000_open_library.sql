-- The librarian can open the library: then nobody needs the library code to map shelves (and later to
-- borrow). Locked is the default. The librarian's password is always needed.

create table app.settings (
  id boolean primary key default true check (id),
  open boolean not null default false
);
alter table app.settings enable row level security;
insert into app.settings default values;

-- Whoever may act as a visitor: the session behind the token or, in an open library, anyone (a
-- session with a role but no id). A row of nulls means the code is needed.
create function app.visitor_of(p_token text) returns app.sessions
language plpgsql set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null and (select open from app.settings) then
    s.role := 'library';
    s.label := 'ללא קוד';
  end if;
  return s;
end $$;

create or replace function public.whoami(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  return jsonb_build_object('role', s.role, 'kiosk', coalesce(s.kiosk, false), 'label', coalesce(s.label, ''),
    'open', (select open from app.settings));
end $$;

create function public.set_open(p_token text, p_open boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_open is null then return '{"error":"bad_request"}'; end if;
  update app.settings set open = p_open where open <> p_open;
  if found then perform app.log(s, case when p_open then 'open_library' else 'lock_library' end, '{}'); end if;
  return jsonb_build_object('open', p_open);
end $$;

-- As before, for anyone who may act as a visitor
create or replace function public.save_shelves(p_token text, p_column text, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s app.sessions := app.visitor_of(p_token);
  v_saved jsonb;
begin
  if s.role is null then return '{"error":"unauthorized"}'; end if;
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
      case when r.status = 'indexed' then r.end_code end, case when r.status = 'indexed' then r.end_vol end, coalesce(s.id::text, 'open')
    from jsonb_to_recordset(p_rows)
      as r(shelf_num int, status text, start_code text, start_vol int, end_code text, end_vol int)
    returning *
  )
  select jsonb_agg(to_jsonb(saved) order by shelf_num) into v_saved from saved;
  perform app.log(s, 'save_shelves', jsonb_build_object('column', p_column, 'rows', v_saved));
  return jsonb_build_object('rows', v_saved);
end $$;

-- As before, plus whether the library is open
create or replace function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'open', (select open from app.settings),
    'books', (select count(*) from public.books where deleted_at is null),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
      where p_before is null or a.id < p_before order by a.id desc limit 50) l));
end $$;

revoke all on function app.visitor_of(text) from public, anon, authenticated;
revoke all on function public.set_open(text, boolean) from public;
grant execute on function public.set_open(text, boolean) to anon, authenticated;
