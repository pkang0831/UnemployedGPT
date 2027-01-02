-- owner_growth on made-up data, checked against numbers worked out by hand.
-- Range: 2026-08-01 to 08-08. Browsers a to f; 9 is the owner's.
begin;

insert into auth.users (id, email, created_at) values
  ('00000000-0000-0000-0000-0000000000aa', 'owner@example.com', '2026-06-01');
insert into public.identity_links (visitor_key, user_id) values
  (repeat('9', 64), '00000000-0000-0000-0000-0000000000aa');

create function pg_temp.event(p_id text, p_type text, p_at timestamptz,
  p_visitor text, p_properties jsonb, p_chat text default null)
returns void language sql as $$
  insert into public.analytics_events (event_id, schema_version, event_type,
    occurred_at, visitor_key, session_id, chat_id, app_version, ui_language,
    properties)
  values (p_id, 1, p_type, p_at, repeat(p_visitor, 64), 'session-' || p_visitor,
    p_chat, '0.4.0', 'en', p_properties)
$$;
-- Messages 1 to p_last of one chat, a minute apart.
create function pg_temp.messages(p_visitor text, p_chat text, p_start timestamptz,
  p_last integer) returns void language sql as $$
  select pg_temp.event(p_chat || '-m' || turn, 'message_sent',
    p_start + (turn - 1) * interval '1 minute', p_visitor,
    jsonb_build_object('turnNumber', turn), p_chat)
  from generate_series(1, p_last) as turn
$$;
create function pg_temp.landing(p_properties jsonb) returns jsonb language sql as $$
  select '{"referrerHost": null, "utmSource": null, "utmMedium": null,
    "utmCampaign": null}'::jsonb || p_properties
$$;

