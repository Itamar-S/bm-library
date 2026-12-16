-- Checks for adding, editing and removing books. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/edit_books.test.sql
begin;
delete from app.book_history; delete from public.books; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
create function pg_temp.one(p_token text, p_id int) returns json language sql as
  $$ select r from json_array_elements(public.librarian_books(p_token) -> 'rows') r where (r ->> 'id')::int = p_id $$;
create function pg_temp.newest(p_token text) returns jsonb language sql as
  $$ select public.librarian_overview(p_token) #> '{log,0}' $$;
do $$
declare
  lib text; boss text; r jsonb; c json; st timestamptz; st2 timestamptz; a int; b int; k int; add_a bigint; u uuid := gen_random_uuid(); bad text;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token';
  boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  assert public.save_book(lib, null, null, '{"title":"א"}') ->> 'error' = 'unauthorized'
    and public.save_book(null, null, null, '{"title":"א"}') ->> 'error' = 'unauthorized'
    and public.remove_book(lib, 1, now()) ->> 'error' = 'unauthorized'
    and public.librarian_books(lib) ->> 'error' = 'unauthorized', 'who';
  foreach bad in array array['null', '[]', '{}', '{"title":" "}', '{"title":"א","code":"12"}', '{"title":"א","vols":-1}',
    '{"title":"א","vols":"x"}', '{"title":"א","copies":99999999}'] loop
    assert public.save_book(boss, null, null, bad::jsonb) ->> 'error' = 'bad_request', 'accepted ' || bad;
  end loop;
  assert jsonb_array_length(public.librarian_overview(boss) -> 'log') = 0, 'no trace';
  -- adding
  a := (public.save_book(boss, null, null, '{"id":5,"title":"א","code":"120.01","vols":2,"rare":true,"deleted_at":"2020-01-01"}') ->> 'id')::int;
  assert a = 1000001, 'id above the file';
  assert pg_temp.one(boss, a) ->> 'section' = '1' and pg_temp.one(boss, a) ->> 'subsection' = '20', 'section from the number';
  add_a := (pg_temp.newest(boss) ->> 'id')::bigint;
  assert public.save_book(boss, null, null, '{"title":"ב","code":"120.01","vols":1}') = '{"taken":true}', 'taken';
  b := (public.save_book(boss, null, null, '{"title":"ב","code":"120.01","vols":1}', true) ->> 'id')::int; assert b = a + 1, 'allowed';
  -- a bound work takes the number and the title of its volume
  k := (public.save_book(boss, null, null, jsonb_build_object('title', 'כרוך', 'code', '300.01', 'vols', 4, 'parent_id', a)) ->> 'id')::int;
  c := pg_temp.one(boss, k); assert c ->> 'code' = '120.01' and c ->> 'vols' = '0' and c ->> 'in_book' = 'א', 'bound';
  assert public.save_book(boss, null, null, jsonb_build_object('title', 'ד', 'parent_id', k)) ->> 'error' = 'bad_host', 'not inside a bound work';
  assert public.save_book(boss, null, null, '{"title":"ד","parent_id":77}') ->> 'error' = 'bad_host', 'no such volume';
  -- what changed since
  st := (public.librarian_books(boss) ->> 'stamp')::timestamptz;
  assert json_array_length(public.librarian_books(boss, st) -> 'rows') = 0, 'nothing new';
  assert public.save_book(boss, a, st, '{"title":"א"}') ->> 'unchanged' = 'true', 'same';
  assert public.save_book(boss, a, st, jsonb_build_object('parent_id', a)) ->> 'error' = 'bad_host', 'not inside itself';
  assert public.save_book(boss, a, st, '{"code":"120.05"}') ->> 'id' = a::text, 'edit';
  c := public.librarian_books(boss, st); assert json_array_length(c -> 'rows') = 2, 'the bound work moved too';
  assert pg_temp.one(boss, k) ->> 'code' = '120.05' and pg_temp.one(boss, a) ->> 'vols' = '2' and pg_temp.one(boss, a) ->> 'rare' = 'true', 'rest stays';
  assert pg_temp.newest(boss) -> 'detail' -> 'fields' = '["code"]', 'what changed ' || (pg_temp.newest(boss))::text;
  assert public.save_book(boss, a, st, '{"title":"x"}') ->> 'error' = 'stale_book' and public.remove_book(boss, a, st) ->> 'error' = 'stale_book'
    and public.save_book(boss, a, null, '{"title":"x"}') ->> 'error' = 'stale_book', 'stale';
  st := (c ->> 'stamp')::timestamptz;
  perform public.save_book(boss, a, st, '{"title":"א חדש"}'); assert pg_temp.one(boss, k) ->> 'in_book' = 'א חדש', 'name follows';
  assert (public.undo_action(boss, (pg_temp.newest(boss) ->> 'id')::bigint) ->> 'ok')::boolean
    and pg_temp.one(boss, k) ->> 'in_book' = 'א' and pg_temp.one(boss, a) ->> 'title' = 'א', 'undo of an edit';
  -- a volume that becomes a bound work hands its works over
  st := (public.librarian_books(boss) ->> 'stamp')::timestamptz;
  perform public.save_book(boss, a, st, jsonb_build_object('parent_id', b));
  assert pg_temp.one(boss, k) ->> 'parent_id' = b::text and pg_temp.one(boss, k) ->> 'code' = '120.01' and pg_temp.one(boss, a) ->> 'code' = '120.01', 'handed over';
  assert (public.undo_action(boss, (pg_temp.newest(boss) ->> 'id')::bigint) ->> 'ok')::boolean and pg_temp.one(boss, k) ->> 'parent_id' = a::text, 'and back';
  -- losing the number
  st := (public.librarian_books(boss) ->> 'stamp')::timestamptz;
  perform public.save_book(boss, a, st, '{"code":null}'); assert pg_temp.one(boss, k) ->> 'code' is null and (public.catalog() ->> 'total')::int = 1, 'no number';
  perform public.undo_action(boss, (pg_temp.newest(boss) ->> 'id')::bigint);
  -- removing, with what is bound in it
  c := public.librarian_books(boss); st := (c ->> 'stamp')::timestamptz;
  assert public.remove_book(boss, a, st) ->> 'bound' = '1', 'removed';
  c := public.librarian_books(boss, st); assert json_array_length(c -> 'gone') = 2 and json_array_length(c -> 'rows') = 0, 'gone';
  assert public.save_book(boss, a, now(), '{"title":"x"}') ->> 'error' = 'not_found' and public.remove_book(boss, a, now()) ->> 'error' = 'not_found', 'gone for good';
  assert json_array_length(public.catalog(st) -> 'gone') = 2, 'visitors too';
  assert (public.undo_action(boss, (pg_temp.newest(boss) ->> 'id')::bigint) ->> 'ok')::boolean, 'undo of a removal';
  assert (public.catalog() ->> 'total')::int = 3, 'brought back';
  -- an undo that would leave a bound work without its volume is refused
  st := (public.librarian_books(boss) ->> 'stamp')::timestamptz;
  perform public.save_book(boss, k, st, jsonb_build_object('parent_id', b)); r := pg_temp.newest(boss);
  st := (public.librarian_books(boss) ->> 'stamp')::timestamptz;
  perform public.remove_book(boss, a, st);
  assert public.undo_action(boss, (r ->> 'id')::bigint) ->> 'error' = 'newer_change', 'its old volume is gone';
  assert pg_temp.one(boss, k) ->> 'parent_id' = b::text and pg_temp.newest(boss) ->> 'action' = 'remove_book', 'and nothing changed';
  -- an import never lands on a book added here
  perform public.import_part(boss, u, 0, '[{"id":3,"title":"מהקובץ","vols":1}]'); perform public.import_books(boss, u, 1, 'f');
  assert public.save_book(boss, null, null, '{"title":"ה"}') ->> 'id' = (k + 1)::text, 'next id';
  raise notice 'ALL PASSED';
end $$;
rollback;
