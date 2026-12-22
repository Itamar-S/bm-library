-- 1. People and groups without limits: no return date, and no notice about the amount. Whoever is marked,
--    or is in a marked group. Marking also clears the return dates of what they already have.
-- 2. Library computers show a flat plan instead of the 3D map, unless the librarian says otherwise.
-- 3. "About", written by the librarian, and inquiries from people who chose a name.

-- ------------------------------------------------------------------ without limits

alter table app.people add column unlimited boolean not null default false;
alter table app.groups add column unlimited boolean not null default false;

create function app.is_unlimited(p_person integer) returns boolean
language sql stable set search_path = '' as $$
  select exists (select 1 from app.people p left join app.groups g on g.id = p.group_id
                 where p.id = p_person and (p.unlimited or coalesce(g.unlimited, false)));
$$;

-- Whoever has just become unlimited, in any way, no longer has return dates. It is part of the action
-- that did it, so undoing that action brings the dates back (see undo_people).
create function app.free_loans() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'people' then
    if (new.unlimited or exists (select 1 from app.groups g where g.id = new.group_id and g.unlimited))
       and not (old.unlimited or exists (select 1 from app.groups g where g.id = old.group_id and g.unlimited)) then
      update app.loans set due_at = null
      where person_id = new.id and due_at is not null and returned_at is null and deleted_at is null;
    end if;
  elsif new.unlimited and not old.unlimited then
    update app.loans set due_at = null
    where person_id in (select id from app.people where group_id = new.id and not unlimited)
      and due_at is not null and returned_at is null and deleted_at is null;
  end if;
  return null;
end $$;
create trigger unlimited_loans after update of unlimited, group_id on app.people for each row execute function app.free_loans();
create trigger unlimited_loans after update of unlimited on app.groups for each row execute function app.free_loans();

create or replace function public.borrow(p_token text, p_person integer, p_book integer, p_vols integer[] default null, p_close integer[] default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  s app.sessions := app.session_of(p_token);
  b public.books;
  v_vols integer[] := p_vols;
  v_vol integer;
  v_busy jsonb := '[]';
  v_due timestamptz;
  r app.settings;
  v_free boolean := app.is_unlimited(p_person);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  perform pg_advisory_xact_lock(7204);
  b := app.shelf_book(p_book);
  if b.id is null then return '{"error":"not_found"}'; end if;
  if coalesce(b.vols, 1) <= 1 then v_vols := array[null::integer];
  else
    select array_agg(distinct v order by v) into v_vols from unnest(p_vols) v;
    if v_vols is null or array_length(v_vols, 1) > 200 or exists (select 1 from unnest(v_vols) v where v is null or v not between 1 and b.vols) then
      return jsonb_build_object('error', 'bad_vol');
    end if;
  end if;

  foreach v_vol in array v_vols loop
    if exists (select 1 from app.holders(b.id, v_vol) h where h.person_id = p_person and h.id <> all (coalesce(p_close, '{}'))) then
      return jsonb_build_object('error', 'already_yours');
    end if;
    -- Every copy is out: the one that went out first is the one that probably came back
    if (select count(*) from app.holders(b.id, v_vol) h where h.id <> all (coalesce(p_close, '{}'))) >= greatest(coalesce(b.copies, 1), 1) then
      select v_busy || jsonb_build_object('id', h.id, 'vol', h.vol, 'name', app.person_name(h.person_id), 'since', h.borrowed_at)
        into v_busy from app.holders(b.id, v_vol) h where h.id <> all (coalesce(p_close, '{}')) limit 1;
    end if;
  end loop;
  if v_busy <> '[]' then return jsonb_build_object('busy', v_busy); end if;

  select * into r from app.settings;
  if v_free then r.loan_max := null; r.loan_days := null; end if;
  v_due := now() + r.loan_days * interval '1 day';
  perform app.begin_action(s, 'borrow', jsonb_strip_nulls(jsonb_build_object('name', app.person_name(p_person), 'code', b.code,
    'title', left(b.title, 200), 'vols', case when v_vols[1] is not null then to_jsonb(v_vols) end,
    'from', (select string_agg(distinct app.person_name(l.person_id), ', ') from app.loans l
             where l.id = any (p_close) and l.book_id = b.id and l.returned_at is null and l.deleted_at is null))));
  update app.loans set returned_at = now() where id = any (p_close) and book_id = b.id and returned_at is null and deleted_at is null;
  insert into app.loans (person_id, book_id, vol, due_at) select p_person, b.id, v, v_due from unnest(v_vols) v;
  return jsonb_build_object('ok', true, 'due', v_due, 'max', r.loan_max,
    'count', (select count(*) from app.loans where person_id = p_person and returned_at is null and deleted_at is null));
end $$;

create or replace function public.my_loans(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return (with mine as (
      select l.id, l.book_id, l.vol, l.borrowed_at, l.due_at, l.returned_at, b.code, b.title,
        exists (select 1 from app.hidden h where h.person_id = p_person and h.kind = 'loan' and h.item_id = l.id) as hidden
      from app.loans l join public.books b on b.id = l.book_id where l.person_id = p_person and l.deleted_at is null)
    select json_build_object('max', (select loan_max from app.settings where not app.is_unlimited(p_person)),
      'open', (select coalesce(json_agg(m order by m.due_at nulls last, m.borrowed_at, m.id), '[]')
               from (select id, book_id, vol, borrowed_at, due_at, returned_at, code, title from mine where returned_at is null) m),
      'returned', (select coalesce(json_agg(m order by m.returned_at desc, m.id desc), '[]') from
        (select id, book_id, vol, borrowed_at, due_at, returned_at, code, title from mine
         where returned_at is not null and not hidden order by returned_at desc, id desc limit 300) m),
      'hidden', (select count(*) from mine where returned_at is not null and hidden)));
end $$;

create or replace function public.librarian_loans(p_token text, p_all boolean default false) returns json
language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('days', (select loan_days from app.settings), 'max', (select loan_max from app.settings),
    'rows', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.person_id, p.family, p.first_name, g.name as "group", p.phone, l.book_id, b.code, b.title, b.vols, l.vol,
        l.borrowed_at, l.due_at, l.returned_at, p.unlimited or coalesce(g.unlimited, false) as unlimited
      from app.loans l join app.people p on p.id = l.person_id left join app.groups g on g.id = p.group_id
      join public.books b on b.id = l.book_id
      where l.deleted_at is null and (p_all or l.returned_at is null)
      order by l.borrowed_at desc, l.id desc limit 20000) x));
