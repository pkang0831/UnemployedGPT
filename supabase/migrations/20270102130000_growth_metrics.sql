-- Growth numbers for the owner dashboard (docs/dashboard-metrics.md): the
-- launch funnel, activation, sharing, campaigns and daily Claude cost. Every
-- number comes from events already collected; none adds a new event.

-- First-touch source, now with referral ids: after the UTM source and a
-- share link, a first landing with ?ref= is 'referral'. Same columns.
create or replace function public.dashboard_visitors(p_owner_ids uuid[])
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
        case when events.properties ? 'shareId' then 'share_link' end,
        case when events.properties ? 'referralId' then 'referral' end,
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

-- For [p_from, p_to), UTC days, without the owner's accounts and browsers:
-- - funnel: the launch events, each worked out from collected events
-- - activated: browsers whose first message ever falls in the range
-- - activeVisitors, messages, sharers (any share: link, image saved or shared)
-- - dauAverage and D1 / D7 retention, as owner_dashboard counts them but
--   without its language and source filters, like everything here
-- - campaigns: new browsers of the range by their first landing's UTM words
--   and referral id, with how many of them sent a message
-- - dailyCosts: Claude cost per UTC day, the owner's requests included
create function public.owner_growth(p_from date, p_to date, p_owner_ids uuid[])
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  range_start timestamptz := p_from::timestamp at time zone 'utc';
  range_end timestamptz := p_to::timestamp at time zone 'utc';
  today date := (now() at time zone 'utc')::date;
  result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > 400 then
    raise exception 'A range is 1 to 400 days';
  end if;

  with clean as (
    select * from public.dashboard_clean_events(p_owner_ids)
  ),
  range_events as (
    select * from clean where occurred_at >= range_start and occurred_at < range_end
  ),
  visitors as (
    select * from public.dashboard_visitors(p_owner_ids)
  ),
  first_times as (
    select visitor_key,
      min(occurred_at) filter (where event_type = 'message_sent') as first_message_at,
      min(occurred_at) filter (where event_type = 'reply_received') as first_reply_at
    from clean
    group by visitor_key
  ),
  activated as (
    select visitor_key from first_times
    where first_message_at >= range_start and first_message_at < range_end
  ),
  -- Seen in the range on a later UTC day than their first.
  returning_visitors as (
    select distinct range_events.visitor_key
    from range_events
    join visitors using (visitor_key)
    where (range_events.occurred_at at time zone 'utc')::date >
      (visitors.first_seen_at at time zone 'utc')::date
  ),
  -- The turn number of each message, to find chats that reached 5 and 10.
  messages as (
    select chat_id, (properties ->> 'turnNumber')::integer as turn_number
    from range_events
    where event_type = 'message_sent' and chat_id is not null
  ),
  first_landings as (
    select distinct on (visitor_key) visitor_key, properties
    from clean
    where event_type = 'landing_viewed'
    order by visitor_key, occurred_at
  ),
  newcomers as (
    select visitors.visitor_key, first_landings.properties,
      exists (
        select 1 from clean sent
        where sent.visitor_key = visitors.visitor_key
          and sent.event_type = 'message_sent' and sent.occurred_at < range_end
      ) as sent_a_message
    from visitors
    left join first_landings using (visitor_key)
    where visitors.first_seen_at >= range_start and visitors.first_seen_at < range_end
  ),
  range_days as (
    select generate_series(p_from, p_to - 1, interval '1 day')::date as day
  ),
  -- Browsers that sent a message, per UTC day of the range.
  daily_actives as (
    select range_days.day, count(distinct range_events.visitor_key) as actives
    from range_days
    left join range_events
      on range_events.event_type = 'message_sent'
      and (range_events.occurred_at at time zone 'utc')::date = range_days.day
    group by range_days.day
  ),
  cohort as (
    select visitor_key, (first_seen_at at time zone 'utc')::date as first_day
    from visitors
    where first_seen_at >= range_start and first_seen_at < range_end
  ),
  visit_days as (
    select distinct visitor_key, (occurred_at at time zone 'utc')::date as day
    from clean
  )
  select jsonb_build_object(
    'dauAverage', (select avg(actives) from daily_actives),
    'retention', (
      select jsonb_object_agg('day' || offsets.day_offset, jsonb_build_object(
        'eligible', (select count(*) from cohort
          where cohort.first_day + offsets.day_offset < today),
        'returned', (select count(*) from cohort
          where cohort.first_day + offsets.day_offset < today
            and exists (select 1 from visit_days
              where visit_days.visitor_key = cohort.visitor_key
                and visit_days.day = cohort.first_day + offsets.day_offset))))
      from (values (1), (7)) as offsets (day_offset)
    ),
    'funnel', jsonb_build_object(
      'landingViews', (select count(*) from range_events
        where event_type = 'landing_viewed'),
      'firstMessagesSent', (select count(*) from activated),
      'firstResponsesReceived', (select count(*) from first_times
        where first_reply_at >= range_start and first_reply_at < range_end),
      'conversationsStarted', (select count(*) from range_events
        where event_type = 'conversation_started'),
      'conversationsReached5', (select count(distinct chat_id) from messages
        where turn_number = 5),
      'conversationsReached10', (select count(distinct chat_id) from messages
        where turn_number = 10),
      'shareClicks', (select count(*) from range_events
        where event_type = 'share_clicked'),
      'shareLinksCreated', (select count(*) from range_events
        where event_type = 'share_link_created'),
      'sharedLinkOpens', (select count(*) from range_events
        where event_type = 'landing_viewed' and properties ->> 'page' = 'share'),
      'returningVisitors', (select count(*) from returning_visitors)
    ),
    'activatedVisitors', (select count(*) from activated),
    'activeVisitors', (select count(distinct visitor_key) from range_events
      where event_type = 'message_sent'),
    'messages', (select count(*) from range_events where event_type = 'message_sent'),
    'sharers', (select count(distinct visitor_key) from range_events
      where event_type in
        ('share_link_created', 'share_image_downloaded', 'share_completed')),
    'campaigns', coalesce((
      select jsonb_agg(jsonb_build_object(
        'source', source, 'medium', medium, 'campaign', campaign,
        'content', content, 'referralId', referral_id,
        'newVisitors', newcomer_count, 'activated', activated_count)
        order by newcomer_count desc, source, medium, campaign)
      from (
        select properties ->> 'utmSource' as source,
          properties ->> 'utmMedium' as medium,
          properties ->> 'utmCampaign' as campaign,
          properties ->> 'utmContent' as content,
          properties ->> 'referralId' as referral_id,
          count(*) as newcomer_count,
          count(*) filter (where sent_a_message) as activated_count
        from newcomers
        where properties ->> 'utmSource' is not null
          or properties ? 'utmContent' or properties ? 'referralId'
        group by 1, 2, 3, 4, 5
        order by newcomer_count desc
        limit 50
      ) grouped
    ), '[]'::jsonb),
    'dailyCosts', (
      select jsonb_agg(jsonb_build_object(
        'day', range_days.day,
        'requests', coalesce(daily.request_count, 0),
        'providerCostNanoUsd', coalesce(daily.cost, 0)) order by range_days.day)
      from range_days
      left join (
        select (created_at at time zone 'utc')::date as day, count(*) as request_count,
          sum(provider_cost_nano_usd) as cost
        from public.usage_records
        where created_at >= range_start and created_at < range_end
        group by 1
      ) daily on daily.day = range_days.day
    )
  ) into result;
  return result;
end;
$$;

revoke execute on function public.owner_growth(date, date, uuid[])
from public, anon, authenticated;
grant execute on function public.owner_growth(date, date, uuid[]) to service_role;
