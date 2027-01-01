-- Tables for accounts, credits, free-call counts and synced chat history.
--
-- Only the Railway server reads or writes them, with the secret key
-- (service_role). Row level security is on with no policies and the anon
-- and authenticated roles have no grants, so a browser holding the
-- publishable key cannot reach any row.

-- A login session. The cookie holds a random token; only its SHA-256 is kept.
create table public.sessions (
  token_hash text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index sessions_user_id_idx on public.sessions (user_id);

-- One saved turn of a logged-in user, mirroring a v2 turn in localStorage.
-- Serious-mode turns and temporary chats are never sent here.
create table public.chat_turns (
  user_id uuid not null references auth.users (id) on delete cascade,
  turn_id text not null check (char_length(turn_id) between 1 and 64),
  chat_id text not null check (char_length(chat_id) between 1 and 64),
  -- Null for turns migrated from storage v1, which had no time.
  created_at timestamptz,
  language text not null check (language in ('en', 'ko')),
  persona_id text not null check (char_length(persona_id) between 1 and 32),
  mood_id text not null check (char_length(mood_id) between 1 and 32),
  prompt text not null check (char_length(prompt) <= 1000),
  reply text not null check (char_length(reply) <= 2000),
  generator text not null check (generator in ('scripted', 'model', 'claude')),
  joke_id text check (char_length(joke_id) <= 64),
  retry_of_turn_id text check (char_length(retry_of_turn_id) <= 64),
  vote text check (vote in ('funny', 'meh')),
  updated_at timestamptz not null default now(),
  primary key (user_id, turn_id)
);
create index chat_turns_user_created_idx
  on public.chat_turns (user_id, created_at desc);

-- Money is kept in integer nano-US-dollars (1 USD = 1,000,000,000), the unit
-- the usage meter already uses, so no amount is ever rounded.
create table public.credit_balances (
  user_id uuid primary key references auth.users (id) on delete cascade,
  balance_nano_usd bigint not null default 0,
  updated_at timestamptz not null default now()
);

-- Every change to a balance: a purchase or refund from Stripe, or the cost of
-- one Claude reply. Positive amounts add credit, negative amounts spend it.
create table public.credit_ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('purchase', 'usage', 'refund', 'adjustment')),
  amount_nano_usd bigint not null,
  -- Unique so a repeated Stripe webhook can never grant the same purchase twice.
  stripe_checkout_session_id text unique,
  model text,
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  created_at timestamptz not null default now()
);
create index credit_ledger_user_created_idx
  on public.credit_ledger (user_id, created_at desc);

-- Free Claude replies counted per UTC day. subject is 'total', 'user:<uuid>',
-- 'browser:<sha256>' or 'ip:<sha256>'; raw browser ids and IPs are not stored.
create table public.daily_usage (
  subject text not null check (char_length(subject) between 1 and 80),
  day date not null,
  count integer not null default 0 check (count >= 0),
  primary key (subject, day)
);

alter table public.sessions enable row level security;
alter table public.chat_turns enable row level security;
alter table public.credit_balances enable row level security;
alter table public.credit_ledger enable row level security;
alter table public.daily_usage enable row level security;

revoke all on table
  public.sessions,
  public.chat_turns,
  public.credit_balances,
  public.credit_ledger,
  public.daily_usage
from anon, authenticated;
revoke all on sequence public.credit_ledger_id_seq from anon, authenticated;
