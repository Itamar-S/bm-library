-- The catalog also says which books are rare: they stand in a locked cabinet, not on the mapped shelves.
create or replace function public.catalog(p_since timestamptz default null) returns json
language sql stable security definer set search_path = '' set statement_timeout = '20s' as $$
  select json_build_object(
    'stamp', (select max(updated_at) from public.books),
    'total', (select count(*) from public.books where deleted_at is null and code is not null),
    'gone', case when p_since is null then '[]'::json else (
      select coalesce(json_agg(id::text), '[]') from public.books
      where updated_at > p_since and (deleted_at is not null or code is null)) end,
    'rows', (select coalesce(json_agg(json_strip_nulls(json_build_object(
        'id', b.id::text,
        'code', b.code,
        'title', b.title,
        'author', nullif(a.author, ''),
        'nickname', case when position(b.nickname in a.author) = 0 then b.nickname end,
        'contributors', b.contributors,
        'in_book', b.in_book,
        'publisher', b.publisher,
        'city', b.city,
        'year', b.year,
        'notes', b.notes,
        'vols', case when b.vols > 1 then b.vols end,
        'copies', case when b.copies > 1 then b.copies end,
        'rare', case when b.rare then true end,
        'parent', b.parent_id::text,
        'alias', case when b.alias then true end)) order by b.id), '[]')
      from public.books b
      cross join lateral (select concat_ws(' ', b.honorific, b.first_name, b.family) as author) a
      where b.deleted_at is null and b.code is not null and (p_since is null or b.updated_at > p_since)));
$$;
