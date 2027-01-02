-- owner_dashboard on a small week of made-up data, checked against numbers
-- worked out by hand (the comments show how). Range: 2026-06-01 to 06-08.
begin;

insert into auth.users (id, email, created_at) values
  ('00000000-0000-0000-0000-0000000000aa', 'owner@example.com', '2026-06-01'),
  ('00000000-0000-0000-0000-000000000001', 'one@example.com', '2026-06-02'),
  ('00000000-0000-0000-0000-000000000002', 'two@example.com', '2026-05-15');

-- One usage-stats event. at is seconds after the session's start.
create function pg_temp.event(
  p_id text, p_type text, p_session_start timestamptz, p_seconds integer,
  p_visitor text, p_session text, p_chat text, p_turn text, p_properties jsonb,
  p_is_bot boolean default false
) returns void language sql as $$
  insert into public.analytics_events (event_id, schema_version, event_type,
    occurred_at, visitor_key, session_id, chat_id, turn_id, app_version,
    ui_language, is_bot, properties)
  values (p_id, 1, p_type, p_session_start + make_interval(secs => p_seconds),
    repeat(p_visitor, 64), p_session, p_chat, p_turn, '0.4.0', 'en', p_is_bot,
    p_properties)
$$;

create function pg_temp.reply(p_model text, p_persona text, p_turn integer)
returns jsonb language sql as $$
  select jsonb_build_object('turnNumber', p_turn, 'personaId', p_persona,
    'responseSource', case when p_model is null then 'scripted' else 'claude' end,
    'modelId', p_model,
    'promptVersion', case when p_model is null then null else 'unemployed-chat-v4' end)
$$;

-- Browser a: new on 06-01 from reddit, 3 questions, back on day 1 and day 7.
select pg_temp.event('a1', 'session_started', '2026-06-01 10:00+00', 0, 'a', 'sa1', null, null, '{}');
select pg_temp.event('a2', 'landing_viewed', '2026-06-01 10:00+00', 0, 'a', 'sa1', null, null,
  '{"referrerHost": null, "utmSource": "reddit", "utmMedium": null, "utmCampaign": null}');
select pg_temp.event('a3', 'conversation_started', '2026-06-01 10:00+00', 60, 'a', 'sa1', 'ca', 't1', '{"chatMode": "claude"}');
select pg_temp.event('a4', 'message_sent', '2026-06-01 10:00+00', 60, 'a', 'sa1', 'ca', 't1', '{"turnNumber": 1}');
select pg_temp.event('a5', 'reply_received', '2026-06-01 10:00+00', 65, 'a', 'sa1', 'ca', 't1', pg_temp.reply('claude-opus-5-6', 'lazy', 1));
select pg_temp.event('a6', 'funny_vote', '2026-06-01 10:00+00', 80, 'a', 'sa1', 'ca', 't1', '{}');
select pg_temp.event('a7', 'message_sent', '2026-06-01 10:00+00', 200, 'a', 'sa1', 'ca', 't2', '{"turnNumber": 2}');
select pg_temp.event('a8', 'reply_received', '2026-06-01 10:00+00', 205, 'a', 'sa1', 'ca', 't2', pg_temp.reply('claude-opus-5-6', 'lazy', 2));
select pg_temp.event('a9', 'reply_copied', '2026-06-01 10:00+00', 210, 'a', 'sa1', 'ca', 't2', '{}');
-- A 790-second gap: not counted as active time.
select pg_temp.event('a10', 'message_sent', '2026-06-01 10:00+00', 1000, 'a', 'sa1', 'ca', 't3', '{"turnNumber": 3}');
select pg_temp.event('a11', 'reply_received', '2026-06-01 10:00+00', 1005, 'a', 'sa1', 'ca', 't3', pg_temp.reply('claude-opus-5-6', 'lazy', 3));
select pg_temp.event('a12', 'meh_vote', '2026-06-01 10:00+00', 1010, 'a', 'sa1', 'ca', 't3', '{}');
select pg_temp.event('a13', 'vote_removed', '2026-06-01 10:00+00', 1020, 'a', 'sa1', 'ca', 't3', '{}');
select pg_temp.event('a14', 'session_started', '2026-06-02 09:00+00', 0, 'a', 'sa2', null, null, '{}');
select pg_temp.event('a15', 'landing_viewed', '2026-06-02 09:00+00', 0, 'a', 'sa2', null, null,
  '{"referrerHost": null, "utmSource": null, "utmMedium": null, "utmCampaign": null}');
