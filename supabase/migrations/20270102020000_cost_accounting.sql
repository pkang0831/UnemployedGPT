-- Cost accounting and guardrails (docs/cost-accounting.md). Money is integer
-- nano-US-dollars like the rest of the schema. Only the Railway server reads
-- and writes these tables (service_role); RLS is on with no policies and the
-- anon and authenticated roles have no grants.
--
-- Every Claude request goes through two calls:
--   reserve_reply  before the request: checks the kill switch and the budgets,
--                  takes a free reply or holds credits, and records a
--                  reservation of the request's worst-case cost.
--   settle_reply   after it: records what it really cost, charges credits for
--                  a shown reply (never below zero), drops the reservation and
--                  reports budget thresholds crossed.
-- take_free_call and spend_credits stay for servers still running older code.

-- The kill switch: one row. With claude_enabled false every chat answers
-- locally, from the next request on.
create table public.cost_controls (
  id smallint primary key default 1 check (id = 1),
  claude_enabled boolean not null default true,
  updated_at timestamptz not null default now()
);
insert into public.cost_controls (id) values (1);

-- A Claude request between reserve_reply and settle_reply. held_credit is
-- credit set aside so two requests of one user cannot spend it twice.
-- Reservations older than 15 minutes are dead (a request times out after
-- 15 seconds) and no longer count.
create table public.reply_reservations (
  request_id uuid primary key,
  user_id uuid references auth.users (id) on delete cascade,
  funding text not null check (funding in ('free', 'credits')),
  reserved_cost_nano_usd bigint not null check (reserved_cost_nano_usd >= 0),
  held_credit_nano_usd bigint not null default 0 check (held_credit_nano_usd >= 0),
  created_at timestamptz not null default now()
);
create index reply_reservations_created_idx on public.reply_reservations (created_at);

