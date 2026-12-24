-- Whoever runs the site signs in at the librarian's door, with a password of their own. An operator works with
-- the library as the librarian does, so it is the same role with a mark on it, and every check of the role holds
-- for both. What differs is only this:
--   inquiries    each side has its own, and can pass one to the other
--   messages     the librarian's only: sending, what was sent, and who read it
--   passwords    the operator does not replace the librarian's
--   the log      says which of the two it was; what was done to inquiries and messages is shown to who did it

alter table app.sessions add column operator boolean not null default false;
alter table app.sessions add constraint sessions_operator_check check (role = 'librarian' or not operator);
alter table app.audit add column operator boolean not null default false;
alter table app.secrets drop constraint secrets_kind_check;
alter table app.secrets add constraint secrets_kind_check check (kind in ('library', 'librarian', 'mapping', 'operator'));

create or replace function app.log(s app.sessions, p_action text, p_detail jsonb) returns void
language sql set search_path = '' as $$
  insert into app.audit (session_id, role, operator, device, action, detail)
  values (s.id, s.role, coalesce(s.operator, false), s.label, p_action, p_detail);
$$;

create or replace function app.begin_action(s app.sessions, p_action text, p_detail jsonb) returns bigint
language plpgsql set search_path = '' as $$
declare v_id bigint;
begin
  insert into app.audit (session_id, role, operator, device, action, detail)
  values (s.id, s.role, coalesce(s.operator, false), s.label, p_action, p_detail) returning id into v_id;
  perform set_config('app.audit_id', v_id::text, true);
  return v_id;
end $$;

-- Whether a line of the log is shown to this session
create function app.sees(s app.sessions, a app.audit) returns boolean
language sql immutable set search_path = '' as $$
  select a.operator = s.operator or coalesce(case when a.action = 'undo' then a.detail ->> 'action' else a.action end, '')
    not in ('send_message', 'remove_message', 'answer_inquiry', 'edit_answer', 'remove_inquiry', 'move_inquiry');
$$;

-- ------------------------------------------------------------------ passwords

create or replace function app.set_code(p_kind text, p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  if p_kind not in ('library', 'librarian', 'mapping', 'operator') then raise exception 'unknown kind'; end if;
  if length(trim(coalesce(p_code, ''))) < (case when p_kind in ('librarian', 'operator') then 6 else 4 end)
     or octet_length(trim(p_code)) > 72 then
    raise exception 'code length';
  end if;
  insert into app.secrets (kind, hash)
  values (p_kind, extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)))
  on conflict (kind) do update set hash = excluded.hash, updated_at = now();
end $$;

