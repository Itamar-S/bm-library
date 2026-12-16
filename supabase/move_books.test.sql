-- Checks for moving books to other numbers. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/move_books.test.sql
begin;
delete from app.book_history; delete from public.books; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into public.books (id, code, title, vols, parent_id) values
  (1, '100.01', 'א', 1, null), (2, '100.03', 'ב', 1, null), (3, '100.03', 'כרוך בב', 0, 2), (4, '100.05', 'ג', 1, null), (5, null, 'בלי מספר', 1, null);
delete from app.book_history;
create function pg_temp.codes(p_token text) returns text language sql as $$
  select string_agg(coalesce(r ->> 'code', '-') || coalesce('/' || (r ->> 'subsection'), ''), ',' order by (r ->> 'id')::int) from json_array_elements(public.librarian_books(p_token) -> 'rows') r $$;
create function pg_temp.st(p_token text) returns timestamptz language sql as $$ select (public.librarian_books(p_token) ->> 'stamp')::timestamptz $$;
create function pg_temp.newest(p_token text) returns jsonb language sql as $$ select public.librarian_overview(p_token) #> '{log,0}' $$;
do $$
declare lib text; boss text; t timestamptz; first bigint; bad text;
  ab jsonb := '[{"id":1,"code":"200.01"},{"id":2,"code":"200.03"}]';
  note jsonb := '{"from":"100.01","to":"100.03","target":"200.01"}';
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  t := pg_temp.st(boss);
  assert public.move_books(lib, t, ab, note) ->> 'error' = 'unauthorized' and public.move_books(null, t, ab, note) ->> 'error' = 'unauthorized', 'who';
  foreach bad in array array['null', '{}', '[]', '[{"id":1}]', '[{"id":1,"code":"12"}]', '[{"id":1,"code":"200.01"},{"id":1,"code":"200.02"}]', '[{"id":"x","code":"200.01"}]'] loop
    assert public.move_books(boss, t, bad::jsonb, note) ->> 'error' = 'bad_request', 'accepted ' || bad;
  end loop;
  assert public.move_books(boss, t, '[{"id":3,"code":"200.01"}]', note) ->> 'error' = 'stale_books', 'a bound work does not move alone';
  assert public.move_books(boss, t, '[{"id":99,"code":"200.01"}]', note) ->> 'error' = 'stale_books' and public.move_books(boss, null, ab, note) ->> 'error' = 'stale_books'
    and public.move_books(boss, t - interval '1 hour', ab, note) ->> 'error' = 'stale_books', 'stale';
  assert jsonb_array_length(public.librarian_overview(boss) -> 'log') = 0, 'no trace';
  -- moving, with the bound work
  assert public.move_books(boss, t, ab, note) = '{"moved":2}', 'moved';
  assert pg_temp.codes(boss) = '200.01/0,200.03/0,200.03/0,100.05,-', 'codes ' || pg_temp.codes(boss);
  first := (pg_temp.newest(boss) ->> 'id')::bigint;
  assert pg_temp.newest(boss) #>> '{detail,count}' = '2' and pg_temp.newest(boss) #>> '{detail,target}' = '200.01', 'log';
  -- onto a taken number: asks first. A number that another mover leaves is not taken
  t := pg_temp.st(boss);
  assert public.move_books(boss, t, '[{"id":4,"code":"200.01"}]', note) = '{"taken":1}', 'taken';
  assert public.move_books(boss, t, '[{"id":1,"code":"200.03"},{"id":2,"code":"200.04"}]', note) = '{"moved":2}', 'making room';
  assert pg_temp.codes(boss) = '200.03/0,200.04/0,200.04/0,100.05,-', 'shifted by one';
  t := pg_temp.st(boss);
  assert public.move_books(boss, t, '[{"id":4,"code":"200.03"}]', note, true) = '{"moved":1}', 'allowed';
  -- undo, in order
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'order';
  for i in 1..3 loop
    assert (select public.undo_action(boss, (l ->> 'id')::bigint) ->> 'ok' from jsonb_array_elements(public.librarian_overview(boss) -> 'log') l
      where l ->> 'action' = 'move_books' and l ->> 'undone_at' is null order by (l ->> 'id')::bigint desc limit 1) = 'true', 'undo ' || i;
  end loop;
  assert pg_temp.codes(boss) = '100.01,100.03,100.03,100.05,-', 'as it was ' || pg_temp.codes(boss);
  assert (public.catalog() ->> 'total')::int = 4, 'catalog';
  raise notice 'ALL PASSED';
end $$;
rollback;