select pg_temp.event('a16', 'landing_viewed', '2026-06-08 09:00+00', 0, 'a', 'sa3', null, null,
  '{"referrerHost": null, "utmSource": null, "utmMedium": null, "utmCampaign": null}');
-- a switches to Korean on day 7, after the range.
update public.analytics_events set ui_language = 'ko' where event_id = 'a16';

-- Browser b: new on 06-03 from Hacker News, one question, shares, hits the
-- free limit and opens checkout. Used by account one, which then pays.
select pg_temp.event('b1', 'session_started', '2026-06-03 12:00+00', 0, 'b', 'sb1', null, null, '{}');
select pg_temp.event('b2', 'landing_viewed', '2026-06-03 12:00+00', 0, 'b', 'sb1', null, null,
  '{"referrerHost": "news.ycombinator.com", "utmSource": null, "utmMedium": null, "utmCampaign": null}');
select pg_temp.event('b3', 'conversation_started', '2026-06-03 12:00+00', 30, 'b', 'sb1', 'cb', 't4', '{"chatMode": "local"}');
select pg_temp.event('b4', 'message_sent', '2026-06-03 12:00+00', 30, 'b', 'sb1', 'cb', 't4', '{"turnNumber": 1}');
select pg_temp.event('b5', 'reply_received', '2026-06-03 12:00+00', 35, 'b', 'sb1', 'cb', 't4', pg_temp.reply(null, 'corporate', 1));
select pg_temp.event('b6', 'share_clicked', '2026-06-03 12:00+00', 40, 'b', 'sb1', 'cb', 't4', '{}');
select pg_temp.event('b7', 'share_completed', '2026-06-03 12:00+00', 50, 'b', 'sb1', 'cb', 't4', '{}');
select pg_temp.event('b8', 'free_limit_reached', '2026-06-03 12:00+00', 100, 'b', 'sb1', 'cb', null, '{}');
select pg_temp.event('b9', 'checkout_started', '2026-06-03 12:00+00', 130, 'b', 'sb1', null, null, '{}');
insert into public.identity_links (visitor_key, user_id)
values (repeat('b', 64), '00000000-0000-0000-0000-000000000001');

-- Browser c: first seen 05-20 (so returning), one question and a retry.
select pg_temp.event('c0', 'landing_viewed', '2026-05-20 08:00+00', 0, 'c', 'sc0', null, null,
  '{"referrerHost": null, "utmSource": null, "utmMedium": null, "utmCampaign": null}');
select pg_temp.event('c1', 'session_started', '2026-06-04 08:00+00', 0, 'c', 'sc', null, null, '{}');
select pg_temp.event('c2', 'landing_viewed', '2026-06-04 08:00+00', 0, 'c', 'sc', null, null,
  '{"referrerHost": null, "utmSource": null, "utmMedium": null, "utmCampaign": null}');
select pg_temp.event('c3', 'conversation_started', '2026-06-04 08:00+00', 10, 'c', 'sc', 'cc', 't5', '{"chatMode": "local"}');
select pg_temp.event('c4', 'message_sent', '2026-06-04 08:00+00', 10, 'c', 'sc', 'cc', 't5', '{"turnNumber": 1}');
select pg_temp.event('c5', 'reply_received', '2026-06-04 08:00+00', 14, 'c', 'sc', 'cc', 't5', pg_temp.reply(null, 'lazy', 1));
select pg_temp.event('c6', 'message_sent', '2026-06-04 08:00+00', 40, 'c', 'sc', 'cc', 't6', '{"turnNumber": 1}');
select pg_temp.event('c7', 'reply_received', '2026-06-04 08:00+00', 44, 'c', 'sc', 'cc', 't6', pg_temp.reply(null, 'lazy', 1));
select pg_temp.event('c8', 'reply_regenerated', '2026-06-04 08:00+00', 44, 'c', 'sc', 'cc', 't6', '{}');

