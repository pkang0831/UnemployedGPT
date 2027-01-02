-- Request limits that hold across every server (docs/cost-accounting.md).
-- Until now the per-minute limit and "one reply in progress per person" were
-- kept in each server's memory. reserve_reply now checks both under the same
-- lock as the money: reply_rate counts each person's and each network
-- address's requests per UTC minute, and a reservation says whose request it
-- is, so a second request of the same person is 'busy' until the first is
-- settled.

alter table public.reply_reservations add column person_key text;
create index reply_reservations_person_idx
  on public.reply_reservations (person_key, created_at);

create table public.reply_rate (
  rate_key text not null,
  minute timestamptz not null,
  count integer not null check (count > 0),
  primary key (rate_key, minute)
);
alter table public.reply_rate enable row level security;
revoke all on table public.reply_rate from anon, authenticated;

-- The reservation of the 10-argument reserve_reply, after two more checks:
-- p_rate_keys[1] is the person (account or browser), any later key a network
-- address, each with its requests-per-minute limit in p_rate_limits. Returns
-- 'busy' while that person has a request in progress (a reservation of the
-- last 30 seconds: a request times out after 15), 'rate_limited' when a key
-- used its minute, else the 10-argument function's answer. Only requests that
-- go to Claude are counted. The 10-argument function stays for servers
-- deployed before this migration.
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
  p_enforce_budgets boolean,
  p_rate_keys text[],
  p_rate_limits integer[]
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  this_minute timestamptz := date_trunc('minute', now());
  key_count integer := coalesce(array_length(p_rate_keys, 1), 0);
  key_index integer;
  used_this_minute integer;
  answer text;
begin
  if key_count = 0 or key_count <> coalesce(array_length(p_rate_limits, 1), 0) then
    raise exception 'Each rate key needs one limit';
  end if;
  perform pg_advisory_xact_lock(hashtext('public.reply_money'));

  if exists (
    select 1 from public.reply_reservations
    where person_key = p_rate_keys[1] and created_at >= now() - interval '30 seconds'
  ) then
    return 'busy';
  end if;
  for key_index in 1 .. key_count loop
    select count into used_this_minute from public.reply_rate
    where rate_key = p_rate_keys[key_index] and minute = this_minute;
    if coalesce(used_this_minute, 0) >= p_rate_limits[key_index] then
      return 'rate_limited';
    end if;
  end loop;

  answer := public.reserve_reply(
    p_request_id, p_user_id, p_subjects, p_limits,
    p_reserved_cost_nano_usd, p_held_credit_nano_usd,
    p_free_day_budget_nano_usd, p_total_day_budget_nano_usd,
    p_total_month_budget_nano_usd, p_enforce_budgets
  );
  if answer in ('free', 'credits') then
    update public.reply_reservations
    set person_key = p_rate_keys[1]
    where request_id = p_request_id;
    insert into public.reply_rate (rate_key, minute, count)
    select rate_key, this_minute, 1 from unnest(p_rate_keys) as keys (rate_key)
    on conflict (rate_key, minute) do update set count = public.reply_rate.count + 1;
    delete from public.reply_rate where minute < this_minute - interval '1 minute';
  end if;
  return answer;
end;
$$;

revoke execute on function public.reserve_reply(
  uuid, uuid, text[], integer[], bigint, bigint, bigint, bigint, bigint, boolean,
  text[], integer[]
) from public, anon, authenticated;
grant execute on function public.reserve_reply(
  uuid, uuid, text[], integer[], bigint, bigint, bigint, bigint, bigint, boolean,
  text[], integer[]
) to service_role;

-- Share links per browser per hour, counted in the table so every server
-- sees the same number. create_share counts and stores in one transaction,
-- one request per browser at a time, so parallel requests cannot all pass
-- the count. Deleted links still count. Returns 'created' or 'rate_limited'.
create index shared_conversations_creator_idx
  on public.shared_conversations (creator_visitor_key, created_at);

create function public.create_share(
  p_share_id text,
  p_delete_key_hash text,
  p_expires_at timestamptz,
  p_creator_visitor_key text,
  p_creator_user_id uuid,
  p_language text,
  p_scope text,
  p_turns jsonb,
  p_links_per_hour integer
)
returns text
language plpgsql
set search_path = ''
as $$
declare
  links_this_hour integer;
begin
  if p_creator_visitor_key is null or p_links_per_hour is null then
    raise exception 'A browser and a per-hour limit are needed';
  end if;
  perform pg_advisory_xact_lock(
    hashtext('public.create_share:' || p_creator_visitor_key));
  select count(*) into links_this_hour
  from public.shared_conversations
  where creator_visitor_key = p_creator_visitor_key
    and created_at > now() - interval '1 hour';
  if links_this_hour >= p_links_per_hour then
    return 'rate_limited';
  end if;
  insert into public.shared_conversations (share_id, delete_key_hash, expires_at,
    creator_visitor_key, creator_user_id, language, scope, turns)
  values (p_share_id, p_delete_key_hash, p_expires_at, p_creator_visitor_key,
    p_creator_user_id, p_language, p_scope, p_turns);
  return 'created';
end;
$$;

revoke execute on function public.create_share(
  text, text, timestamptz, text, uuid, text, text, jsonb, integer
) from public, anon, authenticated;
grant execute on function public.create_share(
  text, text, timestamptz, text, uuid, text, text, jsonb, integer
) to service_role;
