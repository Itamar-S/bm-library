-- Checks for borrowing and returning. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/loans.test.sql
begin;
delete from app.loans; delete from app.book_history; delete from public.books; delete from app.people_history; delete from app.people; delete from app.groups; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into public.books (id, code, title, vols, copies, parent_id) values
  (1, '100.01', 'יחיד', 1, 1, null), (2, '100.02', 'סט', 120, 1, null), (3, '100.03', 'שני עותקים', null, 2, null), (4, '100.01', 'כרוך', 0, 1, 1);
insert into app.people (family, first_name, phone) values ('לוי', 'דן', '050'), ('כהן', 'טל', '051'), ('גל', 'רון', '052');
create function pg_temp.who(p_n text) returns int language sql security definer as $$ select id from app.people where first_name = p_n $$;
create function pg_temp.out(p_token text, p_book int) returns text language sql as $$
  select coalesce(string_agg(concat_ws(':', o ->> 'vol', o ->> 'name'), ',' order by n), '') from json_array_elements(public.book_loans(p_token, p_book) -> 'out') with ordinality x(o, n) $$;
create function pg_temp.newest(p_token text) returns jsonb language sql as $$ select public.librarian_overview(p_token) #> '{log,0}' $$;
create function pg_temp.undo(p_token text) returns text language sql as $$
  select public.undo_action(p_token, (pg_temp.newest(p_token) ->> 'id')::bigint)::text $$;
