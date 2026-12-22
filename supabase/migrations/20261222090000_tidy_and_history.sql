-- 1. A person may hide messages and books that came back from their own lists, and show them again.
--    It changes nothing for the librarian. Kept apart from the loans and messages, so it never stands
--    in the way of undoing what was done to them.
-- 2. Returning many books at once: everything one person holds, or everything that is out.
-- 3. The history of a book and of a person, for the librarian.
-- 4. How many shelves each column has, set by the librarian.
-- 5. An import may remove the books that are not in the file; books on loan stay.

create table app.hidden (
  person_id integer not null references app.people (id),
  kind text not null check (kind in ('message', 'loan')),
  item_id integer not null,
  hidden_at timestamptz not null default now(),
  primary key (person_id, kind, item_id)
);
alter table app.hidden enable row level security;

-- p_ids null: all of them (for loans, all that came back). p_hide false: show them again.
create function public.hide_mine(p_token text, p_person integer, p_kind text, p_ids integer[], p_hide boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_count integer;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  if p_kind not in ('message', 'loan') or p_hide is null then return '{"error":"bad_request"}'; end if;
  if not p_hide then
    delete from app.hidden where person_id = p_person and kind = p_kind and (p_ids is null or item_id = any (p_ids));
    get diagnostics v_count = row_count;
  elsif p_kind = 'message' then
    insert into app.hidden (person_id, kind, item_id)
    select p_person, 'message', m.id from app.messages_of(p_person) m where p_ids is null or m.id = any (p_ids)
    on conflict do nothing;
    get diagnostics v_count = row_count;
  else
    -- A book that is still out cannot be hidden: it has to come back first
    insert into app.hidden (person_id, kind, item_id)
    select p_person, 'loan', l.id from app.loans l
    where l.person_id = p_person and l.returned_at is not null and l.deleted_at is null and (p_ids is null or l.id = any (p_ids))
    on conflict do nothing;
    get diagnostics v_count = row_count;
  end if;
  return jsonb_build_object('count', v_count);
end $$;

-- As before, without what was hidden, and how much was hidden. p_hidden: only what was hidden.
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
    select json_build_object('max', (select loan_max from app.settings),
      'open', (select coalesce(json_agg(m order by m.due_at nulls last, m.borrowed_at, m.id), '[]')
               from (select id, book_id, vol, borrowed_at, due_at, returned_at, code, title from mine where returned_at is null) m),
      'returned', (select coalesce(json_agg(m order by m.returned_at desc, m.id desc), '[]') from
        (select id, book_id, vol, borrowed_at, due_at, returned_at, code, title from mine
         where returned_at is not null and not hidden order by returned_at desc, id desc limit 300) m),
      'hidden', (select count(*) from mine where returned_at is not null and hidden)));
end $$;

create or replace function public.my_messages(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return (with mine as (
      select m.*, exists (select 1 from app.hidden h where h.person_id = p_person and h.kind = 'message' and h.item_id = m.id) as hidden
      from app.messages_of(p_person) m)
    select json_build_object(
      'rows', (select coalesce(json_agg(x order by x.sent_at desc, x.id desc), '[]') from
        (select id, body, everyone, via, sent_at, read_at from mine where not hidden order by sent_at desc, id desc limit 100) x),
      'hidden', (select count(*) from mine where hidden)));
end $$;

-- A hidden message is not waiting to be read
create or replace function public.my_status(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return json_build_object(
    'dues', (select coalesce(json_agg(due_at order by due_at), '[]') from app.loans
             where person_id = p_person and returned_at is null and deleted_at is null),
    'unread', (select count(*) from app.messages_of(p_person) m where m.read_at is null
               and not exists (select 1 from app.hidden h where h.person_id = p_person and h.kind = 'message' and h.item_id = m.id)));
end $$;

-- ------------------------------------------------------------------ returning many at once

-- Everything one person holds (p_person), or everything that is out (p_person null): one action in
-- the log, which can be undone as a whole. p_count must be what the librarian saw.
create function public.return_all(p_token text, p_person integer, p_count integer) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_count integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7204);
  select count(*) into v_count from app.loans
  where returned_at is null and deleted_at is null and (p_person is null or person_id = p_person);
  if v_count = 0 then return '{"done":0}'; end if;
  if v_count is distinct from p_count then return jsonb_build_object('error', 'stale_loans', 'count', v_count); end if;
  perform app.begin_action(s, 'return_all', jsonb_strip_nulls(jsonb_build_object('count', v_count,
    'name', case when p_person is not null then app.person_name(p_person) end)));
  update app.loans set returned_at = now()
  where returned_at is null and deleted_at is null and (p_person is null or person_id = p_person);
  return jsonb_build_object('done', v_count);
end $$;

-- ------------------------------------------------------------------ history

-- Every loan of a book, and every change to it, newest first.
create function public.book_history(p_token text, p_book integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object(
    'loans', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.person_id, app.person_name(l.person_id) as name, l.vol, l.borrowed_at, l.due_at, l.returned_at
      from app.loans l where l.book_id = p_book and l.deleted_at is null order by l.borrowed_at desc limit 500) x),
    'changes', (select coalesce(json_agg(x order by x.id desc), '[]') from (
      select distinct on (a.id) a.id, a.at, a.role, a.action, a.detail, a.undone_at
      from app.book_history h join app.audit a on a.id = h.audit_id
      where h.book_id = p_book order by a.id desc limit 200) x));
