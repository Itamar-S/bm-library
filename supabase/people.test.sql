-- Checks for people and groups. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/people.test.sql
begin;
delete from app.book_history; delete from app.people_history; delete from app.people; delete from app.groups; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
create function pg_temp.look(p_token text) returns text language sql as $$
  select coalesce(string_agg(concat_ws(' ', p ->> 'family', p ->> 'first_name', p ->> 'group', p ->> 'shiur', p ->> 'phone'), ', ' order by (p ->> 'id')::int), '')
  from json_array_elements(public.librarian_people(p_token) -> 'people') p $$;
create function pg_temp.groups(p_token text) returns text language sql as $$
  select coalesce(string_agg(g ->> 'name', ',' order by g ->> 'name'), '') from json_array_elements(public.librarian_people(p_token) -> 'groups') g $$;
create function pg_temp.gid(p_token text, p_name text) returns int language sql as $$
  select (g ->> 'id')::int from json_array_elements(public.librarian_people(p_token) -> 'groups') g where g ->> 'name' = p_name $$;
create function pg_temp.stamp(p_token text) returns timestamptz language sql as $$ select (public.librarian_people(p_token) ->> 'stamp')::timestamptz $$;
create function pg_temp.newest(p_token text) returns jsonb language sql as $$ select public.librarian_overview(p_token) #> '{log,0}' $$;
create function pg_temp.undo(p_token text) returns text language sql as $$
  select public.undo_action(p_token, (select min((l ->> 'id')::bigint) filter (where n = 1) from
    (select l, row_number() over (order by (l ->> 'id')::bigint desc) n from jsonb_array_elements(public.librarian_overview(p_token) -> 'log') l
     where l ->> 'undone_at' is null and l ->> 'action' <> 'undo') x))::text $$;