end $$;

create or replace function public.save_loan(p_token text, p_id integer, p_loan jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); o app.loans; l app.loans; b public.books; v_removed boolean;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_loan) is distinct from 'object' then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7204);
  select * into o from app.loans where id = p_id and deleted_at is null;
  if o.id is null then return '{"error":"not_found"}'; end if;
  select * into b from public.books where id = o.book_id;
  v_removed := coalesce((p_loan ->> 'removed')::boolean, false);
  l := jsonb_populate_record(o, p_loan - array['id', 'book_id', 'borrowed_at', 'returned_at', 'updated_at', 'deleted_at', 'removed']);
  if l.person_id is null or (l.vol is distinct from o.vol and (l.vol is null or l.vol > coalesce(b.vols, 1))) then return '{"error":"bad_vol"}'; end if;
  -- Moved to someone without limits: no return date either, unless one was set just now
  if l.person_id <> o.person_id and l.due_at is not distinct from o.due_at and app.is_unlimited(l.person_id) then l.due_at := null; end if;
  if not v_removed and (l.person_id, l.vol, l.due_at) is not distinct from (o.person_id, o.vol, o.due_at) then return '{"unchanged":true}'; end if;
  perform app.begin_action(s, case when v_removed then 'remove_loan' else 'edit_loan' end, jsonb_strip_nulls(jsonb_build_object(
    'name', app.person_name(l.person_id), 'from', case when l.person_id <> o.person_id then app.person_name(o.person_id) end,
    'code', b.code, 'title', left(b.title, 200), 'vols', case when l.vol is not null then jsonb_build_array(l.vol) end)));
  update app.loans set person_id = l.person_id, vol = l.vol, due_at = l.due_at, deleted_at = case when v_removed then now() end where id = p_id;
  return '{"ok":true}';
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

