-- Stage 3: the librarian adds, edits and removes single books. Each is one action in the log, undoable.

-- With p_since: only what changed after that stamp, and in `gone` the books that were removed.
drop function public.librarian_books(text);
create function public.librarian_books(p_token text, p_since timestamptz default null) returns json
language plpgsql security definer set search_path = '' set statement_timeout = '30s' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object(
      'stamp', max(updated_at),
      'gone', coalesce(json_agg(id) filter (where deleted_at is not null and updated_at > p_since), '[]'),
      'rows', coalesce(json_agg(json_build_object(
        'id', id, 'code', code, 'title', title, 'honorific', honorific, 'first_name', first_name, 'family', family,
        'nickname', nickname, 'contributors', contributors, 'publisher', publisher, 'city', city, 'year', year,
        'vols', vols, 'copies', copies, 'rare', rare, 'section', section, 'subsection', subsection,
        'in_book', in_book, 'in_book_code', in_book_code, 'bet', bet, 'notes', notes,
        'parent_id', parent_id, 'alias', alias) order by id)
        filter (where deleted_at is null and (p_since is null or updated_at > p_since)), '[]'))
    from public.books);
end $$;

-- Adds a book (p_id null) or changes one. p_book holds only the fields that were sent; the rest stay.
--   p_stamp      what the librarian was looking at: a newer change is not overwritten
--   p_taken_ok   the librarian saw that another book has this number
-- A bound work takes its number from its volume, and a volume takes its bound works along.
create function public.save_book(p_token text, p_id integer, p_stamp timestamptz, p_book jsonb, p_taken_ok boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '20s' as $$
declare
  s app.sessions := app.session_of(p_token);
  o public.books;
  b public.books;
  host public.books;
  v_fields jsonb;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_book) is distinct from 'object' then return '{"error":"bad_request"}'; end if;
  perform pg_advisory_xact_lock(7201);
  if p_id is not null then
    select * into o from public.books where id = p_id and deleted_at is null;
    if o.id is null then return '{"error":"not_found"}'; end if;
    if p_stamp is null or o.updated_at > p_stamp then return '{"error":"stale_book"}'; end if;
  end if;
  b := jsonb_populate_record(o, p_book - array['id', 'created_at', 'updated_at', 'deleted_at']);
  b.alias := coalesce(b.alias, false);
  if coalesce(trim(b.title), '') = '' then return '{"error":"bad_request"}'; end if;

  if b.parent_id is not null then
    select * into host from public.books where id = b.parent_id and deleted_at is null and parent_id is null;
    if host.id is null or host.id = p_id then return '{"error":"bad_host"}'; end if;
    b.code := host.code;
    b.vols := 0;
    if b.parent_id is distinct from o.parent_id then
      b.in_book := host.title;
      b.in_book_code := host.in_book_code;
    end if;
  else
    b.alias := false;
    if b.code is not null and not coalesce(p_taken_ok, false)
       and (b.code is distinct from o.code or o.parent_id is not null)
       and exists (select 1 from public.books x where x.code = b.code and x.parent_id is null
                   and x.deleted_at is null and x.id is distinct from p_id) then
      return '{"taken":true}';
    end if;
  end if;
  if b.code is not null then
    b.section := left(b.code, 1);
    b.subsection := substr(b.code, 2, 2);
  end if;

  select coalesce(jsonb_agg(n.key), '[]') into v_fields
  from jsonb_each(to_jsonb(b)) n where n.value is distinct from to_jsonb(o) -> n.key;
  if p_id is not null and v_fields = '[]' then return jsonb_build_object('id', p_id, 'unchanged', true); end if;

  if p_id is null then
    -- Far above the Excel file's numbers, so a book that a later file adds is never mistaken for this one
    select greatest(1000000, max(id)) + 1 into b.id from public.books;
  end if;
  perform app.begin_action(s, case when p_id is null then 'add_book' else 'edit_book' end,
    jsonb_build_object('id', b.id, 'code', b.code, 'title', left(b.title, 200))
      || case when p_id is null then '{}' else jsonb_build_object('fields', v_fields) end);
  if p_id is null then
    insert into public.books (id, code, title, honorific, first_name, family, nickname, contributors, publisher, city,
      year, vols, copies, rare, section, subsection, in_book, in_book_code, bet, notes, parent_id, alias)
    values (b.id, b.code, b.title, b.honorific, b.first_name, b.family, b.nickname, b.contributors, b.publisher, b.city,
      b.year, b.vols, b.copies, b.rare, b.section, b.subsection, b.in_book, b.in_book_code, b.bet, b.notes,
      b.parent_id, b.alias);
  else
    update public.books set code = b.code, title = b.title, honorific = b.honorific, first_name = b.first_name,
      family = b.family, nickname = b.nickname, contributors = b.contributors, publisher = b.publisher, city = b.city,
      year = b.year, vols = b.vols, copies = b.copies, rare = b.rare, section = b.section, subsection = b.subsection,
      in_book = b.in_book, in_book_code = b.in_book_code, bet = b.bet, notes = b.notes, parent_id = b.parent_id,
      alias = b.alias
    where id = p_id;
    if b.code is distinct from o.code or b.title is distinct from o.title or b.parent_id is not null then
      update public.books c set code = b.code,
        section = case when b.code is null then c.section else b.section end,
        subsection = case when b.code is null then c.subsection else b.subsection end,
        in_book = case when b.parent_id is not null then host.title when c.in_book = o.title then b.title else c.in_book end,
        in_book_code = case when b.parent_id is not null then host.in_book_code else c.in_book_code end,
        parent_id = coalesce(b.parent_id, p_id)
      where c.parent_id = p_id and c.deleted_at is null
        and (b.code is distinct from o.code or c.in_book = o.title or b.parent_id is not null);
    end if;
  end if;
  return jsonb_build_object('id', b.id);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

