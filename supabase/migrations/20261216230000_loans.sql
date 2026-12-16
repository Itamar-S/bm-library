-- Stage 5: borrowing and returning, on trust. Whoever entered the library code once on this device
-- acts under the name they chose; an open library (open for mapping) does not open this.
--
-- A loan is one physical volume. A work bound in another book is borrowed as that book.

alter table app.settings
  add column loan_days integer check (loan_days between 1 and 1000), -- null: no return date
  add column loan_max integer check (loan_max between 1 and 1000);   -- null: no limit. Only a notice, never a block

create table app.loans (
  id integer generated always as identity primary key,
  person_id integer not null references app.people (id),
  book_id integer not null references public.books (id),
  vol integer check (vol between 1 and 9999), -- null: the book has one volume
  borrowed_at timestamptz not null default now(),
  -- Any moment of the last day; the page turns it into a Hebrew date, which ends at sunset
  due_at timestamptz,
  returned_at timestamptz,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index on app.loans (person_id);
create index on app.loans (book_id) where returned_at is null and deleted_at is null;
create index on app.loans (borrowed_at);
alter table app.loans enable row level security;
create trigger stamp before insert or update on app.loans for each row execute function app.people_stamp();
create trigger remember after insert or update on app.loans for each row execute function app.people_remember();

-- Who holds a volume now. A loan without a number holds any volume that is asked about.
create function app.holders(p_book integer, p_vol integer) returns setof app.loans
language sql stable set search_path = '' as $$
  select * from app.loans where book_id = p_book and returned_at is null and deleted_at is null
    and (vol = p_vol or vol is null or p_vol is null) order by borrowed_at, id;
$$;
create function app.person_name(p_id integer) returns text
language sql stable set search_path = '' as $$ select trim(first_name || ' ' || family) from app.people where id = p_id; $$;
-- The book that stands on the shelf: itself, or the one it is bound in
create function app.shelf_book(p_id integer) returns public.books
language sql stable set search_path = '' as $$
  select h.* from public.books b join public.books h on h.id = coalesce(b.parent_id, b.id)
  where b.id = p_id and b.deleted_at is null and h.deleted_at is null;
$$;

-- ------------------------------------------------------------------ for everyone

-- What is out. Without the library code: which volumes, and not who has them.
create function public.book_loans(p_token text, p_book integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); b public.books := app.shelf_book(p_book);
begin
  if b.id is null then return '{"error":"not_found"}'; end if;
  return json_build_object('book', b.id, 'vols', b.vols, 'copies', greatest(coalesce(b.copies, 1), 1),
    'days', (select loan_days from app.settings),
    'out', (select coalesce(json_agg(case when s.id is null then json_build_object('vol', l.vol)
        else json_build_object('id', l.id, 'vol', l.vol, 'person', l.person_id, 'name', app.person_name(l.person_id),
          'since', l.borrowed_at, 'due', l.due_at) end order by l.vol nulls first, l.borrowed_at, l.id), '[]')
      from app.loans l where l.book_id = b.id and l.returned_at is null and l.deleted_at is null));
end $$;

-- Borrows volumes (p_vols; null for a book of one volume). When a volume is recorded with someone
-- else, the answer says who, and nothing is done until p_close names those loans: whoever holds the
-- book in their hand knows that it was returned.
create function public.borrow(p_token text, p_person integer, p_book integer, p_vols integer[] default null, p_close integer[] default null)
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

-- Anyone may say that a book came back, also someone who found it on a table.
create function public.return_loans(p_token text, p_ids integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); l app.loans; v_done integer := 0;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if coalesce(array_length(p_ids, 1), 0) not between 1 and 200 then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7204);
  for l in select * from app.loans where id = any (p_ids) and returned_at is null and deleted_at is null order by id loop
    perform app.begin_action(s, 'return', (select jsonb_strip_nulls(jsonb_build_object('name', app.person_name(l.person_id), 'code', b.code,
      'title', left(b.title, 200), 'vols', case when l.vol is not null then jsonb_build_array(l.vol) end)) from public.books b where b.id = l.book_id));
    update app.loans set returned_at = now() where id = l.id;
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('done', v_done);
end $$;

-- One person's books: what is out, and the last 300 that came back.
create function public.my_loans(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return (with mine as (
      select l.id, l.book_id, l.vol, l.borrowed_at, l.due_at, l.returned_at, b.code, b.title
      from app.loans l join public.books b on b.id = l.book_id where l.person_id = p_person and l.deleted_at is null)
    select json_build_object('max', (select loan_max from app.settings),
      'open', (select coalesce(json_agg(m order by m.due_at nulls last, m.borrowed_at, m.id), '[]') from mine m where returned_at is null),
      'returned', (select coalesce(json_agg(m order by m.returned_at desc, m.id desc), '[]') from
        (select * from mine where returned_at is not null order by returned_at desc, id desc limit 300) m)));
end $$;

-- ------------------------------------------------------------------ for the librarian

-- p_all false: only what is out. True: everything, newest first, up to 20,000 loans.
create function public.librarian_loans(p_token text, p_all boolean default false) returns json
language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('days', (select loan_days from app.settings), 'max', (select loan_max from app.settings),
    'rows', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.person_id, p.family, p.first_name, g.name as "group", p.phone, l.book_id, b.code, b.title, b.vols, l.vol,
        l.borrowed_at, l.due_at, l.returned_at
      from app.loans l join app.people p on p.id = l.person_id left join app.groups g on g.id = p.group_id
      join public.books b on b.id = l.book_id
      where l.deleted_at is null and (p_all or l.returned_at is null)
      order by l.borrowed_at desc, l.id desc limit 20000) x));