end $$;

-- Every loan of a person, newest first, and the messages sent to them.
create function public.person_history(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object(
    'loans', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.book_id, b.code, b.title, l.vol, l.borrowed_at, l.due_at, l.returned_at
      from app.loans l join public.books b on b.id = l.book_id
      where l.person_id = p_person and l.deleted_at is null order by l.borrowed_at desc limit 1000) x),
    'messages', (select coalesce(json_agg(x order by x.sent_at desc), '[]') from (
      select m.body, m.sent_at, m.read_at from app.messages_of(p_person) m order by m.sent_at desc limit 100) x));
end $$;

-- ------------------------------------------------------------------ shelves in each column

-- Like data/shelf_config.json: {"default": 5, "letters": {"d": 3}, "columns": {"f10": 4}}. Null: that file.
alter table app.settings add column shelves jsonb;

create function public.shelf_config() returns jsonb
language sql stable security definer set search_path = '' as $$
  select shelves from app.settings;
$$;

-- A whole number of shelves, 1 to 20
create function app.shelf_number(v jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select case when coalesce(v::text, '') ~ '^\d{1,2}$' then v::text::integer between 1 and 20 else false end;
$$;

create function public.set_shelf_config(p_token text, p_config jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_old jsonb;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_config) is distinct from 'object' or not app.shelf_number(p_config -> 'default')
     or exists (select 1 from jsonb_each(coalesce(p_config -> 'letters', '{}')) e
                where e.key !~ '^[a-z]$' or not app.shelf_number(e.value))
     or exists (select 1 from jsonb_each(coalesce(p_config -> 'columns', '{}')) e
                where e.key !~ '^[a-z]\d{1,2}(_\d{1,2})?$' or not app.shelf_number(e.value))
     or exists (select 1 from jsonb_object_keys(p_config) k where k not in ('default', 'letters', 'columns')) then
    return '{"error":"bad_request"}';
  end if;
  select shelves into v_old from app.settings;
  if v_old is not distinct from p_config then return '{"ok":true}'; end if;
  update app.settings set shelves = p_config where id;
  perform app.log(s, 'shelf_config', jsonb_build_object('old', v_old, 'new', p_config));
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ importing

-- As before; p_remove: books that are not in the file are removed, apart from those on loan and those
-- that became referrals (they are gone already). Undone with the rest of the import.
drop function public.import_books(text, uuid, integer, text);
-- With p_remove, books that are neither in the rows sent nor in p_keep (the file's books that did not change)
-- are removed, unless they are out on loan, together with any book bound into them.
create function public.import_books(p_token text, p_batch uuid, p_count integer, p_file text, p_remove boolean default false,
  p_keep integer[] default null) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare
  s app.sessions := app.session_of(p_token);
  v_audit bigint;
  v_got integer;
  v_added integer;
  v_changed integer;
  v_removed integer := 0;
  v_kept integer := 0;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select sum(jsonb_array_length(rows)) into v_got from app.import_rows where batch = p_batch and session_id = s.id;
  -- Nothing to send is fine only when the import is for removing
  if coalesce(v_got, 0) is distinct from p_count or (v_got is null and not p_remove) then return '{"error":"incomplete"}'; end if;
  if p_remove and cardinality(p_keep) > 100000 then return '{"error":"bad_request"}'; end if;

  v_audit := app.begin_action(s, 'import_books', '{}');
  begin
    insert into public.books as b (id, code, title, honorific, first_name, family, nickname, contributors, publisher,
      city, year, vols, copies, rare, section, subsection, in_book, in_book_code, bet, notes, parent_id, alias)
    select r.id, r.code, r.title, r.honorific, r.first_name, r.family, r.nickname, r.contributors, r.publisher,
      r.city, r.year, r.vols, r.copies, r.rare, r.section, r.subsection, r.in_book, r.in_book_code, r.bet, r.notes,
      r.parent_id, coalesce(r.alias, false)
    from app.import_rows i
    cross join lateral jsonb_to_recordset(i.rows) as r(id integer, code text, title text, honorific text,
      first_name text, family text, nickname text, contributors text, publisher text, city text, year text,
      vols smallint, copies smallint, rare boolean, section smallint, subsection smallint, in_book text,
      in_book_code integer, bet boolean, notes text, parent_id integer, alias boolean)
    where i.batch = p_batch and i.session_id = s.id and r.id is not null
    on conflict (id) do update set
      code = excluded.code, title = excluded.title, honorific = excluded.honorific, first_name = excluded.first_name,
      family = excluded.family, nickname = excluded.nickname, contributors = excluded.contributors,
      publisher = excluded.publisher, city = excluded.city, year = excluded.year, vols = excluded.vols,
      copies = excluded.copies, rare = excluded.rare, section = excluded.section, subsection = excluded.subsection,
      in_book = excluded.in_book, in_book_code = excluded.in_book_code, bet = excluded.bet, notes = excluded.notes,
      parent_id = excluded.parent_id, alias = excluded.alias, deleted_at = null
    where (b.code, b.title, b.honorific, b.first_name, b.family, b.nickname, b.contributors, b.publisher, b.city,
        b.year, b.vols, b.copies, b.rare, b.section, b.subsection, b.in_book, b.in_book_code, b.bet, b.notes,
        b.parent_id, b.alias, b.deleted_at)
      is distinct from (excluded.code, excluded.title, excluded.honorific, excluded.first_name, excluded.family,
        excluded.nickname, excluded.contributors, excluded.publisher, excluded.city, excluded.year, excluded.vols,
        excluded.copies, excluded.rare, excluded.section, excluded.subsection, excluded.in_book,
        excluded.in_book_code, excluded.bet, excluded.notes, excluded.parent_id, excluded.alias, null::timestamptz);
    if p_remove then
      with listed as (
        select (r ->> 'id')::integer id from app.import_rows i cross join lateral jsonb_array_elements(i.rows) r
        where i.batch = p_batch and i.session_id = s.id
        union select unnest(p_keep)),
      gone as (
        select b.id, exists (select 1 from app.loans l join public.books x on x.id = l.book_id
                             where (x.id = b.id or x.parent_id = b.id) and l.returned_at is null and l.deleted_at is null) as out
        from public.books b where b.deleted_at is null and not exists (select 1 from listed where listed.id = b.id)),
      removed as (
        update public.books b set deleted_at = now() from gone where gone.id = b.id and not gone.out returning b.id)
      select (select count(*) from removed), (select count(*) from gone where out) into v_removed, v_kept;
    end if;
  exception when integrity_constraint_violation or data_exception then
    delete from app.audit where id = v_audit;
    delete from app.import_rows where batch = p_batch;
    return jsonb_build_object('error', 'bad_rows', 'reason', sqlerrm);
  end;
  select count(*) filter (where old is null), count(*) filter (where old is not null)
    into v_added, v_changed from app.book_history where audit_id = v_audit;
  v_changed := v_changed - v_removed;
  update app.audit set detail = jsonb_strip_nulls(jsonb_build_object('file', left(p_file, 100), 'added', v_added, 'changed', v_changed,
    'removed', nullif(v_removed, 0), 'kept', nullif(v_kept, 0)))
    where id = v_audit;
  delete from app.import_rows where batch = p_batch;
  return jsonb_build_object('added', v_added, 'changed', v_changed, 'removed', v_removed, 'kept', v_kept);
end $$;

-- ------------------------------------------------------------------ undo

create function app.undo_shelf_config(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.action = 'shelf_config' and b.undone_at is null) then
    return '{"error":"newer_change"}';
  end if;
  update app.settings set shelves = case when jsonb_typeof(a.detail -> 'old') = 'object' then a.detail -> 'old' end where id;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action));
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action = 'shelf_config' then return app.undo_shelf_config(s, p_id); end if;
  if v_action = 'mark_english' then return app.undo_english(s, p_id); end if;
  if v_action in ('make_referrals', 'save_referral', 'remove_referral') then return app.undo_referral(s, p_id); end if;
  if v_action in ('send_message', 'remove_message') then return app.undo_message(s, p_id); end if;
  if v_action in ('borrow', 'return', 'return_all', 'edit_loan', 'remove_loan') then return app.undo_loans(s, p_id); end if;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['hide_mine(text,integer,text,integer[],boolean)', 'return_all(text,integer,integer)',
    'book_history(text,integer)', 'person_history(text,integer)', 'shelf_config()', 'set_shelf_config(text,jsonb)',
    'import_books(text,uuid,integer,text,boolean,integer[])'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
