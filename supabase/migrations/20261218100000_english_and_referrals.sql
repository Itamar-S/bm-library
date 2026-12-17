-- 1. Books in English stand at columns N1-N3, which are not mapped. Whoever sees that a book is in
--    English says so, and anyone can take it back.
-- 2. Entries such as "ירושלמי ראה תלמוד ירושלמי" are not books. They become referrals, which the search
--    follows by itself: it shows what was typed and what it refers to, never only one of them.

alter table public.books add column english boolean;

create or replace function public.catalog(p_since timestamptz default null) returns json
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
        'rare', case when b.rare then true end,
        'english', case when b.english then true end,
        'parent', b.parent_id::text,
        'alias', case when b.alias then true end)) order by b.id), '[]')
      from public.books b
      cross join lateral (select concat_ws(' ', b.honorific, b.first_name, b.family) as author) a
      where b.deleted_at is null and b.code is not null and (p_since is null or b.updated_at > p_since)));
$$;

-- A bound work stands where its volume does, so the volume is marked. The change is not tied to the
-- book's history: it must not stand in the way of undoing what the librarian did to the same book.
create function public.mark_english(p_token text, p_person integer, p_book integer, p_on boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); b public.books;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  if p_on is null then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7201);
  b := app.shelf_book(p_book);
  if b.id is null or b.code is null then return '{"error":"not_found"}'; end if;
  if coalesce(b.english, false) = p_on then return '{"ok":true,"unchanged":true}'; end if;
  update public.books set english = p_on where id = b.id;
  perform app.log(s, 'mark_english', jsonb_build_object('id', b.id, 'code', b.code, 'title', left(b.title, 200),
    'name', app.person_name(p_person), 'on', p_on));
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ referrals

create table app.referrals (
  id integer generated always as identity primary key,
  -- name: searching for all of `word` also searches for `target`, and `book` is also known by it.
  -- word: two ways to write the same thing, inside any search and in both directions.
  kind text not null check (kind in ('name', 'word')),
  word text not null check (word = trim(word) and length(word) between 1 and 100),
  target text check (target = trim(target) and length(target) between 1 and 100),
  book_id integer references public.books (id),
  -- The catalog entry it came from, with its title then: the next Excel file still has that row
  source_id integer unique references public.books (id),
  source_title text,
  updated_at timestamptz not null default clock_timestamp(),
  deleted_at timestamptz,
  check (target is not null or (kind = 'name' and book_id is not null))
);
alter table app.referrals enable row level security;
create index on app.referrals (book_id);

create function app.referrals_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(7206);
  new.updated_at := clock_timestamp();
  return new;
end $$;
create trigger stamp before insert or update on app.referrals for each row execute function app.referrals_stamp();

-- An entry that became a referral stays out of the catalog also when an import brings it again,
-- unless its title was changed.
create or replace function app.books_stamp() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  if new.deleted_at is null and exists (select 1 from app.referrals where source_id = new.id and source_title = new.title) then
    new.deleted_at := now();
  end if;
  return new;
end $$;

-- Null when p_known is still the newest.
create function public.referrals(p_known timestamptz default null) returns json
language sql stable security definer set search_path = '' as $$
  select case when p_known is null or max(r.updated_at) is distinct from p_known then json_build_object('stamp', max(r.updated_at),
    'rows', coalesce(json_agg(json_strip_nulls(json_build_object('id', r.id, 'kind', r.kind, 'word', r.word, 'target', r.target,
      'book', b.id::text, 'title', b.title)) order by r.word, r.id)
      filter (where r.deleted_at is null and (r.target is not null or b.id is not null)), '[]')) end
  from app.referrals r left join public.books b on b.id = r.book_id and b.deleted_at is null;
$$;

create function app.referral_detail(r app.referrals) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('id', r.id, 'word', r.word, 'to', coalesce(r.target, (select left(title, 200) from public.books where id = r.book_id)));
$$;