-- a: first seen and first message in July; back on 08-02 for a 5-message chat.
select pg_temp.event('a1', 'landing_viewed', '2026-07-20 09:00+00', 'a', pg_temp.landing('{}'));
select pg_temp.messages('a', 'c0', '2026-07-20 09:01+00', 1);
select pg_temp.event('a2', 'reply_received', '2026-07-20 09:02+00', 'a', '{}', 'c0');
select pg_temp.event('a3', 'conversation_started', '2026-08-02 09:00+00', 'a', '{}', 'c1');
select pg_temp.messages('a', 'c1', '2026-08-02 09:00+00', 5);
-- b: new on 08-03 from a reddit post, 10 messages, a reply, a share link.
select pg_temp.event('b1', 'landing_viewed', '2026-08-03 10:00+00', 'b', pg_temp.landing(
  '{"utmSource": "reddit", "utmMedium": "social", "utmCampaign": "launch",
    "utmContent": "post1"}'));
select pg_temp.event('b2', 'conversation_started', '2026-08-03 10:01+00', 'b', '{}', 'c2');
select pg_temp.messages('b', 'c2', '2026-08-03 10:01+00', 10);
select pg_temp.event('b3', 'reply_received', '2026-08-03 10:02+00', 'b', '{}', 'c2');
select pg_temp.event('b4', 'share_clicked', '2026-08-03 10:20+00', 'b', '{}', 'c2');
select pg_temp.event('b5', 'share_link_created', '2026-08-03 10:21+00', 'b', '{}', 'c2');
-- After the range: not counted, except b's return on day 7 for retention.
select pg_temp.messages('b', 'c9', '2026-08-09 10:00+00', 1);
select pg_temp.event('b6', 'landing_viewed', '2026-08-10 10:00+00', 'b', pg_temp.landing('{}'));
-- c: new on 08-04 through a referral link, leaves, comes back the next day.
select pg_temp.event('c1', 'landing_viewed', '2026-08-04 10:00+00', 'c',
  pg_temp.landing('{"referralId": "friend42"}'));
select pg_temp.event('c2', 'landing_viewed', '2026-08-05 10:00+00', 'c', pg_temp.landing('{}'));
-- d: new on 08-05 from the same reddit post, one message, no reply, saves an image.
select pg_temp.event('d1', 'landing_viewed', '2026-08-05 10:00+00', 'd', pg_temp.landing(
  '{"utmSource": "reddit", "utmMedium": "social", "utmCampaign": "launch",
    "utmContent": "post1"}'));
select pg_temp.messages('d', 'c3', '2026-08-05 10:01+00', 1);
select pg_temp.event('d2', 'share_image_downloaded', '2026-08-05 10:05+00', 'd', '{}', 'c3');
-- e: opens a share page on 08-06.
select pg_temp.event('e1', 'landing_viewed', '2026-08-06 11:00+00', 'e',
  pg_temp.landing('{"shareId": "AAAAAAAAAAAA", "page": "share"}'));
-- f: new on 08-07 with no landing recorded, a chat that stops at 9 messages.
select pg_temp.messages('f', 'c4', '2026-08-07 10:00+00', 9);
-- The owner's browser: nothing of it counts.
select pg_temp.event('o1', 'landing_viewed', '2026-08-02 08:00+00', '9', pg_temp.landing('{}'));
select pg_temp.messages('9', 'c8', '2026-08-02 08:01+00', 5);
select pg_temp.event('o2', 'share_link_created', '2026-08-02 08:10+00', '9', '{}', 'c8');

-- Claude cost: two requests on 08-02 (one the owner's: cost counts anyway)
-- and one on 08-05.
insert into public.usage_records (request_id, created_at, funding, outcome,
  requested_model, prompt_version, pricing_version, provider_cost_nano_usd,
  reserved_cost_nano_usd) values
  ('00000000-0000-0000-0000-000000000001', '2026-08-02 09:00+00', 'free', 'replied',
    'claude-opus-5-6', 'v4', 'p', 100, 200),
  ('00000000-0000-0000-0000-000000000002', '2026-08-02 08:01+00', 'free', 'replied',
    'claude-opus-5-6', 'v4', 'p', 50, 200),
  ('00000000-0000-0000-0000-000000000003', '2026-08-05 10:01+00', 'free', 'replied',
    'claude-opus-5-6', 'v4', 'p', 30, 200);

do $$
declare
  owners uuid[] := array['00000000-0000-0000-0000-0000000000aa']::uuid[];
  g jsonb := public.owner_growth('2026-08-01', '2026-08-08', owners);
  expected_funnel jsonb := '{
    "landingViews": 5, "firstMessagesSent": 3, "firstResponsesReceived": 1,
    "conversationsStarted": 2, "conversationsReached5": 3,
    "conversationsReached10": 1, "shareClicks": 1, "shareLinksCreated": 1,
    "sharedLinkOpens": 1, "returningVisitors": 2
  }';
  expected_campaigns jsonb := '[
    {"source": "reddit", "medium": "social", "campaign": "launch",
     "content": "post1", "referralId": null, "newVisitors": 2, "activated": 2},
    {"source": null, "medium": null, "campaign": null, "content": null,
     "referralId": "friend42", "newVisitors": 1, "activated": 0}
  ]';
begin
  if g -> 'funnel' is distinct from expected_funnel then
    raise exception E'funnel:\nexpected %\ngot      %', expected_funnel, g -> 'funnel';
  end if;
  assert g -> 'activatedVisitors' = '3', 'activated: b, d and f';
  assert g -> 'activeVisitors' = '4', 'active: a, b, d and f';
  assert g -> 'messages' = '25', 'messages: 5 + 10 + 1 + 9';
  assert g -> 'sharers' = '2', 'sharers: b (link) and d (image)';
  -- Messages on 08-02 (a), 08-03 (b), 08-05 (d), 08-07 (f): 4 over 7 days.
  assert round((g ->> 'dauAverage')::numeric, 4) = 0.5714, g ->> 'dauAverage';
  -- New in the range: b, c, d, e, f. c came back on day 1, b on day 7.
  assert g -> 'retention' = '{"day1": {"eligible": 5, "returned": 1},
    "day7": {"eligible": 5, "returned": 1}}'::jsonb, g ->> 'retention';
  if g -> 'campaigns' is distinct from expected_campaigns then
    raise exception E'campaigns:\nexpected %\ngot      %', expected_campaigns,
      g -> 'campaigns';
  end if;
  assert jsonb_array_length(g -> 'dailyCosts') = 7;
  assert g -> 'dailyCosts' -> 1 = '{"day": "2026-08-02", "requests": 2,
    "providerCostNanoUsd": 150}'::jsonb, g -> 'dailyCosts' ->> 1;
  assert g -> 'dailyCosts' -> 4 ->> 'providerCostNanoUsd' = '30';
  assert g -> 'dailyCosts' -> 0 ->> 'requests' = '0';

  -- First-touch sources: UTM, then a share link, then a referral id.
  assert (select source from public.dashboard_visitors(owners)
    where visitor_key = repeat('b', 64)) = 'reddit';
  assert (select source from public.dashboard_visitors(owners)
    where visitor_key = repeat('e', 64)) = 'share_link';
  assert (select source from public.dashboard_visitors(owners)
    where visitor_key = repeat('c', 64)) = 'referral';

  begin
    perform public.owner_growth('2026-08-08', '2026-08-01', owners);
    raise exception 'a backwards range was accepted';
  exception when raise_exception then
    if sqlerrm <> 'A range is 1 to 400 days' then raise; end if;
  end;
end;
$$;
rollback;
