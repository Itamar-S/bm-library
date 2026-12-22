-- Checks for people without limits, the flat map on library computers, "about" and inquiries.
-- Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/unlimited.test.sql
begin;
delete from app.inquiries; delete from app.hidden; delete from app.message_people; delete from app.messages; delete from app.loans; delete from app.referrals;
delete from app.book_history; delete from public.books; delete from app.people_history; delete from app.people; delete from app.groups; delete from app.audit;
update app.settings set loan_days = 14, loan_max = 1, kiosk_flat = true, about = null;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into public.books (id, code, title, vols, copies) select n, '100.0' || n, 'ספר ' || n, 1, 1 from generate_series(1, 9) n;
insert into app.groups (name) values ('צוות'), ('נ');
insert into app.people (family, first_name, group_id) select f, n, (select id from app.groups where name = g)
  from (values ('לוי', 'דן', 'צוות'), ('כהן', 'טל', 'נ'), ('רז', 'גיל', 'צוות')) v(f, n, g);
create function pg_temp.who(p text) returns int language sql security definer as $$ select id from app.people where first_name = p $$;
create function pg_temp.grp(p text) returns int language sql security definer as $$ select id from app.groups where name = p $$;
create function pg_temp.dues(p text) returns bigint language sql security definer as $$
  select count(due_at) from app.loans where person_id = pg_temp.who(p) and returned_at is null and deleted_at is null $$;
