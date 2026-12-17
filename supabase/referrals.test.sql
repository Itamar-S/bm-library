-- Checks for books in English and referrals. Run on a throwaway database only: everything is rolled back.
--   psql -v ON_ERROR_STOP=1 -f supabase/referrals.test.sql
begin;
delete from app.referrals; delete from app.loans; delete from app.message_people; delete from app.people_history; delete from app.people; delete from app.book_history; delete from public.books; delete from app.audit;
select app.set_code('library', 'lib-code-1');
select app.set_code('librarian', 'librarian-pass-1');
insert into app.people (family, first_name, phone) values ('לוי', 'דן', '050');
insert into public.books (id, code, title, parent_id) values (1, '220.01', 'תלמוד ירושלמי', null), (2, '220.01', 'כרוך', 1), (3, '220.00', 'ירושלמי ראה תלמוד ירושלמי', null), (4, null, 'חדושי ראה חידושי', null);
create function pg_temp.dan() returns int language sql security definer as $$ select id from app.people where first_name = 'דן' $$;
create function pg_temp.cat() returns text language sql as $$ select coalesce(string_agg((b ->> 'id') || case when b ->> 'english' = 'true' then 'E' else '' end, ',' order by (b ->> 'id')::int), '') from json_array_elements(public.catalog() -> 'rows') b $$;
create function pg_temp.refs() returns text language sql as $$ select string_agg((r ->> 'kind') || ':' || (r ->> 'word') || '>' || coalesce(r ->> 'target', '') || coalesce('#' || (r ->> 'book'), ''), ',' order by (r ->> 'id')::int) from json_array_elements(public.referrals() -> 'rows') r $$;
create function pg_temp.newest(t text) returns bigint language sql as $$ select (public.librarian_overview(t) #>> '{log,0,id}')::bigint $$;
-- what the one-time conversion does
create function pg_temp.make() returns void language plpgsql security definer as $$
declare a bigint;
begin
  insert into app.audit (role, device, action, detail) values ('librarian', '', 'make_referrals', '{"count":2}') returning id into a;
  perform set_config('app.audit_id', a::text, true);
  insert into app.referrals (kind, word, target, book_id, source_id, source_title) select k, w, t, b, x.id, x.title
    from (values ('name', 'ירושלמי', 'תלמוד ירושלמי', 1, 3), ('word', 'חדושי', 'חידושי', null, 4)) v(k, w, t, b, i) join public.books x on x.id = v.i;
  update public.books set deleted_at = now() where id in (select source_id from app.referrals) and deleted_at is null;
  perform set_config('app.audit_id', '', true);
end $$;
do $$
declare lib text; boss text; dan int; bad text; r jsonb; made bigint; st timestamptz; j json;
begin
  set local role anon;
  lib := public.sign_in('library', 'lib-code-1') ->> 'token'; boss := public.sign_in('librarian', 'librarian-pass-1') ->> 'token'; dan := pg_temp.dan();
  perform public.set_open(boss, true);
  foreach bad in array array[null, 'x'] loop assert public.mark_english(bad, dan, 1, true) ->> 'error' = 'unauthorized', 'needs a code'; end loop;
  assert public.mark_english(lib, 999, 1, true) ->> 'error' = 'no_person' and public.mark_english(lib, dan, 999, true) ->> 'error' = 'not_found'
    and public.mark_english(lib, dan, 1, null) ->> 'error' = 'bad_request' and public.mark_english(lib, dan, 4, true) ->> 'error' = 'not_found', 'refused';
  -- marking a bound work marks its volume, and reaches devices that ask for changes only
  st := (public.catalog() ->> 'stamp')::timestamptz;
  assert public.mark_english(lib, dan, 2, true) ->> 'ok' = 'true' and pg_temp.cat() = '1E,2,3', 'marked ' || pg_temp.cat();
  assert json_array_length(public.catalog(st) -> 'rows') = 1, 'delta';
  assert public.mark_english(lib, dan, 1, true) ->> 'unchanged' = 'true', 'twice';
  assert public.librarian_overview(boss) #>> '{log,0,detail,name}' = 'דן לוי', 'who';
  -- the librarian's own change can still be undone after a student's mark, and keeps the mark
  perform public.save_book(boss, 1, now() + interval '1 hour', '{"title":"אחר"}'); made := pg_temp.newest(boss);
  perform public.mark_english(lib, dan, 1, false); perform public.mark_english(lib, dan, 1, true);
  assert public.undo_action(boss, made) ->> 'ok' = 'true' and pg_temp.cat() = '1E,2,3', 'undo of an edit';
  perform public.mark_english(lib, dan, 1, false); assert pg_temp.cat() = '1,2,3', 'taken back';
  assert public.undo_action(boss, pg_temp.newest(boss)) ->> 'ok' = 'true' and pg_temp.cat() = '1E,2,3', 'undo of taking back';
  -- referrals
  assert (public.referrals() -> 'rows')::text = '[]', 'none';
  perform pg_temp.make(); made := pg_temp.newest(boss);
  assert pg_temp.cat() = '1E,2' and pg_temp.refs() = 'name:ירושלמי>תלמוד ירושלמי#1,word:חדושי>חידושי', 'made ' || pg_temp.refs();
  j := public.referrals(); assert public.referrals((j ->> 'stamp')::timestamptz) is null, 'known';
  assert public.save_book(boss, 3, now() + interval '1 hour', '{"title":"x"}') ->> 'error' = 'not_found', 'not a book';
  -- the next import still has the row; with another title it is a book again
  r := public.import_part(boss, '00000000-0000-0000-0000-000000000001', 0, '[{"id":3,"code":"220.00","title":"ירושלמי ראה תלמוד ירושלמי"}]');
  perform public.import_books(boss, '00000000-0000-0000-0000-000000000001', 1, 'f'); assert pg_temp.cat() = '1E,2', 'import ' || pg_temp.cat();
  r := public.import_part(boss, '00000000-0000-0000-0000-000000000002', 0, '[{"id":3,"code":"220.00","title":"ספר חדש"}]');
  perform public.import_books(boss, '00000000-0000-0000-0000-000000000002', 1, 'f'); assert pg_temp.cat() = '1E,2,3', 'other title';
  perform public.undo_action(boss, pg_temp.newest(boss)); assert pg_temp.cat() = '1E,2', 'undo of that';
  -- the librarian's changes
  foreach bad in array array[null, lib] loop
    assert public.save_referral(bad, null, 'word', 'א', 'ב') ->> 'error' = 'unauthorized' and public.remove_referral(bad, 1) ->> 'error' = 'unauthorized', 'librarian only';
  end loop;
  assert public.save_referral(boss, null, 'x', 'א', 'ב') ->> 'error' = 'bad_request' and public.save_referral(boss, null, 'word', ' ', 'ב') ->> 'error' = 'bad_request'
    and public.save_referral(boss, null, 'name', 'א', ' ') ->> 'error' = 'bad_request' and public.save_referral(boss, 99999, 'name', 'א', 'ב') ->> 'error' = 'not_found', 'bad';
  r := public.save_referral(boss, null, 'word', 'חמישה', 'חמשה'); assert pg_temp.refs() like '%,word:חמישה>חמשה', 'added';
  perform public.undo_action(boss, pg_temp.newest(boss)); assert pg_temp.refs() not like '%חמישה%', 'undo of adding';
  r := (select to_jsonb(x) from json_array_elements(public.referrals() -> 'rows') x where x ->> 'word' = 'ירושלמי');
  perform public.save_referral(boss, (r ->> 'id')::int, 'name', 'ירושלמי', 'הירושלמי'); assert pg_temp.refs() like 'name:ירושלמי>הירושלמי#1,%', 'changed ' || pg_temp.refs();
  assert public.undo_action(boss, made) ->> 'error' = 'newer_change', 'order';
  perform public.undo_action(boss, pg_temp.newest(boss)); assert pg_temp.refs() like 'name:ירושלמי>תלמוד ירושלמי#1,%', 'undo of a change';
  perform public.remove_referral(boss, (r ->> 'id')::int); assert pg_temp.refs() = 'word:חדושי>חידושי' and pg_temp.cat() = '1E,2', 'removed';
  perform public.undo_action(boss, pg_temp.newest(boss)); assert pg_temp.refs() like 'name:%', 'back';
  -- everything back to the catalog
  r := public.undo_action(boss, made);
  assert r ->> 'ok' = 'true' and pg_temp.cat() = '1E,2,3' and (public.referrals() -> 'rows')::text = '[]', 'undo of making ' || r::text || (public.referrals() -> 'rows')::text;
  begin perform 1 from app.referrals; raise exception 'FAIL: readable'; exception when insufficient_privilege then null; end;
  raise notice 'ALL PASSED';
end $$;
rollback;
