-- Requests from the site may not update or delete every row without a condition (the database refuses
-- them), so these say which rows they mean. Only for a database that has the versions without a condition.

create or replace function public.set_shelf_config(p_token text, p_config jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_old jsonb;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_config) is distinct from 'object' or not app.shelf_number(p_config -> 'default')
     or exists (select 1 from jsonb_each(coalesce(p_config -> 'letters', '{}')) e
                where e.key !~ '^[a-z]$' or not app.shelf_number(e.value))
     or exists (select 1 from jsonb_each(coalesce(p_config -> 'columns', '{}')) e
                where e.key !~ '^[a-z]\d{1,2}(_\d{1,2})?$' or not app.shelf_number(e.value))
     or exists (select 1 from jsonb_object_keys(p_config) k where k not in ('default', 'letters', 'columns')) then
    return '{"error":"bad_request"}';
  end if;
  select shelves into v_old from app.settings;
  if v_old is not distinct from p_config then return '{"ok":true}'; end if;
  update app.settings set shelves = p_config where id;
  perform app.log(s, 'shelf_config', jsonb_build_object('old', v_old, 'new', p_config));
  return '{"ok":true}';
end $$;

create or replace function app.undo_shelf_config(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.action = 'shelf_config' and b.undone_at is null) then
    return '{"error":"newer_change"}';
  end if;
  update app.settings set shelves = case when jsonb_typeof(a.detail -> 'old') = 'object' then a.detail -> 'old' end where id;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action));
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

create or replace function public.change_code(p_token text, p_kind text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  begin
    perform app.set_code(p_kind, p_code);
  exception when raise_exception then return '{"error":"bad_code"}';
  end;
  -- Whoever entered with the old code has to enter the new one. Library computers stay signed in,
  -- but a new mapping code is needed everywhere.
  delete from app.sessions where role = p_kind and not kiosk and id <> s.id;
  if p_kind = 'mapping' then delete from app.mapping_sessions where id is not null; end if;
  perform app.log(s, 'change_code', jsonb_build_object('kind', p_kind));
  return '{"ok":true}';
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