create function pg_temp.newest() returns bigint language sql security definer as $$ select max(id) from app.audit where action <> 'undo' $$;
do $$
declare lib text; boss text; desk text; dan int; tal int; gil int; r jsonb; j json; st timestamptz; a bigint; bad text; i int;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  dan := pg_temp.who('דן'); tal := pg_temp.who('טל'); gil := pg_temp.who('גיל');
  foreach bad in array array[null, lib] loop
    assert public.set_group_unlimited(bad, 1, true) ->> 'error' = 'unauthorized' and public.set_kiosk_flat(bad, false) ->> 'error' = 'unauthorized'
      and public.set_about(bad, 'x') ->> 'error' = 'unauthorized' and public.librarian_inquiries(bad) ->> 'error' = 'unauthorized'
      and public.set_inquiry_done(bad, 1, true) ->> 'error' = 'unauthorized' and public.answer_inquiry(bad, 1, 'x') ->> 'error' = 'unauthorized', 'librarian only';
  end loop;

  -- one person: what they have loses its date, and the next one has none
  r := public.borrow(lib, tal, 1); assert r ->> 'due' is not null and r ->> 'max' = '1', 'limited';
  perform public.borrow(lib, tal, 2);
  st := (public.librarian_people(boss) ->> 'stamp')::timestamptz;
  r := public.save_person(boss, tal, now() + interval '1 hour', '{"family":"כהן","first_name":"טל","group":"נ","unlimited":true}');
  assert r ->> 'id' = tal::text and pg_temp.dues('טל') = 0, 'cleared ' || r::text;
  a := pg_temp.newest();
  r := public.borrow(lib, tal, 3); assert r ->> 'due' is null and r ->> 'max' is null, 'free ' || r::text;
  assert public.my_loans(lib, tal) ->> 'max' is null, 'no maximum';
  assert (select bool_and((x ->> 'unlimited')::boolean) from json_array_elements(public.librarian_loans(boss) -> 'rows') x), 'seen on the loans';
  -- an older page that does not know the field leaves it as it is
  r := public.save_person(boss, tal, now() + interval '1 hour', '{"family":"כהן","first_name":"טל","group":"נ"}'); assert r ->> 'unchanged' = 'true', 'kept';
  -- one came back since: undoing gives a date again only to the one that is still out
  perform public.return_loans(lib, array[(public.my_loans(lib, tal)::jsonb #>> '{open,0,id}')::int]);
  assert public.undo_action(boss, a) ->> 'ok' = 'true' and pg_temp.dues('טל') = 1, 'dates back ' || pg_temp.dues('טל');
  assert public.my_loans(lib, tal) ->> 'max' = '1', 'limited again';

  -- a group, and whoever joins it
  perform public.borrow(lib, dan, 4); perform public.borrow(lib, gil, 5);
  assert public.set_group_unlimited(boss, pg_temp.grp('צוות'), true) ->> 'ok' = 'true' and pg_temp.dues('דן') + pg_temp.dues('גיל') = 0, 'the group';
  assert public.set_group_unlimited(boss, pg_temp.grp('צוות'), true) ->> 'unchanged' = 'true' and public.set_group_unlimited(boss, 0, true) ->> 'error' = 'not_found', 'again';
  a := pg_temp.newest();
  assert public.borrow(lib, dan, 6) ->> 'due' is null and pg_temp.dues('טל') = 1, 'others are not';
  perform public.save_person(boss, tal, now() + interval '1 hour', '{"family":"כהן","first_name":"טל","group":"צוות"}');
  assert pg_temp.dues('טל') = 0, 'joined';
  assert public.undo_action(boss, pg_temp.newest()) ->> 'ok' = 'true' and pg_temp.dues('טל') = 1, 'left again';
  assert public.undo_action(boss, a) ->> 'ok' = 'true' and pg_temp.dues('דן') = 1 and pg_temp.dues('גיל') = 1, 'the group undone';
  -- renaming keeps it
  perform public.set_group_unlimited(boss, pg_temp.grp('צוות'), true); perform public.save_group(boss, pg_temp.grp('צוות'), 'סגל');
  assert (select (x ->> 'unlimited')::boolean from json_array_elements(public.librarian_people(boss) -> 'groups') x where x ->> 'name' = 'סגל'), 'renamed';
  assert public.undo_action(boss, pg_temp.newest()) ->> 'ok' = 'true', 'name back';
  assert (select (x ->> 'unlimited')::boolean from json_array_elements(public.librarian_people(boss) -> 'groups') x where x ->> 'name' = 'צוות'), 'still';

  -- library computers
  desk := public.register_computer(boss, 'desk') ->> 'token';
  assert (public.whoami(desk) ->> 'flat')::boolean and not (public.whoami(lib) ->> 'flat')::boolean and not (public.whoami(null) ->> 'flat')::boolean, 'flat there only';
  perform public.set_kiosk_flat(boss, false);
  assert not (public.whoami(desk) ->> 'flat')::boolean and not (public.librarian_overview(boss) ->> 'kiosk_flat')::boolean, 'switched off';

  -- about
  assert public.about() ->> 'text' is null, 'nothing written';
  perform public.set_about(boss, ' שלום '); perform public.set_about(boss, 'שני');
  assert public.about() ->> 'text' = 'שני' and public.set_about(boss, repeat('x', 5001)) ->> 'error' = 'bad_request', 'written';
  a := pg_temp.newest();
  assert public.undo_action(boss, a) ->> 'ok' = 'true', 'undone';
  assert public.about() ->> 'text' = 'שלום', 'the text before';
  perform public.set_about(boss, ''); assert public.about() ->> 'text' is null, 'emptied';

  -- inquiries
  assert public.send_inquiry(null, dan, 'book', 'x') ->> 'error' = 'unauthorized' and public.send_inquiry(lib, 0, 'book', 'x') ->> 'error' = 'no_person'
    and public.send_inquiry(lib, dan, 'x', 'x') ->> 'error' = 'bad_request' and public.send_inquiry(lib, dan, 'book', '  ') ->> 'error' = 'bad_request'
    and public.send_inquiry(lib, dan, null, 'x') ->> 'error' = 'bad_request' and public.send_inquiry(lib, dan, 'book', null) ->> 'error' = 'bad_request', 'refused';
  assert public.send_inquiry(lib, dan, 'book', 'איפה הספר?') ->> 'ok' = 'true', 'sent';
  i := (public.librarian_inquiries(boss)::jsonb #>> '{rows,0,id}')::int;
  assert public.answer_inquiry(boss, i, ' ') ->> 'error' = 'bad_request' and public.answer_inquiry(boss, 0, 'x') ->> 'error' = 'not_found', 'no answer';
  assert public.answer_inquiry(boss, i, 'במדף') ->> 'ok' = 'true', 'answered';
  j := public.my_messages(lib, dan); assert j #>> '{rows,0,body}' = E'בתשובה לפנייה שלך: "איפה הספר?"\n\nבמדף', 'the message ' || j::text;
  assert json_array_length(public.my_messages(lib, tal) -> 'rows') = 0, 'only to whoever asked';
  assert public.librarian_inquiries(boss)::jsonb #>> '{rows,0,done_at}' is not null, 'done';
  assert public.set_inquiry_done(boss, i, false) ->> 'ok' = 'true' and public.librarian_inquiries(boss)::jsonb #>> '{rows,0,done_at}' is null, 'open again';
  for k in 1..9 loop assert public.send_inquiry(lib, dan, 'idea', 'x') ->> 'ok' = 'true', 'ten a day'; end loop;
  assert public.send_inquiry(lib, dan, 'idea', 'x') ->> 'error' = 'too_many_inquiries' and public.send_inquiry(lib, tal, 'idea', 'x') ->> 'ok' = 'true', 'then no more';
  raise notice 'ALL PASSED';
end $$;
rollback;
