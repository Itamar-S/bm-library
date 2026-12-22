-- Checks for the access functions. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/access.test.sql
begin;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
select app.set_code('mapping', 'map-code-1');
select set_config('request.headers', '{"cf-connecting-ip":"192.0.2.1"}', true);
do $$
declare
  lib text; boss text; kiosk text; map text; r jsonb; n int; first bigint; second bigint;
  good jsonb := '[{"shelf_num":1,"status":"indexed","start_code":"100.01","end_code":"101.50"},{"shelf_num":2,"status":"empty"}]';
begin
  set local role anon;
  -- direct access is closed
  begin insert into public.shelf_submissions (column_id, shelf_num, status, session_id) values ('a1', 1, 'empty', 'x');
    raise exception 'FAIL: direct insert'; exception when insufficient_privilege then null; end;
  begin perform 1 from app.secrets; raise exception 'FAIL: secrets readable';
    exception when insufficient_privilege then null; end;
  begin perform app.set_code('librarian', 'hijacked-pass'); raise exception 'FAIL: set_code callable';
    exception when insufficient_privilege then null; end;
  -- signing in
  assert public.sign_in('library', 'nope') ->> 'error' = 'wrong_code', 'wrong code';
  assert public.sign_in('librarian', 'lib-code-1') ->> 'error' = 'wrong_code', 'library code is not the librarian password';
  assert public.sign_in(null, null) ->> 'error' = 'bad_request', 'null kind';
  lib := public.sign_in('library', ' lib-code-1 ', 'phone') ->> 'token';
  boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  map := public.sign_in('mapping', 'map-code-1', 'phone') ->> 'token';
  assert public.sign_in('mapping', 'lib-code-1') ->> 'error' = 'wrong_code', 'the library code does not map';
  assert public.whoami(lib) ->> 'role' = 'library' and public.whoami(boss) ->> 'role' = 'librarian'
    and public.whoami(map) ->> 'role' = 'mapping', 'roles';
  -- the mapping code opens mapping and nothing else
  assert public.people(map) ->> 'error' = 'unauthorized' and public.my_loans(map, 1) ->> 'error' = 'unauthorized'
    and public.librarian_overview(map) ->> 'error' = 'unauthorized', 'mapping only';
  assert public.whoami('x') ->> 'role' is null and public.whoami(null) ->> 'role' is null, 'no role';
  -- saving
  assert public.save_shelves(null, 'a1', good) ->> 'error' = 'unauthorized', 'save without token';
  assert public.save_shelves(lib, 'a1', good) ->> 'error' = 'unauthorized', 'the library code no longer maps';
  assert public.save_shelves(map, 'a1', good) -> 'rows' -> 1 ->> 'status' = 'empty', 'save';
  assert public.save_shelves(map, 'A1;', good) ->> 'error' = 'bad_request', 'bad column';
  assert public.save_shelves(map, 'a1', '{}') ->> 'error' = 'bad_request', 'bad rows';
  assert public.save_shelves(map, 'a1', null) ->> 'error' = 'bad_request', 'null rows';
  assert public.save_shelves(map, 'a1', '[{"shelf_num":1,"status":"indexed","start_code":"200","end_code":"100"}]') ->> 'error' = 'bad_request', 'reversed';
  assert public.save_shelves(map, 'a1', '[{"shelf_num":1,"status":"indexed","start_code":"200"}]') ->> 'error' = 'bad_request', 'no end';
  assert public.save_shelves(map, 'a1', '[{"shelf_num":1,"status":"indexed","start_code":"200","start_vol":3,"end_code":"200","end_vol":2}]') ->> 'error' = 'bad_request', 'volumes';
  perform public.save_shelves(boss, 'a1', good);
  select count(*) into n from public.shelf_submissions; assert n = 4, 'rows';
  -- opening the library: only the librarian can, and then nobody needs a code to map
  assert public.set_open(lib, true) ->> 'error' = 'unauthorized' and public.set_open(null, true) ->> 'error' = 'unauthorized', 'who opens';
  assert public.set_open(boss, null) ->> 'error' = 'bad_request' and not (public.whoami(null) ->> 'open')::boolean, 'locked';
  assert (public.set_open(boss, true) ->> 'open')::boolean, 'open';
  assert (public.whoami(null) ->> 'open')::boolean and public.whoami(null) ->> 'role' is null, 'open to all';
  assert public.save_shelves(null, 'b2', good) -> 'rows' -> 0 ->> 'session_id' = 'open', 'map without a code';
  assert public.save_shelves(null, 'A1;', good) ->> 'error' = 'bad_request', 'still checked';
  assert public.librarian_books(null) ->> 'error' = 'unauthorized' and public.librarian_overview(null) ->> 'error' = 'unauthorized'
    and public.change_code(null, 'library', 'taken-over') ->> 'error' = 'unauthorized' and public.undo_action(null, 1) ->> 'error' = 'unauthorized'
    and public.save_sections(null, 1, '[]', 'x') ->> 'error' = 'unauthorized', 'nothing of the librarian''s opens';
  r := public.librarian_overview(boss); assert (r ->> 'open')::boolean and r #>> '{log,0,device}' = 'ללא קוד', 'logged';
  assert (public.undo_action(boss, (r #>> '{log,0,id}')::bigint) ->> 'ok')::boolean, 'and undone';
  perform public.set_open(boss, false);
  assert public.save_shelves(null, 'b2', good) ->> 'error' = 'unauthorized' and public.save_shelves(map, 'b2', good) -> 'rows' is not null, 'locked again';
  r := public.librarian_overview(boss); perform public.undo_action(boss, (r #>> '{log,0,id}')::bigint);
  -- librarian only
  assert public.librarian_overview(lib) ->> 'error' = 'unauthorized', 'overview';
  assert public.change_code(lib, 'library', 'another-code') ->> 'error' = 'unauthorized', 'change';
  assert public.register_computer(lib, 'x') ->> 'error' = 'unauthorized', 'register';
  assert public.undo_action(lib, 1) ->> 'error' = 'unauthorized', 'undo';
  r := (select jsonb_agg(x order by x -> 'id' desc) from jsonb_array_elements(public.librarian_overview(boss) -> 'log') x
        where x ->> 'action' = 'save_shelves' and x ->> 'undone_at' is null);
  second := (r #>> '{0,id}')::bigint; first := (r #>> '{1,id}')::bigint;
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'order of undo';
  assert (public.undo_action(boss, second) ->> 'ok')::boolean, 'undo newest';
  assert public.undo_action(boss, second) ->> 'error' = 'already_undone', 'twice';
  assert (public.undo_action(boss, first) ->> 'ok')::boolean, 'then the one before';
  select count(*) into n from public.shelf_submissions; assert n = 0, 'all undone';
  -- changing the code signs phones out, not library computers
  kiosk := public.register_computer(boss, 'desk') ->> 'token';
  assert public.change_code(boss, 'library', '123') ->> 'error' = 'bad_code', 'short code';
  assert public.change_code(boss, 'librarian', '12345') ->> 'error' = 'bad_code', 'short password';
  assert (public.change_code(boss, 'librarian', '123456') ->> 'ok')::boolean, 'six characters are enough';
  assert (public.change_code(boss, 'library', '4821') ->> 'ok')::boolean and public.sign_in('library', '4821') ->> 'token' is not null, 'four digits';
  assert (public.change_code(boss, 'library', 'lib-code-2') ->> 'ok')::boolean, 'change';
  assert public.whoami(lib) ->> 'role' is null and (public.whoami(kiosk) ->> 'kiosk')::boolean, 'who stays';
  assert public.save_shelves(kiosk, 'c3', good) ->> 'error' = 'unauthorized', 'a library computer needs the mapping code';
  assert public.change_code(boss, 'mapping', 'map') ->> 'error' = 'bad_code', 'short mapping code';
  assert (public.librarian_overview(boss) ->> 'mapping_code_set')::boolean, 'mapping code set';
  assert (public.change_code(boss, 'mapping', 'map-code-2') ->> 'ok')::boolean and public.whoami(map) ->> 'role' is null
    and public.save_shelves(map, 'c3', good) ->> 'error' = 'unauthorized', 'a new mapping code signs mapping out';
  map := public.sign_in('mapping', 'map-code-2') ->> 'token';
  assert public.save_shelves(map, 'c3', good) -> 'rows' is not null, 'and the new one maps';
  perform public.sign_out(map); assert public.whoami(map) ->> 'role' is null, 'mapping sign out';
  perform public.sign_out(boss); assert public.whoami(boss) ->> 'role' is null, 'sign out';
  -- guessing: two wrong so far, then blocked after ten, even with the right code
  for i in 1..8 loop perform public.sign_in('library', 'guess'); end loop;
  assert public.sign_in('library', 'lib-code-2') ->> 'error' = 'too_many', 'blocked';
  perform set_config('request.headers', '{"cf-connecting-ip":"192.0.2.2"}', true);
  boss := public.sign_in('librarian', '123456') ->> 'token'; assert boss is not null, 'others are not';
  reset role;
  -- the time of the last call is written once a minute, and keeps a librarian who works signed in
  update app.sessions set last_seen = now() - interval '29 minutes' where role = 'librarian';
  assert public.whoami(boss) ->> 'role' = 'librarian', 'a working librarian';
  assert exists (select 1 from app.sessions where role = 'librarian' and last_seen = now()), 'the time is written';
  update app.sessions set last_seen = now() - interval '30 seconds' where role = 'librarian';
  assert public.whoami(boss) ->> 'role' = 'librarian', 'still working';
  assert not exists (select 1 from app.sessions where role = 'librarian' and last_seen = now()), 'not written at every call';
  update app.sessions set last_seen = now() - interval '31 minutes' where role = 'librarian';
  assert public.whoami(boss) ->> 'role' is null, 'idle librarian';
  raise notice 'ALL PASSED';
end $$;
rollback;
