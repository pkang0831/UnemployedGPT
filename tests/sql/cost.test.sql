-- reserve_reply and settle_reply: free replies, credit holds, the last reply
-- of a balance, refusals and the kill switch.
begin;
insert into auth.users (id, email) values ('11111111-1111-1111-1111-111111111111', 'pat@example.com');
insert into public.credit_balances values ('11111111-1111-1111-1111-111111111111', 100);
set local role service_role;

create function pg_temp.reserve(p_request uuid, p_user uuid, p_subjects text[],
  p_limits integer[], p_cost bigint, p_hold bigint, p_free_budget bigint,
  p_day_budget bigint, p_enforce boolean) returns text language sql as $$
  select public.reserve_reply(p_request, p_user, p_subjects, p_limits, p_cost, p_hold,
    p_free_budget, p_day_budget, null, p_enforce)
$$;
create function pg_temp.settle(p_request uuid, p_user uuid, p_funding text,
  p_outcome text, p_cost bigint, p_price bigint, p_shown boolean) returns jsonb
language sql as $$
  select public.settle_reply(p_request, p_user, null, 'chat-1', 'turn-1', p_funding,
    p_outcome, 200, 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 10, 5, 0, 0, 0,
    p_cost, p_price, p_shown, null, 900, null, 200, null)
$$;

do $$
declare
  pat constant uuid := '11111111-1111-1111-1111-111111111111';
  answer text;
  settled jsonb;
begin
  -- A browser with 2 free replies: two free, then free_limit.
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000001', null,
    array['total', 'browser:a'], array[500, 2], 30, 45, null, null, false) = 'free';
  settled := pg_temp.settle('00000000-0000-0000-0000-000000000001', null, 'free', 'replied', 20, 30, true);
  assert settled -> 'creditsNanoUsd' = 'null'::jsonb;
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000002', null,
    array['total', 'browser:a'], array[500, 2], 30, 45, null, null, false) = 'free';
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000003', null,
    array['total', 'browser:a'], array[500, 2], 30, 45, null, null, false) = 'free_limit';

  -- Credits: balance 100 holds 80, then the remaining 20, then nothing.
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000011', pat,
    array['total', 'user:x'], array[500, 0], 30, 80, null, null, false) = 'credits';
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000012', pat,
    array['total', 'user:x'], array[500, 0], 30, 80, null, null, false) = 'credits';
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000013', pat,
    array['total', 'user:x'], array[500, 0], 30, 80, null, null, false) = 'free_limit';
  assert (select array_agg(held_credit_nano_usd order by held_credit_nano_usd)
    from public.reply_reservations where funding = 'credits') = array[20, 80]::bigint[];

  -- Charged 90, then 10 of 90 (80 absorbed): the balance stops at 0.
  settled := pg_temp.settle('00000000-0000-0000-0000-000000000011', pat, 'credits', 'replied', 25, 90, true);
  assert settled -> 'creditsNanoUsd' = '10'::jsonb;
  settled := pg_temp.settle('00000000-0000-0000-0000-000000000012', pat, 'credits', 'replied', 25, 90, true);
  assert settled -> 'creditsNanoUsd' = '0'::jsonb;
  assert (select balance_nano_usd from public.credit_balances where user_id = pat) = 0;
  assert (select absorbed_nano_usd from public.usage_records
    where request_id = '00000000-0000-0000-0000-000000000012') = 80;
  -- Settling again charges nothing more.
  settled := pg_temp.settle('00000000-0000-0000-0000-000000000012', pat, 'credits', 'replied', 25, 90, true);
  assert (select count(*) from public.credit_ledger where user_id = pat) = 2;

  -- A reply that was not shown, or has no price, is not charged.
  update public.credit_balances set balance_nano_usd = 50 where user_id = pat;
  perform pg_temp.reserve('00000000-0000-0000-0000-000000000021', pat,
    array['total', 'user:x'], array[500, 0], 30, 80, null, null, false);
  perform pg_temp.settle('00000000-0000-0000-0000-000000000021', pat, 'credits', 'truncated', 40, 60, false);
  perform pg_temp.reserve('00000000-0000-0000-0000-000000000022', pat,
    array['total', 'user:x'], array[500, 0], 30, 80, null, null, false);
  perform pg_temp.settle('00000000-0000-0000-0000-000000000022', pat, 'credits', 'replied', null, null, true);
  assert (select balance_nano_usd from public.credit_balances where user_id = pat) = 50;
  assert (select discrepancy from public.usage_records
    where request_id = '00000000-0000-0000-0000-000000000022') = 'unpriced';

  -- Enforced day budget 200 is used up; alert-only lets the request through.
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000031', null,
    array['total', 'browser:b'], array[500, 5], 300, 450, null, 200, true) = 'budget';
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000032', null,
    array['total', 'browser:b'], array[500, 5], 300, 450, null, 200, false) = 'free';

  -- The site's free count is used up: someone with free replies left gets
  -- free_budget even with credits, and their count is not touched.
  update public.daily_usage set count = 500 where subject = 'total';
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000033', pat,
    array['total', 'user:y'], array[500, 5], 30, 45, null, null, false) = 'free_budget';
  assert coalesce((select count from public.daily_usage where subject = 'user:y'), 0) = 0;

  -- The kill switch.
  update public.cost_controls set claude_enabled = false;
  assert pg_temp.reserve('00000000-0000-0000-0000-000000000034', pat,
    array['total', 'user:z'], array[500, 0], 30, 45, null, null, false) = 'paused';
end;
$$;

reset role;
do $$
begin
  if has_function_privilege('anon', 'public.reserve_reply(uuid, uuid, text[], integer[], bigint, bigint, bigint, bigint, bigint, boolean)', 'execute') then
    raise exception 'anon can reserve replies';
  end if;
end;
$$;
rollback;