-- One row per Claude request, whether or not its reply was shown. Token counts
-- and cost are null when Anthropic reported no usage (a timeout or an error);
-- cost is also null when the usage could not be priced. discrepancy says why.
create table public.usage_records (
  request_id uuid primary key,
  created_at timestamptz not null default now(),
  user_id uuid references auth.users (id) on delete set null,
  -- SHA-256 of the visitor cookie, for requests without login.
  visitor_key text check (visitor_key ~ '^[0-9a-f]{64}$'),
  chat_id text check (chat_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  turn_id text check (turn_id ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  funding text not null check (funding in ('free', 'credits')),
  outcome text not null check (outcome ~ '^[a-z_]{1,32}$'),
  http_status smallint,
  requested_model text not null check (char_length(requested_model) <= 64),
  answered_model text check (char_length(answered_model) <= 64),
  prompt_version text not null check (char_length(prompt_version) <= 64),
  pricing_version text not null check (char_length(pricing_version) <= 64),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cache_write_5m_tokens integer check (cache_write_5m_tokens >= 0),
  cache_write_1h_tokens integer check (cache_write_1h_tokens >= 0),
  cache_read_tokens integer check (cache_read_tokens >= 0),
  provider_cost_nano_usd bigint check (provider_cost_nano_usd >= 0),
  customer_charge_nano_usd bigint not null default 0
    check (customer_charge_nano_usd >= 0),
  -- The part of the price a user's balance could not cover. The last reply
  -- of a balance is allowed and the balance stops at zero; we absorb this.
  absorbed_nano_usd bigint not null default 0 check (absorbed_nano_usd >= 0),
  reserved_cost_nano_usd bigint not null check (reserved_cost_nano_usd >= 0),
  discrepancy text check (discrepancy ~ '^[a-z_]{1,40}$'),
  latency_ms integer check (latency_ms >= 0)
);
create index usage_records_created_idx on public.usage_records (created_at);
create index usage_records_user_idx
  on public.usage_records (user_id, created_at) where user_id is not null;
create index usage_records_visitor_idx
  on public.usage_records (visitor_key, created_at) where visitor_key is not null;
create index usage_records_chat_idx
  on public.usage_records (chat_id) where chat_id is not null;

-- A charge belongs to one request, so settling twice charges once.
alter table public.credit_ledger add column request_id uuid unique;

-- Budget thresholds already reported, once per budget, period and step.
create table public.budget_alerts (
  budget text not null check (budget in ('free_day', 'total_day', 'total_month')),
  period_start date not null,
  percent smallint not null check (percent in (50, 75, 90, 100)),
  spent_nano_usd bigint not null,
  limit_nano_usd bigint not null,
  created_at timestamptz not null default now(),
  primary key (budget, period_start, percent)
);

-- Monthly costs outside the Claude API (hosting, domain, email), entered by
-- the owner, for the contribution margin.
create table public.operating_expenses (
  id bigint generated always as identity primary key,
  month date not null check (extract(day from month) = 1),
  category text not null check (category ~ '^[a-z_]{1,40}$'),
  amount_nano_usd bigint not null check (amount_nano_usd >= 0),
  note text check (char_length(note) <= 200),
  created_at timestamptz not null default now()
);

alter table public.cost_controls enable row level security;
alter table public.reply_reservations enable row level security;
alter table public.usage_records enable row level security;
alter table public.budget_alerts enable row level security;
alter table public.operating_expenses enable row level security;
revoke all on table
  public.cost_controls,
  public.reply_reservations,
  public.usage_records,
  public.budget_alerts,
  public.operating_expenses
from anon, authenticated;
revoke all on sequence public.operating_expenses_id_seq from anon, authenticated;

-- What a budget has used: settled cost in the period plus live reservations.
-- p_free_only counts free replies only.
create function public.budget_used(p_since date, p_free_only boolean)
returns bigint
language sql
stable
set search_path = ''
as $$
  select
    coalesce((
      select sum(provider_cost_nano_usd) from public.usage_records
      where created_at >= p_since::timestamp at time zone 'utc'
        and (not p_free_only or funding = 'free')
    ), 0)
    + coalesce((
      select sum(reserved_cost_nano_usd) from public.reply_reservations
      where created_at >= now() - interval '15 minutes'
        and (not p_free_only or funding = 'free')
    ), 0)
$$;

-- Returns 'free' or 'credits' when the request may go to Claude, otherwise
-- why not: 'paused' (kill switch), 'budget' (a total budget is used up),
-- 'free_budget' (the user still has free replies but the site's free
-- allowance is used up; credits are not spent without the user expecting to
-- pay) or 'free_limit' (no free replies and no credit). Budgets are null when
-- not set and only block when p_enforce_budgets is true.
create function public.reserve_reply(
  p_request_id uuid,
  p_user_id uuid,
  p_subjects text[],
  p_limits integer[],
  p_reserved_cost_nano_usd bigint,
  p_held_credit_nano_usd bigint,
  p_free_day_budget_nano_usd bigint,
  p_total_day_budget_nano_usd bigint,
  p_total_month_budget_nano_usd bigint,
  p_enforce_budgets boolean
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  month_start date := date_trunc('month', now() at time zone 'utc')::date;
  subject_count integer := coalesce(array_length(p_subjects, 1), 0);
  subject_index integer;
  used_today integer;
  has_personal_room boolean := true;
  has_site_room boolean := true;
  free_budget_allows boolean := true;
  balance bigint;
  already_held bigint;
  available bigint;
begin
  if subject_count = 0 or subject_count <> coalesce(array_length(p_limits, 1), 0) then
    raise exception 'Each subject needs one limit';
  end if;
  if p_reserved_cost_nano_usd < 0 or p_held_credit_nano_usd < 0 then
    raise exception 'Reservations are not negative';
  end if;
  -- One reservation or settlement at a time across every server, so
  -- concurrent requests cannot pass a budget or spend the same credit together.
  perform pg_advisory_xact_lock(hashtext('public.reply_money'));

  if not (select claude_enabled from public.cost_controls where id = 1) then
    return 'paused';
  end if;
  delete from public.reply_reservations
  where created_at < now() - interval '15 minutes';

  if p_enforce_budgets and (
    public.budget_used(today, false) + p_reserved_cost_nano_usd >
      coalesce(p_total_day_budget_nano_usd, 9223372036854775807)
    or public.budget_used(month_start, false) + p_reserved_cost_nano_usd >
      coalesce(p_total_month_budget_nano_usd, 9223372036854775807)
  ) then
    return 'budget';
  end if;

  -- Free reply counts, as take_free_call keeps them. 'total' is the site's
  -- count; every other subject is the person's own (account, browser or
  -- network address).
  for subject_index in 1 .. subject_count loop
    insert into public.daily_usage (subject, day)
    values (p_subjects[subject_index], today)
    on conflict (subject, day) do nothing;
    if found then
      delete from public.daily_usage where day < today - 2;
    end if;
    select count into used_today
    from public.daily_usage
    where subject = p_subjects[subject_index] and day = today
    for update;
    if used_today >= p_limits[subject_index] then
      if p_subjects[subject_index] = 'total' then
        has_site_room := false;
      else
        has_personal_room := false;
      end if;
    end if;
  end loop;

  if p_enforce_budgets and p_free_day_budget_nano_usd is not null then
    free_budget_allows := public.budget_used(today, true) + p_reserved_cost_nano_usd
      <= p_free_day_budget_nano_usd;
  end if;

  if has_personal_room and has_site_room and free_budget_allows then
    update public.daily_usage
    set count = count + 1
    where day = today and subject = any (p_subjects);
    insert into public.reply_reservations
      (request_id, user_id, funding, reserved_cost_nano_usd)
    values (p_request_id, p_user_id, 'free', p_reserved_cost_nano_usd);
    return 'free';
  end if;
  if has_personal_room then
    return 'free_budget';
  end if;

  if p_user_id is not null then
    select balance_nano_usd into balance
    from public.credit_balances where user_id = p_user_id
    for update;
    select coalesce(sum(held_credit_nano_usd), 0) into already_held
    from public.reply_reservations where user_id = p_user_id;
    available := coalesce(balance, 0) - already_held;
    if available > 0 then
      insert into public.reply_reservations
        (request_id, user_id, funding, reserved_cost_nano_usd, held_credit_nano_usd)
      values (
        p_request_id, p_user_id, 'credits', p_reserved_cost_nano_usd,
        least(p_held_credit_nano_usd, available)
      );
      return 'credits';
    end if;
  end if;
  return 'free_limit';
end;
$$;

-- Records one Claude request and, for a shown reply paid with credits, charges
-- its price: at most the balance, so the balance stops at zero and the rest is
-- recorded as absorbed. Returns { creditsNanoUsd, alerts }: the balance after
-- a credit request (else null) and the budget thresholds this request crossed
-- for the first time. A request settled twice is recorded and charged once.
create function public.settle_reply(
  p_request_id uuid,
  p_user_id uuid,
  p_visitor_key text,
  p_chat_id text,
  p_turn_id text,
  p_funding text,
  p_outcome text,
  p_http_status integer,
  p_requested_model text,
  p_answered_model text,
  p_prompt_version text,
  p_pricing_version text,
  p_input_tokens integer,
  p_output_tokens integer,
  p_cache_write_5m_tokens integer,
  p_cache_write_1h_tokens integer,
  p_cache_read_tokens integer,
  p_provider_cost_nano_usd bigint,
  p_price_nano_usd bigint,
  p_reply_shown boolean,
  p_discrepancy text,
  p_latency_ms integer,
  p_free_day_budget_nano_usd bigint,
  p_total_day_budget_nano_usd bigint,
  p_total_month_budget_nano_usd bigint
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  month_start date := date_trunc('month', now() at time zone 'utc')::date;
  reserved_cost bigint := 0;
  balance bigint;
  charge bigint := 0;
  absorbed bigint := 0;
  discrepancy text := p_discrepancy;
  new_balance bigint;
  alerts jsonb := '[]'::jsonb;
  budget_name text;
  budget_start date;
  budget_limit bigint;
  budget_spent bigint;
  step smallint;
begin
  -- The same lock as reserve_reply: concurrent settlements would each miss
  -- the other's cost and could both skip a budget alert.
  perform pg_advisory_xact_lock(hashtext('public.reply_money'));
  if exists (select 1 from public.usage_records where request_id = p_request_id) then
    return jsonb_build_object('creditsNanoUsd', null, 'alerts', alerts);
  end if;
  select reserved_cost_nano_usd into reserved_cost
  from public.reply_reservations where request_id = p_request_id
  for update;
  if not found then
    reserved_cost := 0;
    discrepancy := coalesce(discrepancy, 'reservation_missing');
  end if;
  if p_provider_cost_nano_usd > reserved_cost and reserved_cost > 0 then
    discrepancy := coalesce(discrepancy, 'exceeded_reservation');
  end if;

  if p_funding = 'credits' and p_user_id is not null then
    select balance_nano_usd into balance
    from public.credit_balances where user_id = p_user_id
    for update;
    balance := coalesce(balance, 0);
    if p_reply_shown and p_price_nano_usd is not null then
      charge := least(p_price_nano_usd, greatest(balance, 0));
      absorbed := p_price_nano_usd - charge;
      if absorbed > 0 then
        discrepancy := coalesce(discrepancy, 'charge_capped');
      end if;
      if charge > 0 then
        insert into public.credit_ledger
          (user_id, kind, amount_nano_usd, model, input_tokens, output_tokens,
           request_id)
        values
          (p_user_id, 'usage', -charge, coalesce(p_answered_model, p_requested_model),
           p_input_tokens, p_output_tokens, p_request_id);
        update public.credit_balances
        set balance_nano_usd = balance_nano_usd - charge, updated_at = now()
        where user_id = p_user_id;
      end if;
    elsif p_reply_shown then
      -- Shown but not priceable: not charged, and not guessed.
      discrepancy := coalesce(discrepancy, 'unpriced');
    end if;
    new_balance := balance - charge;
  end if;

  insert into public.usage_records (
    request_id, user_id, visitor_key, chat_id, turn_id, funding, outcome,
    http_status, requested_model, answered_model, prompt_version, pricing_version,
    input_tokens, output_tokens, cache_write_5m_tokens, cache_write_1h_tokens,
    cache_read_tokens, provider_cost_nano_usd, customer_charge_nano_usd,
    absorbed_nano_usd, reserved_cost_nano_usd, discrepancy, latency_ms
  ) values (
    p_request_id, p_user_id, p_visitor_key, p_chat_id, p_turn_id, p_funding,
    p_outcome, p_http_status, p_requested_model, p_answered_model,
    p_prompt_version, p_pricing_version, p_input_tokens, p_output_tokens,
    p_cache_write_5m_tokens, p_cache_write_1h_tokens, p_cache_read_tokens,
    p_provider_cost_nano_usd, charge, absorbed, reserved_cost, discrepancy,
    p_latency_ms
  );
  delete from public.reply_reservations where request_id = p_request_id;

  -- Budget thresholds, each reported once per period.
  for budget_name, budget_start, budget_limit in
    select * from (values
      ('free_day', today, p_free_day_budget_nano_usd),
      ('total_day', today, p_total_day_budget_nano_usd),
      ('total_month', month_start, p_total_month_budget_nano_usd)
    ) as budgets (name, since, amount)
    where amount is not null and amount > 0
  loop
    select coalesce(sum(provider_cost_nano_usd), 0) into budget_spent
    from public.usage_records
    where created_at >= budget_start::timestamp at time zone 'utc'
      and (budget_name <> 'free_day' or funding = 'free');
    foreach step in array array[50, 75, 90, 100]::smallint[] loop
      if budget_spent * 100 >= budget_limit * step then
        insert into public.budget_alerts
          (budget, period_start, percent, spent_nano_usd, limit_nano_usd)
        values (budget_name, budget_start, step, budget_spent, budget_limit)
        on conflict do nothing;
        if found then
          alerts := alerts || jsonb_build_object(
            'budget', budget_name, 'percent', step,
            'spentNanoUsd', budget_spent, 'limitNanoUsd', budget_limit);
        end if;
      end if;
    end loop;
  end loop;

  return jsonb_build_object('creditsNanoUsd', new_balance, 'alerts', alerts);
end;
$$;

revoke execute on function public.budget_used(date, boolean)
from public, anon, authenticated;
revoke execute on function public.reserve_reply(
  uuid, uuid, text[], integer[], bigint, bigint, bigint, bigint, bigint, boolean
) from public, anon, authenticated;
revoke execute on function public.settle_reply(
  uuid, uuid, text, text, text, text, text, integer, text, text, text, text,
  integer, integer, integer, integer, integer, bigint, bigint, boolean, text,
  integer, bigint, bigint, bigint
) from public, anon, authenticated;
grant execute on function public.budget_used(date, boolean) to service_role;
grant execute on function public.reserve_reply(
  uuid, uuid, text[], integer[], bigint, bigint, bigint, bigint, bigint, boolean
) to service_role;
grant execute on function public.settle_reply(
  uuid, uuid, text, text, text, text, text, integer, text, text, text, text,
  integer, integer, integer, integer, integer, bigint, bigint, boolean, text,
  integer, bigint, bigint, bigint
) to service_role;
