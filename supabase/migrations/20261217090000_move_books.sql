-- Stage 6: moves books to other numbers, all in one action that can be undone.
--
-- The page works out the new numbers and shows them first; what arrives here is exactly what the
-- librarian saw: p_moves [{"id": 7, "code": "381.05"}]. Bound works follow their volume.
--   p_stamp      what the librarian was looking at: a newer change to one of the books stops the move
--   p_taken_ok   the librarian saw that some of the new numbers belong to other books
create function public.move_books(p_token text, p_stamp timestamptz, p_moves jsonb, p_note jsonb, p_taken_ok boolean default false)
returns jsonb
language plpgsql security definer set search_path = '' set statement_timeout = '60s' as $$
declare s app.sessions := app.session_of(p_token); v_count integer; v_taken integer;
begin
  if s.role is distinct from 'librarian' then return '{"error":"unauthorized"}'; end if;
  if jsonb_typeof(p_moves) is distinct from 'array' or jsonb_array_length(p_moves) not between 1 and 5000 then
    return '{"error":"bad_request"}';
  end if;
  v_count := jsonb_array_length(p_moves);
  perform pg_advisory_xact_lock(7201);
  if v_count <> (select count(distinct m.id) from jsonb_to_recordset(p_moves) as m(id integer, code text) where m.code is not null) then
    return '{"error":"bad_request"}';
  end if;
  -- Every one is a book that stands on the shelf, unchanged since it was shown, with the same bound works
  if v_count <> (select count(*) from jsonb_to_recordset(p_moves) as m(id integer, code text)
                 join public.books b on b.id = m.id and b.deleted_at is null and b.parent_id is null)
     or p_stamp is null
     or exists (select 1 from jsonb_to_recordset(p_moves) as m(id integer, code text)
                join public.books b on (b.id = m.id or b.parent_id = m.id) and b.updated_at > p_stamp) then
    return '{"error":"stale_books"}';
  end if;
  select count(distinct m.code) into v_taken from jsonb_to_recordset(p_moves) as m(id integer, code text)
  join public.books x on x.code = m.code and x.parent_id is null and x.deleted_at is null
  where not exists (select 1 from jsonb_to_recordset(p_moves) as y(id integer, code text) where y.id = x.id);
  if v_taken > 0 and not coalesce(p_taken_ok, false) then return jsonb_build_object('taken', v_taken); end if;

  perform app.begin_action(s, 'move_books', jsonb_build_object('count', v_count,
    'from', left(p_note ->> 'from', 10), 'to', left(p_note ->> 'to', 10), 'target', left(p_note ->> 'target', 10)));
  update public.books b set code = m.code, section = left(m.code, 1)::smallint, subsection = substr(m.code, 2, 2)::smallint
  from jsonb_to_recordset(p_moves) as m(id integer, code text)
  where (b.id = m.id or b.parent_id = m.id) and b.deleted_at is null and b.code is distinct from m.code;
  return jsonb_build_object('moved', v_count);
exception when data_exception or integrity_constraint_violation then return '{"error":"bad_request"}';
end $$;
revoke all on function public.move_books(text, timestamptz, jsonb, jsonb, boolean) from public;
grant execute on function public.move_books(text, timestamptz, jsonb, jsonb, boolean) to anon, authenticated;

-- Undo knows how to put books back already (app.undo_catalog); it only has to accept this action too.
do $$
declare v_old text := pg_get_functiondef('app.undo_catalog(text,bigint)'::regprocedure); v_new text;
begin
  v_new := replace(v_old, '''edit_book'', ''remove_book'')', '''edit_book'', ''remove_book'', ''move_books'')');
  if v_new = v_old then raise exception 'undo_catalog is not as expected'; end if;
  execute v_new;
end $$;