do $$
declare lib text; boss text; dan int; tal int; ron int; r jsonb; a int; b int; first bigint; bad text;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  dan := pg_temp.who('דן'); tal := pg_temp.who('טל'); ron := pg_temp.who('רון');
  -- who may do what, also in an open library
  perform public.set_open(boss, true);
  foreach bad in array array[null, 'x'] loop
    assert public.borrow(bad, dan, 1) ->> 'error' = 'unauthorized' and public.return_loans(bad, array[1]) ->> 'error' = 'unauthorized'
      and public.my_loans(bad, dan) ->> 'error' = 'unauthorized', 'needs a code';
  end loop;
  foreach bad in array array[null, lib] loop
    assert public.librarian_loans(bad) ->> 'error' = 'unauthorized' and public.save_loan(bad, 1, '{}') ->> 'error' = 'unauthorized'
      and public.set_loan_rules(bad, 1, 1) ->> 'error' = 'unauthorized' and public.remove_person(bad, dan) ->> 'error' = 'unauthorized'
      and public.remove_group(bad, 1, 0) ->> 'error' = 'unauthorized' and public.remove_book(bad, 1, now()) ->> 'error' = 'unauthorized', 'needs the librarian';
  end loop;
  begin perform 1 from app.loans; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;
  begin perform app.remove_person(boss, dan); raise exception 'FAIL: inner function'; exception when insufficient_privilege then null; end;
  -- one volume, no rules: no date
  r := public.borrow(lib, dan, 1); assert r ->> 'ok' = 'true' and r ->> 'due' is null and r ->> 'count' = '1' and r ->> 'max' is null, 'borrow ' || r::text;
  assert pg_temp.out(lib, 1) = 'דן לוי' and pg_temp.out(lib, 4) = 'דן לוי', 'also seen from the bound work';
  assert public.book_loans(null, 1) -> 'out' ->> 0 = '{"vol" : null}', 'no name without a code ' || (public.book_loans(null, 1) ->> 'out');
  assert public.borrow(lib, dan, 1) ->> 'error' = 'already_yours' and public.borrow(lib, 999, 1) ->> 'error' = 'no_person' and public.borrow(lib, dan, 999) ->> 'error' = 'not_found', 'refused';
  -- someone forgot to return it
  r := public.borrow(lib, tal, 4); assert r #>> '{busy,0,name}' = 'דן לוי' and pg_temp.out(lib, 1) = 'דן לוי', 'busy';
  assert public.borrow(lib, tal, 4, null, array[(r #>> '{busy,0,id}')::int]) ->> 'ok' = 'true' and pg_temp.out(lib, 1) = 'טל כהן', 'taken over';
  assert pg_temp.newest(boss) #>> '{detail,from}' = 'דן לוי' and pg_temp.newest(boss) ->> 'device' is not null, 'logged';
  assert json_array_length(public.my_loans(lib, dan) -> 'returned') = 1 and json_array_length(public.my_loans(lib, dan) -> 'open') = 0, 'his is closed';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.out(lib, 1) = 'דן לוי', 'undone, back with the first';
  -- volumes
  foreach bad in array array['{}', '{0}', '{121}', '{1,NULL}'] loop assert public.borrow(lib, dan, 2, bad::int[]) ->> 'error' = 'bad_vol', 'accepted ' || bad; end loop;
  assert public.borrow(lib, dan, 2) ->> 'error' = 'bad_vol', 'a number is needed';
  assert public.borrow(lib, dan, 2, array[7,5,5]) ->> 'count' = '3', 'two volumes' ;
  assert pg_temp.out(lib, 2) = '5:דן לוי,7:דן לוי', 'sorted';
  r := public.borrow(lib, tal, 2, array[6,7]); assert jsonb_array_length(r -> 'busy') = 1 and r #>> '{busy,0,vol}' = '7', 'only the seventh is out';
  assert public.borrow(lib, tal, 2, array[6]) ->> 'ok' = 'true', 'the sixth is free';
  -- two copies
  assert public.borrow(lib, dan, 3) ->> 'ok' = 'true' and public.borrow(lib, tal, 3) ->> 'ok' = 'true', 'both copies';
  assert public.borrow(lib, ron, 3) #>> '{busy,0,name}' = 'דן לוי', 'the first to go out';
  -- rules: a date, and a notice that does not block
  assert public.set_loan_rules(boss, 0, null) ->> 'error' = 'bad_request' and public.set_loan_rules(boss, 14, 1) ->> 'ok' = 'true', 'rules';
  r := public.borrow(lib, ron, 2, array[1,2]); assert r ->> 'max' = '1' and r ->> 'count' = '2' and (r ->> 'due')::timestamptz = now() + interval '14 days', 'over the limit and still borrowed';
  assert public.librarian_loans(boss) ->> 'days' = '14' and public.book_loans(null, 2) ->> 'days' = '14', 'days';
  -- returning, by anyone
  select (o ->> 'id')::int into a from json_array_elements(public.book_loans(lib, 2) -> 'out') o where o ->> 'vol' = '5';
  assert public.return_loans(lib, array[a]) = '{"done":1}' and public.return_loans(lib, array[a]) = '{"done":0}' and public.return_loans(lib, '{}') ->> 'error' = 'bad_request', 'returned once';
  first := (pg_temp.newest(boss) ->> 'id')::bigint;
  perform public.borrow(lib, tal, 2, array[5]);
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'someone else has it now';
  assert pg_temp.undo(boss) like '%true%' and public.undo_action(boss, first) ->> 'ok' = 'true' and pg_temp.out(lib, 2) like '%5:דן לוי%', 'in order it works';
  -- correcting
  assert public.save_loan(boss, a, '{}') ->> 'unchanged' = 'true' and public.save_loan(boss, a, '{"vol":121}') ->> 'error' = 'bad_vol'
    and public.save_loan(boss, a, '{"person_id":999}') ->> 'error' = 'bad_request' and public.save_loan(boss, a, '{"due_at":"x"}') ->> 'error' = 'bad_request'
    and public.save_loan(boss, -1, '{}') ->> 'error' = 'not_found', 'refused corrections';
  assert public.save_loan(boss, a, jsonb_build_object('vol', 9, 'person_id', ron, 'due_at', '2027-01-01T10:00:00Z', 'returned_at', now())) ->> 'ok' = 'true', 'corrected';
  assert pg_temp.out(lib, 2) like '%9:רון גל%' and json_array_length(public.librarian_loans(boss) -> 'rows') = 8, 'still out';
  assert public.save_loan(boss, a, '{"removed":true}') ->> 'ok' = 'true', 'removed';
  assert json_array_length(public.librarian_loans(boss) -> 'rows') = 7 and json_array_length(public.librarian_loans(boss, true) -> 'rows') = 7, 'not in any list';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.undo(boss) like '%not_found%', 'undo cannot be undone';
  -- removing who or what still has loans
  assert public.remove_person(boss, dan) ->> 'loans' = '3' and public.remove_book(boss, 1, now()) ->> 'loans' = '1', 'asks first';
  assert public.remove_person(boss, dan, true) ->> 'ok' = 'true' and public.borrow(lib, dan, 1) ->> 'error' = 'no_person' and pg_temp.out(lib, 1) = 'דן לוי', 'gone, the loan stays';
  assert pg_temp.undo(boss) like '%true%', 'and back';
  assert position('050' in public.book_loans(lib, 1)::text || public.my_loans(lib, dan)::text) = 0, 'no phones';
  raise notice 'ALL PASSED';
end $$;
rollback;
