-- Stage 1: the catalog moves from the Excel file into the database.
--
-- Visitors read it through catalog(), which can send only what changed since their last visit.
-- The librarian imports an Excel file in batches: they wait in app.import_rows and enter the
-- catalog together, so a broken upload changes nothing. Every change keeps the previous version
-- of the book in app.book_history, which is what undo reads.

create table public.books (
  id integer primary key check (id > 0),
  -- Dewey-style number with two or three decimals. Null: the book has no place on the shelves yet.
  code text check (code ~ '^[1-9]\d{2}\.\d{2,3}$'),
  title text,
  honorific text,
  first_name text,
  family text,
  nickname text,
  contributors text,
  publisher text,
  city text,
  year text,
  -- 0 volumes: printed inside another book
  vols smallint check (vols >= 0),
  copies smallint check (copies >= 0),
  rare boolean,
  -- As written in the Excel file. The number itself says which section a book belongs to.
  section smallint,
  subsection smallint,
  in_book text,
  in_book_code integer,
  bet boolean,
  notes text,
  -- The book this one is printed inside; alias: just another name for it
  parent_id integer references public.books (id),
  alias boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check (parent_id <> id),
  check (octet_length(coalesce(notes, '')) <= 20000),
  check (octet_length(concat(title, honorific, first_name, family, nickname, contributors, publisher, city, year, in_book)) <= 4000)
);
create index on public.books (updated_at);
create index on public.books (code);
create index on public.books (parent_id);
alter table public.books enable row level security;
revoke all on public.books from anon, authenticated;

create table app.book_history (
  id bigint generated always as identity primary key,
  audit_id bigint references app.audit (id),
  book_id integer not null,
  old jsonb -- null: the book was added
);
create index on app.book_history (audit_id);
create index on app.book_history (book_id);
alter table app.book_history enable row level security;

create table app.import_rows (
  batch uuid not null,
  part integer not null,
  session_id uuid not null,
  rows jsonb not null,
  at timestamptz not null default now(),
  primary key (batch, part)
);
alter table app.import_rows enable row level security;

-- One writer at a time, and the clock is read after the lock: updated_at then grows in the order
-- in which changes become visible, so "everything after my last stamp" never skips a book.
create function app.books_lock() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(7201);
  return null;
end $$;
create trigger books_lock before insert or update on public.books
  for each statement execute function app.books_lock();

create function app.books_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger books_stamp before insert or update on public.books
  for each row execute function app.books_stamp();

create function app.books_remember() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into app.book_history (audit_id, book_id, old)
  values (nullif(current_setting('app.audit_id', true), '')::bigint, new.id,
          case when tg_op = 'UPDATE' then to_jsonb(old) end);
  return null;
end $$;
create trigger books_remember after insert or update on public.books
  for each row execute function app.books_remember();

-- Logs an action and ties the book changes that follow in this transaction to it.
create function app.begin_action(s app.sessions, p_action text, p_detail jsonb) returns bigint
language plpgsql set search_path = '' as $$
declare v_id bigint;
begin
  insert into app.audit (session_id, role, device, action, detail)
  values (s.id, s.role, s.label, p_action, p_detail) returning id into v_id;
  perform set_config('app.audit_id', v_id::text, true);
  return v_id;
end $$;

revoke all on all functions in schema app from public, anon, authenticated;

-- ------------------------------------------------------------------ reading

-- Books that have a number. Without p_since: all of them. With it: only what changed after that
-- stamp, and in `gone` the ids that are no longer shown.
create function public.catalog(p_since timestamptz default null) returns json
language sql stable security definer set search_path = '' set statement_timeout = '20s' as $$
  select json_build_object(
    'stamp', (select max(updated_at) from public.books),
    'total', (select count(*) from public.books where deleted_at is null and code is not null),
    'gone', case when p_since is null then '[]'::json else (
      select coalesce(json_agg(id::text), '[]') from public.books
      where updated_at > p_since and (deleted_at is not null or code is null)) end,
    'rows', (select coalesce(json_agg(json_strip_nulls(json_build_object(
        'id', b.id::text,
        'code', b.code,
        'title', b.title,
        'author', nullif(a.author, ''),
        'nickname', case when position(b.nickname in a.author) = 0 then b.nickname end,
        'contributors', b.contributors,
        'in_book', b.in_book,
        'publisher', b.publisher,
        'city', b.city,
        'year', b.year,
        'notes', b.notes,
        'vols', case when b.vols > 1 then b.vols end,
        'copies', case when b.copies > 1 then b.copies end,
        'parent', b.parent_id::text,
        'alias', case when b.alias then true end)) order by b.id), '[]')
      from public.books b
      cross join lateral (select concat_ws(' ', b.honorific, b.first_name, b.family) as author) a
      where b.deleted_at is null and b.code is not null and (p_since is null or b.updated_at > p_since)));
$$;

