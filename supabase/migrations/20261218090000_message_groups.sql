-- A message can go to several groups and people at once, and each person sees how it reached them.
alter table app.message_people add column via text check (length(via) between 1 and 200);
comment on column app.message_people.via is 'The groups it came through, in words. Null: sent to this person by name.';

-- Messages that were sent to a group before this
update app.message_people mp set via = case m.label when 'המאחרים בהחזרה' then 'מאחרים בהחזרה' when 'מי שמעל הכמות' then 'מעל הכמות' else m.label end
from app.messages m
where m.id = mp.message_id and not m.everyone
  and (m.label in ('המאחרים בהחזרה', 'מי שמעל הכמות', 'ללא קבוצה') or exists (select 1 from app.groups g where m.label in (g.name, 'מחזור ' || g.name)));

drop function app.messages_of(integer);
create function app.messages_of(p_person integer) returns table (id integer, body text, everyone boolean, via text, sent_at timestamptz, read_at timestamptz)
language sql stable set search_path = '' as $$
  select m.id, m.body, m.everyone, mp.via, m.sent_at, mp.read_at
  from app.messages m join app.people p on p.id = p_person
  left join app.message_people mp on mp.message_id = m.id and mp.person_id = p_person
  where m.deleted_at is null and (mp.person_id is not null or (m.everyone and m.sent_at >= p.created_at));
$$;

-- p_people null: everyone. p_via: {"<person id>": "the groups it reaches them through"}, without those
-- who were chosen by name.
drop function public.send_message(text, text, integer[], text);
create function public.send_message(p_token text, p_body text, p_people integer[], p_label text, p_via jsonb default '{}') returns jsonb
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
  insert into app.message_people (message_id, person_id, via) select v_id, x, p_via ->> x::text from (select distinct unnest(p_people) x) d;
  perform app.log(s, 'send_message', jsonb_build_object('id', v_id, 'to', trim(p_label), 'count', v_count, 'text', left(trim(p_body), 120)));
  return jsonb_build_object('id', v_id, 'count', v_count);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
revoke all on function public.send_message(text, text, integer[], text, jsonb) from public;
grant execute on function public.send_message(text, text, integer[], text, jsonb) to anon, authenticated;