-- Adds one (p_id null) or changes one. The book it is linked to, if any, stays.
create function public.save_referral(p_token text, p_id integer, p_kind text, p_word text, p_target text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); o app.referrals; r app.referrals;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7206);
  if coalesce(trim(p_target), '') = '' then return '{"error":"bad_request"}'; end if;
  if p_id is null then
    insert into app.referrals (kind, word, target) values (p_kind, trim(p_word), trim(p_target)) returning * into r;
  else
    select * into o from app.referrals where id = p_id and deleted_at is null;
    if o.id is null then return '{"error":"not_found"}'; end if;
    update app.referrals set kind = p_kind, word = trim(p_word), target = trim(p_target),
      book_id = case when p_kind = 'name' then book_id end where id = p_id returning * into r;
  end if;
  perform app.log(s, 'save_referral', app.referral_detail(r) || jsonb_build_object('old', case when o.id is not null then to_jsonb(o) end));
  return jsonb_build_object('id', r.id);
exception when integrity_constraint_violation or data_exception then return '{"error":"bad_request"}';
end $$;

create function public.remove_referral(p_token text, p_id integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); r app.referrals;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7206);
  select * into r from app.referrals where id = p_id and deleted_at is null;
  if r.id is null then return '{"error":"not_found"}'; end if;
  update app.referrals set deleted_at = now() where id = p_id;
  perform app.log(s, 'remove_referral', app.referral_detail(r) || jsonb_build_object('old', to_jsonb(r)));
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ undo

create function app.undo_referral(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit; o app.referrals;
begin
  perform pg_advisory_xact_lock(7201);
  perform pg_advisory_xact_lock(7206);
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if a.action = 'make_referrals' then
    -- All the entries go back to the catalog, and what became of them goes away
    if exists (select 1 from app.audit b where b.id > a.id and b.undone_at is null and b.action in ('save_referral', 'remove_referral')
               and (b.detail ->> 'id')::integer in (select id from app.referrals where source_id is not null)) then
      return '{"error":"newer_change"}';
    end if;
    perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'count', a.detail -> 'count'));
    update app.referrals set deleted_at = coalesce(deleted_at, now()), source_id = null
    where source_id in (select book_id from app.book_history where audit_id = a.id);
    update public.books b set deleted_at = null from app.book_history h where h.audit_id = a.id and h.book_id = b.id;
  else
    if exists (select 1 from app.audit b where b.id > a.id and b.undone_at is null and b.action in ('save_referral', 'remove_referral')
               and b.detail ->> 'id' = a.detail ->> 'id') then
      return '{"error":"newer_change"}';
    end if;
    if a.detail -> 'old' is null or a.detail -> 'old' = 'null' then
      update app.referrals set deleted_at = now() where id = (a.detail ->> 'id')::integer;
    else
      o := jsonb_populate_record(null::app.referrals, a.detail -> 'old');
      update app.referrals set kind = o.kind, word = o.word, target = o.target, book_id = o.book_id, deleted_at = null where id = o.id;
    end if;
    perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || (a.detail - array['id', 'old']));
  end if;
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

create function app.undo_english(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  perform pg_advisory_xact_lock(7201);
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.action = 'mark_english' and b.undone_at is null
             and b.detail ->> 'id' = a.detail ->> 'id') then
    return '{"error":"newer_change"}';
  end if;
  update public.books set english = not (a.detail ->> 'on')::boolean where id = (a.detail ->> 'id')::integer;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || (a.detail - 'id'));
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action = 'mark_english' then return app.undo_english(s, p_id); end if;
  if v_action in ('make_referrals', 'save_referral', 'remove_referral') then return app.undo_referral(s, p_id); end if;
  if v_action in ('send_message', 'remove_message') then return app.undo_message(s, p_id); end if;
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
  foreach f in array array['mark_english(text,integer,integer,boolean)', 'referrals(timestamptz)',
    'save_referral(text,integer,text,text,text)', 'remove_referral(text,integer)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
