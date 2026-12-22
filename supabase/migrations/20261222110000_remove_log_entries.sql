-- The librarian may delete lines from the log, for good: they are no longer shown and can no longer be undone.
-- What they did stays done. The row itself is kept out of sight, because undoing older actions checks
-- what came after them, and without it an undo could quietly overwrite a later change.

alter table app.audit add column removed_at timestamptz;

create function public.remove_log_entries(p_token text, p_ids bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_count integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_ids is null or cardinality(p_ids) = 0 or cardinality(p_ids) > 500 then return '{"error":"bad_request"}'; end if;
  update app.audit set removed_at = now() where id = any (p_ids) and removed_at is null;
  get diagnostics v_count = row_count;
  return jsonb_build_object('count', v_count);
end $$;

create or replace function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'open', (select open from app.settings),
    'books', (select count(*) from public.books where deleted_at is null),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
      where a.removed_at is null and (p_before is null or a.id < p_before) order by a.id desc limit 50) l));
end $$;

-- A deleted line is not shown with a book's changes either
create or replace function public.book_history(p_token text, p_book integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object(
    'loans', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.person_id, app.person_name(l.person_id) as name, l.vol, l.borrowed_at, l.due_at, l.returned_at
      from app.loans l where l.book_id = p_book and l.deleted_at is null order by l.borrowed_at desc limit 500) x),
    'changes', (select coalesce(json_agg(x order by x.id desc), '[]') from (
      select distinct on (a.id) a.id, a.at, a.role, a.action, a.detail, a.undone_at
      from app.book_history h join app.audit a on a.id = h.audit_id
      where h.book_id = p_book and a.removed_at is null order by a.id desc limit 200) x));
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if exists (select 1 from app.audit where id = p_id and removed_at is not null) then return '{"error":"removed"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action = 'shelf_config' then return app.undo_shelf_config(s, p_id); end if;
  if v_action = 'mark_english' then return app.undo_english(s, p_id); end if;
  if v_action in ('make_referrals', 'save_referral', 'remove_referral') then return app.undo_referral(s, p_id); end if;
  if v_action in ('send_message', 'remove_message') then return app.undo_message(s, p_id); end if;
  if v_action in ('borrow', 'return', 'return_all', 'edit_loan', 'remove_loan') then return app.undo_loans(s, p_id); end if;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

revoke all on function public.remove_log_entries(text, bigint[]) from public;
grant execute on function public.remove_log_entries(text, bigint[]) to anon, authenticated;
