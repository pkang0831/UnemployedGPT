-- Finds the user behind a login cookie: the session row with this token hash,
-- if it has not expired, and the user's email from auth.users. It runs as its
-- owner so it can read auth.users; only the server (service_role) may call it.
create function public.find_session_user(p_token_hash text)
returns table (user_id uuid, email text)
language sql
stable
security definer
set search_path = ''
as $$
  select sessions.user_id, users.email::text
  from public.sessions
  join auth.users on users.id = sessions.user_id
  where sessions.token_hash = p_token_hash
    and sessions.expires_at > now()
$$;

revoke execute on function public.find_session_user(text)
from public, anon, authenticated;
grant execute on function public.find_session_user(text) to service_role;
