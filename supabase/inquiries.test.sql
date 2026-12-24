-- Checks for deleting one's own messages and books that came back, inquiries with their answers, what changed in a book, and searching the log.
-- Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/inquiries.test.sql
begin;
delete from app.inquiry_answers; delete from app.inquiries; delete from app.hidden; delete from app.message_people; delete from app.messages;
delete from app.loans; delete from app.referrals; delete from app.book_history; delete from public.books; delete from app.people_history;
delete from app.people; delete from app.groups; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
select app.set_code('operator', 'operator-pass-1');
insert into public.books (id, code, title, vols, copies) values (1, '100.01', 'אבג', 1, 1), (2, '100.02', 'דהו', 1, 5), (3, '100.03', 'זחט', 1, 1);
insert into app.people (family, first_name) values ('לוי', 'דן'), ('קריצ''בסקי', 'עידו');
create function pg_temp.who(p text) returns int language sql security definer as $$ select id from app.people where first_name = p $$;
create function pg_temp.loan(p_person int, p_book int) returns int language sql security definer as $$ select id from app.loans where person_id = p_person and book_id = p_book order by id desc limit 1 $$;
create function pg_temp.newest() returns bigint language sql security definer as $$ select max(id) from app.audit where action <> 'undo' $$;
create function pg_temp.back(p interval, p_action text) returns void language sql security definer as $$ update app.audit set at = at - p where action = p_action $$;
create function pg_temp.gone(p int) returns void language sql security definer as $$ update app.people set deleted_at = now() where id = p $$;
do $$
declare lib text; boss text; dan int; ido int; eli int; jj json; op text; r jsonb; m int; i int; j int; a int; bad text; x bigint; st timestamptz;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  dan := pg_temp.who('דן'); ido := pg_temp.who('עידו');
  op := public.sign_in('librarian', 'operator-pass-1') ->> 'token';
  foreach bad in array array[null, 'x'] loop
    assert public.delete_my_message(bad, dan, 1) ->> 'error' = 'unauthorized' and public.my_inquiries(bad, dan) ->> 'error' = 'unauthorized'
      and public.read_inquiries(bad, dan, '{}', '{}') ->> 'error' = 'unauthorized' and public.delete_my_inquiry(bad, dan, 1, true) ->> 'error' = 'unauthorized', 'a code is needed';
  end loop;
  foreach bad in array array[null, lib] loop
    assert public.edit_answer(bad, 1, 'x') ->> 'error' = 'unauthorized' and public.move_inquiry(bad, 1, true) ->> 'error' = 'unauthorized'
      and public.remove_inquiry(bad, 1) ->> 'error' = 'unauthorized' and public.librarian_log(bad) ->> 'error' = 'unauthorized', 'librarian only';
  end loop;
  begin perform 1 from app.inquiry_answers; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;

  -- a message: deleted by one of two, before and after reading
  perform public.send_message(boss, 'לכולם', null, 'כולם');
  m := (public.my_messages(lib, dan)::jsonb #>> '{rows,0,id}')::int;
  assert public.delete_my_message(lib, dan, m) ->> 'ok' = 'true' and json_array_length(public.my_messages(lib, dan) -> 'rows') = 0
    and json_array_length(public.my_messages(lib, ido) -> 'rows') = 1 and public.my_status(lib, dan) ->> 'unread' = '0', 'only there';
  r := public.message_readers(boss, m)::jsonb -> 'rows';
  assert jsonb_array_length(r) = 1 and r #>> '{0,read_at}' is null and r #>> '{0,deleted_at}' is not null, 'deleted unread ' || r::text;
  assert public.person_history(boss, dan)::jsonb #>> '{messages,0,deleted_at}' is not null, 'in the history';
  perform public.hide_mine(lib, dan, 'message', null, false);
  assert json_array_length(public.my_messages(lib, dan) -> 'rows') = 0, 'showing hidden ones does not bring it back';
  perform public.read_messages(lib, ido, array[m]); perform public.delete_my_message(lib, ido, m);
  assert (select count(*) from json_array_elements(public.message_readers(boss, m) -> 'rows') y where y ->> 'read_at' is not null and y ->> 'deleted_at' is not null) = 1, 'deleted after reading';

  -- an inquiry about the site carries the device; one for the librarian does not
  perform public.send_inquiry(lib, dan, 'fault', 'המפה לא נטענת', true, 'טלפון');
  perform public.send_inquiry(lib, ido, 'book', 'איפה הספר "אבג"?', false, 'טלפון');
  r := (public.librarian_inquiries(boss)::jsonb -> 'rows') || (public.librarian_inquiries(op)::jsonb -> 'rows');
  assert r #>> '{0,site}' = 'false' and r #>> '{0,info}' = '' and r #>> '{1,site}' = 'true' and r #>> '{1,info}' = 'טלפון', 'two kinds ' || r::text;
  i := (r #>> '{1,id}')::int; j := (r #>> '{0,id}')::int;
  assert public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,state}' = 'waiting' and public.my_status(lib, dan) ->> 'replies' = '0', 'waiting';
  assert json_array_length(public.my_inquiries(lib, dan) -> 'rows') = 1, 'only ones own';

  -- passed on, answered twice, edited
  assert public.move_inquiry(op, i, false) ->> 'ok' = 'true' and public.move_inquiry(boss, i, false) ->> 'unchanged' = 'true', 'moved';
  perform public.move_inquiry(boss, i, true);
  perform public.answer_inquiry(op, i, 'רעננו');
  r := public.my_inquiries(lib, dan)::jsonb -> 'rows';
  assert r #>> '{0,state}' = 'answered' and r #>> '{0,answers,0,site}' = 'true' and public.my_status(lib, dan) ->> 'replies' = '1', 'answered';
  a := (r #>> '{0,answers,0,id}')::int;
  assert public.read_inquiries(lib, ido, array[a], '{}') ->> 'ok' = 'true' and public.my_status(lib, dan) ->> 'replies' = '1', 'not by another';
  perform public.read_inquiries(lib, dan, array[a], '{}'); assert public.my_status(lib, dan) ->> 'replies' = '0', 'read';
  perform public.set_inquiry_done(op, i, false);
  assert public.my_status(lib, dan) ->> 'replies' = '0' and public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,state}' = 'waiting', 'opened again without a word';
  perform public.answer_inquiry(op, i, 'תוקן');
  assert json_array_length(public.my_inquiries(lib, dan) -> 'rows') = 1 and jsonb_array_length(public.my_inquiries(lib, dan)::jsonb #> '{rows,0,answers}') = 2, 'one inquiry, two answers';
  assert public.edit_answer(op, a, 'רעננו') ->> 'unchanged' = 'true' and public.edit_answer(op, a, '') ->> 'error' = 'bad_request' and public.edit_answer(op, 0, 'x') ->> 'error' = 'not_found', 'nothing to edit';
  assert public.edit_answer(op, a, 'רעננו את הדף') ->> 'ok' = 'true' and public.my_status(lib, dan) ->> 'replies' = '2'
    and public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,answers,0,edited_at}' is not null, 'edited, new again';
  assert public.undo_action(op, pg_temp.newest()) ->> 'ok' = 'true' and public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,answers,0,body}' = 'רעננו'
    and public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,answers,0,edited_at}' is null and public.my_status(lib, dan) ->> 'replies' = '1', 'editing undone';

  -- deleting on the person's side
  assert public.delete_my_inquiry(lib, dan, i, true) ->> 'error' = 'inquiry_changed' and public.delete_my_inquiry(lib, ido, i, false) ->> 'error' = 'not_found', 'not like that';
  assert public.delete_my_inquiry(lib, dan, i, false) ->> 'ok' = 'true' and json_array_length(public.my_inquiries(lib, dan) -> 'rows') = 0, 'off the list';
  assert exists (select 1 from json_array_elements(public.librarian_inquiries(op) -> 'rows') y where (y ->> 'id')::int = i and y ->> 'hidden' = 'true'), 'still with the librarian';
  perform public.answer_inquiry(op, i, 'עוד משהו');
  assert json_array_length(public.my_inquiries(lib, dan) -> 'rows') = 1, 'one more answer brings it back';
  assert public.delete_my_inquiry(lib, ido, j, true) ->> 'ok' = 'true' and public.answer_inquiry(boss, j, 'x') ->> 'error' = 'inquiry_cancelled'
    and public.remove_inquiry(boss, j) ->> 'error' = 'inquiry_cancelled' and json_array_length(public.librarian_inquiries(op) -> 'rows') = 1, 'cancelled everywhere';

  -- deleting on the librarian's side, and back
  assert public.remove_inquiry(op, i, ' כפול ') ->> 'ok' = 'true' and public.remove_inquiry(op, i) ->> 'error' = 'not_found', 'removed';
  x := pg_temp.newest();
  r := public.my_inquiries(lib, dan)::jsonb -> 'rows';
  assert r #>> '{0,state}' = 'removed' and r #>> '{0,note}' = 'כפול' and r #>> '{0,news}' = 'true' and public.my_status(lib, dan) ->> 'replies' = '1', 'told ' || r::text;
  perform public.read_inquiries(lib, dan, '{}', array[i]); assert public.my_status(lib, dan) ->> 'replies' = '0', 'seen';
  assert public.undo_action(op, x) ->> 'ok' = 'true' and public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,state}' = 'answered' and json_array_length(public.librarian_inquiries(op) -> 'rows') = 1, 'back';
  perform public.remove_inquiry(op, i, '  '); assert public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,note}' is null, 'no reason given';

  -- the only answer undone: it waits again
  perform public.send_inquiry(lib, dan, 'other', 'שאלה', false); i := (public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,id}')::int;
  perform public.answer_inquiry(boss, i, 'טעות'); x := pg_temp.newest();
  assert public.undo_action(boss, x) ->> 'ok' = 'true' and public.undo_action(boss, x) ->> 'error' = 'already_undone'
    and public.my_inquiries(lib, dan)::jsonb #>> '{rows,0,state}' = 'waiting' and jsonb_array_length(public.my_inquiries(lib, dan)::jsonb #> '{rows,0,answers}') = 0, 'taken back';

  -- a book: what changed, also after a second change and an undo
  st := now() + interval '1 hour';
  perform public.save_book(boss, 1, st, '{"title":"אבגד"}', true); perform public.save_book(boss, 1, st, '{"title":"אבגד","city":"ירושלים"}', true);
  r := public.book_history(boss, 1)::jsonb -> 'changes';
  assert r #> '{0,fields,city}' = '[null, "ירושלים"]' and r #> '{0,fields,title}' is null and r #> '{1,fields,title}' = '["אבג", "אבגד"]', 'fields ' || r::text;
  perform public.undo_action(boss, pg_temp.newest()); r := public.book_history(boss, 1)::jsonb -> 'changes';
  assert r #>> '{0,action}' = 'undo' and r #> '{0,fields,city}' = '["ירושלים", null]' and r #>> '{1,undone_at}' is not null, 'undone ' || r::text;

  -- the log
  assert json_array_length(public.librarian_log(boss, null, null, null, array['edit_book']) -> 'rows') = 3, 'kind, with undoing it';
  assert json_array_length(public.librarian_log(boss, null, null, null, null, 'קריצבסקי') -> 'rows') = 0
    and json_array_length(public.librarian_log(op, null, null, null, null, 'לוי כפול') -> 'rows') = 2, 'words';
  perform public.borrow(lib, ido, 2);
  assert json_array_length(public.librarian_log(boss, null, null, null, null, 'קריצ''בסקי') -> 'rows') = 1 and json_array_length(public.librarian_log(boss, null, null, null, null, '%') -> 'rows') = 0, 'quotes';
  perform pg_temp.back(interval '10 days', 'borrow');
  r := public.librarian_log(boss, null, now() - interval '11 days', now() - interval '9 days')::jsonb -> 'rows';
  assert jsonb_array_length(r) = 1 and r #>> '{0,action}' = 'borrow', 'dates';
  x := (public.librarian_log(boss)::jsonb #>> '{rows,1,id}')::bigint;
  assert (public.librarian_log(boss, x)::jsonb #>> '{rows,0,id}')::bigint < x, 'older';

  perform public.send_inquiry(lib, ido, 'other', 'x', false); i := (public.my_inquiries(lib, ido)::jsonb #>> '{rows,0,id}')::int;
  perform pg_temp.gone(ido); assert public.answer_inquiry(boss, i, 'x') ->> 'error' = 'person_gone' and public.set_inquiry_done(boss, i, true) ->> 'ok' = 'true', 'nobody to answer';

  -- deleting from one's own list: only what came back, never shown again, and the librarian still sees it
  eli := (public.save_person(boss, null, null, '{"family":"רז","first_name":"אלי"}') ->> 'id')::int;
  perform public.borrow(lib, dan, 1); perform public.borrow(lib, dan, 2); perform public.borrow(lib, dan, 3);
  perform public.return_loans(lib, array[pg_temp.loan(dan, 1), pg_temp.loan(dan, 2)]);
  assert public.delete_my_loans(null, dan, null) ->> 'error' = 'unauthorized' and public.delete_my_loans(lib, 0, null) ->> 'error' = 'no_person', 'who';
  assert public.delete_my_loans(lib, dan, array[pg_temp.loan(dan, 3)]) ->> 'count' = '0' and public.delete_my_loans(lib, eli, array[pg_temp.loan(dan, 1)]) ->> 'count' = '0', 'still out, or not ones own';
  perform public.hide_mine(lib, dan, 'loan', array[pg_temp.loan(dan, 1)], true);
  assert public.delete_my_loans(lib, dan, array[pg_temp.loan(dan, 1)]) ->> 'count' = '1', 'also a hidden one';
  perform public.hide_mine(lib, dan, 'loan', null, false);
  jj := public.my_loans(lib, dan); assert json_array_length(jj -> 'open') = 1 and json_array_length(jj -> 'returned') = 1 and jj ->> 'hidden' = '0', 'gone for good ' || jj::text;
  assert json_array_length(public.my_loan_history(lib, dan) -> 'rows') = 2 and json_array_length(public.person_history(boss, dan) -> 'loans') = 3, 'not for the librarian';
  assert public.delete_my_loans(lib, dan, null) ->> 'count' = '1' and json_array_length(public.my_loan_history(lib, dan) -> 'rows') = 1, 'all of them';
  -- the librarian takes the return back: it is out again, and has to be seen
  assert public.undo_action(boss, pg_temp.newest()) ->> 'ok' = 'true' and json_array_length(public.my_loans(lib, dan) -> 'open') > 1
    and json_array_length(public.my_loan_history(lib, dan) -> 'rows') = json_array_length(public.my_loans(lib, dan) -> 'open'), 'out again ' || (public.my_loans(lib, dan) -> 'open')::text;
  perform public.return_loans(lib, array[pg_temp.loan(dan, 1), pg_temp.loan(dan, 2), pg_temp.loan(dan, 3)]);
  raise notice 'inquiries: ok';
end $$;
rollback;