end $$;

create function public.set_loan_rules(p_token text, p_days integer, p_max integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_days not between 1 and 1000 or p_max not between 1 and 1000 then return '{"error":"bad_request"}'; end if;
  update app.settings set loan_days = p_days, loan_max = p_max where (loan_days, loan_max) is distinct from (p_days, p_max);
  if found then perform app.log(s, 'loan_rules', jsonb_build_object('days', p_days, 'max', p_max)); end if;
  return '{"ok":true}';
end $$;

-- Corrects a loan. p_loan holds only what changes: person_id, vol, due_at (null: no return date),
-- removed (true: it was recorded by mistake).
create function public.save_loan(p_token text, p_id integer, p_loan jsonb) returns jsonb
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
  if not v_removed and (l.person_id, l.vol, l.due_at) is not distinct from (o.person_id, o.vol, o.due_at) then return '{"unchanged":true}'; end if;
  perform app.begin_action(s, case when v_removed then 'remove_loan' else 'edit_loan' end, jsonb_strip_nulls(jsonb_build_object(
    'name', app.person_name(l.person_id), 'from', case when l.person_id <> o.person_id then app.person_name(o.person_id) end,
    'code', b.code, 'title', left(b.title, 200), 'vols', case when l.vol is not null then jsonb_build_array(l.vol) end)));
  update app.loans set person_id = l.person_id, vol = l.vol, due_at = l.due_at, deleted_at = case when v_removed then now() end where id = p_id;
  return '{"ok":true}';
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

-- ------------------------------------------------------------------ removing someone or something with open loans asks first

alter function public.remove_person(text, integer) set schema app;
alter function public.remove_group(text, integer, integer) set schema app;
alter function public.remove_book(text, integer, timestamptz) set schema app;

create function public.remove_person(p_token text, p_id integer, p_loans_ok boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_out integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select count(*) into v_out from app.loans where person_id = p_id and returned_at is null and deleted_at is null;
  if v_out > 0 and not coalesce(p_loans_ok, false) then return jsonb_build_object('loans', v_out); end if;
  return app.remove_person(p_token, p_id);
end $$;
create function public.remove_group(p_token text, p_id integer, p_count integer, p_loans_ok boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_out integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select count(*) into v_out from app.loans l join app.people p on p.id = l.person_id
  where p.group_id = p_id and p.deleted_at is null and l.returned_at is null and l.deleted_at is null;
  if v_out > 0 and not coalesce(p_loans_ok, false) then return jsonb_build_object('loans', v_out); end if;
  return app.remove_group(p_token, p_id, p_count);
end $$;
create function public.remove_book(p_token text, p_id integer, p_stamp timestamptz, p_loans_ok boolean default false) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_out integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select count(*) into v_out from app.loans where book_id = p_id and returned_at is null and deleted_at is null;
  if v_out > 0 and not coalesce(p_loans_ok, false) then return jsonb_build_object('loans', v_out); end if;
  return app.remove_book(p_token, p_id, p_stamp);
end $$;

-- ------------------------------------------------------------------ undo

create function app.undo_loans(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  perform pg_advisory_xact_lock(7204);
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.people_history mine
             join app.people_history later on later.kind = 'loans' and later.row_id = mine.row_id and later.audit_id > mine.audit_id
             join app.audit b on b.id = later.audit_id
             where mine.audit_id = a.id and mine.kind = 'loans' and b.undone_at is null and b.action <> 'undo') then
    return '{"error":"newer_change"}';
  end if;
  perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || a.detail);
  update app.loans set deleted_at = now()
  where id in (select row_id from app.people_history where audit_id = a.id and kind = 'loans' and old is null);
  update app.loans l set person_id = o.person_id, vol = o.vol, due_at = o.due_at, returned_at = o.returned_at, deleted_at = o.deleted_at
  from app.people_history h cross join lateral jsonb_populate_record(null::app.loans, h.old) o
  where h.audit_id = a.id and h.kind = 'loans' and h.old is not null and l.id = h.row_id;
  -- Someone else took it since: the same volume cannot be with both
  if exists (select 1 from app.people_history h join app.loans l on l.id = h.row_id join public.books b on b.id = l.book_id
             where h.audit_id = a.id and h.kind = 'loans' and h.old is not null and l.returned_at is null and l.deleted_at is null
               and (select count(*) from app.holders(l.book_id, l.vol)) > greatest(coalesce(b.copies, 1), 1)) then
    raise exception using errcode = '23000', message = 'taken since';
  end if;
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
exception when integrity_constraint_violation then return '{"error":"newer_change"}';
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action in ('borrow', 'return', 'edit_loan', 'remove_loan') then return app.undo_loans(s, p_id); end if;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['book_loans(text,integer)', 'borrow(text,integer,integer,integer[],integer[])', 'return_loans(text,integer[])',
    'my_loans(text,integer)', 'librarian_loans(text,boolean)', 'set_loan_rules(text,integer,integer)', 'save_loan(text,integer,jsonb)',
    'remove_person(text,integer,boolean)', 'remove_group(text,integer,integer,boolean)', 'remove_book(text,integer,timestamptz,boolean)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