do $$
declare lib text; boss text; a int; b int; st timestamptz; old timestamptz; r jsonb; bad text; first bigint;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  -- names need a code, even in an open library; phones need the librarian
  perform public.set_open(boss, true);
  assert public.people(null) ->> 'error' = 'unauthorized' and public.people('x') ->> 'error' = 'unauthorized', 'open library keeps names closed';
  begin perform 1 from app.people; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;
  foreach bad in array array[lib, null] loop
    assert public.librarian_people(bad) ->> 'error' = 'unauthorized' and public.save_person(bad, null, null, '{"family":"א"}') ->> 'error' = 'unauthorized'
      and public.remove_person(bad, 1) ->> 'error' = 'unauthorized' and public.save_group(bad, null, 'א') ->> 'error' = 'unauthorized'
      and public.remove_group(bad, 1, 0) ->> 'error' = 'unauthorized' and public.import_people(bad, null, '[{"family":"א"}]', 'f') ->> 'error' = 'unauthorized', 'who';
  end loop;
  foreach bad in array array['null', '[]', '{}', '{"family":" "}', jsonb_build_object('family', repeat('א', 101))::text, jsonb_build_object('family', 'א', 'group', repeat('א', 61))::text] loop
    assert public.save_person(boss, null, null, bad::jsonb) ->> 'error' = 'bad_request', 'accepted ' || bad;
  end loop;
  assert pg_temp.newest(boss) ->> 'action' = 'open_library', 'no trace';
  -- importing
  assert public.import_people(boss, null, '[{"family":"לוי","first_name":"דן","phone":"050","group":"נ","shiur":"א"},{"first_name":"רון","group":"צוות"},{"family":"ללא"}]', 'f.xlsx') = '{"added":3,"changed":0}', 'import';
  assert pg_temp.look(boss) = 'לוי דן נ א 050,  רון צוות, ללא ', 'look ' || pg_temp.look(boss);
  assert json_array_length(public.people(lib) -> 'people') = 3 and position('050' in public.people(lib)::text) = 0 and position('phone' in public.people(lib)::text) = 0, 'no phones for visitors';
  assert public.people(lib) ->> 'kiosk' = 'false', 'kiosk';
  assert position('050' in public.librarian_overview(boss)::text) = 0, 'no phones in the log';
  st := pg_temp.stamp(boss); old := st - interval '1 hour';
  assert public.import_people(boss, old, '[{"family":"א"}]', 'f') ->> 'error' = 'stale_person', 'stale import';
  a := (public.people(lib) #>> '{people,0,id}')::int; select (p ->> 'id')::int into a from json_array_elements(public.people(lib) -> 'people') p where p ->> 'family' = 'לוי';
  assert public.import_people(boss, st, jsonb_build_array(jsonb_build_object('id', 999999, 'family', 'א'), jsonb_build_object('family', 'ב', 'group', 'חדשה')), 'f') ->> 'error' = 'bad_rows', 'unknown id';
  assert pg_temp.groups(boss) = 'נ,צוות', 'nothing stayed';
  assert public.import_people(boss, st, jsonb_build_array(jsonb_build_object('id', a, 'family', 'לוי', 'first_name', 'דן', 'phone', '051', 'group', 'נ', 'shiur', 'ב')), 'g') = '{"added":0,"changed":1}', 'second import';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.look(boss) like 'לוי דן נ א 050,%', 'undo import';
  -- one person
  assert public.save_person(boss, null, null, '{"family":"לוי","first_name":"דן","group":"נ"}') = '{"same":true}', 'same name';
  assert public.save_person(boss, null, null, '{"family":"לוי","first_name":"דן","group":"מט"}') ->> 'id' is not null and pg_temp.groups(boss) = 'מט,נ,צוות', 'new group';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.groups(boss) = 'נ,צוות', 'the group went with it';
  st := pg_temp.stamp(boss);
  assert public.save_person(boss, a, st, '{"family":"לוי","first_name":"דן","phone":"050","group":"נ","shiur":"א"}') ->> 'unchanged' = 'true', 'unchanged';
  assert public.save_person(boss, a, old, '{"family":"x"}') ->> 'error' = 'stale_person', 'stale';
  perform public.save_person(boss, a, st, '{"family":"לוי","first_name":"דניאל","phone":"050","group":"צוות","shiur":""}');
  assert pg_temp.look(boss) like 'לוי דניאל צוות 050,%', 'edited';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.look(boss) like 'לוי דן נ א 050,%', 'undo edit';
  -- groups
  assert public.save_group(boss, null, 'נ') = '{"exists":true}' and public.save_group(boss, null, ' ') ->> 'error' = 'bad_request', 'exists';
  perform public.save_group(boss, pg_temp.gid(boss, 'נ'), 'מחזור נ'); assert pg_temp.groups(boss) = 'מחזור נ,צוות', 'renamed';
  assert public.save_group(boss, pg_temp.gid(boss, 'צוות'), 'מחזור נ') = '{"exists":true}', 'asks before joining';
  assert public.save_group(boss, pg_temp.gid(boss, 'צוות'), 'מחזור נ', true) ->> 'ok' = 'true' and pg_temp.groups(boss) = 'מחזור נ', 'joined';
  assert pg_temp.look(boss) like '%רון מחזור נ%', 'moved';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.look(boss) like '%רון צוות%', 'apart again';
  assert public.remove_group(boss, pg_temp.gid(boss, 'צוות'), 0) ->> 'error' = 'stale_person', 'wrong count';
  assert public.remove_group(boss, pg_temp.gid(boss, 'צוות'), 1) ->> 'ok' = 'true' and json_array_length(public.people(lib) -> 'people') = 2, 'group removed';
  assert pg_temp.undo(boss) like '%true%' and json_array_length(public.people(lib) -> 'people') = 3, 'group back';
  -- an undo that would put someone in a group that is gone, or bring back a taken name
  st := pg_temp.stamp(boss); select (p ->> 'id')::int into b from json_array_elements(public.people(lib) -> 'people') p where p ->> 'first_name' = 'רון';
  perform public.save_person(boss, b, st, '{"first_name":"רון"}'); first := (pg_temp.newest(boss) ->> 'id')::bigint;
  perform public.remove_group(boss, pg_temp.gid(boss, 'צוות'), 0);
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'its group is gone';
  first := (pg_temp.newest(boss) ->> 'id')::bigint; perform public.save_group(boss, null, 'צוות');
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'name taken';
  assert public.remove_person(boss, a) ->> 'ok' = 'true' and public.remove_person(boss, a) ->> 'error' = 'not_found', 'removed';
  assert pg_temp.undo(boss) like '%true%' and pg_temp.look(boss) like 'לוי דן%', 'person back';
  assert public.undo_action(lib, 1) ->> 'error' = 'unauthorized' and public.undo_action(boss, -1) ->> 'error' = 'not_found', 'undo who';
  raise notice 'ALL PASSED';
end $$;
rollback;