-- Every field of every book, for the report, the export and comparing with an imported file.
create function public.librarian_books(p_token text) returns json
language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(json_build_object(
      'id', id, 'code', code, 'title', title, 'honorific', honorific, 'first_name', first_name, 'family', family,
      'nickname', nickname, 'contributors', contributors, 'publisher', publisher, 'city', city, 'year', year,
      'vols', vols, 'copies', copies, 'rare', rare, 'section', section, 'subsection', subsection,
      'in_book', in_book, 'in_book_code', in_book_code, 'bet', bet, 'notes', notes,
      'parent_id', parent_id, 'alias', alias) order by id), '[]'))
    from public.books where deleted_at is null);
end $$;

-- ------------------------------------------------------------------ importing

create function public.import_part(p_token text, p_batch uuid, p_part integer, p_rows jsonb) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_batch is null or p_part is null or p_part not between 0 and 200 or jsonb_typeof(p_rows) is distinct from 'array'
     or jsonb_array_length(p_rows) not between 1 and 1000 then
    return '{"error":"bad_request"}';
  end if;
  delete from app.import_rows where at < now() - interval '1 day';
  insert into app.import_rows (batch, part, session_id, rows) values (p_batch, p_part, s.id, p_rows)
  on conflict (batch, part) do update set rows = excluded.rows where app.import_rows.session_id = excluded.session_id;
  return '{"ok":true}';
end $$;

-- Adds new books and updates changed ones, all or nothing. Books missing from the file stay.
create function public.import_books(p_token text, p_batch uuid, p_count integer, p_file text) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare
  s app.sessions := app.session_of(p_token);
  v_audit bigint;
  v_got integer;
  v_added integer;
  v_changed integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select sum(jsonb_array_length(rows)) into v_got from app.import_rows where batch = p_batch and session_id = s.id;
  if v_got is null or v_got is distinct from p_count then return '{"error":"incomplete"}'; end if;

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
    where i.batch = p_batch and i.session_id = s.id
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
  exception when integrity_constraint_violation or data_exception then
    delete from app.audit where id = v_audit;
    delete from app.import_rows where batch = p_batch;
    return jsonb_build_object('error', 'bad_rows', 'reason', sqlerrm);
  end;
  select count(*) filter (where old is null), count(*) filter (where old is not null)
    into v_added, v_changed from app.book_history where audit_id = v_audit;
  update app.audit set detail = jsonb_build_object('file', left(p_file, 100), 'added', v_added, 'changed', v_changed)
    where id = v_audit;
  delete from app.import_rows where batch = p_batch;
  return jsonb_build_object('added', v_added, 'changed', v_changed);
end $$;

-- As before, plus how many books the database holds.
create or replace function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'books', (select count(*) from public.books where deleted_at is null),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
      where p_before is null or a.id < p_before order by a.id desc limit 50) l));
end $$;

-- ------------------------------------------------------------------ undo, now for imports too

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); a app.audit;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select * into a from app.audit where id = p_id for update;
  if a.id is null or a.action not in ('save_shelves', 'import_books') then return '{"error":"not_found"}'; end if;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;

  if a.action = 'save_shelves' then
    if exists (select 1 from app.audit b where b.id > a.id and b.action = 'save_shelves' and b.undone_at is null
               and b.detail ->> 'column' = a.detail ->> 'column') then
      return '{"error":"newer_change"}';
    end if;
    -- Removes exactly the rows this save added, so the rows before them count again
    delete from public.shelf_submissions
    where id in (select (r ->> 'id')::uuid from jsonb_array_elements(a.detail -> 'rows') r);
    perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'column', a.detail ->> 'column'));
  else
    perform pg_advisory_xact_lock(7201);
    if exists (select 1 from app.book_history mine
               join app.book_history later on later.book_id = mine.book_id and later.audit_id > mine.audit_id
               join app.audit b on b.id = later.audit_id
               where mine.audit_id = a.id and b.undone_at is null and b.action <> 'undo') then
      return '{"error":"newer_change"}';
    end if;
    perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'file', a.detail ->> 'file'));
    update public.books set deleted_at = now()
    where id in (select book_id from app.book_history where audit_id = a.id and old is null);
    update public.books b set
      code = o.code, title = o.title, honorific = o.honorific, first_name = o.first_name, family = o.family,
      nickname = o.nickname, contributors = o.contributors, publisher = o.publisher, city = o.city, year = o.year,
      vols = o.vols, copies = o.copies, rare = o.rare, section = o.section, subsection = o.subsection,
      in_book = o.in_book, in_book_code = o.in_book_code, bet = o.bet, notes = o.notes, parent_id = o.parent_id,
      alias = o.alias, deleted_at = o.deleted_at
    from app.book_history h cross join lateral jsonb_populate_record(null::public.books, h.old) o
    where h.audit_id = a.id and h.old is not null and b.id = h.book_id;
  end if;
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'catalog(timestamptz)', 'librarian_books(text)', 'import_part(text,uuid,integer,jsonb)',
    'import_books(text,uuid,integer,text)'
  ] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
