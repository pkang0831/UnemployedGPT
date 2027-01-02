-- owner_virality on made-up data, checked against numbers worked out by hand.
-- Range: 2026-07-01 to 07-08.
begin;

insert into auth.users (id, email, created_at) values
  ('00000000-0000-0000-0000-0000000000aa', 'owner@example.com', '2026-06-01'),
  ('00000000-0000-0000-0000-000000000001', 'sharer@example.com', '2026-06-01');
-- The sharer's two browsers, s and t, both linked to their account.
insert into public.identity_links (visitor_key, user_id) values
  (repeat('5', 64), '00000000-0000-0000-0000-000000000001'),
  (repeat('7', 64), '00000000-0000-0000-0000-000000000001');

create function pg_temp.event(p_id text, p_type text, p_at timestamptz,
  p_visitor text, p_properties jsonb) returns void language sql as $$
  insert into public.analytics_events (event_id, schema_version, event_type,
    occurred_at, visitor_key, session_id, app_version, ui_language, properties)
  values (p_id, 1, p_type, p_at, repeat(p_visitor, 64), 'session-' || p_visitor,
    '0.4.0', 'en', p_properties)
$$;
create function pg_temp.share_page(p_share text) returns jsonb language sql as $$
  select jsonb_build_object('referrerHost', null, 'utmSource', null, 'utmMedium', null,
    'utmCampaign', null, 'shareId', p_share, 'page', 'share')
$$;

insert into public.shared_conversations (share_id, delete_key_hash, created_at,
  expires_at, creator_visitor_key, creator_user_id, language, scope, turns) values
  ('AAAAAAAAAAAA', repeat('0', 64), '2026-07-01 09:00+00', '2099-01-01', repeat('5', 64),
    '00000000-0000-0000-0000-000000000001', 'en', 'chat', '[{"prompt": "p", "reply": "r"}]'),
  ('BBBBBBBBBBBB', repeat('0', 64), '2026-07-02 09:00+00', '2099-01-01', repeat('5', 64),
    '00000000-0000-0000-0000-000000000001', 'en', 'reply', '[{"prompt": "p", "reply": "r"}]'),
  ('OOOOOOOOOOOO', repeat('0', 64), '2026-07-02 10:00+00', '2099-01-01', null,
    '00000000-0000-0000-0000-0000000000aa', 'en', 'reply', '[{"prompt": "p", "reply": "r"}]');

-- The sharer: first seen in June, chats on 07-01 and opens their own link.
select pg_temp.event('s1', 'landing_viewed', '2026-06-20 09:00+00', '5', '{}');
select pg_temp.event('s2', 'message_sent', '2026-07-01 09:00+00', '5', '{"turnNumber": 1}');
select pg_temp.event('s3', 'landing_viewed', '2026-07-01 09:05+00', '5', pg_temp.share_page('AAAAAAAAAAAA'));
-- n1 comes through link A and writes within the hour: brought and activated.
select pg_temp.event('n1a', 'landing_viewed', '2026-07-03 10:00+00', '1', pg_temp.share_page('AAAAAAAAAAAA'));
select pg_temp.event('n1b', 'landing_viewed', '2026-07-03 10:01+00', '1',
  '{"shareId": "AAAAAAAAAAAA", "page": "app"}');
select pg_temp.event('n1c', 'message_sent', '2026-07-03 10:30+00', '1', '{"turnNumber": 1}');
-- n2 comes through link A and leaves: brought, not activated.
select pg_temp.event('n2a', 'landing_viewed', '2026-07-04 10:00+00', '2', pg_temp.share_page('AAAAAAAAAAAA'));
-- n3 comes through link B and writes 30 hours later: brought, not activated.
select pg_temp.event('n3a', 'landing_viewed', '2026-07-05 10:00+00', '3', pg_temp.share_page('BBBBBBBBBBBB'));
select pg_temp.event('n3b', 'message_sent', '2026-07-06 16:00+00', '3', '{"turnNumber": 1}');
-- n4 comes from a shared image (UTM), writes: counted apart from links.
select pg_temp.event('n4a', 'landing_viewed', '2026-07-05 11:00+00', '4',
  '{"referrerHost": null, "utmSource": "share_image", "utmMedium": null, "utmCampaign": null}');