-- A bot and the owner's own browser: left out of everything.
select pg_temp.event('d1', 'message_sent', '2026-06-04 09:00+00', 0, 'd', 'sd', 'cd', 'td', '{"turnNumber": 1}', true);
select pg_temp.event('e1', 'message_sent', '2026-06-04 10:00+00', 0, 'e', 'se', 'ce', 'te', '{"turnNumber": 1}');
insert into public.identity_links (visitor_key, user_id)
values (repeat('e', 64), '00000000-0000-0000-0000-0000000000aa');

-- Browser f: new on 06-05, leaves without writing anything. Still counted.
select pg_temp.event('f1', 'session_started', '2026-06-05 15:00+00', 0, 'f', 'sf', null, null, '{}');
select pg_temp.event('f2', 'landing_viewed', '2026-06-05 15:00+00', 0, 'f', 'sf', null, null,
  '{"referrerHost": null, "utmSource": null, "utmMedium": null, "utmCampaign": null}');

-- Payments: account one in the range; account two before it and in it. The
-- test-mode purchases (the owner's and one of account one's) are left out.
insert into public.credit_ledger (user_id, kind, amount_nano_usd, stripe_checkout_session_id, created_at) values
  ('00000000-0000-0000-0000-000000000001', 'purchase', 5000000000, 'cs_live_one', '2026-06-03 13:00+00'),
  ('00000000-0000-0000-0000-000000000002', 'purchase', 5000000000, 'cs_live_two_a', '2026-05-16 10:00+00'),
  ('00000000-0000-0000-0000-000000000002', 'purchase', 5000000000, 'cs_live_two_b', '2026-06-06 10:00+00'),
  ('00000000-0000-0000-0000-0000000000aa', 'purchase', 5000000000, 'cs_test_owner', '2026-06-02 10:00+00'),
  ('00000000-0000-0000-0000-000000000001', 'purchase', 5000000000, 'cs_test_one', '2026-06-04 10:00+00');
insert into public.credit_balances (user_id, balance_nano_usd) values
  ('00000000-0000-0000-0000-000000000001', 3000000000),
  ('00000000-0000-0000-0000-000000000002', 7000000000),
  ('00000000-0000-0000-0000-0000000000aa', 4990000000);

-- Claude requests: four in the range, two today.
insert into public.usage_records (request_id, created_at, funding, outcome, requested_model,
  answered_model, prompt_version, pricing_version, input_tokens, output_tokens,
  provider_cost_nano_usd, customer_charge_nano_usd, reserved_cost_nano_usd, discrepancy) values
  (gen_random_uuid(), '2026-06-01 10:01+00', 'free', 'replied', 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 600, 30, 3000000, 0, 30000000, null),
  (gen_random_uuid(), '2026-06-03 12:01+00', 'credits', 'replied', 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 800, 40, 4000000, 6000000, 30000000, null),
  (gen_random_uuid(), '2026-06-04 08:01+00', 'free', 'truncated', 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 200, 100, 1000000, 0, 30000000, null),
  (gen_random_uuid(), '2026-06-04 08:02+00', 'free', 'http_error', 'claude-opus-5-6', null, 'v4', 'p', null, null, null, 0, 30000000, 'no_usage'),
  (gen_random_uuid(), now(), 'free', 'replied', 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 500, 20, 2000000, 0, 30000000, null),
  (gen_random_uuid(), now(), 'credits', 'replied', 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 100, 10, 1000000, 1500000, 30000000, null);
insert into public.operating_expenses (month, category, amount_nano_usd)
values (date_trunc('month', now() at time zone 'utc')::date, 'hosting', 20000000000);
insert into public.budget_alerts (budget, period_start, percent, spent_nano_usd, limit_nano_usd)
values ('total_month', date_trunc('month', now() at time zone 'utc')::date, 50, 150, 300);

-- Fails with every mismatch listed.
create function pg_temp.expect(p_failures text[], p_label text, p_actual jsonb, p_expected jsonb)
returns text[] language sql as $$
  select case when p_actual is not distinct from p_expected then p_failures
    else p_failures || format('%s: expected %s, got %s', p_label, p_expected, p_actual) end
