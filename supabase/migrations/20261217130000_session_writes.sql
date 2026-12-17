-- Every call wrote the time to its session, so calls made together from one device waited for each
-- other: a name list stood in line behind the whole catalog. Now the time is written at most once a
-- minute, and a call that finds another one writing it does not wait.

create or replace function app.session_of(p_token text) returns app.sessions
language plpgsql set search_path = '' as $$
declare s app.sessions;
begin
  select * into s from app.sessions
  where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256')
    and expires_at > now()
    and (role <> 'librarian' or last_seen > now() - interval '30 minutes');
  if s.last_seen < now() - interval '1 minute' then
    update app.sessions set last_seen = now()
    where id = (select id from app.sessions where id = s.id for update skip locked);
    s.last_seen := now();
  end if;
  return s;
end $$;
