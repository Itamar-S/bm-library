-- The librarian writes to people: one, several, a group, or everyone.
--
-- A person sees messages under the name they chose, on a device that entered the library code. There
-- is no personal password, so a message is not private, and the page says so to the librarian.

create table app.messages (
  id integer generated always as identity primary key,
  body text not null check (length(trim(body)) between 1 and 2000),
  -- True: whoever was on the list when it was sent. False: the people in app.message_people
  everyone boolean not null,
  label text not null check (length(label) between 1 and 200), -- whom it was sent to, in words
  sent_at timestamptz not null default now(),
  deleted_at timestamptz
);
create table app.message_people (
  message_id integer not null references app.messages (id),
  person_id integer not null references app.people (id),
  read_at timestamptz,
  primary key (message_id, person_id)
);
create index on app.message_people (person_id);
alter table app.messages enable row level security;
alter table app.message_people enable row level security;

-- The messages a person has, with when they read each.
create function app.messages_of(p_person integer) returns table (id integer, body text, everyone boolean, sent_at timestamptz, read_at timestamptz)
language sql stable set search_path = '' as $$
  select m.id, m.body, m.everyone, m.sent_at, mp.read_at
  from app.messages m join app.people p on p.id = p_person
  left join app.message_people mp on mp.message_id = m.id and mp.person_id = p_person
  where m.deleted_at is null and (mp.person_id is not null or (m.everyone and m.sent_at >= p.created_at));
$$;

-- ------------------------------------------------------------------ for the person

-- What the two buttons on the main screen show.
create function public.my_status(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return json_build_object(
    'dues', (select coalesce(json_agg(due_at order by due_at), '[]') from app.loans
             where person_id = p_person and returned_at is null and deleted_at is null),
    'unread', (select count(*) from app.messages_of(p_person) where read_at is null));
end $$;

create function public.my_messages(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(m order by m.sent_at desc, m.id desc), '[]'))
    from (select * from app.messages_of(p_person) order by sent_at desc, id desc limit 100) m);
end $$;

create function public.read_messages(p_token text, p_person integer, p_ids integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  insert into app.message_people (message_id, person_id, read_at)
  select m.id, p_person, now() from app.messages_of(p_person) m where m.id = any (p_ids) and m.read_at is null
  on conflict (message_id, person_id) do update set read_at = coalesce(app.message_people.read_at, excluded.read_at);
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ for the librarian

-- p_people null: everyone.
create function public.send_message(p_token text, p_body text, p_people integer[], p_label text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_id integer; v_count integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7205);
  if p_people is not null then
    select count(*) into v_count from app.people where id = any (p_people) and deleted_at is null;
    if v_count = 0 or v_count <> (select count(distinct x) from unnest(p_people) x) then return '{"error":"stale_person"}'; end if;
  else
    select count(*) into v_count from app.people where deleted_at is null;
  end if;
  insert into app.messages (body, everyone, label) values (trim(p_body), p_people is null, trim(p_label)) returning id into v_id;
  insert into app.message_people (message_id, person_id) select v_id, x from (select distinct unnest(p_people) x) d;
  perform app.log(s, 'send_message', jsonb_build_object('id', v_id, 'to', trim(p_label), 'count', v_count, 'text', left(trim(p_body), 120)));
  return jsonb_build_object('id', v_id, 'count', v_count);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

create function public.librarian_messages(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(x order by x.sent_at desc, x.id desc), '[]')) from (
    select m.id, m.body, m.label, m.everyone, m.sent_at,
      case when m.everyone then (select count(*) from app.people p where p.created_at <= m.sent_at and (p.deleted_at is null or p.deleted_at > m.sent_at))
           else (select count(*) from app.message_people mp where mp.message_id = m.id) end as total,
      (select count(*) from app.message_people mp where mp.message_id = m.id and mp.read_at is not null) as read
    from app.messages m where m.deleted_at is null order by m.sent_at desc, m.id desc limit 300) x);
end $$;

-- Who read a message and, when it was not for everyone, who did not yet.
create function public.message_readers(p_token text, p_id integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(json_build_object('name', trim(p.family || ' ' || p.first_name), 'read_at', mp.read_at)
      order by mp.read_at desc nulls last, p.family, p.first_name), '[]'))
    from app.message_people mp join app.people p on p.id = mp.person_id where mp.message_id = p_id);
end $$;

create function public.remove_message(p_token text, p_id integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); m app.messages;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7205);
  update app.messages set deleted_at = now() where id = p_id and deleted_at is null returning * into m;
  if m.id is null then return '{"error":"not_found"}'; end if;
  perform app.log(s, 'remove_message', jsonb_build_object('id', m.id, 'to', m.label, 'text', left(m.body, 120)));
  return '{"ok":true}';
end $$;

-- ------------------------------------------------------------------ undo

-- Undoing a message that was sent hides it; undoing its removal shows it again.
create function app.undo_message(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit;
begin
  perform pg_advisory_xact_lock(7205);
  select * into a from app.audit where id = p_id for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.action in ('send_message', 'remove_message') and b.undone_at is null
             and b.detail ->> 'id' = a.detail ->> 'id') then
    return '{"error":"newer_change"}';
  end if;
  update app.messages set deleted_at = case when a.action = 'send_message' then now() end where id = (a.detail ->> 'id')::integer;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || (a.detail - 'id'));
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action in ('send_message', 'remove_message') then return app.undo_message(s, p_id); end if;
  if v_action in ('borrow', 'return', 'edit_loan', 'remove_loan') then return app.undo_loans(s, p_id); end if;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['my_status(text,integer)', 'my_messages(text,integer)', 'read_messages(text,integer,integer[])',
    'send_message(text,text,integer[],text)', 'librarian_messages(text)', 'message_readers(text,integer)', 'remove_message(text,integer)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
