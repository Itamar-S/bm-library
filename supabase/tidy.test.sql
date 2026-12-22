-- Checks for hiding one's own lists, returning everything, history, shelves per column and imports
-- that remove books. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/tidy.test.sql
begin;
delete from app.hidden; delete from app.message_people; delete from app.messages; delete from app.loans; delete from app.referrals;
delete from app.book_history; delete from public.books; delete from app.people_history; delete from app.people; delete from app.groups; delete from app.audit;
update app.settings set shelves = null;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into public.books (id, code, title, vols, copies, parent_id) values
  (1, '100.01', 'א', 1, 1, null), (2, '100.02', 'ב', 1, 1, null), (3, '100.03', 'ג', 1, 1, null), (4, '100.01', 'כרוך', 0, 1, 1), (5, '100.05', 'ה', 1, 1, null);
insert into app.people (family, first_name, phone) values ('לוי', 'דן', '050'), ('כהן', 'טל', '051');
create function pg_temp.who(p_n text) returns int language sql security definer as $$ select id from app.people where first_name = p_n $$;
create function pg_temp.loan(p_person int, p_book int) returns int language sql security definer as $$
  select id from app.loans where person_id = p_person and book_id = p_book order by id desc limit 1 $$;
create function pg_temp.out() returns bigint language sql security definer as $$ select count(*) from app.loans where returned_at is null and deleted_at is null $$;
create function pg_temp.alive() returns text language sql security definer as $$ select string_agg(id::text, ',' order by id) from public.books where deleted_at is null $$;
create function pg_temp.newest(t text) returns bigint language sql security definer as $$ select max(id) from app.audit where action <> 'undo' $$;
do $$
declare lib text; boss text; dan int; tal int; r jsonb; j json; m int; bad text; imp bigint;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  dan := pg_temp.who('דן'); tal := pg_temp.who('טל');
  perform public.set_open(boss, true);
  foreach bad in array array[null, 'x'] loop
    assert public.hide_mine(bad, dan, 'loan', null, true) ->> 'error' = 'unauthorized', 'hiding needs a code';
  end loop;
  foreach bad in array array[null, lib] loop
    assert public.return_all(bad, null, 1) ->> 'error' = 'unauthorized' and public.book_history(bad, 1) ->> 'error' = 'unauthorized'
      and public.person_history(bad, dan) ->> 'error' = 'unauthorized' and public.set_shelf_config(bad, '{"default":5}') ->> 'error' = 'unauthorized', 'librarian only';
  end loop;
  begin perform 1 from app.hidden; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;

  -- books: one out, two back; only those back can be hidden, and shown again
  perform public.borrow(lib, dan, 1); perform public.borrow(lib, dan, 2); perform public.borrow(lib, dan, 3);
  perform public.return_loans(lib, array[pg_temp.loan(dan, 2), pg_temp.loan(dan, 3)]);
  assert public.hide_mine(lib, dan, 'loan', array[pg_temp.loan(dan, 1)], true) ->> 'count' = '0', 'still out';
  assert public.hide_mine(lib, dan, 'loan', array[pg_temp.loan(dan, 2)], true) ->> 'count' = '1', 'hide one';
  j := public.my_loans(lib, dan); assert json_array_length(j -> 'open') = 1 and json_array_length(j -> 'returned') = 1 and j ->> 'hidden' = '1', 'one hidden ' || j::text;
  assert public.hide_mine(lib, dan, 'loan', null, true) ->> 'count' = '1' and public.my_loans(lib, dan) ->> 'hidden' = '2', 'hide all';
  assert public.hide_mine(lib, tal, 'loan', null, true) ->> 'count' = '0', 'not someone else''s';
  assert public.hide_mine(lib, dan, 'loan', null, false) ->> 'count' = '2' and json_array_length(public.my_loans(lib, dan) -> 'returned') = 2, 'shown again';
  perform public.hide_mine(lib, dan, 'loan', null, true);
  assert json_array_length(public.person_history(boss, dan) -> 'loans') = 3, 'the librarian sees all';
  j := public.my_loan_history(lib, dan);
  assert json_array_length(j -> 'rows') = 3 and (select count(*) from json_array_elements(j -> 'rows') x where (x ->> 'hidden')::boolean) = 2, 'history ' || j::text;
  assert public.my_loan_history(null, dan) ->> 'error' = 'unauthorized' and public.my_loan_history(lib, 999) ->> 'error' = 'no_person', 'refused history';
  assert public.hide_mine(lib, dan, 'x', null, true) ->> 'error' = 'bad_request' and public.hide_mine(lib, 999, 'loan', null, true) ->> 'error' = 'no_person', 'refused';
  -- a hidden loan does not stand in the way of undoing its return
  perform public.borrow(lib, tal, 5); perform public.return_loans(lib, array[pg_temp.loan(tal, 5)]);
  perform public.hide_mine(lib, tal, 'loan', null, true);
  assert public.undo_action(boss, pg_temp.newest(boss)) ->> 'ok' = 'true' and public.my_loans(lib, tal) ->> 'hidden' = '0', 'undo return';

  -- messages
  m := (public.send_message(boss, 'לדן', array[dan], 'דן') ->> 'id')::int;
  perform public.send_message(boss, 'לכולם', null, 'כולם');
  assert public.my_status(lib, dan) ->> 'unread' = '2', 'two new';
  assert public.hide_mine(lib, dan, 'message', array[m], true) ->> 'count' = '1', 'hide';
  j := public.my_messages(lib, dan); assert json_array_length(j -> 'rows') = 1 and j ->> 'hidden' = '1' and public.my_status(lib, dan) ->> 'unread' = '1', 'hidden ' || j::text;
  assert (select (x ->> 'read')::int from json_array_elements(public.librarian_messages(boss) -> 'rows') x where (x ->> 'id')::int = m) = 0, 'not read for the librarian';
  assert public.hide_mine(lib, dan, 'message', null, true) ->> 'count' = '1' and json_array_length(public.my_messages(lib, dan) -> 'rows') = 0, 'all';
  assert json_array_length(public.my_messages(lib, tal) -> 'rows') = 1, 'others still see theirs';
  assert public.hide_mine(lib, dan, 'message', array[m], false) ->> 'count' = '1' and json_array_length(public.my_messages(lib, dan) -> 'rows') = 1, 'one back';

  -- returning everything
  perform public.borrow(lib, tal, 2);
  assert pg_temp.out() = 3, 'out ' || pg_temp.out();
  r := public.return_all(boss, dan, 9); assert r ->> 'error' = 'stale_loans' and r ->> 'count' = '1', 'counted again';
  assert public.return_all(boss, dan, 1) ->> 'done' = '1' and pg_temp.out() = 2, 'one person';
  assert public.librarian_overview(boss) #>> '{log,0,detail,name}' = 'דן לוי', 'logged';
  assert public.return_all(boss, null, 2) ->> 'done' = '2' and pg_temp.out() = 0, 'everyone';
  assert public.return_all(boss, null, 0) ->> 'done' = '0', 'nothing out';
  assert public.undo_action(boss, pg_temp.newest(boss)) ->> 'ok' = 'true' and pg_temp.out() = 2, 'undo everyone';

  -- history
  j := public.book_history(boss, 2); assert json_array_length(j -> 'loans') = 2 and j #>> '{loans,0,name}' = 'טל כהן', 'book loans ' || j::text;
  perform public.save_book(boss, 2, now() + interval '1 hour', '{"title":"בב"}');
  assert public.book_history(boss, 2) #>> '{changes,0,action}' = 'edit_book', 'book changes';
  assert json_array_length(public.person_history(boss, dan) -> 'messages') = 2, 'person messages';

  -- shelves
  assert public.shelf_config() is null, 'none yet';
  foreach r in array array['{}', '{"default":0}', '{"default":5,"letters":{"dd":3}}', '{"default":5,"columns":{"f10":30}}', '{"default":5,"x":1}', '{"default":4.5}', '{"default":5,"letters":{"d":"3"}}', '[]']::jsonb[] loop
    assert public.set_shelf_config(boss, r) ->> 'error' = 'bad_request', 'bad ' || r::text;
  end loop;
  assert public.set_shelf_config(boss, '{"default":5,"letters":{"d":3},"columns":{"f10":4,"a1_2":6}}'::jsonb) ->> 'ok' = 'true', 'saved';
  assert public.shelf_config() #>> '{columns,a1_2}' = '6', 'kept';
  perform public.set_shelf_config(boss, '{"default":6}'::jsonb);
  assert public.undo_action(boss, pg_temp.newest(boss)) ->> 'ok' = 'true', 'undo';
  assert public.shelf_config() ->> 'default' = '5', 'undone';
  assert public.undo_action(boss, pg_temp.newest(boss) - 1) ->> 'ok' = 'true', 'undo the first';
  assert public.shelf_config() is null, 'none again';

  -- import that removes what is not in the file: 1 is out (borrowed through 4, which is bound into it) and so is 5;
  -- 3 is in the file unchanged, so it only comes as an id to keep
  perform public.borrow(lib, tal, 4);
  r := public.import_part(boss, '00000000-0000-0000-0000-000000000001', 0, '[{"id":2,"code":"100.02","title":"בב"},{"id":6,"code":"100.06","title":"חדש"}]');
  r := public.import_books(boss, '00000000-0000-0000-0000-000000000001', 2, 'f', true, array[3]);
  assert r ->> 'added' = '1' and r ->> 'changed' = '1' and r ->> 'removed' = '1' and r ->> 'kept' = '2', 'removed ' || r::text;
  assert pg_temp.alive() = '1,2,3,5,6' and public.book_history(boss, 3) -> 'changes' -> 0 ->> 'action' is distinct from 'import_books', 'left ' || pg_temp.alive();
  assert public.undo_action(boss, pg_temp.newest(boss)) ->> 'ok' = 'true', 'undo import';
  assert pg_temp.alive() = '1,2,3,4,5', 'back ' || pg_temp.alive();
  -- a file with nothing new can still remove
  r := public.import_books(boss, '00000000-0000-0000-0000-000000000003', 0, 'f', true, array[1, 2, 3, 4]);
  assert r ->> 'removed' = '0' and r ->> 'kept' = '1', 'only removing ' || r::text;
  assert public.import_books(boss, '00000000-0000-0000-0000-000000000004', 0, 'f') ->> 'error' = 'incomplete', 'nothing at all';
  perform public.undo_action(boss, pg_temp.newest(boss));
  r := public.import_part(boss, '00000000-0000-0000-0000-000000000002', 0, '[{"id":2,"code":"100.02","title":"בב"}]');
  r := public.import_books(boss, '00000000-0000-0000-0000-000000000002', 1, 'f');
  assert r ->> 'removed' = '0' and pg_temp.alive() = '1,2,3,4,5', 'kept by default';
  -- deleting lines from the log: gone from view, cannot be undone, and still guard older undos
  perform public.set_shelf_config(boss, '{"default":8}'::jsonb);
  imp := pg_temp.newest(boss);
  perform public.set_shelf_config(boss, '{"default":9}'::jsonb);
  assert public.remove_log_entries(lib, array[imp]) ->> 'error' = 'unauthorized', 'librarian only';
  assert public.remove_log_entries(boss, '{}') ->> 'error' = 'bad_request', 'nothing chosen';
  assert public.remove_log_entries(boss, array[imp + 1, 999999]) ->> 'count' = '1', 'one removed';
  assert public.remove_log_entries(boss, array[imp + 1]) ->> 'count' = '0', 'only once';
  assert not exists (select 1 from jsonb_array_elements(public.librarian_overview(boss) -> 'log') x
                     where (x ->> 'id')::bigint = imp + 1), 'not shown';
  assert public.undo_action(boss, imp + 1) ->> 'error' = 'removed', 'cannot be undone';
  assert public.undo_action(boss, imp) ->> 'error' = 'newer_change', 'the newer change still counts';
  assert public.shelf_config() ->> 'default' = '9', 'what it did stays';
  r := public.book_history(boss, 2)::jsonb;
  perform public.remove_log_entries(boss, array[(r #>> '{changes,0,id}')::bigint]);
  assert (public.book_history(boss, 2)::jsonb #>> '{changes,0,id}') is distinct from (r #>> '{changes,0,id}'), 'gone from the book too';
  raise notice 'ALL PASSED';
end $$;
rollback;
