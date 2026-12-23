-- 1. A person may delete a message from their own list, for good. Nobody else is affected, and the librarian
--    sees that it was deleted, and whether it was read before.
-- 2. An inquiry keeps its answers with it, instead of sending each one as a message: the person sees what they
--    asked once, with every answer under it, and what became of it. It goes to the librarian or to whoever
--    runs the site, and can be passed from one to the other. Both sides can delete.
-- 3. What changed in a book, field by field, in its history.
-- 4. The log can be searched by date, kind and words.

-- ------------------------------------------------------------------ deleting a message from one's own list

alter table app.message_people add column deleted_at timestamptz;
comment on column app.message_people.deleted_at is 'When this person deleted it from their own list';

drop function app.messages_of(integer);
-- p_all: also what the person deleted
create function app.messages_of(p_person integer, p_all boolean default false)
returns table (id integer, body text, everyone boolean, via text, sent_at timestamptz, read_at timestamptz, deleted_at timestamptz)
language sql stable set search_path = '' as $$
  select m.id, m.body, m.everyone, mp.via, m.sent_at, mp.read_at, mp.deleted_at
  from app.messages m join app.people p on p.id = p_person
  left join app.message_people mp on mp.message_id = m.id and mp.person_id = p_person
  where m.deleted_at is null and (mp.person_id is not null or (m.everyone and m.sent_at >= p.created_at))
    and (p_all or mp.deleted_at is null);
$$;

create function public.delete_my_message(p_token text, p_person integer, p_id integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  insert into app.message_people (message_id, person_id, deleted_at)
  select m.id, p_person, now() from app.messages_of(p_person) m where m.id = p_id
  on conflict (message_id, person_id) do update set deleted_at = excluded.deleted_at;
  return '{"ok":true}';
end $$;

create or replace function public.message_readers(p_token text, p_id integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return (select json_build_object('rows', coalesce(json_agg(json_build_object('name', trim(p.family || ' ' || p.first_name),
      'read_at', mp.read_at, 'deleted_at', mp.deleted_at) order by mp.read_at desc nulls last, p.family, p.first_name), '[]'))
    from app.message_people mp join app.people p on p.id = mp.person_id where mp.message_id = p_id);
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
      select m.body, m.sent_at, m.read_at, m.deleted_at from app.messages_of(p_person, true) m order by m.sent_at desc limit 100) x));
end $$;

-- ------------------------------------------------------------------ inquiries

alter table app.inquiries drop constraint inquiries_topic_check;
alter table app.inquiries add constraint inquiries_topic_check check (topic in ('book', 'loan', 'buy', 'fault', 'unclear', 'idea', 'other'));
alter table app.inquiries
  add column site boolean not null default false,
  add column info text not null default '' check (length(info) <= 400),
  add column cancelled_at timestamptz,
  add column hidden_at timestamptz,
  add column removed_at timestamptz,
  add column removed_note text check (length(removed_note) between 1 and 300),
  add column removed_seen_at timestamptz;
comment on column app.inquiries.site is 'For whoever runs the site, not for the librarian';
comment on column app.inquiries.info is 'About the site: the device, the browser and the page, as shown to whoever wrote it';
comment on column app.inquiries.cancelled_at is 'Whoever wrote it took it back while it waited: nobody sees it';
comment on column app.inquiries.hidden_at is 'Whoever wrote it deleted it from their own list after it was dealt with';
comment on column app.inquiries.removed_at is 'The librarian deleted it; whoever wrote it sees that, with the note';
update app.inquiries set site = true where topic = 'fault';

create table app.inquiry_answers (
  id integer generated always as identity primary key,
  inquiry_id integer not null references app.inquiries (id),
  body text not null check (length(body) between 1 and 1500),
  site boolean not null default false, -- who answered: whoever runs the site, or the librarian
  at timestamptz not null default now(),
  edited_at timestamptz,
  read_at timestamptz,
  deleted_at timestamptz -- the answer was undone
);
create index on app.inquiry_answers (inquiry_id);
alter table app.inquiry_answers enable row level security;

-- Answers until now went out as messages, and stay there. Here they are kept as already read.
insert into app.inquiry_answers (inquiry_id, body, site, at, read_at)
select id, answer, site, coalesce(done_at, sent_at), coalesce(done_at, sent_at) from app.inquiries where answer is not null;
alter table app.inquiries drop column answer;

