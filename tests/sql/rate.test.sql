-- reserve_reply with rate keys: one request in progress per person, and
-- per-minute limits for the person and the network address, shared by every
-- server because they live in the database.
begin;
set local role service_role;

-- Requests are numbered; request 7 is 00000000-0000-0000-0000-000000000007.
create function pg_temp.request(p_number integer) returns uuid language sql as $$
  select ('00000000-0000-0000-0000-' || lpad(p_number::text, 12, '0'))::uuid
$$;
create function pg_temp.reserve(p_request integer, p_person text, p_address text,
  p_person_limit integer, p_address_limit integer) returns text
language sql as $$
  select public.reserve_reply(pg_temp.request(p_request), null,
    array['total', p_person],
    array[500, 100], 30, 45, null, null, null, false,
    array_remove(array[p_person, p_address], null),
    array_remove(array[p_person_limit, p_address_limit], null))
$$;
create function pg_temp.settle(p_request integer) returns jsonb
language sql as $$
  select public.settle_reply(pg_temp.request(p_request), null, null, 'chat-1',
    'turn-1', 'free',
    'replied', 200, 'claude-opus-5-6', 'claude-opus-5-6', 'v4', 'p', 10, 5, 0, 0, 0,
    20, 30, true, null, 900, null, null, null)
$$;

do $$
begin
  -- A second request while the first is in progress is busy; after the
  -- first is settled the person may ask again.
  assert pg_temp.reserve(1, 'browser:a', null, 3, null) = 'free';
  assert pg_temp.reserve(2, 'browser:a', null, 3, null) = 'busy';
  assert (select person_key from public.reply_reservations
    where request_id = pg_temp.request(1)) = 'browser:a';
  perform pg_temp.settle(1);
  assert pg_temp.reserve(3, 'browser:a', null, 3, null) = 'free';
  perform pg_temp.settle(3);

  -- A reservation older than 30 seconds (its server died) no longer blocks.
  assert pg_temp.reserve(4, 'browser:b', null, 3, null) = 'free';
  update public.reply_reservations set created_at = now() - interval '31 seconds'
  where request_id = pg_temp.request(4);
  assert pg_temp.reserve(5, 'browser:b', null, 3, null) = 'free';
  perform pg_temp.settle(4);
  perform pg_temp.settle(5);

  -- browser:a has used 2 of 3 this minute: one more, then rate_limited.
  assert pg_temp.reserve(6, 'browser:a', null, 3, null) = 'free';
  perform pg_temp.settle(6);
  assert pg_temp.reserve(7, 'browser:a', null, 3, null) = 'rate_limited';
  -- A refused request took no free reply and no minute slot.
  assert (select count from public.daily_usage where subject = 'browser:a') = 3;
  assert (select count from public.reply_rate where rate_key = 'browser:a') = 3;

  -- An address is limited across browsers: c and d share ip:x, 2 a minute.
  assert pg_temp.reserve(8, 'browser:c', 'ip:x', 5, 2) = 'free';
  perform pg_temp.settle(8);
  assert pg_temp.reserve(9, 'browser:d', 'ip:x', 5, 2) = 'free';
  perform pg_temp.settle(9);
  assert pg_temp.reserve(10, 'browser:e', 'ip:x', 5, 2) = 'rate_limited';

  -- Last minute's counts no longer limit, and older ones are removed.
  update public.reply_rate set minute = minute - interval '2 minutes';
  assert pg_temp.reserve(11, 'browser:a', null, 3, null) = 'free';
  assert (select count(*) from public.reply_rate) = 1;
  perform pg_temp.settle(11);

  -- The kill switch and the old 10-argument call still work.
  update public.cost_controls set claude_enabled = false where id = 1;
  assert pg_temp.reserve(12, 'browser:f', null, 3, null) = 'paused';
  -- A request that does not go to Claude takes no minute slot.
  assert not exists (select 1 from public.reply_rate where rate_key = 'browser:f');
  update public.cost_controls set claude_enabled = true where id = 1;
  assert public.reserve_reply(pg_temp.request(13), null,
    array['total', 'browser:g'], array[500, 100], 30, 45, null, null, null, false)
    = 'free';
  assert (select person_key from public.reply_reservations
    where request_id = pg_temp.request(13)) is null;

  -- Keys and limits come in pairs.
  begin
    perform public.reserve_reply(pg_temp.request(14), null,
      array['total', 'browser:h'], array[500, 100], 30, 45, null, null, null, false,
      array['browser:h'], array[]::integer[]);
    raise exception 'unpaired rate keys were accepted';
  exception when raise_exception then
    if sqlerrm <> 'Each rate key needs one limit' then raise; end if;
  end;
end;
$$;
rollback;
