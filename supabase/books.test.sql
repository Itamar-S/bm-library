-- Checks for the catalog functions. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/books.test.sql
begin;
delete from app.book_history; delete from public.books; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
do $$
declare
  lib text; boss text; r jsonb; c json; stamp timestamptz; first bigint; second bigint;
  u uuid := gen_random_uuid();
  a jsonb := '{"id":1,"code":"100.01","title":"א","honorific":"ר''","first_name":"משה","family":"כהן","nickname":"כהן","vols":2,"copies":1,"rare":true}';
  b jsonb := '{"id":2,"code":"100.01","title":"ב","vols":0,"parent_id":1,"nickname":"רמב\"ם"}';
  n jsonb := '{"id":3,"title":"בלי מספר","vols":1}';
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token';
  boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  -- closed to everyone else
  begin perform 1 from public.books; raise exception 'FAIL: books readable';
    exception when insufficient_privilege then null; end;
  begin insert into public.books (id) values (9); raise exception 'FAIL: books writable';
    exception when insufficient_privilege then null; end;
  assert public.librarian_books(lib) ->> 'error' = 'unauthorized' and public.librarian_books(null) ->> 'error' = 'unauthorized', 'list';
  assert public.import_part(lib, u, 0, '[{"id":1}]') ->> 'error' = 'unauthorized', 'part';
  assert public.import_books(lib, u, 1, 'f') ->> 'error' = 'unauthorized', 'import';
  -- empty catalog
  c := public.catalog(); assert (c ->> 'total')::int = 0 and c ->> 'stamp' is null and json_array_length(c -> 'rows') = 0, 'empty';
  -- an incomplete or bad upload changes nothing
  assert public.import_part(boss, u, 0, '{}') ->> 'error' = 'bad_request' and public.import_part(boss, u, 0, null) ->> 'error' = 'bad_request', 'bad part';
  assert public.import_books(boss, u, 3, 'f') ->> 'error' = 'incomplete', 'nothing sent';
  perform public.import_part(boss, u, 0, jsonb_build_array(a, b));
  assert public.import_books(boss, u, 3, 'f') ->> 'error' = 'incomplete', 'one missing';
  perform public.import_part(boss, u, 1, '[{"id":3,"code":"12","vols":1}]');
  assert public.import_books(boss, u, 3, 'f') ->> 'error' = 'bad_rows', 'bad number';
  assert (public.catalog() ->> 'total')::int = 0 and jsonb_array_length(public.librarian_overview(boss) -> 'log') = 0, 'no trace';
  -- the real thing
  perform public.import_part(boss, u, 0, jsonb_build_array(b, a)); perform public.import_part(boss, u, 1, jsonb_build_array(n));
  r := public.import_books(boss, u, 3, 'f.xlsx'); assert r ->> 'added' = '3' and r ->> 'changed' = '0', 'added ' || r::text;
  c := public.catalog(); stamp := (c ->> 'stamp')::timestamptz;
  assert (c ->> 'total')::int = 2 and c #>> '{rows,0,author}' = 'ר'' משה כהן' and c #>> '{rows,0,nickname}' is null
    and c #>> '{rows,1,parent}' = '1' and c #>> '{rows,1,nickname}' = 'רמב"ם' and c #>> '{rows,1,author}' is null
    and c #>> '{rows,0,rare}' = 'true' and c #>> '{rows,1,rare}' is null, 'shape';
  assert json_array_length(public.librarian_books(boss) -> 'rows') = 3, 'librarian sees all';
  assert json_array_length(public.catalog(stamp) -> 'rows') = 0, 'nothing new';
  -- a second import: one changed, one losing its number, one the same
  perform public.import_part(boss, u, 0, jsonb_build_array(a || '{"title":"א חדש"}', b || '{"code":null,"parent_id":null}', n));
  assert public.import_books(boss, u, 3, 'g.xlsx') @> '{"added":0,"changed":2}', 'changed';
  c := public.catalog(stamp);
  assert json_array_length(c -> 'rows') = 1 and c #>> '{rows,0,title}' = 'א חדש' and c ->> 'gone' = '["2"]', 'delta ' || c::text;
  -- undo, newest first
  r := public.librarian_overview(boss) -> 'log';
  second := (r #>> '{0,id}')::bigint; first := (r #>> '{1,id}')::bigint;
  assert r #>> '{0,detail,changed}' = '2' and r #>> '{1,detail,file}' = 'f.xlsx', 'log';
  assert public.undo_action(lib, second) ->> 'error' = 'unauthorized', 'undo needs the librarian';
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'order';
  assert (public.undo_action(boss, second) ->> 'ok')::boolean, 'undo second';
  c := public.catalog(); assert (c ->> 'total')::int = 2 and c #>> '{rows,0,title}' = 'א' and c #>> '{rows,1,parent}' = '1', 'restored';
  stamp := (c ->> 'stamp')::timestamptz;
  assert (public.undo_action(boss, first) ->> 'ok')::boolean, 'undo first';
  c := public.catalog(stamp); assert (c ->> 'total')::int = 0 and json_array_length(c -> 'gone') = 3, 'all gone';
  assert public.undo_action(boss, first) ->> 'error' = 'already_undone', 'twice';
  -- and importing once more brings them back
  perform public.import_part(boss, u, 0, jsonb_build_array(a, b, n));
  assert public.import_books(boss, u, 3, 'f.xlsx') @> '{"added":0,"changed":3}', 'back';
  assert (public.catalog() ->> 'total')::int = 2, 'shown again';
  raise notice 'ALL PASSED';
end $$;
rollback;
