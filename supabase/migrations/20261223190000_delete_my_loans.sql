-- A person may delete books that came back from their own list, for good. The loan itself stays, so the
-- librarian's lists, and the history of the book and of the person, do not change.

alter table app.hidden add column deleted boolean not null default false;
comment on column app.hidden.deleted is 'Not only hidden: it cannot be shown again';

-- p_ids null: all the books that came back, also hidden ones. A book that is still out has to come back first.
create function public.delete_my_loans(p_token text, p_person integer, p_ids integer[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_count integer;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  insert into app.hidden as h (person_id, kind, item_id, deleted)
  select p_person, 'loan', l.id, true from app.loans l
  where l.person_id = p_person and l.returned_at is not null and l.deleted_at is null and (p_ids is null or l.id = any (p_ids))
  on conflict (person_id, kind, item_id) do update set deleted = true where not h.deleted;
  get diagnostics v_count = row_count;
  return jsonb_build_object('count', v_count);
end $$;

-- As before, but what was deleted is not shown again
create or replace function public.hide_mine(p_token text, p_person integer, p_kind text, p_ids integer[], p_hide boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token); v_count integer;
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  if p_kind not in ('message', 'loan') or p_hide is null then return '{"error":"bad_request"}'; end if;
  if not p_hide then
    delete from app.hidden where person_id = p_person and kind = p_kind and not deleted and (p_ids is null or item_id = any (p_ids));
    get diagnostics v_count = row_count;
  elsif p_kind = 'message' then
    insert into app.hidden (person_id, kind, item_id)
    select p_person, 'message', m.id from app.messages_of(p_person) m where p_ids is null or m.id = any (p_ids)
    on conflict do nothing;
    get diagnostics v_count = row_count;
  else
    -- A book that is still out cannot be hidden: it has to come back first
    insert into app.hidden (person_id, kind, item_id)
    select p_person, 'loan', l.id from app.loans l
    where l.person_id = p_person and l.returned_at is not null and l.deleted_at is null and (p_ids is null or l.id = any (p_ids))
    on conflict do nothing;
    get diagnostics v_count = row_count;
  end if;
  return jsonb_build_object('count', v_count);
end $$;

create or replace function public.my_loans(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return (with mine as (
      select l.id, l.book_id, l.vol, l.borrowed_at, l.due_at, l.returned_at, b.code, b.title, h.item_id is not null as hidden
      from app.loans l join public.books b on b.id = l.book_id
      left join app.hidden h on h.person_id = p_person and h.kind = 'loan' and h.item_id = l.id
      where l.person_id = p_person and l.deleted_at is null and (l.returned_at is null or h.deleted is not true))
    select json_build_object('max', (select loan_max from app.settings where not app.is_unlimited(p_person)),
      'open', (select coalesce(json_agg(m order by m.due_at nulls last, m.borrowed_at, m.id), '[]')
               from (select id, book_id, vol, borrowed_at, due_at, returned_at, code, title from mine where returned_at is null) m),
      'returned', (select coalesce(json_agg(m order by m.returned_at desc, m.id desc), '[]') from
        (select id, book_id, vol, borrowed_at, due_at, returned_at, code, title from mine
         where returned_at is not null and not hidden order by returned_at desc, id desc limit 300) m),
      'hidden', (select count(*) from mine where returned_at is not null and hidden)));
end $$;

create or replace function public.my_loan_history(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return json_build_object('rows', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
    select l.id, l.book_id, l.vol, l.borrowed_at, l.due_at, l.returned_at, b.code, b.title,
      l.returned_at is not null and h.item_id is not null as hidden
    from app.loans l join public.books b on b.id = l.book_id
    left join app.hidden h on h.person_id = p_person and h.kind = 'loan' and h.item_id = l.id
    where l.person_id = p_person and l.deleted_at is null and (l.returned_at is null or h.deleted is not true)
    order by l.borrowed_at desc, l.id desc limit 3000) x));
end $$;

revoke all on function public.delete_my_loans(text, integer, integer[]) from public;
grant execute on function public.delete_my_loans(text, integer, integer[]) to anon, authenticated;
