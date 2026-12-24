-- Whoever runs the site can write to people too. A message says who it is from, the librarian or whoever runs the
-- site, and may be signed with a name. Each of the two sees, and can delete, what they sent themselves.

alter table app.messages add column operator boolean not null default false;
alter table app.messages add column signature text check (length(signature) between 1 and 40);
comment on column app.messages.operator is 'From whoever runs the site, not from the librarian';

drop function app.messages_of(integer, boolean);
-- p_all: also what the person deleted
create function app.messages_of(p_person integer, p_all boolean default false)
returns table (id integer, body text, everyone boolean, via text, sent_at timestamptz, read_at timestamptz, deleted_at timestamptz, operator boolean, signature text)
language sql stable set search_path = '' as $$
  select m.id, m.body, m.everyone, mp.via, m.sent_at, mp.read_at, mp.deleted_at, m.operator, m.signature
  from app.messages m join app.people p on p.id = p_person
  left join app.message_people mp on mp.message_id = m.id and mp.person_id = p_person
  where m.deleted_at is null and (mp.person_id is not null or (m.everyone and m.sent_at >= p.created_at))
    and (p_all or mp.deleted_at is null);
$$;

create or replace function public.my_messages(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return (with mine as (
      select m.*, exists (select 1 from app.hidden h where h.person_id = p_person and h.kind = 'message' and h.item_id = m.id) as hidden
      from app.messages_of(p_person) m)
    select json_build_object(
      'rows', (select coalesce(json_agg(x order by x.sent_at desc, x.id desc), '[]') from
        (select id, body, everyone, via, sent_at, read_at, operator, signature from mine where not hidden order by sent_at desc, id desc limit 100) x),
      'hidden', (select count(*) from mine where hidden)));
end $$;

drop function public.send_message(text, text, integer[], text, jsonb);
create function public.send_message(p_token text, p_body text, p_people integer[], p_label text, p_via jsonb default '{}', p_signature text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_id integer; v_count integer; v_signature text := nullif(trim(p_signature), '');
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7205);
  if p_people is not null then
    select count(*) into v_count from app.people where id = any (p_people) and deleted_at is null;
    if v_count = 0 or v_count <> (select count(distinct x) from unnest(p_people) x) then return '{"error":"stale_person"}'; end if;
  else
    select count(*) into v_count from app.people where deleted_at is null;
  end if;
  insert into app.messages (body, everyone, label, operator, signature)
  values (trim(p_body), p_people is null, trim(p_label), s.operator, v_signature) returning id into v_id;
  insert into app.message_people (message_id, person_id, via) select v_id, x, p_via ->> x::text from (select distinct unnest(p_people) x) d;
  perform app.log(s, 'send_message', jsonb_strip_nulls(jsonb_build_object('id', v_id, 'to', trim(p_label), 'count', v_count,
    'text', left(trim(p_body), 120), 'signature', v_signature)));
  return jsonb_build_object('id', v_id, 'count', v_count);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

create or replace function public.librarian_messages(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(x order by x.sent_at desc, x.id desc), '[]')) from (
    select m.id, m.body, m.label, m.everyone, m.sent_at, m.signature,
      case when m.everyone then (select count(*) from app.people p where p.created_at <= m.sent_at and (p.deleted_at is null or p.deleted_at > m.sent_at))
           else (select count(*) from app.message_people mp where mp.message_id = m.id) end as total,
      (select count(*) from app.message_people mp where mp.message_id = m.id and mp.read_at is not null) as read
    from app.messages m where m.deleted_at is null and m.operator = s.operator order by m.sent_at desc, m.id desc limit 300) x);
end $$;

create or replace function public.message_readers(p_token text, p_id integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(json_build_object('name', trim(p.family || ' ' || p.first_name),
      'read_at', mp.read_at, 'deleted_at', mp.deleted_at) order by mp.read_at desc nulls last, p.family, p.first_name), '[]'))
    from app.messages m join app.message_people mp on mp.message_id = m.id join app.people p on p.id = mp.person_id
    where m.id = p_id and m.operator = s.operator);
end $$;

create or replace function public.remove_message(p_token text, p_id integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); m app.messages;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  perform pg_advisory_xact_lock(7205);
  update app.messages set deleted_at = now() where id = p_id and deleted_at is null and operator = s.operator returning * into m;
  if m.id is null then return '{"error":"not_found"}'; end if;
  perform app.log(s, 'remove_message', jsonb_build_object('id', m.id, 'to', m.label, 'text', left(m.body, 120)));
  return '{"ok":true}';
end $$;

create or replace function public.person_history(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object(
    'loans', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.book_id, b.code, b.title, l.vol, l.borrowed_at, l.due_at, l.returned_at
      from app.loans l join public.books b on b.id = l.book_id
      where l.person_id = p_person and l.deleted_at is null order by l.borrowed_at desc limit 1000) x),
    'messages', (select coalesce(json_agg(x order by x.sent_at desc), '[]') from (
      select m.body, m.sent_at, m.read_at, m.deleted_at from app.messages_of(p_person, true) m
      where m.operator = s.operator order by m.sent_at desc limit 100) x));
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
revoke all on function public.send_message(text, text, integer[], text, jsonb, text) from public;
grant execute on function public.send_message(text, text, integer[], text, jsonb, text) to anon, authenticated;