create function app.inquiry_state(i app.inquiries) returns text
language sql stable set search_path = '' as $$
  select case when i.removed_at is not null then 'removed' when i.done_at is null then 'waiting'
    when exists (select 1 from app.inquiry_answers a where a.inquiry_id = i.id and a.deleted_at is null) then 'answered' else 'done' end;
$$;

-- Answers, and deletions by the librarian, that the person did not see yet
create function app.inquiry_news(p_person integer) returns bigint
language sql stable set search_path = '' as $$
  select (select count(*) from app.inquiry_answers a join app.inquiries i on i.id = a.inquiry_id
          where i.person_id = p_person and i.cancelled_at is null and i.hidden_at is null and i.removed_at is null
            and a.deleted_at is null and a.read_at is null)
       + (select count(*) from app.inquiries i where i.person_id = p_person and i.cancelled_at is null and i.hidden_at is null
            and i.removed_at is not null and i.removed_seen_at is null);
$$;

create or replace function public.my_status(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return json_build_object(
    'dues', (select coalesce(json_agg(due_at order by due_at), '[]') from app.loans
             where person_id = p_person and returned_at is null and deleted_at is null),
    'unread', (select count(*) from app.messages_of(p_person) m where m.read_at is null
               and not exists (select 1 from app.hidden h where h.person_id = p_person and h.kind = 'message' and h.item_id = m.id)),
    'replies', app.inquiry_news(p_person));
end $$;

drop function public.send_inquiry(text, integer, text, text);
-- p_site null: a page that does not know of the two yet; a fault is about the site
create function public.send_inquiry(p_token text, p_person integer, p_topic text, p_body text, p_site boolean default null, p_info text default '')
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_site boolean := coalesce(p_site, p_topic = 'fault');
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  perform pg_advisory_xact_lock(7207);
  if (select count(*) from app.inquiries where person_id = p_person and sent_at > now() - interval '1 day') >= 10 then
    return '{"error":"too_many_inquiries"}';
  end if;
  insert into app.inquiries (person_id, topic, body, site, info)
  values (p_person, p_topic, trim(p_body), v_site, case when v_site then left(trim(coalesce(p_info, '')), 400) else '' end);
  return '{"ok":true}';
exception when integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;

create function public.my_inquiries(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return json_build_object('rows', (select coalesce(json_agg(x order by x.sent_at desc, x.id desc), '[]') from (
    select i.id, i.topic, i.site, i.body, i.info, i.sent_at, app.inquiry_state(i) as state, i.removed_note as note,
      i.removed_at is not null and i.removed_seen_at is null as news,
      (select coalesce(json_agg(json_build_object('id', a.id, 'body', a.body, 'site', a.site, 'at', a.at, 'edited_at', a.edited_at,
          'read_at', a.read_at) order by a.id), '[]')
       from app.inquiry_answers a where a.inquiry_id = i.id and a.deleted_at is null) as answers
    from app.inquiries i where i.person_id = p_person and i.cancelled_at is null and i.hidden_at is null
    order by i.sent_at desc, i.id desc limit 200) x));
end $$;

-- p_answers: the answers that were shown; p_ids: the inquiries that were shown as deleted by the librarian
create function public.read_inquiries(p_token text, p_person integer, p_answers integer[], p_ids integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  update app.inquiry_answers a set read_at = now() from app.inquiries i
  where i.id = a.inquiry_id and i.person_id = p_person and a.id = any (p_answers) and a.read_at is null;
  update app.inquiries set removed_seen_at = now()
  where person_id = p_person and id = any (p_ids) and removed_at is not null and removed_seen_at is null;
  return '{"ok":true}';
end $$;

-- p_cancel: it still waits, and nobody needs to deal with it any more. Otherwise it was dealt with, and only
-- leaves the list of whoever wrote it. The page says which of the two it showed.
create function public.delete_my_inquiry(p_token text, p_person integer, p_id integer, p_cancel boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); i app.inquiries;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  select * into i from app.inquiries where id = p_id and person_id = p_person and cancelled_at is null and hidden_at is null for update;
  if i.id is null then return '{"error":"not_found"}'; end if;
  if (app.inquiry_state(i) = 'waiting') is distinct from p_cancel then return '{"error":"inquiry_changed"}'; end if;
  update app.inquiries set cancelled_at = case when p_cancel then now() end, hidden_at = case when not p_cancel then now() end where id = p_id;
  return '{"ok":true}';
end $$;

-- What waits, and the last ones that were dealt with, for the librarian and for the site together
create or replace function public.librarian_inquiries(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('rows', (select coalesce(json_agg(x order by x.done_at desc nulls first, x.id desc), '[]') from (
    select i.id, i.person_id, app.person_name(i.person_id) as name, g.name as "group", i.topic, i.site, i.body, i.info, i.sent_at, i.done_at,
      i.hidden_at is not null as hidden,
      (select coalesce(json_agg(json_build_object('id', a.id, 'body', a.body, 'site', a.site, 'at', a.at, 'edited_at', a.edited_at,
          'read_at', a.read_at) order by a.id), '[]')
       from app.inquiry_answers a where a.inquiry_id = i.id and a.deleted_at is null) as answers
    from app.inquiries i join app.people p on p.id = i.person_id left join app.groups g on g.id = p.group_id
    where i.cancelled_at is null and i.removed_at is null
    order by i.done_at desc nulls first, i.id desc limit 500) x));
end $$;

-- The inquiry to work on, locked; or why not
create function app.inquiry_to(p_id integer, out i app.inquiries, out problem jsonb)
language plpgsql set search_path = '' as $$
begin
  select * into i from app.inquiries where id = p_id for update;
  if i.id is null or i.removed_at is not null then problem := '{"error":"not_found"}';
  elsif i.cancelled_at is not null then problem := '{"error":"inquiry_cancelled"}'; end if;
end $$;

create or replace function public.set_inquiry_done(p_token text, p_id integer, p_done boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); t record;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  t := app.inquiry_to(p_id);
  if t.problem is not null then return t.problem; end if;
  update app.inquiries set done_at = case when p_done then now() end where id = p_id;
  return '{"ok":true}';
end $$;

-- An answer, or one more. It is shown under the inquiry, also when its writer deleted it from their list.
create or replace function public.answer_inquiry(p_token text, p_id integer, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); t record; i app.inquiries; v_answer integer; v_body text := trim(coalesce(p_body, ''));
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if length(v_body) not between 1 and 1500 then return '{"error":"bad_request"}'; end if;
  t := app.inquiry_to(p_id);
  if t.problem is not null then return t.problem; end if;
  i := t.i;
  if not exists (select 1 from app.people where id = i.person_id and deleted_at is null) then return '{"error":"person_gone"}'; end if;
  insert into app.inquiry_answers (inquiry_id, body, site) values (p_id, v_body, i.site) returning id into v_answer;
  update app.inquiries set done_at = now(), hidden_at = null where id = p_id;
  perform app.log(s, 'answer_inquiry', jsonb_build_object('id', p_id, 'answer', v_answer, 'name', app.person_name(i.person_id),
    'site', i.site, 'text', left(v_body, 120)));
  return '{"ok":true}';
end $$;

-- It is new again for whoever asked
create function public.edit_answer(p_token text, p_id integer, p_body text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); t record; a app.inquiry_answers; v_body text := trim(coalesce(p_body, ''));
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if length(v_body) not between 1 and 1500 then return '{"error":"bad_request"}'; end if;
  select * into a from app.inquiry_answers where id = p_id and deleted_at is null;
  if a.id is null then return '{"error":"not_found"}'; end if;
  t := app.inquiry_to(a.inquiry_id);
  if t.problem is not null then return t.problem; end if;
  select * into a from app.inquiry_answers where id = p_id and deleted_at is null;
  if a.id is null then return '{"error":"not_found"}'; end if;
  if a.body = v_body then return '{"unchanged":true}'; end if;
  update app.inquiry_answers set body = v_body, edited_at = now(), read_at = null where id = p_id;
  update app.inquiries set hidden_at = null where id = a.inquiry_id;
  perform app.log(s, 'edit_answer', jsonb_build_object('id', a.inquiry_id, 'answer', p_id, 'name', app.person_name((t.i).person_id),
    'site', a.site, 'text', left(v_body, 120), 'old', jsonb_build_object('body', a.body, 'edited_at', a.edited_at, 'read_at', a.read_at)));
  return '{"ok":true}';
end $$;

create function public.move_inquiry(p_token text, p_id integer, p_site boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); t record;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if p_site is null then return '{"error":"bad_request"}'; end if;
  t := app.inquiry_to(p_id);
  if t.problem is not null then return t.problem; end if;
  if (t.i).site = p_site then return '{"unchanged":true}'; end if;
  update app.inquiries set site = p_site where id = p_id;
  perform app.log(s, 'move_inquiry', jsonb_build_object('id', p_id, 'name', app.person_name((t.i).person_id), 'site', p_site, 'text', left((t.i).body, 120)));
  return '{"ok":true}';
end $$;

create function public.remove_inquiry(p_token text, p_id integer, p_note text default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); t record; v_note text := nullif(left(trim(p_note), 300), '');
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  t := app.inquiry_to(p_id);
  if t.problem is not null then return t.problem; end if;
  update app.inquiries set removed_at = now(), removed_note = v_note, removed_seen_at = null where id = p_id;
  perform app.log(s, 'remove_inquiry', jsonb_strip_nulls(jsonb_build_object('id', p_id, 'name', app.person_name((t.i).person_id),
    'site', (t.i).site, 'text', left((t.i).body, 120), 'note', v_note)));
  return '{"ok":true}';
end $$;

-- Undoing an answer takes it back; undoing its editing brings the last text back; undoing a deletion brings the inquiry back.
create function app.undo_inquiry(s app.sessions, p_id bigint) returns jsonb
language plpgsql set search_path = '' as $$
declare a app.audit; v_inquiry integer; v_answer integer;
begin
  select * into a from app.audit where id = p_id for update;
  v_inquiry := (a.detail ->> 'id')::integer; v_answer := (a.detail ->> 'answer')::integer;
  perform 1 from app.inquiries where id = v_inquiry for update;
  if a.undone_at is not null then return '{"error":"already_undone"}'; end if;
  if exists (select 1 from app.audit b where b.id > a.id and b.undone_at is null
             and ((b.action in ('answer_inquiry', 'edit_answer') and (b.detail ->> 'answer')::integer = v_answer)
               or (b.action = 'remove_inquiry' and (b.detail ->> 'id')::integer = v_inquiry))) then
    return '{"error":"newer_change"}';
  end if;
  if a.action = 'answer_inquiry' then
    update app.inquiry_answers set deleted_at = now() where id = v_answer;
    -- Without an answer it waits again
    update app.inquiries i set done_at = null where i.id = v_inquiry
      and not exists (select 1 from app.inquiry_answers x where x.inquiry_id = i.id and x.deleted_at is null);
  elsif a.action = 'edit_answer' then
    update app.inquiry_answers set body = a.detail #>> '{old,body}', edited_at = (a.detail #>> '{old,edited_at}')::timestamptz,
      read_at = (a.detail #>> '{old,read_at}')::timestamptz where id = v_answer;
  else
    update app.inquiries set removed_at = null, removed_note = null, removed_seen_at = null where id = v_inquiry;
  end if;
  perform app.log(s, 'undo', jsonb_build_object('of', a.id, 'action', a.action) || (a.detail - array['id', 'answer', 'old']));
  update app.audit set undone_at = now() where id = a.id;
  return '{"ok":true}';
end $$;

create or replace function public.undo_action(p_token text, p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_action text;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if exists (select 1 from app.audit where id = p_id and removed_at is not null) then return '{"error":"removed"}'; end if;
  select action into v_action from app.audit where id = p_id;
  if v_action in ('answer_inquiry', 'edit_answer', 'remove_inquiry') then return app.undo_inquiry(s, p_id); end if;
  if v_action = 'set_about' then return app.undo_about(s, p_id); end if;
  if v_action = 'shelf_config' then return app.undo_shelf_config(s, p_id); end if;
  if v_action = 'mark_english' then return app.undo_english(s, p_id); end if;
  if v_action in ('make_referrals', 'save_referral', 'remove_referral') then return app.undo_referral(s, p_id); end if;
  if v_action in ('send_message', 'remove_message') then return app.undo_message(s, p_id); end if;
  if v_action in ('borrow', 'return', 'return_all', 'edit_loan', 'remove_loan') then return app.undo_loans(s, p_id); end if;
  if v_action in ('import_people', 'add_person', 'edit_person', 'remove_person', 'add_group', 'rename_group', 'merge_groups', 'remove_group', 'group_unlimited') then
    return app.undo_people(s, p_id);
  end if;
  return app.undo_catalog(p_token, p_id);
end $$;

-- ------------------------------------------------------------------ what changed in a book

-- For each action: the fields that changed, as {"title": ["before", "after"]}. The book as it was before the next
-- change is how this one left it. "added": the action brought the book in.
create or replace function public.book_history(p_token text, p_book integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object(
    'loans', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
      select l.id, l.person_id, app.person_name(l.person_id) as name, l.vol, l.borrowed_at, l.due_at, l.returned_at
      from app.loans l where l.book_id = p_book and l.deleted_at is null order by l.borrowed_at desc limit 500) x),
    'changes', (with steps as (
        select h.id, h.audit_id, h.old,
          coalesce(lead(h.old) over (order by h.id), (select to_jsonb(b) from public.books b where b.id = p_book)) as new
        from app.book_history h where h.book_id = p_book),
      acts as (
        select audit_id, (array_agg(old order by id))[1] as old, (array_agg(new order by id desc))[1] as new
        from steps where audit_id is not null group by audit_id)
      select coalesce(json_agg(x order by x.id desc), '[]') from (
        select a.id, a.at, a.role, a.action, a.detail - 'old' as detail, a.undone_at, acts.old is null as added,
          (select coalesce(jsonb_object_agg(n.key, jsonb_build_array(acts.old -> n.key, n.value)), '{}')
           from jsonb_each(acts.new) n
           where acts.old is not null and n.key not in ('id', 'created_at', 'updated_at') and n.value is distinct from acts.old -> n.key) as fields
        from acts join app.audit a on a.id = acts.audit_id
        where a.removed_at is null order by a.id desc limit 200) x));
end $$;

-- ------------------------------------------------------------------ searching the log

-- p_from, p_to: from this moment, and before that one. p_actions: these kinds, and undoing them. p_words: all of
-- them appear in what the line says. 50 at a time, older than p_before.
create function public.librarian_log(p_token text, p_before bigint default null, p_from timestamptz default null, p_to timestamptz default null,
  p_actions text[] default null, p_words text default null) returns json
language plpgsql security definer set search_path = '' as $$
declare
  s app.sessions := app.session_of(p_token);
  v_words text[] := array(select w from unnest(regexp_split_to_array(translate(lower(left(coalesce(p_words, ''), 200)), '"''׳״', ''), '\s+')) w where w <> '');
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object('rows', (select coalesce(json_agg(x order by x.id desc), '[]') from (
    select a.id, a.at, a.role, a.device, a.action, a.detail, a.undone_at from app.audit a
    cross join lateral (select translate(lower(a.device || ' ' || coalesce((select string_agg(d.value, ' ') from jsonb_each_text(a.detail) d
        where d.key not in ('id', 'answer', 'old', 'new', 'of', 'action', 'fields')), '')), '"''׳״', '') as says) t
    where a.removed_at is null and (p_before is null or a.id < p_before)
      and (p_from is null or a.at >= p_from) and (p_to is null or a.at < p_to)
      and (p_actions is null or a.action = any (p_actions) or (a.action = 'undo' and a.detail ->> 'action' = any (p_actions)))
      and not exists (select 1 from unnest(v_words) w where position(w in t.says) = 0)
    order by a.id desc limit 50) x));
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array['delete_my_message(text,integer,integer)', 'send_inquiry(text,integer,text,text,boolean,text)', 'my_inquiries(text,integer)',
    'read_inquiries(text,integer,integer[],integer[])', 'delete_my_inquiry(text,integer,integer,boolean)', 'edit_answer(text,integer,text)',
    'move_inquiry(text,integer,boolean)', 'remove_inquiry(text,integer,text)', 'librarian_log(text,bigint,timestamptz,timestamptz,text[],text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