-- Removes a book with the works bound in it.
create function public.remove_book(p_token text, p_id integer, p_stamp timestamptz) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '20s' as $$
declare s app.sessions := app.session_of(p_token); o public.books; v_bound integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7201);
  select * into o from public.books where id = p_id and deleted_at is null;
  if o.id is null then return '{"error":"not_found"}'; end if;
  if p_stamp is null or exists (select 1 from public.books where (id = p_id or parent_id = p_id) and deleted_at is null
                                and updated_at > p_stamp) then
    return '{"error":"stale_book"}';
  end if;
  select count(*) into v_bound from public.books where parent_id = p_id and deleted_at is null;
  perform app.begin_action(s, 'remove_book',
    jsonb_build_object('id', o.id, 'code', o.code, 'title', left(o.title, 200), 'bound', v_bound));
  update public.books set deleted_at = now() where (id = p_id or parent_id = p_id) and deleted_at is null;
  return jsonb_build_object('id', p_id, 'bound', v_bound);
end $$;

-- ------------------------------------------------------------------ undo, now for single books too

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); a app.audit;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select * into a from app.audit where id = p_id for update;
  if a.id is null or a.action not in ('save_shelves', 'import_books', 'save_sections', 'add_book', 'edit_book', 'remove_book') then
    return '{"error":"not_found"}';
  end if;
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
  elsif a.action = 'save_sections' then
    perform pg_advisory_xact_lock(7202);
    if exists (select 1 from app.audit b where b.id > a.id and b.action = 'save_sections' and b.undone_at is null) then
      return '{"error":"newer_change"}';
    end if;
    -- The version from just before this change becomes the newest one
    insert into app.section_trees (audit_id, tree)
    select app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action, 'note', a.detail ->> 'note')), t.tree
    from app.section_trees t
    where t.id < (select id from app.section_trees where audit_id = a.id)
    order by t.id desc limit 1;
  else
    perform pg_advisory_xact_lock(7201);
    if exists (select 1 from app.book_history mine
               join app.book_history later on later.book_id = mine.book_id and later.audit_id > mine.audit_id
               join app.audit b on b.id = later.audit_id
               where mine.audit_id = a.id and b.undone_at is null and b.action <> 'undo') then
      return '{"error":"newer_change"}';
    end if;
    begin
      perform app.begin_action(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action)
        || (a.detail - array['added', 'changed', 'fields', 'bound']));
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
      -- A later action may have bound a work into one of these books, or removed the volume it was in
      if exists (select 1 from public.books c join public.books host on host.id = c.parent_id
                 where c.deleted_at is null
                   and (host.deleted_at is not null or host.parent_id is not null or host.code is distinct from c.code)
                   and exists (select 1 from app.book_history h where h.audit_id = a.id and h.book_id in (c.id, host.id))) then
        raise exception using errcode = 'P0001', message = 'newer_change';
      end if;
    exception when raise_exception then return '{"error":"newer_change"}';
    end;
  end if;
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

do $$
declare f text;
begin
  foreach f in array array['librarian_books(text,timestamptz)', 'save_book(text,integer,timestamptz,jsonb,boolean)',
                           'remove_book(text,integer,timestamptz)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
