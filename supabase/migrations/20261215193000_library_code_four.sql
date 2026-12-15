-- The library code may be four digits. The librarian's password still needs six characters.
create or replace function app.set_code(p_kind text, p_code text) returns void
language plpgsql set search_path = '' as $$
begin
  if p_kind not in ('library', 'librarian') then raise exception 'unknown kind'; end if;
  if length(trim(coalesce(p_code, ''))) < (case p_kind when 'librarian' then 6 else 4 end)
     or octet_length(trim(p_code)) > 72 then
    raise exception 'code length';
  end if;
  insert into app.secrets (kind, hash)
  values (p_kind, extensions.crypt(trim(p_code), extensions.gen_salt('bf', 10)))
  on conflict (kind) do update set hash = excluded.hash, updated_at = now();
end $$;