create or replace function public.librarian_people(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('stamp', app.people_version(),
    'groups', (select coalesce(json_agg(json_build_object('id', id, 'name', name, 'unlimited', unlimited) order by id), '[]')
               from app.groups where deleted_at is null),
    'people', (select coalesce(json_agg(json_build_object('id', p.id, 'family', p.family, 'first_name', p.first_name,
        'phone', p.phone, 'group', g.name, 'shiur', p.shiur, 'unlimited', p.unlimited) order by p.family, p.first_name, p.id), '[]')
      from app.people p left join app.groups g on g.id = p.group_id where p.deleted_at is null));
end $$;

create or replace function public.save_person(p_token text, p_id integer, p_stamp timestamptz, p_person jsonb, p_same_ok boolean default false)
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
  v_unlimited boolean;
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
    v_unlimited := coalesce((p_person ->> 'unlimited')::boolean, o.unlimited);
    select name into v_old_group from app.groups where id = o.group_id;
    if (o.family, o.first_name, o.phone, o.shiur, v_old_group, o.unlimited) is not distinct from (v_family, v_first, v_phone, v_shiur, v_group, v_unlimited) then
      return jsonb_build_object('id', p_id, 'unchanged', true);
    end if;
  end if;
  v_unlimited := coalesce(v_unlimited, (p_person ->> 'unlimited')::boolean, false);
  if not coalesce(p_same_ok, false)
     and (p_id is null or (o.family, o.first_name, v_old_group) is distinct from (v_family, v_first, v_group))
     and exists (select 1 from app.people p left join app.groups g on g.id = p.group_id
                 where p.deleted_at is null and p.id is distinct from p_id and p.family = v_family and p.first_name = v_first
                   and g.name is not distinct from v_group) then
    return '{"same":true}';
  end if;
  v_audit := app.begin_action(s, case when p_id is null then 'add_person' else 'edit_person' end,
    jsonb_build_object('name', trim(v_first || ' ' || v_family), 'group', v_group)
      || case when v_unlimited is distinct from coalesce(o.unlimited, false) then jsonb_build_object('on', v_unlimited) else '{}' end);
  if p_id is null then
    insert into app.people (group_id, family, first_name, phone, shiur, unlimited)
    values (app.group_named(v_group), v_family, v_first, v_phone, v_shiur, v_unlimited) returning id into v_id;
  else
    update app.people set group_id = app.group_named(v_group), family = v_family, first_name = v_first, phone = v_phone,
      shiur = v_shiur, unlimited = v_unlimited where id = p_id;
  end if;
  return jsonb_build_object('id', v_id);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

create function public.set_group_unlimited(p_token text, p_id integer, p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); g app.groups;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_on is null then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7203);
  select * into g from app.groups where id = p_id and deleted_at is null;
  if g.id is null then return '{"error":"not_found"}'; end if;
  if g.unlimited = p_on then return '{"unchanged":true}'; end if;
  perform app.begin_action(s, 'group_unlimited', jsonb_build_object('group', g.name, 'on', p_on));
  update app.groups set unlimited = p_on where id = p_id;
  return '{"ok":true}';
end $$;

create or replace function app.undo_people(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  perform pg_advisory_xact_lock(7203);
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.people_history mine
             join app.people_history later on later.kind = mine.kind and later.row_id = mine.row_id and later.audit_id > mine.audit_id
             join app.audit b on b.id = later.audit_id
             where mine.audit_id = a.id and mine.kind <> 'loans' and b.undone_at is null and b.action <> 'undo') then
    return '{"error":"newer_change"}';
  end if;
  perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || (a.detail - array['added', 'changed']));
  update app.people set deleted_at = now()
  where id in (select row_id from app.people_history where audit_id = a.id and kind = 'people' and old is null);
  -- Groups first, so people return to a group that is there
  update app.groups g set name = o.name, deleted_at = o.deleted_at, unlimited = coalesce(o.unlimited, false)
  from app.people_history h cross join lateral jsonb_populate_record(null::app.groups, h.old) o
  where h.audit_id = a.id and h.kind = 'groups' and h.old is not null and g.id = h.row_id;
  update app.people p set group_id = o.group_id, family = o.family, first_name = o.first_name, phone = o.phone,
    shiur = o.shiur, deleted_at = o.deleted_at, unlimited = coalesce(o.unlimited, false)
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
  -- Return dates that were cleared come back, for books that are still out
  update app.loans l set due_at = (h.old ->> 'due_at')::timestamptz
  from app.people_history h
  where h.audit_id = a.id and h.kind = 'loans' and l.id = h.row_id and l.due_at is null
    and l.returned_at is null and l.deleted_at is null and not app.is_unlimited(l.person_id);
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
exception when integrity_constraint_violation then return '{"error":"newer_change"}';
end $$;

-- ------------------------------------------------------------------ library computers

alter table app.settings add column kiosk_flat boolean not null default true;

create or replace function public.whoami(p_token text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); m app.mapping_sessions;
begin
  if s.id is null then
    m := app.mapping_session_of(p_token);
    if m.id is not null then s.role := 'mapping'; s.label := m.label; end if;
  end if;
  return jsonb_build_object('role', s.role, 'kiosk', coalesce(s.kiosk, false), 'label', coalesce(s.label, ''),
    'open', (select open from app.settings), 'flat', coalesce(s.kiosk, false) and (select kiosk_flat from app.settings));
end $$;

