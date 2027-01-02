-- create_share: counts a browser's links of the last hour, deleted ones
-- included, and stores the new one in the same transaction.
begin;
set local role service_role;

create function pg_temp.make(p_id text, p_visitor text) returns text
language sql as $$
  select public.create_share(p_id, repeat('0', 64), now() + interval '90 days',
    repeat(p_visitor, 64), null, 'en', 'reply', '[{"prompt": "p", "reply": "r"}]', 2)
$$;

do $$
begin
  assert pg_temp.make('AAAAAAAAAAAA', 'a') = 'created';
  assert pg_temp.make('BBBBBBBBBBBB', 'a') = 'created';
  assert pg_temp.make('CCCCCCCCCCCC', 'a') = 'rate_limited';
  assert not exists (select 1 from public.shared_conversations
    where share_id = 'CCCCCCCCCCCC');
  -- Another browser has its own allowance.
  assert pg_temp.make('DDDDDDDDDDDD', 'b') = 'created';
  -- Deleting a link does not give it back.
  update public.shared_conversations set turns = null, deleted_at = now()
  where share_id = 'BBBBBBBBBBBB';
  assert pg_temp.make('EEEEEEEEEEEE', 'a') = 'rate_limited';
  -- Links older than an hour no longer count.
  update public.shared_conversations set created_at = now() - interval '61 minutes'
  where share_id = 'AAAAAAAAAAAA';
  assert pg_temp.make('FFFFFFFFFFFF', 'a') = 'created';
  assert (select creator_visitor_key from public.shared_conversations
    where share_id = 'FFFFFFFFFFFF') = repeat('a', 64);
end;
$$;
rollback;
