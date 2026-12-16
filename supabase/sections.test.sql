-- Checks for the sections functions. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/sections.test.sql
begin;
delete from app.book_history; delete from app.section_trees where audit_id is not null; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
do $$
declare
  lib text; boss text; r jsonb; v0 bigint; v1 bigint; v2 bigint; first bigint; second bigint; original jsonb; bad text;
  t jsonb := '[{"n":1,"name":"א","subs":[{"from":100,"to":102,"name":"ב","parts":[{"start":"101.00","name":"ג"},{"start":"101.30","name":"ד"}]},{"from":110,"to":110,"name":"ה","parts":[]}]},{"n":3,"name":"ו","subs":[]}]';
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token';
  boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token';
  r := public.sections(); v0 := (r ->> 'version')::bigint; original := r -> 'tree';
  assert jsonb_array_length(original) = 9, 'the list is there';
  assert public.sections(v0) -> 'tree' = 'null', 'known version';
  begin perform 1 from app.section_trees; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;
  assert public.save_sections(lib, v0, t, 'x') ->> 'error' = 'unauthorized' and public.save_sections(null, v0, t, 'x') ->> 'error' = 'unauthorized', 'who';
  -- what is refused
  foreach bad in array array[
    'null', '{}', '[]', '[{"n":1,"name":"א"}]', '[{"n":1,"name":" ","subs":[]}]', '[{"n":1,"subs":[]}]', '[{"name":"א","subs":[]}]',
    '[{"n":2,"name":"א","subs":[]},{"n":1,"name":"א","subs":[]}]', '[{"n":10,"name":"א","subs":[]}]',
    '[{"n":1,"name":"א","subs":[{"from":200,"to":200,"name":"ב","parts":[]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":102,"to":101,"name":"ב","parts":[]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":"x","to":101,"name":"ב","parts":[]}]}]',
    '[{"n":1,"name":"א","subs":[{"to":101,"name":"ב","parts":[]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":101,"to":101,"parts":[]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":101,"to":101,"name":"ב"}]}]',
    '[{"n":1,"name":"א","subs":[{"from":100,"to":102,"name":"ב","parts":[]},{"from":102,"to":103,"name":"ג","parts":[]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":100,"to":100,"name":"ב","parts":[{"start":"101.00","name":"ג"}]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":100,"to":100,"name":"ב","parts":[{"start":"100.3","name":"ג"}]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":100,"to":100,"name":"ב","parts":[{"start":"100.30"}]}]}]',
    '[{"n":1,"name":"א","subs":[{"from":100,"to":100,"name":"ב","parts":[{"start":"100.30","name":"ג"},{"start":"100.30","name":"ד"}]}]}]'
  ] loop
    assert public.save_sections(boss, v0, bad::jsonb, 'x') ->> 'error' = 'bad_request', 'accepted ' || bad;
  end loop;
  -- saving, and a second librarian with an old version
  v1 := (public.save_sections(boss, v0, t, 'ראשון') ->> 'version')::bigint;
  assert public.save_sections(boss, v0, t, 'x') ->> 'error' = 'stale', 'stale';
  assert public.sections(v0) -> 'tree' = t, 'saved';
  v2 := (public.save_sections(boss, v1, original, 'שני') ->> 'version')::bigint; assert v2 > v1, 'second';
  -- undo, newest first
  r := public.librarian_overview(boss) -> 'log'; second := (r #>> '{0,id}')::bigint; first := (r #>> '{1,id}')::bigint;
  assert r #>> '{0,detail,note}' = 'שני', 'note';
  assert public.undo_action(boss, first) ->> 'error' = 'newer_change', 'order';
  assert (public.undo_action(boss, second) ->> 'ok')::boolean, 'undo second';
  assert public.sections() -> 'tree' = t, 'after undo second';
  assert (public.undo_action(boss, first) ->> 'ok')::boolean, 'undo first';
  assert public.sections() -> 'tree' = original, 'after undo first';
  assert public.save_sections(boss, v2, t, 'x') ->> 'error' = 'stale', 'undo is a new version';
  raise notice 'ALL PASSED';
end $$;
rollback;
