-- Checks for the operator: the same work as the librarian, but for inquiries, messages and the librarian's password.
-- Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/operator.test.sql
begin;
delete from app.inquiry_answers; delete from app.inquiries; delete from app.hidden; delete from app.message_people; delete from app.messages;
delete from app.loans; delete from app.referrals; delete from app.book_history; delete from public.books; delete from app.people_history;
delete from app.people; delete from app.groups; delete from app.audit; delete from app.secrets where kind = 'operator'; delete from app.attempts;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into public.books (id, code, title, vols, copies) values (1, '100.01', 'אבג', 1, 1);
insert into app.people (family, first_name) values ('לוי', 'דן');
create function pg_temp.who(p text) returns int language sql security definer as $$ select id from app.people where first_name = p $$;
create function pg_temp.line(p_action text) returns bigint language sql security definer as $$ select max(id) from app.audit where action = p_action $$;
do $$
declare lib text; boss text; op text; dan int; i int; j int; r jsonb; a int; x bigint;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; dan := pg_temp.who('דן');
  assert public.sign_in('librarian', 'operator-pass-1') ->> 'error' = 'wrong_code', 'not set yet';
  r := public.sign_in('librarian', 'librarian-pass-1'); boss := r ->> 'token'; assert r ->> 'operator' = 'false', 'the librarian';

  -- passwords
  assert public.change_code(boss, 'operator', 'short') ->> 'error' = 'bad_code' and public.change_code(boss, 'operator', 'librarian-pass-1') ->> 'error' = 'other_code', 'short, or the same';
  assert public.change_code(lib, 'operator', 'operator-pass-1') ->> 'error' = 'unauthorized' and public.change_code(boss, 'operator', 'operator-pass-1') ->> 'ok' = 'true', 'set';
  r := public.sign_in('librarian', ' operator-pass-1 '); op := r ->> 'token'; assert r ->> 'operator' = 'true' and r ->> 'role' = 'librarian', 'the same door ' || r::text;
  assert public.sign_in('library', 'operator-pass-1') ->> 'error' = 'wrong_code' and public.sign_in('operator', 'operator-pass-1') ->> 'error' = 'bad_request', 'only there';
  assert public.change_code(op, 'librarian', 'another-pass-1') ->> 'error' = 'librarian_only' and public.change_code(op, 'operator', 'librarian-pass-1') ->> 'error' = 'other_code', 'not the librarian''s';
  assert public.change_code(op, 'operator', 'operator-pass-2') ->> 'ok' = 'true' and public.librarian_overview(op) ? 'books' and public.librarian_overview(boss) ? 'books', 'own password, everyone stays';
  assert public.sign_in('librarian', 'operator-pass-1') ->> 'error' = 'wrong_code', 'the old one is gone';

  -- the library's work, marked in the log
  perform public.borrow(lib, dan, 1);
  assert json_array_length(public.librarian_loans(op) -> 'rows') = 1 and json_array_length(public.librarian_people(op) -> 'people') = 1, 'loans and people';
  assert public.save_group(op, null, 'קבוצה') ->> 'error' is null, 'a group';
  r := public.librarian_log(boss)::jsonb #> '{rows,0}'; assert r ->> 'action' = 'add_group' and r ->> 'operator' = 'true' and r ->> 'role' = 'librarian', 'says who ' || r::text;
  assert public.undo_action(boss, pg_temp.line('add_group')) ->> 'ok' = 'true', 'the librarian undoes it';

  -- messages: each side its own, and people see whom they are from
  perform public.send_message(boss, 'שלום', null, 'כולם');
  assert public.send_message(op, 'x', null, 'כולם', '{}', repeat('א', 41)) ->> 'error' = 'bad_request', 'a long signature';
  assert public.send_message(op, 'האתר חזר', array[dan], 'דן לוי', '{}', ' נועם ') ->> 'count' = '1', 'the operator writes';
  r := public.my_messages(lib, dan)::jsonb -> 'rows';
  assert jsonb_array_length(r) = 2 and r @> '[{"body":"שלום","operator":false,"signature":null},{"body":"האתר חזר","operator":true,"signature":"נועם"}]', 'who from ' || r::text;
  r := public.librarian_messages(op)::jsonb -> 'rows'; i := (r #>> '{0,id}')::int;
  assert jsonb_array_length(r) = 1 and r #>> '{0,signature}' = 'נועם' and public.librarian_messages(boss)::jsonb #>> '{rows,0,body}' = 'שלום'
    and json_array_length(public.librarian_messages(boss) -> 'rows') = 1, 'each its own ' || r::text;
  assert public.remove_message(boss, i) ->> 'error' = 'not_found' and json_array_length(public.message_readers(boss, i) -> 'rows') = 0
    and json_array_length(public.message_readers(op, i) -> 'rows') = 1, 'not the other''s';
  assert public.person_history(op, dan)::jsonb #>> '{messages,0,body}' = 'האתר חזר' and json_array_length(public.person_history(op, dan) -> 'loans') = 1
    and json_array_length(public.person_history(boss, dan) -> 'messages') = 1, 'history';
  assert position('שלום' in public.librarian_log(op)::text) = 0 and position('שלום' in public.librarian_overview(op) ->> 'log') = 0
    and position('האתר חזר' in public.librarian_log(boss)::text) = 0 and position('שלום' in public.librarian_log(boss)::text) > 0, 'the log';
  x := pg_temp.line('send_message');
  assert public.undo_action(boss, x) ->> 'error' = 'not_found' and public.remove_log_entries(boss, array[x]) ->> 'count' = '0', 'nor by its number';
  assert public.remove_message(op, i) ->> 'ok' = 'true' and json_array_length(public.my_messages(lib, dan) -> 'rows') = 1
    and public.undo_action(op, pg_temp.line('remove_message')) ->> 'ok' = 'true' and json_array_length(public.my_messages(lib, dan) -> 'rows') = 2, 'deleted, and back';

  -- inquiries
  perform public.send_inquiry(lib, dan, 'fault', 'תקלה', true, 'מחשב'); perform public.send_inquiry(lib, dan, 'book', 'ספר', false);
  r := public.librarian_inquiries(boss)::jsonb; j := (r #>> '{rows,0,id}')::int;
  assert jsonb_array_length(r -> 'rows') = 1 and r #>> '{rows,0,body}' = 'ספר' and r ->> 'elsewhere' = '1', 'the librarian''s ' || r::text;
  r := public.librarian_inquiries(op)::jsonb; i := (r #>> '{rows,0,id}')::int;
  assert jsonb_array_length(r -> 'rows') = 1 and r #>> '{rows,0,body}' = 'תקלה' and r ->> 'elsewhere' is null, 'the operator''s ' || r::text;
  assert public.answer_inquiry(boss, i, 'x') ->> 'error' = 'not_found' and public.remove_inquiry(op, j) ->> 'error' = 'not_found'
    and public.set_inquiry_done(op, j, true) ->> 'error' = 'not_found' and public.move_inquiry(op, j, true) ->> 'error' = 'not_found', 'each its own';
  assert public.answer_inquiry(op, i, 'תוקן') ->> 'ok' = 'true' and public.my_inquiries(lib, dan)::jsonb @> '{"rows":[{"answers":[{"site":true,"body":"תוקן"}]}]}'
    and public.librarian_inquiries(boss) ->> 'elsewhere' = '0', 'answered';
  a := (public.librarian_inquiries(op)::jsonb #>> '{rows,0,answers,0,id}')::int;
  assert public.edit_answer(boss, a, 'אחר') ->> 'error' = 'not_found' and position('answer_inquiry' in public.librarian_log(boss)::text) = 0, 'not the librarian''s to edit or see';
  assert public.move_inquiry(op, i, false) ->> 'ok' = 'true' and json_array_length(public.librarian_inquiries(op) -> 'rows') = 0
    and json_array_length(public.librarian_inquiries(boss) -> 'rows') = 2 and public.edit_answer(boss, a, 'אחר') ->> 'error' = 'not_found'
    and public.answer_inquiry(boss, i, 'ועוד') ->> 'ok' = 'true', 'passed on; the answer stays whose it was';

  -- the librarian resets the operator's password: the operator is out, the librarian is not
  assert public.change_code(boss, 'operator', 'operator-pass-3') ->> 'ok' = 'true' and public.librarian_overview(op) ->> 'error' = 'unauthorized'
    and public.librarian_overview(boss) ->> 'operator_code_set' = 'true', 'reset';
  op := public.sign_in('librarian', 'operator-pass-3') ->> 'token';
  assert public.change_code(boss, 'librarian', 'librarian-pass-2') ->> 'ok' = 'true' and public.librarian_overview(op) ? 'log' and public.librarian_overview(boss) ? 'log', 'the other way';
  raise notice 'operator: ok';
end $$;
rollback;
