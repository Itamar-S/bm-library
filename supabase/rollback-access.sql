-- Emergency only: lets the old mapping page save again, without a code, as it did before stage 0.
-- Touches permissions, never the shelf data.
grant insert on public.shelf_submissions to anon, authenticated;
create policy insert_subs on public.shelf_submissions for insert to anon, authenticated with check (true);