select pg_temp.event('n4b', 'message_sent', '2026-07-05 11:05+00', '4', '{"turnNumber": 1}');
-- t, the sharer's other browser, opens link A: new, but not brought by it.
select pg_temp.event('t1', 'landing_viewed', '2026-07-06 10:00+00', '7', pg_temp.share_page('AAAAAAAAAAAA'));

do $$
declare
  owners uuid[] := array['00000000-0000-0000-0000-0000000000aa']::uuid[];
  v jsonb := public.owner_virality('2026-07-01', '2026-07-08', owners);
  expected jsonb := '{
    "linksCreated": 2, "chatLinksCreated": 1, "sharers": 1,
    "linkOpens": 5, "linkOpenVisitors": 5,
    "attributedNewVisitors": 3, "activatedNewVisitors": 1,
    "imageShareNewVisitors": 1, "activeVisitors": 4,
    "topShares": [
      {"shareId": "AAAAAAAAAAAA", "newVisitors": 2, "activated": 1},
      {"shareId": "BBBBBBBBBBBB", "newVisitors": 1, "activated": 0}
    ]
  }';
  visitors jsonb;
begin
  if v is distinct from expected then
    raise exception E'owner_virality mismatch:\nexpected %\ngot      %', expected, v;
  end if;
  -- Deleting a share's content must not change past numbers.
  update public.shared_conversations set turns = null, deleted_at = now()
  where share_id in ('AAAAAAAAAAAA', 'BBBBBBBBBBBB');
  v := public.owner_virality('2026-07-01', '2026-07-08', owners);
  if v is distinct from expected then
    raise exception E'owner_virality changed after deleting content:\n%', v;
  end if;
  -- First-touch source: link arrivals are share_link, the image one share_image.
  select jsonb_object_agg(left(visitor_key, 1), source) into visitors
  from public.dashboard_visitors(owners) where left(visitor_key, 1) in ('1', '4');
  if visitors is distinct from '{"1": "share_link", "4": "share_image"}'::jsonb then
    raise exception 'dashboard_visitors sources: %', visitors;
  end if;
end;
$$;

-- Expired shares lose their turns and keep their row; after 400 days the
-- row goes too.
set local role service_role;
do $$
begin
  assert public.delete_expired_shares() = 0;
  update public.shared_conversations set expires_at = now() - interval '1 day'
  where share_id = 'OOOOOOOOOOOO';
  assert public.delete_expired_shares() = 1;
  assert (select turns is null and deleted_at is not null
    from public.shared_conversations where share_id = 'OOOOOOOOOOOO');
  update public.shared_conversations set created_at = now() - interval '401 days'
  where share_id = 'OOOOOOOOOOOO';
  perform public.delete_expired_shares();
  assert not exists (select 1 from public.shared_conversations
    where share_id = 'OOOOOOOOOOOO');
  -- A deleted share must have no turns; a live one must have them.
  begin
    update public.shared_conversations set deleted_at = now() where share_id = 'AAAAAAAAAAAA'
      and turns is not null;
    insert into public.shared_conversations (share_id, delete_key_hash, expires_at,
      language, scope, turns)
    values ('CCCCCCCCCCCC', repeat('0', 64), now() + interval '1 day', 'en', 'reply', null);
    raise exception 'a live share without turns was accepted';
  exception when check_violation then
    null;
  end;
end;
$$;
reset role;
do $$
begin
  if has_table_privilege('anon', 'public.shared_conversations', 'select') then
    raise exception 'anon can read shared conversations';
  end if;
end;
$$;
rollback;