create function public.set_kiosk_flat(p_token text, p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_on is null then return '{"error":"bad_request"}'; end if;
  update app.settings set kiosk_flat = p_on where kiosk_flat <> p_on;
  if found then perform app.log(s, 'kiosk_flat', jsonb_build_object('on', p_on)); end if;
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ about

-- Null: the text that comes with the site
alter table app.settings add column about text check (length(about) between 1 and 5000);

create function public.about() returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('text', about) from app.settings;
$$;

create function public.set_about(p_token text, p_text text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_old text; v_new text := nullif(trim(p_text), '');
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if length(v_new) > 5000 then return '{"error":"bad_request"}'; end if;
  select about into v_old from app.settings;
  if v_old is not distinct from v_new then return '{"unchanged":true}'; end if;
  update app.settings set about = v_new where id;
  perform app.log(s, 'set_about', jsonb_build_object('old', v_old));
  return '{"ok":true}';
end $$;

create function app.undo_about(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.action = 'set_about' and b.undone_at is null) then
    return '{"error":"newer_change"}';
  end if;
  update app.settings set about = a.detail ->> 'old' where id;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action));
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ inquiries

create table app.inquiries (
  id integer generated always as identity primary key,
  person_id integer not null references app.people (id),
  topic text not null check (topic in ('fault', 'book', 'idea', 'other')),
  body text not null check (length(body) between 1 and 2000),
  sent_at timestamptz not null default now(),
  answer text,
  done_at timestamptz
);
create index on app.inquiries (person_id);
alter table app.inquiries enable row level security;

create function public.send_inquiry(p_token text, p_person integer, p_topic text, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  perform pg_advisory_xact_lock(7207);
  if (select count(*) from app.inquiries where person_id = p_person and sent_at > now() - interval '1 day') >= 10 then
    return '{"error":"too_many_inquiries"}';
  end if;
  insert into app.inquiries (person_id, topic, body) values (p_person, p_topic, trim(p_body));
  return '{"ok":true}';
exception when integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

-- What waits, and the last ones that were dealt with
create function public.librarian_inquiries(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('rows', (select coalesce(json_agg(x order by x.done_at desc nulls first, x.id desc), '[]') from (
    select i.id, i.person_id, app.person_name(i.person_id) as name, g.name as "group", i.topic, i.body, i.sent_at, i.answer, i.done_at
    from app.inquiries i join app.people p on p.id = i.person_id left join app.groups g on g.id = p.group_id
    order by i.done_at desc nulls first, i.id desc limit 300) x));
end $$;

create function public.set_inquiry_done(p_token text, p_id integer, p_done boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  update app.inquiries set done_at = case when p_done then now() end where id = p_id;
  if not found then return '{"error":"not_found"}'; end if;
  return '{"ok":true}';
end $$;

-- The answer goes to the person as a message, with what they asked
create function public.answer_inquiry(p_token text, p_id integer, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); i app.inquiries; r jsonb; v_body text := trim(coalesce(p_body, ''));
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if length(v_body) not between 1 and 1500 then return '{"error":"bad_request"}'; end if;
  select * into i from app.inquiries where id = p_id for update;
  if i.id is null then return '{"error":"not_found"}'; end if;
  r := public.send_message(p_token, 'בתשובה לפנייה שלך: "' || left(i.body, 200) || case when length(i.body) > 200 then '…' else '' end
    || E'"\n\n' || v_body, array[i.person_id], app.person_name(i.person_id));
  if r ? 'error' then return r; end if;
  update app.inquiries set answer = v_body, done_at = now() where id = p_id;
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ the librarian's page

create or replace function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'mapping_code_set', exists (select 1 from app.secrets where kind = 'mapping'),
    'open', (select open from app.settings),
    'kiosk_flat', (select kiosk_flat from app.settings),
    'about', (select about from app.settings),
    'books', (select count(*) from public.books where deleted_at is null),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
      where a.removed_at is null and (p_before is null or a.id < p_before) order by a.id desc limit 50) l));
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if exists (select 1 from app.audit where id = p_id and removed_at is not null) then return '{"error":"removed"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action = 'set_about' then return app.undo_about(s, p_id); end if;
  if v_action = 'shelf_config' then return app.undo_shelf_config(s, p_id); end if;
  if v_action = 'mark_english' then return app.undo_english(s, p_id); end if;
  if v_action in ('make_referrals', 'save_referral', 'remove_referral') then return app.undo_referral(s, p_id); end if;
  if v_action in ('send_message', 'remove_message') then return app.undo_message(s, p_id); end if;
  if v_action in ('borrow', 'return', 'return_all', 'edit_loan', 'remove_loan') then return app.undo_loans(s, p_id); end if;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group', 'group_unlimited') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['set_group_unlimited(text,integer,boolean)', 'set_kiosk_flat(text,boolean)', 'about()', 'set_about(text,text)',
    'send_inquiry(text,integer,text,text)', 'librarian_inquiries(text)', 'set_inquiry_done(text,integer,boolean)', 'answer_inquiry(text,integer,text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