$$;

do $$
declare
  owners uuid[] := array['00000000-0000-0000-0000-0000000000aa']::uuid[];
  d jsonb := public.owner_dashboard('2026-06-01', '2026-06-08', owners,
    null, null, null, null, null);
  f text[] := '{}';
begin
  -- Acquisition: a, b, c, f seen (d is a bot, e the owner's); a, b, f new.
  f := pg_temp.expect(f, 'uniqueVisitors', d #> '{acquisition,uniqueVisitors}', '4');
  f := pg_temp.expect(f, 'newVisitors', d #> '{acquisition,newVisitors}', '3');
  f := pg_temp.expect(f, 'returningVisitors', d #> '{acquisition,returningVisitors}', '1');
  f := pg_temp.expect(f, 'newAccounts', d #> '{acquisition,newAccounts}', '1');
  f := pg_temp.expect(f, 'sources', d #> '{acquisition,sources}',
    '[{"source": "direct", "newVisitors": 1},
      {"source": "news.ycombinator.com", "newVisitors": 1},
      {"source": "reddit", "newVisitors": 1}]');

  -- Engagement. Actives: a on 06-01, b on 06-03, c on 06-04: 3 / 7 days.
  f := pg_temp.expect(f, 'activeVisitors', d #> '{engagement,activeVisitors}', '3');
  f := pg_temp.expect(f, 'dauAverage',
    to_jsonb(round((d #>> '{engagement,dauAverage}')::numeric, 6)), '0.428571');
  f := pg_temp.expect(f, 'wau', d #> '{engagement,wau}', '3');
  f := pg_temp.expect(f, 'mau', d #> '{engagement,mau}', '3');
  f := pg_temp.expect(f, 'dauAverageLast30Days',
    to_jsonb(round((d #>> '{engagement,dauAverageLast30Days}')::numeric, 6)), '0.100000');
  -- Sessions sa1 3, sa2 0, sb1 1, sc 2, sf 0 messages: median 1, mean 1.2.
  f := pg_temp.expect(f, 'sessions', d #> '{engagement,sessions}', '5');
  f := pg_temp.expect(f, 'messagesPerSessionMedian', d #> '{engagement,messagesPerSessionMedian}', '1');
  f := pg_temp.expect(f, 'messagesPerSessionAverage',
    to_jsonb(round((d #>> '{engagement,messagesPerSessionAverage}')::numeric, 2)), '1.20');
  -- Active seconds 230, 0, 130, 44, 0: median 44, mean 80.8.
  f := pg_temp.expect(f, 'sessionSecondsMedian', d #> '{engagement,sessionSecondsMedian}', '44');
  f := pg_temp.expect(f, 'sessionSecondsAverage',
    to_jsonb(round((d #>> '{engagement,sessionSecondsAverage}')::numeric, 1)), '80.8');
  -- Conversations ca 3, cb 1, cc 1 (a retry keeps its number).
  f := pg_temp.expect(f, 'conversations', d #> '{engagement,conversations}', '3');
  f := pg_temp.expect(f, 'depthMedian', d #> '{engagement,depthMedian}', '1');
  f := pg_temp.expect(f, 'depthP90',
    to_jsonb(round((d #>> '{engagement,depthP90}')::numeric, 1)), '2.6');
  f := pg_temp.expect(f, 'reached3', d #> '{engagement,reached3}', '1');
  f := pg_temp.expect(f, 'reached5', d #> '{engagement,reached5}', '0');
  f := pg_temp.expect(f, 'newVisitorsWhoSentAMessage',
    d #> '{engagement,newVisitorsWhoSentAMessage}', '2');

  -- Retention: of a, b, f only a came back, on day 1 and day 7.
  f := pg_temp.expect(f, 'retention', d -> 'retention',
    '{"day1": {"eligible": 3, "returned": 1}, "day7": {"eligible": 3, "returned": 1},
      "day30": {"eligible": 3, "returned": 0}}');

  -- Humor over replies t1..t6. t3's meh was removed, so only t1 counts.
  f := pg_temp.expect(f, 'replies', d #> '{humor,replies}', '6');
  f := pg_temp.expect(f, 'funnyReplies', d #> '{humor,funnyReplies}', '1');
  f := pg_temp.expect(f, 'mehReplies', d #> '{humor,mehReplies}', '0');
  f := pg_temp.expect(f, 'votedReplies', d #> '{humor,votedReplies}', '2');
  f := pg_temp.expect(f, 'voteEvents', d #> '{humor,voteEvents}', '3');
  f := pg_temp.expect(f, 'copiedReplies', d #> '{humor,copiedReplies}', '1');
  f := pg_temp.expect(f, 'continuedReplies', d #> '{humor,continuedReplies}', '2');
  f := pg_temp.expect(f, 'regenerations', d #> '{humor,regenerations}', '1');
  f := pg_temp.expect(f, 'shareDialogsOpened', d #> '{humor,shareDialogsOpened}', '1');
  f := pg_temp.expect(f, 'sharesCompleted', d #> '{humor,sharesCompleted}', '1');
  f := pg_temp.expect(f, 'breakdown', d #> '{humor,breakdown}',
    '[{"dimension": "language", "group": "en", "replies": 6, "funny": 1, "meh": 0, "continued": 2},
      {"dimension": "model", "group": "claude/claude-opus-5-6/unemployed-chat-v4", "replies": 3, "funny": 1, "meh": 0, "continued": 2},
      {"dimension": "model", "group": "scripted", "replies": 3, "funny": 0, "meh": 0, "continued": 0},
      {"dimension": "persona", "group": "lazy", "replies": 5, "funny": 1, "meh": 0, "continued": 2},
      {"dimension": "persona", "group": "corporate", "replies": 1, "funny": 0, "meh": 0, "continued": 0}]');

  -- Monetization: two live purchases in the range, the owner's test left out.
  f := pg_temp.expect(f, 'grossReceipts', d #> '{monetization,grossReceiptsNanoUsd}', '10000000000');
  f := pg_temp.expect(f, 'purchases', d #> '{monetization,purchases}', '2');
  f := pg_temp.expect(f, 'payers', d #> '{monetization,payers}', '2');
  f := pg_temp.expect(f, 'checkoutsStarted', d #> '{monetization,checkoutsStarted}', '1');
  f := pg_temp.expect(f, 'visitorsAtFreeLimit', d #> '{monetization,visitorsAtFreeLimit}', '1');
  f := pg_temp.expect(f, 'freeLimitThenCheckout',
    d #> '{monetization,visitorsAtFreeLimitWhoStartedCheckout}', '1');
  f := pg_temp.expect(f, 'buyersEver', d #> '{monetization,buyersEver}', '2');
  f := pg_temp.expect(f, 'repeatBuyersEver', d #> '{monetization,repeatBuyersEver}', '1');
  f := pg_temp.expect(f, 'outstandingCredits', d #> '{monetization,outstandingCreditsNanoUsd}', '10000000000');
  f := pg_temp.expect(f, 'activeVisitorsAll', d #> '{monetization,activeVisitorsAll}', '3');
  f := pg_temp.expect(f, 'revenueByCohort', d #> '{monetization,revenueByCohort}',
    '[{"cohort": "2026-05", "payers": 1, "receiptsNanoUsd": 10000000000},
      {"cohort": "2026-06", "payers": 1, "receiptsNanoUsd": 5000000000}]');

  -- Costs in the range: 3M + 4M + 1M; one request without usage.
  f := pg_temp.expect(f, 'requests', d #> '{costs,requests}', '4');
  f := pg_temp.expect(f, 'shownReplies', d #> '{costs,shownReplies}', '2');
  f := pg_temp.expect(f, 'providerCost', d #> '{costs,providerCostNanoUsd}', '8000000');
  f := pg_temp.expect(f, 'freeCost', d #> '{costs,freeCostNanoUsd}', '4000000');
  f := pg_temp.expect(f, 'paidCost', d #> '{costs,paidCostNanoUsd}', '4000000');
  f := pg_temp.expect(f, 'recognizedRevenue', d #> '{costs,recognizedRevenueNanoUsd}', '6000000');
  f := pg_temp.expect(f, 'unpricedRequests', d #> '{costs,unpricedRequests}', '1');
  f := pg_temp.expect(f, 'todayCost', d #> '{costs,todayCostNanoUsd}', '3000000');
  f := pg_temp.expect(f, 'monthCost', d #> '{costs,month,providerCostNanoUsd}', '3000000');
  f := pg_temp.expect(f, 'monthFreeCost', d #> '{costs,month,freeCostNanoUsd}', '2000000');
  f := pg_temp.expect(f, 'monthRevenue', d #> '{costs,month,recognizedRevenueNanoUsd}', '1500000');
  f := pg_temp.expect(f, 'monthOperatingExpenses',
    d #> '{costs,month,operatingExpensesNanoUsd}', '20000000000');
  -- Tokens: inputs 200, 600, 800 and outputs 30, 40, 100.
  f := pg_temp.expect(f, 'inputP50', d #> '{costs,tokens,inputP50}', '600');
  f := pg_temp.expect(f, 'inputP90', d #> '{costs,tokens,inputP90}', '760');
  f := pg_temp.expect(f, 'outputP90', d #> '{costs,tokens,outputP90}', '88');
  f := pg_temp.expect(f, 'mostExpensiveCosts',
    (select jsonb_agg(item -> 'provider_cost_nano_usd')
     from jsonb_array_elements(d #> '{costs,mostExpensive}') item),
    '[4000000, 3000000, 1000000]');
  f := pg_temp.expect(f, 'byModelAndPrompt', d #> '{costs,byModelAndPrompt}',
    '[{"model": "claude-opus-5-6", "promptVersion": "v4", "requests": 4,
       "shownReplies": 2, "providerCostNanoUsd": 8000000}]');
  f := pg_temp.expect(f, 'discrepancies', d #> '{costs,discrepancies}', '{"no_usage": 1}');
  f := pg_temp.expect(f, 'alerts', to_jsonb(jsonb_array_length(d #> '{costs,alerts}')), '1');
  f := pg_temp.expect(f, 'claudeEnabled', d #> '{costs,claudeEnabled}', 'true');

  -- Filters: only reddit leaves a; no one used Korean; persona narrows replies.
  d := public.owner_dashboard('2026-06-01', '2026-06-08', owners, null, 'reddit', null, null, null);
  f := pg_temp.expect(f, 'reddit uniqueVisitors', d #> '{acquisition,uniqueVisitors}', '1');
  f := pg_temp.expect(f, 'reddit replies', d #> '{humor,replies}', '3');
  -- Money ratios keep every active browser: one reddit browser, three in all.
  f := pg_temp.expect(f, 'reddit activeVisitors', d #> '{engagement,activeVisitors}', '1');
  f := pg_temp.expect(f, 'reddit activeVisitorsAll', d #> '{monetization,activeVisitorsAll}', '3');
  d := public.owner_dashboard('2026-06-01', '2026-06-08', owners, 'ko', null, null, null, null);
  f := pg_temp.expect(f, 'ko uniqueVisitors', d #> '{acquisition,uniqueVisitors}', '0');
  -- a's Korean visit after the range does not make a a Korean newcomer.
  f := pg_temp.expect(f, 'ko retention', d #> '{retention,day7,eligible}', '0');
  d := public.owner_dashboard('2026-06-01', '2026-06-08', owners, null, null, 'corporate', null, null);
  f := pg_temp.expect(f, 'corporate replies', d #> '{humor,replies}', '1');
  d := public.owner_dashboard('2026-06-01', '2026-06-08', owners, null, null, null, 'claude-opus-5-6', null);
  f := pg_temp.expect(f, 'opus replies', d #> '{humor,replies}', '3');

  if cardinality(f) > 0 then
    raise exception E'owner_dashboard mismatches:\n%', array_to_string(f, E'\n');
  end if;
end;
$$;

-- The browser roles cannot call it.
do $$
begin
  if has_function_privilege('anon',
      'public.owner_dashboard(date, date, uuid[], text, text, text, text, text)', 'execute')
    or has_function_privilege('authenticated', 'public.set_claude_enabled(boolean)', 'execute')
  then
    raise exception 'A browser role can call a dashboard function';
  end if;
end;
$$;

rollback;
