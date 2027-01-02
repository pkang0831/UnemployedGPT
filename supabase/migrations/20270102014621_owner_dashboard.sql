-- The owner dashboard's numbers (docs/dashboard-metrics.md). Only the Railway
-- server calls these, for an account listed in OWNER_USER_IDS. The functions
-- return counts and sums; the page turns them into rates and shows both.
-- Dates are UTC days: a range is [p_from, p_to).

-- Usage-stats events that count: no self-declared bots, nothing from the
-- owner's accounts, nothing from a browser those accounts ever used.
create function public.dashboard_clean_events(p_owner_ids uuid[])
returns setof public.analytics_events
language sql
stable
set search_path = ''
as $$
  select events.*
  from public.analytics_events events
  where not events.is_bot
    and not events.is_internal
    and (events.user_id is null or not events.user_id = any (p_owner_ids))
    and events.visitor_key not in (
      select links.visitor_key from public.identity_links links
      where links.user_id = any (p_owner_ids)
    )
$$;

-- Each browser's first event and first-touch source: the UTM source of its
-- first landing, else the referring host, else 'direct'; 'unknown' when no
-- landing was recorded.
create function public.dashboard_visitors(p_owner_ids uuid[])
returns table (visitor_key text, first_seen_at timestamptz, source text)
language sql
stable
set search_path = ''
as $$
  with firsts as (
    select events.visitor_key, min(events.occurred_at) as first_seen_at
    from public.dashboard_clean_events(p_owner_ids) events
    group by events.visitor_key
  ),
  first_landings as (
    select distinct on (events.visitor_key)
      events.visitor_key,
      coalesce(events.properties ->> 'utmSource',
        events.properties ->> 'referrerHost', 'direct') as source
    from public.dashboard_clean_events(p_owner_ids) events
    where events.event_type = 'landing_viewed'
    order by events.visitor_key, events.occurred_at
  )
  select firsts.visitor_key, firsts.first_seen_at,
    coalesce(first_landings.source, 'unknown')
  from firsts
  left join first_landings on first_landings.visitor_key = firsts.visitor_key
$$;

-- Clean events of browsers that match the language and source filters (null
-- is any), at any time. Callers pick the time window.
create function public.dashboard_events(
  p_owner_ids uuid[], p_language text, p_source text
)
returns setof public.analytics_events
language sql
stable
set search_path = ''
as $$
  select events.*
  from public.dashboard_clean_events(p_owner_ids) events
  join public.dashboard_visitors(p_owner_ids) visitors
    on visitors.visitor_key = events.visitor_key
  where (p_language is null or events.ui_language = p_language)
    and (p_source is null or visitors.source = p_source)
$$;

