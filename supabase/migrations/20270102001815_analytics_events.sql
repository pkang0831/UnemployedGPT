-- Usage stats (docs/analytics-events.md). Only the Railway server writes and
-- reads them, with the secret key. RLS is on with no policies and the anon and
-- authenticated roles have no grants, like every other table here.

-- One event from the page. event_id comes from the page and is the primary
-- key, so an event sent twice is stored once. No column holds text the user
-- typed: properties only takes what dist/analytics-schema.js allows, and the
-- server checks that before inserting.
create table public.analytics_events (
  event_id text primary key
    check (event_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  schema_version smallint not null check (schema_version >= 1),
  event_type text not null check (event_type ~ '^[a-z_]{1,40}$'),
  -- The page's clock; received_at is the server's.
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  -- SHA-256 of the browser's visitor cookie, the same cookie that counts free
  -- replies. Never the cookie itself, an address or a user agent.
  visitor_key text not null check (visitor_key ~ '^[0-9a-f]{64}$'),
  -- Kept when the account is deleted, without the account.
  user_id uuid references auth.users (id) on delete set null,
  session_id text not null check (session_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  chat_id text check (chat_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  turn_id text check (turn_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  app_version text not null check (char_length(app_version) between 1 and 80),
  ui_language text not null check (ui_language in ('en', 'ko')),
  -- The owner's own use, and self-declared crawlers and scripted browsers.
  -- Kept and flagged rather than dropped, so exclusions can be counted.
  is_internal boolean not null default false,
  is_bot boolean not null default false,
  properties jsonb not null default '{}'::jsonb
    check (jsonb_typeof(properties) = 'object' and pg_column_size(properties) < 4096)
);
create index analytics_events_occurred_idx on public.analytics_events (occurred_at);
create index analytics_events_type_occurred_idx
  on public.analytics_events (event_type, occurred_at);
create index analytics_events_visitor_idx
  on public.analytics_events (visitor_key, occurred_at);
create index analytics_events_user_idx
  on public.analytics_events (user_id, occurred_at) where user_id is not null;

-- A browser (visitor_key) that was used by an account, noted while logged in.
-- It joins what the browser did before login to the account.
create table public.identity_links (
  visitor_key text not null check (visitor_key ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  first_linked_at timestamptz not null default now(),
  primary key (visitor_key, user_id)
);
create index identity_links_user_idx on public.identity_links (user_id);

alter table public.analytics_events enable row level security;
alter table public.identity_links enable row level security;
revoke all on table public.analytics_events, public.identity_links
from anon, authenticated;

-- Deletes usage stats older than p_keep_days and returns how many went.
create function public.delete_old_analytics_events(p_keep_days integer)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  deleted_count integer;
begin
  if p_keep_days is null or p_keep_days < 1 then
    raise exception 'Keep at least one day';
  end if;
  delete from public.analytics_events
  where occurred_at < now() - make_interval(days => p_keep_days);
  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

revoke execute on function public.delete_old_analytics_events(integer)
from public, anon, authenticated;
grant execute on function public.delete_old_analytics_events(integer)
to service_role;
