-- Stage 4: the people who may borrow, in groups (a year group such as "נ", staff, neighbours...).
--
-- Names are given only to a device that entered the library code, even while the library is open for
-- mapping. Phone numbers are given only to the librarian.

create table app.groups (
  id integer generated always as identity primary key,
  name text not null check (name = trim(name) and length(name) between 1 and 60),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index on app.groups (name) where deleted_at is null;

create table app.people (
  id integer generated always as identity primary key,
  group_id integer references app.groups (id),
  family text not null default '' check (length(family) <= 100),
  first_name text not null default '' check (length(first_name) <= 100),
  -- As written: some are from abroad or have typing mistakes, so nothing relies on the shape
  phone text check (length(phone) <= 100),
  shiur text check (length(shiur) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (family <> '' or first_name <> '')
);
create index on app.people (group_id);

-- The version before each change, for undo. old null: the row was added.
create table app.people_history (
  id bigint generated always as identity primary key,
  audit_id bigint references app.audit (id),
  kind text not null,
  row_id integer not null,
  old jsonb
);
create index on app.people_history (audit_id);
create index on app.people_history (kind, row_id);
alter table app.groups enable row level security;
alter table app.people enable row level security;
alter table app.people_history enable row level security;

create function app.people_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
create function app.people_remember() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into app.people_history (audit_id, kind, row_id, old)
  values (nullif(current_setting('app.audit_id', true), '')::bigint, tg_table_name, new.id,
          case when tg_op = 'UPDATE' then to_jsonb(old) end);
  return null;
end $$;
create trigger stamp before insert or update on app.groups for each row execute function app.people_stamp();
create trigger stamp before insert or update on app.people for each row execute function app.people_stamp();
create trigger remember after insert or update on app.groups for each row execute function app.people_remember();
create trigger remember after insert or update on app.people for each row execute function app.people_remember();

create function app.people_version() returns timestamptz
language sql stable set search_path = '' as $$
  select greatest((select max(updated_at) from app.people), (select max(updated_at) from app.groups));
$$;

-- The group with this name, added when it is new. Null for no name.
create function app.group_named(p_name text) returns integer
language plpgsql set search_path = '' as $$
declare v_id integer; v_name text := nullif(trim(p_name), '');
begin
  if v_name is null then return null; end if;
  select id into v_id from app.groups where name = v_name and deleted_at is null;
  if v_id is null then insert into app.groups (name) values (v_name) returning id into v_id; end if;
  return v_id;
end $$;

-- ------------------------------------------------------------------ reading

-- Names to choose from. A library that is open for mapping does not open this.
create function public.people(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  return json_build_object('kiosk', s.kiosk, 'people', (
    select coalesce(json_agg(json_build_object('id', p.id, 'family', p.family, 'first_name', p.first_name,
      'group', g.name, 'shiur', p.shiur) order by p.family, p.first_name, p.id), '[]')
    from app.people p left join app.groups g on g.id = p.group_id where p.deleted_at is null));
end $$;

create function public.librarian_people(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('stamp', app.people_version(),
    'groups', (select coalesce(json_agg(json_build_object('id', id, 'name', name) order by id), '[]')
               from app.groups where deleted_at is null),
    'people', (select coalesce(json_agg(json_build_object('id', p.id, 'family', p.family, 'first_name', p.first_name,
        'phone', p.phone, 'group', g.name, 'shiur', p.shiur) order by p.family, p.first_name, p.id), '[]')
      from app.people p left join app.groups g on g.id = p.group_id where p.deleted_at is null));
end $$;

-- ------------------------------------------------------------------ changing

-- p_same_ok: the librarian saw that the group already has someone with this name.
create function public.save_person(p_token text, p_id integer, p_stamp timestamptz, p_person jsonb, p_same_ok boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s app.sessions := app.session_of(p_token);
  o app.people;
  v_family text := coalesce(trim(p_person ->> 'family'), '');
  v_first text := coalesce(trim(p_person ->> 'first_name'), '');
  v_phone text := nullif(trim(p_person ->> 'phone'), '');
  v_shiur text := nullif(trim(p_person ->> 'shiur'), '');
  v_group text := nullif(trim(p_person ->> 'group'), '');
  v_old_group text;
  v_audit bigint;
  v_id integer := p_id;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_person) is distinct from 'object' or (v_family = '' and v_first = '') then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7203);
  if p_id is not null then
    select * into o from app.people where id = p_id and deleted_at is null;
    if o.id is null then return '{"error":"not_found"}'; end if;
    if p_stamp is null or o.updated_at > p_stamp then return '{"error":"stale_person"}'; end if;
    select name into v_old_group from app.groups where id = o.group_id;
    if (o.family, o.first_name, o.phone, o.shiur, v_old_group) is not distinct from (v_family, v_first, v_phone, v_shiur, v_group) then
      return jsonb_build_object('id', p_id, 'unchanged', true);
    end if;
  end if;
  if not coalesce(p_same_ok, false)
     and (p_id is null or (o.family, o.first_name, v_old_group) is distinct from (v_family, v_first, v_group))
     and exists (select 1 from app.people p left join app.groups g on g.id = p.group_id
                 where p.deleted_at is null and p.id is distinct from p_id and p.family = v_family and p.first_name = v_first
                   and g.name is not distinct from v_group) then
    return '{"same":true}';
  end if;
  v_audit := app.begin_action(s, case when p_id is null then 'add_person' else 'edit_person' end,
    jsonb_build_object('name', trim(v_first || ' ' || v_family), 'group', v_group));
  if p_id is null then
    insert into app.people (group_id, family, first_name, phone, shiur)
    values (app.group_named(v_group), v_family, v_first, v_phone, v_shiur) returning id into v_id;
  else
    update app.people set group_id = app.group_named(v_group), family = v_family, first_name = v_first, phone = v_phone,
      shiur = v_shiur where id = p_id;
  end if;
  return jsonb_build_object('id', v_id);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

create function public.remove_person(p_token text, p_id integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); o app.people;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7203);
  select * into o from app.people where id = p_id and deleted_at is null;
  if o.id is null then return '{"error":"not_found"}'; end if;
  perform app.begin_action(s, 'remove_person', jsonb_build_object('name', trim(o.first_name || ' ' || o.family),
    'group', (select name from app.groups where id = o.group_id)));
  update app.people set deleted_at = now() where id = p_id;
  return '{"ok":true}';
end $$;

-- Adds a group (p_id null) or renames one. A name that another group has: p_merge joins the two.
create function public.save_group(p_token text, p_id integer, p_name text, p_merge boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_name text := trim(coalesce(p_name, '')); v_old text; v_other integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if length(v_name) not between 1 and 60 then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7203);
  if p_id is not null then
    select name into v_old from app.groups where id = p_id and deleted_at is null;
    if v_old is null then return '{"error":"not_found"}'; end if;
    if v_old = v_name then return '{"unchanged":true}'; end if;
  end if;
  select id into v_other from app.groups where name = v_name and deleted_at is null;
  if v_other is not null and (p_id is null or not coalesce(p_merge, false)) then return '{"exists":true}'; end if;
  perform app.begin_action(s, case when p_id is null then 'add_group' when v_other is null then 'rename_group' else 'merge_groups' end,
    jsonb_strip_nulls(jsonb_build_object('group', v_name, 'from', v_old)));
  if p_id is null then insert into app.groups (name) values (v_name);
  elsif v_other is null then update app.groups set name = v_name where id = p_id;
  else
    update app.people set group_id = v_other where group_id = p_id and deleted_at is null;
    update app.groups set deleted_at = now() where id = p_id;
  end if;
  return '{"ok":true}';
end $$;

-- Removes a group with its people. p_count: how many the librarian was told there are.
create function public.remove_group(p_token text, p_id integer, p_count integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_name text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7203);
  select name into v_name from app.groups where id = p_id and deleted_at is null;
  if v_name is null then return '{"error":"not_found"}'; end if;
  if p_count is distinct from (select count(*) from app.people where group_id = p_id and deleted_at is null) then
    return '{"error":"stale_person"}';
  end if;
  perform app.begin_action(s, 'remove_group', jsonb_build_object('group', v_name, 'count', p_count));
  update app.people set deleted_at = now() where group_id = p_id and deleted_at is null;
  update app.groups set deleted_at = now() where id = p_id;
  return '{"ok":true}';
end $$;

-- p_rows: people to add (no id) and people to change (with id), every field given. All or nothing;
-- people who are not in the file stay.
create function public.import_people(p_token text, p_stamp timestamptz, p_rows jsonb, p_file text) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare s app.sessions := app.session_of(p_token); v_audit bigint; v_added integer; v_changed integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 5000 then
    return '{"error":"bad_request"}';
  end if;
  perform pg_advisory_xact_lock(7203);
  if app.people_version() is distinct from p_stamp then return '{"error":"stale_person"}'; end if;
  v_audit := app.begin_action(s, 'import_people', '{}');
  perform app.group_named(g) from (select distinct trim(r ->> 'group') g from jsonb_array_elements(p_rows) r) x where g <> '';
  with r as (
    select x.id, coalesce(trim(x.family), '') family, coalesce(trim(x.first_name), '') first_name,
      nullif(trim(x.phone), '') phone, nullif(trim(x.shiur), '') shiur, g.id group_id
    from jsonb_to_recordset(p_rows) as x(id integer, family text, first_name text, phone text, "group" text, shiur text)
    left join app.groups g on g.name = trim(x."group") and g.deleted_at is null
  ), changed as (
    update app.people p set family = r.family, first_name = r.first_name, phone = r.phone, shiur = r.shiur, group_id = r.group_id
    from r where p.id = r.id and p.deleted_at is null returning 1
  ), added as (
    insert into app.people (family, first_name, phone, shiur, group_id)
    select family, first_name, phone, shiur, group_id from r where id is null returning 1
  )
  select (select count(*) from added), (select count(*) from changed) into v_added, v_changed;
  if v_added + v_changed <> jsonb_array_length(p_rows) then raise exception using errcode = '22000', message = 'unknown id'; end if;
  update app.audit set detail = jsonb_build_object('file', left(p_file, 100), 'added', v_added, 'changed', v_changed) where id = v_audit;
  return jsonb_build_object('added', v_added, 'changed', v_changed);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_rows"}';
end $$;

-- ------------------------------------------------------------------ undo

-- What undo did until now moves aside; the public function sends each action to the right one.
alter function public.undo_action(text, bigint) set schema app;
alter function app.undo_action(text, bigint) rename to undo_catalog;

create function app.undo_people(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  perform pg_advisory_xact_lock(7203);
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.people_history mine
             join app.people_history later on later.kind = mine.kind and later.row_id = mine.row_id and later.audit_id > mine.audit_id
             join app.audit b on b.id = later.audit_id
             where mine.audit_id = a.id and b.undone_at is null and b.action <> 'undo') then
    return '{"error":"newer_change"}';
  end if;
  perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || (a.detail - array['added', 'changed']));
  update app.people set deleted_at = now()
  where id in (select row_id from app.people_history where audit_id = a.id and kind = 'people' and old is null);
  -- Groups first, so people return to a group that is there
  update app.groups g set name = o.name, deleted_at = o.deleted_at
  from app.people_history h cross join lateral jsonb_populate_record(null::app.groups, h.old) o
  where h.audit_id = a.id and h.kind = 'groups' and h.old is not null and g.id = h.row_id;
  update app.people p set group_id = o.group_id, family = o.family, first_name = o.first_name, phone = o.phone,
    shiur = o.shiur, deleted_at = o.deleted_at
  from app.people_history h cross join lateral jsonb_populate_record(null::app.people, h.old) o
  where h.audit_id = a.id and h.kind = 'people' and h.old is not null and p.id = h.row_id;
  -- A group that this action added goes too, unless someone joined it since
  update app.groups g set deleted_at = now()
  where g.id in (select row_id from app.people_history where audit_id = a.id and kind = 'groups' and old is null)
    and not exists (select 1 from app.people p where p.group_id = g.id and p.deleted_at is null);
  if exists (select 1 from app.people p join app.groups g on g.id = p.group_id
             where p.deleted_at is null and g.deleted_at is not null) then
    raise exception using errcode = '23000', message = 'group is gone';
  end if;
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
exception when integrity_constraint_violation then return '{"error":"newer_change"}';
end $$;

create function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['people(text)', 'librarian_people(text)', 'save_person(text,integer,timestamptz,jsonb,boolean)',
    'remove_person(text,integer)', 'save_group(text,integer,text,boolean)', 'remove_group(text,integer,integer)',
    'import_people(text,timestamptz,jsonb,text)', 'undo_action(text,bigint)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
