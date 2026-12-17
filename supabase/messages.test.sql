-- Checks for messages. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/messages.test.sql
begin;
delete from app.message_people; delete from app.messages; delete from app.loans; delete from app.people_history; delete from app.people; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into app.people (family, first_name, phone, created_at) values ('לוי', 'דן', '050', now() - interval '1 day'), ('כהן', 'טל', '051', now() - interval '1 day'), ('גל', 'חדש', null, now() + interval '1 day');
create function pg_temp.who(p_n text) returns int language sql security definer as $$ select id from app.people where first_name = p_n $$;
create function pg_temp.sees(p_token text, p int) returns text language sql as $$
  select coalesce(string_agg((m ->> 'body') || case when m ->> 'read_at' is null then '*' else '' end, ',' order by (m ->> 'id')::int), '') from json_array_elements(public.my_messages(p_token, p) -> 'rows') m $$;
create function pg_temp.unread(p_token text, p int) returns text language sql as $$ select public.my_status(p_token, p) ->> 'unread' $$;
create function pg_temp.newest(p_token text) returns jsonb language sql as $$ select public.librarian_overview(p_token) #> '{log,0}' $$;
do $$
declare lib text; boss text; dan int; tal int; late int; a int; b int; r jsonb; j json; bad text; first bigint;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  dan := pg_temp.who('דן'); tal := pg_temp.who('טל'); late := pg_temp.who('חדש');
  perform public.set_open(boss, true);
  foreach bad in array array[null, 'x'] loop
    assert public.my_status(bad, dan) ->> 'error' = 'unauthorized' and public.my_messages(bad, dan) ->> 'error' = 'unauthorized'
      and public.read_messages(bad, dan, array[1]) ->> 'error' = 'unauthorized', 'needs a code, also in an open library';
  end loop;
  foreach bad in array array[null, lib] loop
    assert public.send_message(bad, 'א', null, 'כולם') ->> 'error' = 'unauthorized' and public.librarian_messages(bad) ->> 'error' = 'unauthorized'
      and public.message_readers(bad, 1) ->> 'error' = 'unauthorized' and public.remove_message(bad, 1) ->> 'error' = 'unauthorized', 'needs the librarian';
  end loop;
  begin perform 1 from app.messages; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;
  assert public.send_message(boss, ' ', null, 'כולם') ->> 'error' = 'bad_request' and public.send_message(boss, null, null, 'כולם') ->> 'error' = 'bad_request'
    and public.send_message(boss, repeat('א', 2001), null, 'כולם') ->> 'error' = 'bad_request' and public.send_message(boss, 'א', null, '') ->> 'error' = 'bad_request'
    and public.send_message(boss, 'א', '{}', 'x') ->> 'error' = 'stale_person' and public.send_message(boss, 'א', array[dan, 99999], 'x') ->> 'error' = 'stale_person', 'refused';
  assert json_array_length(public.librarian_messages(boss) -> 'rows') = 0, 'nothing sent';
  -- one person, then everyone
  r := public.send_message(boss, 'אישי', array[dan, dan], 'דן לוי'); a := (r ->> 'id')::int; assert r ->> 'count' = '1', 'one';
  r := public.send_message(boss, 'לכולם', null, 'כולם'); b := (r ->> 'id')::int; assert r ->> 'count' = '3', 'all';
  assert pg_temp.sees(lib, dan) = 'אישי*,לכולם*' and pg_temp.sees(lib, tal) = 'לכולם*', 'who sees what';
  assert pg_temp.sees(lib, late) = '', 'sent before they were added';
  assert pg_temp.unread(lib, dan) = '2' and public.my_status(lib, 99999) ->> 'error' = 'no_person' and public.my_messages(lib, 99999) ->> 'error' = 'no_person', 'status';
  -- reading; not a message that is not yours
  perform public.read_messages(lib, tal, array[a, b]); assert pg_temp.sees(lib, tal) = 'לכולם', 'read';
  j := public.librarian_messages(boss) -> 'rows';
  assert j #>> '{0,read}' = '1' and j #>> '{0,total}' = '2' and j #>> '{1,read}' = '0' and j #>> '{1,total}' = '1', 'counts ' || j::text;
  assert json_array_length(public.message_readers(boss, b) -> 'rows') = 1 and public.message_readers(boss, a) #>> '{rows,0,read_at}' is null, 'readers';
  perform public.read_messages(lib, dan, array[a]); assert pg_temp.unread(lib, dan) = '1', 'one left';
  -- through groups: each sees only how it reached them; the form before this did not say
  r := public.send_message(boss, 'לשתי קבוצות', array[dan, tal], 'מ, נ', jsonb_build_object(dan::text, 'מחזור מ', tal::text, 'מחזור מ, מאחרים בהחזרה'));
  assert (select m ->> 'via' from json_array_elements(public.my_messages(lib, dan) -> 'rows') m limit 1) = 'מחזור מ'
    and (select m ->> 'via' from json_array_elements(public.my_messages(lib, tal) -> 'rows') m limit 1) = 'מחזור מ, מאחרים בהחזרה', 'via';
  assert (select bool_and(m ->> 'via' is null) from json_array_elements(public.my_messages(lib, dan) -> 'rows') m where m ->> 'body' <> 'לשתי קבוצות'), 'by name';
  assert public.send_message(boss, 'א', array[dan], 'x', jsonb_build_object(dan::text, '')) ->> 'error' = 'bad_request', 'empty via';
  perform public.remove_message(boss, (r ->> 'id')::int);
  -- removing and undoing
  assert public.remove_message(boss, b) ->> 'ok' = 'true' and public.remove_message(boss, b) ->> 'error' = 'not_found', 'removed';
  assert pg_temp.sees(lib, dan) = 'אישי', 'gone';
  first := (select (l ->> 'id')::bigint from jsonb_array_elements(public.librarian_overview(boss) -> 'log') l where l ->> 'action' = 'send_message' and l #>> '{detail,to}' = 'כולם');
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'order';
  assert public.undo_action(boss, (pg_temp.newest(boss) ->> 'id')::bigint) ->> 'ok' = 'true', 'undo of a removal';
  assert pg_temp.sees(lib, dan) = 'אישי,לכולם*' and pg_temp.sees(lib, tal) = 'לכולם', 'back, and who read it is kept';
  assert public.undo_action(boss, first) ->> 'ok' = 'true', 'undo of sending';
  assert pg_temp.sees(lib, dan) = 'אישי' and public.undo_action(boss, first) ->> 'error' = 'already_undone', 'taken back';
  assert position('050' in public.librarian_overview(boss)::text || public.my_messages(lib, dan)::text) = 0, 'no phones';
  raise notice 'ALL PASSED';
end $$;
rollback;