-- Everything the dashboard shows, as counts and sums in nano-US-dollars.
-- Persona, model and prompt filters apply to reply-level numbers only.
create function public.owner_dashboard(
  p_from date,
  p_to date,
  p_owner_ids uuid[],
  p_language text,
  p_source text,
  p_persona text,
  p_model text,
  p_prompt text
)
returns jsonb
language plpgsql
stable
-- Runs as its owner to read auth.users (account sign-up dates).
security definer
set search_path = ''
as $$
declare
  range_start timestamptz := p_from::timestamp at time zone 'utc';
  range_end timestamptz := p_to::timestamp at time zone 'utc';
  today date := (now() at time zone 'utc')::date;
  month_start date := date_trunc('month', now() at time zone 'utc')::date;
  acquisition jsonb;
  engagement jsonb;
  retention jsonb;
  humor jsonb;
  monetization jsonb;
  costs jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > 400 then
    raise exception 'A range is 1 to 400 days';
  end if;

  -- Acquisition: browsers seen in the range, new ones by first-touch source.
  with range_events as (
    select * from public.dashboard_events(p_owner_ids, p_language, p_source)
    where occurred_at >= range_start and occurred_at < range_end
  ),
  seen as (select distinct visitor_key from range_events),
  newcomers as (
    select seen.visitor_key, visitors.source
    from seen
    join public.dashboard_visitors(p_owner_ids) visitors using (visitor_key)
    where visitors.first_seen_at >= range_start and visitors.first_seen_at < range_end
  )
  select jsonb_build_object(
    'uniqueVisitors', (select count(*) from seen),
    'newVisitors', (select count(*) from newcomers),
    'returningVisitors', (select count(*) from seen) - (select count(*) from newcomers),
    'newAccounts', (
      select count(*) from auth.users users
      where users.created_at >= range_start and users.created_at < range_end
        and not users.id = any (p_owner_ids)
    ),
    'sources', coalesce((
      select jsonb_agg(jsonb_build_object('source', source, 'newVisitors', newcomer_count)
        order by newcomer_count desc, source)
      from (select source, count(*) as newcomer_count from newcomers group by source) grouped
    ), '[]'::jsonb)
  ) into acquisition;

  -- Engagement. An active browser sent at least one message that day.
  with range_events as (
    select * from public.dashboard_events(p_owner_ids, p_language, p_source)
    where occurred_at >= range_start and occurred_at < range_end
  ),
  recent_messages as (
    select visitor_key, (occurred_at at time zone 'utc')::date as day
    from public.dashboard_events(p_owner_ids, p_language, p_source)
    where event_type = 'message_sent'
      and occurred_at >= (p_to - 30)::timestamp at time zone 'utc'
      and occurred_at < range_end
  ),
  range_days as (
    select generate_series(p_from, p_to - 1, interval '1 day')::date as day
  ),
  daily_actives as (
    select range_days.day, count(distinct messages.visitor_key) as actives
    from range_days
    left join range_events messages
      on messages.event_type = 'message_sent'
      and (messages.occurred_at at time zone 'utc')::date = range_days.day
    group by range_days.day
  ),
  last_30_days as (
    select generate_series(p_to - 30, p_to - 1, interval '1 day')::date as day
  ),
  last_30_daily as (
    select last_30_days.day, count(distinct recent_messages.visitor_key) as actives
    from last_30_days
    left join recent_messages on recent_messages.day = last_30_days.day
    group by last_30_days.day
  ),
  sessions as (
    select session_id,
      count(*) filter (where event_type = 'message_sent') as message_count
    from range_events
    group by session_id
  ),
  gaps as (
    select session_id,
      extract(epoch from occurred_at - lag(occurred_at)
        over (partition by session_id order by occurred_at)) as gap_seconds
    from range_events
  ),
  -- Active time: gaps of up to 5 minutes between a session's events.
  durations as (
    select session_id,
      coalesce(sum(gap_seconds) filter (where gap_seconds <= 300), 0) as seconds
    from gaps
    group by session_id
  ),
  started_chats as (
    select distinct chat_id from range_events
    where event_type = 'conversation_started' and chat_id is not null
  ),
  chat_depths as (
    select started_chats.chat_id,
      coalesce(max((messages.properties ->> 'turnNumber')::integer), 0) as depth
    from started_chats
    left join public.dashboard_events(p_owner_ids, p_language, p_source) messages
      on messages.chat_id = started_chats.chat_id
      and messages.event_type = 'message_sent'
      and messages.occurred_at < range_end
    group by started_chats.chat_id
  ),
  newcomers as (
    select visitors.visitor_key
    from public.dashboard_visitors(p_owner_ids) visitors
    where visitors.first_seen_at >= range_start and visitors.first_seen_at < range_end
      and visitors.visitor_key in (select visitor_key from range_events)
  )
  select jsonb_build_object(
    'dauAverage', (select avg(actives) from daily_actives),
    'wau', (select count(distinct visitor_key) from recent_messages
      where day >= p_to - 7),
    'mau', (select count(distinct visitor_key) from recent_messages),
    'dauAverageLast30Days', (select avg(actives) from last_30_daily),
    'activeVisitors', (select count(distinct visitor_key) from range_events
      where event_type = 'message_sent'),
    'sessions', (select count(*) from sessions),
    'messagesPerSessionMedian', (select percentile_cont(0.5)
      within group (order by message_count) from sessions),
    'messagesPerSessionAverage', (select avg(message_count) from sessions),
    'sessionSecondsMedian', (select percentile_cont(0.5)
      within group (order by seconds) from durations),
    'sessionSecondsAverage', (select avg(seconds) from durations),
    'conversations', (select count(*) from chat_depths),
    'depthMedian', (select percentile_cont(0.5) within group (order by depth)
      from chat_depths),
    'depthP90', (select percentile_cont(0.9) within group (order by depth)
      from chat_depths),
    'reached3', (select count(*) from chat_depths where depth >= 3),
    'reached5', (select count(*) from chat_depths where depth >= 5),
    'reached10', (select count(*) from chat_depths where depth >= 10),
    'reached20', (select count(*) from chat_depths where depth >= 20),
    'newVisitors', (select count(*) from newcomers),
    'newVisitorsWhoSentAMessage', (
      select count(*) from newcomers
      where exists (
        select 1 from public.dashboard_events(p_owner_ids, p_language, p_source) m
        where m.visitor_key = newcomers.visitor_key
          and m.event_type = 'message_sent' and m.occurred_at < range_end
      )
    )
  ) into engagement;

  -- Retention: browsers first seen in the range that came back on exactly
  -- day 1, 7 or 30 after their first day. Only days that are over count.
  with cohort as (
    select visitors.visitor_key,
      (visitors.first_seen_at at time zone 'utc')::date as first_day
    from public.dashboard_visitors(p_owner_ids) visitors
    where visitors.first_seen_at >= range_start and visitors.first_seen_at < range_end
      -- Matching the filters within the range, as the acquisition numbers do.
      and visitors.visitor_key in (
        select visitor_key from public.dashboard_events(p_owner_ids, p_language, p_source)
        where occurred_at >= range_start and occurred_at < range_end
      )
  ),
  visit_days as (
    select distinct visitor_key, (occurred_at at time zone 'utc')::date as day
    from public.dashboard_events(p_owner_ids, p_language, p_source)
  )
  select jsonb_object_agg('day' || offsets.day_offset, jsonb_build_object(
    'eligible', (select count(*) from cohort
      where cohort.first_day + offsets.day_offset < today),
    'returned', (select count(*) from cohort
      where cohort.first_day + offsets.day_offset < today
        and exists (select 1 from visit_days
          where visit_days.visitor_key = cohort.visitor_key
            and visit_days.day = cohort.first_day + offsets.day_offset))
  ))
  from (values (1), (7), (30)) as offsets (day_offset)
  into retention;

  -- Humor, per shown reply (reply_received) in the range.
  with range_events as (
    select * from public.dashboard_events(p_owner_ids, p_language, p_source)
    where occurred_at >= range_start and occurred_at < range_end
  ),
  replies as (
    select turn_id, chat_id, ui_language, properties
    from range_events
    where event_type = 'reply_received' and turn_id is not null
      and (p_persona is null or properties ->> 'personaId' = p_persona)
      and (p_model is null or properties ->> 'modelId' = p_model)
      and (p_prompt is null or properties ->> 'promptVersion' = p_prompt)
  ),
  later_events as (
    select * from public.dashboard_events(p_owner_ids, p_language, p_source)
    where occurred_at >= range_start and occurred_at < range_end
      and turn_id in (select turn_id from replies)
  ),
  votes as (
    select turn_id, event_type, occurred_at from later_events
    where event_type in ('funny_vote', 'meh_vote', 'vote_removed')
  ),
  final_votes as (
    select distinct on (turn_id) turn_id, event_type from votes
    order by turn_id, occurred_at desc
  ),
  reply_facts as (
    select replies.*,
      coalesce(final_votes.event_type, 'none') as final_vote,
      exists (select 1 from votes where votes.turn_id = replies.turn_id) as voted,
      exists (select 1 from later_events copies
        where copies.turn_id = replies.turn_id
          and copies.event_type = 'reply_copied') as copied,
      exists (select 1 from public.dashboard_events(p_owner_ids, p_language, p_source) m
        where m.event_type = 'message_sent' and m.chat_id = replies.chat_id
          and (m.properties ->> 'turnNumber')::integer >
            (replies.properties ->> 'turnNumber')::integer
          and m.occurred_at < range_end) as continued
    from replies
    left join final_votes on final_votes.turn_id = replies.turn_id
  ),
  -- One row per group for the breakdowns.
  grouped as (
    select 'persona' as dimension, properties ->> 'personaId' as group_key, *
    from reply_facts
    union all
    select 'language', ui_language, * from reply_facts
    union all
    select 'model', concat_ws('/', properties ->> 'responseSource',
      properties ->> 'modelId', properties ->> 'promptVersion'), *
    from reply_facts
  )
  select jsonb_build_object(
    'replies', (select count(*) from reply_facts),
    'funnyReplies', (select count(*) from reply_facts where final_vote = 'funny_vote'),
    'mehReplies', (select count(*) from reply_facts where final_vote = 'meh_vote'),
    'votedReplies', (select count(*) from reply_facts where voted),
    'voteEvents', (select count(*) from votes),
    'copiedReplies', (select count(*) from reply_facts where copied),
    'continuedReplies', (select count(*) from reply_facts where continued),
    'regenerations', (select count(*) from range_events
      where event_type = 'reply_regenerated'
        and turn_id in (select turn_id from replies)),
    'shareDialogsOpened', (select count(*) from range_events
      where event_type = 'share_clicked'),
    'sharesCompleted', (select count(*) from range_events
      where event_type = 'share_completed'),
    'breakdown', coalesce((
      select jsonb_agg(jsonb_build_object(
        'dimension', dimension, 'group', group_key, 'replies', reply_count,
        'funny', funny_count, 'meh', meh_count, 'continued', continued_count)
        order by dimension, reply_count desc, group_key)
      from (
        select dimension, group_key, count(*) as reply_count,
          count(*) filter (where final_vote = 'funny_vote') as funny_count,
          count(*) filter (where final_vote = 'meh_vote') as meh_count,
          count(*) filter (where continued) as continued_count
        from grouped
        group by dimension, group_key
      ) rows
    ), '[]'::jsonb)
  ) into humor;

  -- Monetization from the credit ledger, not from page events. Test-mode
  -- Stripe sessions and the owner's accounts are left out.
  with purchases as (
    select ledger.user_id, ledger.amount_nano_usd, ledger.created_at
    from public.credit_ledger ledger
    where ledger.kind = 'purchase'
      and not ledger.user_id = any (p_owner_ids)
      and coalesce(ledger.stripe_checkout_session_id, '') not like 'cs_test_%'
      and ledger.created_at < range_end
  ),
  range_purchases as (
    select * from purchases where created_at >= range_start
  ),
  range_events as (
    select * from public.dashboard_events(p_owner_ids, p_language, p_source)
    where occurred_at >= range_start and occurred_at < range_end
  ),
  limit_hits as (
    select visitor_key, min(occurred_at) as first_hit_at
    from range_events where event_type = 'free_limit_reached'
    group by visitor_key
  ),
  buyers as (
    select user_id, count(*) as purchase_count from purchases group by user_id
  )
  select jsonb_build_object(
    'grossReceiptsNanoUsd', (select coalesce(sum(amount_nano_usd), 0) from range_purchases),
    'purchases', (select count(*) from range_purchases),
    'payers', (select count(distinct user_id) from range_purchases),
    'checkoutsStarted', (select count(*) from range_events
      where event_type = 'checkout_started'),
    'visitorsAtFreeLimit', (select count(*) from limit_hits),
    'visitorsAtFreeLimitWhoStartedCheckout', (
      select count(*) from limit_hits
      where exists (select 1 from range_events checkout
        where checkout.visitor_key = limit_hits.visitor_key
          and checkout.event_type = 'checkout_started'
          and checkout.occurred_at > limit_hits.first_hit_at)
    ),
    'buyersEver', (select count(*) from buyers),
    'repeatBuyersEver', (select count(*) from buyers where purchase_count >= 2),
    -- Payments and costs are not filtered, so the ratios that divide them use
    -- every active browser, whatever the language and source filters.
    'activeVisitorsAll', (
      select count(distinct visitor_key)
      from public.dashboard_clean_events(p_owner_ids)
      where event_type = 'message_sent'
        and occurred_at >= range_start and occurred_at < range_end
    ),
    'outstandingCreditsNanoUsd', (
      select coalesce(sum(greatest(balance_nano_usd, 0)), 0)
      from public.credit_balances
      where not user_id = any (p_owner_ids)
    ),
    'revenueByCohort', coalesce((
      select jsonb_agg(jsonb_build_object('cohort', cohort, 'payers', payer_count,
        'receiptsNanoUsd', receipts) order by cohort)
      from (
        select to_char(users.created_at at time zone 'utc', 'YYYY-MM') as cohort,
          count(distinct purchases.user_id) as payer_count,
          sum(purchases.amount_nano_usd) as receipts
        from purchases
        join auth.users users on users.id = purchases.user_id
        group by 1
      ) cohorts
    ), '[]'::jsonb)
  ) into monetization;

  -- Costs from usage_records: every Claude request, the owner's included,
  -- because that money is spent either way.
  with range_usage as (
    select * from public.usage_records
    where created_at >= range_start and created_at < range_end
  ),
  month_usage as (
    select * from public.usage_records
    where created_at >= month_start::timestamp at time zone 'utc'
  ),
  month_purchases as (
    select distinct ledger.user_id from public.credit_ledger ledger
    where ledger.kind = 'purchase'
      and ledger.created_at >= month_start::timestamp at time zone 'utc'
      and not ledger.user_id = any (p_owner_ids)
      and coalesce(ledger.stripe_checkout_session_id, '') not like 'cs_test_%'
  )
  select jsonb_build_object(
    'requests', (select count(*) from range_usage),
    'shownReplies', (select count(*) from range_usage where outcome = 'replied'),
    'providerCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0) from range_usage),
    'freeCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0)
      from range_usage where funding = 'free'),
    'paidCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0)
      from range_usage where funding = 'credits'),
    'recognizedRevenueNanoUsd', (select coalesce(sum(customer_charge_nano_usd), 0)
      from range_usage),
    'absorbedNanoUsd', (select coalesce(sum(absorbed_nano_usd), 0) from range_usage),
    'unpricedRequests', (select count(*) from range_usage
      where provider_cost_nano_usd is null),
    'todayCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0)
      from public.usage_records
      where created_at >= today::timestamp at time zone 'utc'),
    'month', jsonb_build_object(
      'start', month_start,
      'dayOfMonth', extract(day from today)::integer,
      'daysInMonth', extract(day from (month_start + interval '1 month' - interval '1 day'))::integer,
      'providerCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0) from month_usage),
      'freeCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0)
        from month_usage where funding = 'free'),
      'paidCostNanoUsd', (select coalesce(sum(provider_cost_nano_usd), 0)
        from month_usage where funding = 'credits'),
      'recognizedRevenueNanoUsd', (select coalesce(sum(customer_charge_nano_usd), 0)
        from month_usage),
      'payers', (select count(*) from month_purchases),
      -- Unfiltered, like the month's money it is compared with.
      'activeVisitors', (
        select count(distinct visitor_key)
        from public.dashboard_clean_events(p_owner_ids)
        where event_type = 'message_sent'
          and occurred_at >= month_start::timestamp at time zone 'utc'
      ),
      'operatingExpensesNanoUsd', (select coalesce(sum(amount_nano_usd), 0)
        from public.operating_expenses where month = month_start)
    ),
    'tokens', (
      select jsonb_build_object(
        'requests', count(*),
        'inputP50', percentile_cont(0.5) within group (order by input_tokens),
        'inputP90', percentile_cont(0.9) within group (order by input_tokens),
        'inputP99', percentile_cont(0.99) within group (order by input_tokens),
        'outputP50', percentile_cont(0.5) within group (order by output_tokens),
        'outputP90', percentile_cont(0.9) within group (order by output_tokens),
        'outputP99', percentile_cont(0.99) within group (order by output_tokens))
      from range_usage where input_tokens is not null
    ),
    'mostExpensive', coalesce((
      select jsonb_agg(row_to_json(top)) from (
        select created_at, answered_model as model, prompt_version, outcome, funding,
          input_tokens, output_tokens, provider_cost_nano_usd
        from range_usage where provider_cost_nano_usd is not null
        order by provider_cost_nano_usd desc, created_at desc
        limit 10
      ) top
    ), '[]'::jsonb),
    'byModelAndPrompt', coalesce((
      select jsonb_agg(jsonb_build_object('model', model, 'promptVersion', prompt_version,
        'requests', request_count, 'shownReplies', shown_count,
        'providerCostNanoUsd', cost) order by cost desc)
      from (
        select coalesce(answered_model, requested_model) as model, prompt_version,
          count(*) as request_count,
          count(*) filter (where outcome = 'replied') as shown_count,
          coalesce(sum(provider_cost_nano_usd), 0) as cost
        from range_usage group by 1, 2
      ) models
    ), '[]'::jsonb),
    'discrepancies', coalesce((
      select jsonb_object_agg(discrepancy, discrepancy_count)
      from (
        select discrepancy, count(*) as discrepancy_count
        from range_usage where discrepancy is not null group by discrepancy
      ) found
    ), '{}'::jsonb),
    'alerts', coalesce((
      select jsonb_agg(jsonb_build_object('budget', budget, 'percent', percent,
        'periodStart', period_start, 'spentNanoUsd', spent_nano_usd,
        'limitNanoUsd', limit_nano_usd, 'at', created_at) order by created_at desc)
      from public.budget_alerts
      where period_start in (today, month_start)
    ), '[]'::jsonb),
    'claudeEnabled', (select claude_enabled from public.cost_controls where id = 1)
  ) into costs;

  return jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'acquisition', acquisition,
    'engagement', engagement,
    'retention', retention,
    'humor', humor,
    'monetization', monetization,
    'costs', costs
  );
end;
$$;

-- The kill switch, from the dashboard. Returns the new state.
create function public.set_claude_enabled(p_enabled boolean)
returns boolean
language sql
set search_path = ''
as $$
  update public.cost_controls
  set claude_enabled = p_enabled, updated_at = now()
  where id = 1
  returning claude_enabled
$$;

revoke execute on function public.dashboard_clean_events(uuid[])
from public, anon, authenticated;
revoke execute on function public.dashboard_visitors(uuid[])
from public, anon, authenticated;
revoke execute on function public.dashboard_events(uuid[], text, text)
from public, anon, authenticated;
revoke execute on function public.owner_dashboard(
  date, date, uuid[], text, text, text, text, text
) from public, anon, authenticated;
revoke execute on function public.set_claude_enabled(boolean)
from public, anon, authenticated;
grant execute on function public.dashboard_clean_events(uuid[]) to service_role;
grant execute on function public.dashboard_visitors(uuid[]) to service_role;
grant execute on function public.dashboard_events(uuid[], text, text) to service_role;
grant execute on function public.owner_dashboard(
  date, date, uuid[], text, text, text, text, text
) to service_role;
grant execute on function public.set_claude_enabled(boolean) to service_role;
