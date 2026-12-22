-- Every loan of a person, for searching their own list: what is out, what came back and what they hid.
create function public.my_loan_history(p_token text, p_person integer) returns json
language plpgsql security definer set search_path = '' as $$
declare s app.sessions := app.session_of(p_token);
begin
  if s.id is null then return '{"error":"unauthorized"}'; end if;
  if not exists (select 1 from app.people where id = p_person and deleted_at is null) then return '{"error":"no_person"}'; end if;
  return json_build_object('rows', (select coalesce(json_agg(x order by x.borrowed_at desc, x.id desc), '[]') from (
    select l.id, l.book_id, l.vol, l.borrowed_at, l.due_at, l.returned_at, b.code, b.title,
      exists (select 1 from app.hidden h where h.person_id = p_person and h.kind = 'loan' and h.item_id = l.id) as hidden
    from app.loans l join public.books b on b.id = l.book_id
    where l.person_id = p_person and l.deleted_at is null order by l.borrowed_at desc, l.id desc limit 3000) x));
end $$;

revoke all on function public.my_loan_history(text, integer) from public;
grant execute on function public.my_loan_history(text, integer) to anon, authenticated;