create or replace function public.change_code(p_token text, p_kind text, p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if s.operator and p_kind = 'librarian' then return '{"error":"librarian_only"}'; end if;
  -- One field takes both passwords, so they have to differ
  if exists (select 1 from app.secrets where kind = case p_kind when 'librarian' then 'operator' when 'operator' then 'librarian' end
             and hash = extensions.crypt(left(trim(coalesce(p_code, '')), 72), hash)) then
    return '{"error":"other_code"}';
  end if;
  begin
    perform app.set_code(p_kind, p_code);
  exception when raise_exception then return '{"error":"bad_code"}';
  end;
  -- Whoever entered with the old code has to enter the new one. Library computers stay signed in,
  -- but a new mapping code is needed everywhere.
  delete from app.sessions where role = case p_kind when 'operator' then 'librarian' else p_kind end
    and operator = (p_kind = 'operator') and not kiosk and id <> s.id;
  if p_kind = 'mapping' then delete from app.mapping_sessions where id is not null; end if;
  perform app.log(s, 'change_code', jsonb_build_object('kind', p_kind));
  return '{"ok":true}';
end $$;

-- The librarian's door: the password says which of the two came in
create or replace function public.sign_in(p_kind text, p_code text, p_label text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_headers json := nullif(current_setting('request.headers', true), '')::json;
  v_ip bytea := extensions.digest(
    coalesce(v_headers ->> 'cf-connecting-ip', split_part(v_headers ->> 'x-forwarded-for', ',', 1), 'unknown'), 'sha256');
  v_code text := trim(coalesce(p_code, ''));
  v_kind text;
  v_token text;
begin
  if p_kind is null or p_kind not in ('library', 'librarian', 'mapping') then return '{"error":"bad_request"}'; end if;
  -- One check at a time per address, so parallel guesses cannot slip past the limit
  perform pg_advisory_xact_lock(hashtext(encode(v_ip, 'hex')));
  delete from app.attempts where at < now() - interval '1 day';
  if (select count(*) from app.attempts where ip_hash = v_ip and at > now() - interval '15 minutes') >= 10
     or (select count(*) from app.attempts where at > now() - interval '15 minutes') >= 300 then
    return '{"error":"too_many"}';
  end if;
  if not exists (select 1 from app.secrets where kind = p_kind) then return '{"error":"not_set"}'; end if;
  if octet_length(coalesce(p_code, '')) <= 200 then
    select kind into v_kind from app.secrets
    where (kind = p_kind or (p_kind = 'librarian' and kind = 'operator')) and extensions.crypt(v_code, hash) = hash
    order by kind limit 1;
  end if;
  if v_kind is null then
    insert into app.attempts (ip_hash) values (v_ip);
    return '{"error":"wrong_code"}';
  end if;
  delete from app.sessions where expires_at < now();
  if p_kind = 'mapping' then
    delete from app.mapping_sessions where expires_at < now();
    v_token := encode(extensions.gen_random_bytes(32), 'hex');
    insert into app.mapping_sessions (token_hash, label, expires_at)
    values (extensions.digest(v_token, 'sha256'), left(trim(coalesce(p_label, '')), 40), now() + interval '1 year');
    return jsonb_build_object('role', 'mapping', 'token', v_token);
  end if;
  v_token := app.open_session(p_kind, p_label, false, case p_kind when 'librarian' then interval '12 hours' else interval '1 year' end);
  if v_kind = 'operator' then
    update app.sessions set operator = true where token_hash = extensions.digest(v_token, 'sha256');
  end if;
  return jsonb_build_object('role', p_kind, 'token', v_token, 'operator', v_kind = 'operator');
end $$;

-- ------------------------------------------------------------------ messages and inquiries

-- The inquiry to work on, locked; or why not. One that belongs to the other side is not found.
create function app.inquiry_to(s app.sessions, p_id integer, out i app.inquiries, out problem jsonb)
language plpgsql set search_path = '' as $$
begin
  select * into i from app.inquiries where id = p_id for update;
  if i.id is null or i.removed_at is not null or i.site <> s.operator then problem := '{"error":"not_found"}';
  elsif i.cancelled_at is not null then problem := '{"error":"inquiry_cancelled"}'; end if;
end $$;

-- The functions stay as they were, but for one line in each
do $$
declare
  v_role constant text := 'if s.role is distinct from ''librarian'' then return ''{"error":"unauthorized"}''; end if;';
  f text; v_from text; v_to text; v_def text;
begin
  for f, v_from, v_to in values
    ('send_message(text,text,integer[],text,jsonb)', v_role, v_role || E'\n  if s.operator then return ''{"error":"librarian_only"}''; end if;'),
    ('librarian_messages(text)', v_role, v_role || E'\n  if s.operator then return ''{"error":"librarian_only"}''; end if;'),
    ('message_readers(text,integer)', v_role, v_role || E'\n  if s.operator then return ''{"error":"librarian_only"}''; end if;'),
    ('remove_message(text,integer)', v_role, v_role || E'\n  if s.operator then return ''{"error":"librarian_only"}''; end if;'),
    ('set_inquiry_done(text,integer,boolean)', 'app.inquiry_to(', 'app.inquiry_to(s, '),
    ('answer_inquiry(text,integer,text)', 'app.inquiry_to(', 'app.inquiry_to(s, '),
    ('edit_answer(text,integer,text)', 'app.inquiry_to(', 'app.inquiry_to(s, '),
    -- An answer that the other side gave before passing the inquiry on is theirs
    ('edit_answer(text,integer,text)', 'if a.body = v_body then', E'if a.site <> s.operator then return ''{"error":"not_found"}''; end if;\n  if a.body = v_body then'),
    ('move_inquiry(text,integer,boolean)', 'app.inquiry_to(', 'app.inquiry_to(s, '),
    ('remove_inquiry(text,integer,text)', 'app.inquiry_to(', 'app.inquiry_to(s, '),
    ('undo_action(text,bigint)', 'select action into v_action from app.audit where id = p_id;',
      E'select a.action into v_action from app.audit a where a.id = p_id and app.sees(s, a);\n  if v_action is null then return ''{"error":"not_found"}''; end if;'),
    ('remove_log_entries(text,bigint[])', 'update app.audit set removed_at = now() where id = any (p_ids) and removed_at is null;',
      'update app.audit a set removed_at = now() where a.id = any (p_ids) and a.removed_at is null and app.sees(s, a);'),
    ('librarian_log(text,bigint,timestamptz,timestamptz,text[],text)', 'select a.id, a.at, a.role, a.device,', 'select a.id, a.at, a.role, a.operator, a.device,'),
    ('librarian_log(text,bigint,timestamptz,timestamptz,text[],text)', 'where a.removed_at is null and', 'where a.removed_at is null and app.sees(s, a) and')
  loop
    v_def := pg_get_functiondef(('public.' || f)::regprocedure);
    if (length(v_def) - length(replace(v_def, v_from, ''))) <> length(v_from) then raise exception 'not one place to change in %: %', f, v_from; end if;
    execute replace(v_def, v_from, v_to);
  end loop;
end $$;
drop function app.inquiry_to(integer);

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
    'messages', case when not s.operator then (select coalesce(json_agg(x order by x.sent_at desc), '[]') from (
      select m.body, m.sent_at, m.read_at, m.deleted_at from app.messages_of(p_person, true) m order by m.sent_at desc limit 100) x) end);
end $$;

-- Each side sees its own. The librarian also sees how many wait for the operator, to remind them.
create or replace function public.librarian_inquiries(p_token text) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return json_build_object(
    'elsewhere', case when not s.operator then (select count(*) from app.inquiries i
      where i.site and i.done_at is null and i.cancelled_at is null and i.removed_at is null) end,
    'rows', (select coalesce(json_agg(x order by x.done_at desc nulls first, x.id desc), '[]') from (
      select i.id, i.person_id, app.person_name(i.person_id) as name, g.name as "group", i.topic, i.site, i.body, i.info, i.sent_at, i.done_at,
        i.hidden_at is not null as hidden,
        (select coalesce(json_agg(json_build_object('id', a.id, 'body', a.body, 'site', a.site, 'at', a.at, 'edited_at', a.edited_at,
            'read_at', a.read_at) order by a.id), '[]')
         from app.inquiry_answers a where a.inquiry_id = i.id and a.deleted_at is null) as answers
      from app.inquiries i join app.people p on p.id = i.person_id left join app.groups g on g.id = p.group_id
      where i.site = s.operator and i.cancelled_at is null and i.removed_at is null
      order by i.done_at desc nulls first, i.id desc limit 500) x));
end $$;

create or replace function public.librarian_overview(p_token text, p_before bigint default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  return jsonb_build_object(
    'library_code_set', exists (select 1 from app.secrets where kind = 'library'),
    'mapping_code_set', exists (select 1 from app.secrets where kind = 'mapping'),
    'operator_code_set', exists (select 1 from app.secrets where kind = 'operator'),
    'open', (select open from app.settings),
    'kiosk_flat', (select kiosk_flat from app.settings),
    'about', (select about from app.settings),
    'books', (select count(*) from public.books where deleted_at is null),
    'devices', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'label', d.label, 'kiosk', d.kiosk,
        'created_at', d.created_at, 'last_seen', d.last_seen) order by d.kiosk desc, d.last_seen desc), '[]')
      from app.sessions d where d.role = 'library' and d.expires_at > now()),
    'log', (select coalesce(jsonb_agg(to_jsonb(l) order by l.id desc), '[]') from (
      select a.id, a.at, a.role, a.operator, a.device, a.action, a.detail, a.undone_at from app.audit a
      where a.removed_at is null and app.sees(s, a) and (p_before is null or a.id < p_before) order by a.id desc limit 50) l));
end $$;

revoke all on all functions in schema app from public, anon, authenticated;
