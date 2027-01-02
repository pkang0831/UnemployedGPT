-- Shared conversations and share attribution (docs/sharing.md). Only the
-- Railway server reads and writes them (service_role); RLS is on with no
-- policies and the browser roles have no grants.

-- A conversation someone chose to make public as a link, /s/<share_id>.
-- turns holds what they shared (their questions and the replies), checked by
-- the server: at most 10 turns, no serious-mode text. The creator can delete
-- it with a key kept in their browser; only its SHA-256 is stored here.
-- Deleting or expiring a share removes its turns and sets deleted_at; the row
-- stays, without content, so past attribution does not change. Rows older
-- than 400 days (the usage stats' retention) are removed entirely.
create table public.shared_conversations (
  share_id text primary key check (share_id ~ '^[A-Za-z0-9_-]{12}$'),
  delete_key_hash text not null check (delete_key_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  creator_visitor_key text check (creator_visitor_key ~ '^[0-9a-f]{64}$'),
  creator_user_id uuid references auth.users (id) on delete set null,
  language text not null check (language in ('en', 'ko')),
  scope text not null check (scope in ('reply', 'chat')),
  -- Ten turns of 1,000 + 2,000 Korean characters are about 90 KB.
  turns jsonb,
  deleted_at timestamptz,
  constraint shared_conversations_turns_check check (
    (deleted_at is null and turns is not null
      and jsonb_typeof(turns) = 'array'
      and jsonb_array_length(turns) between 1 and 10
      and pg_column_size(turns) < 131072)
    or (deleted_at is not null and turns is null)
  )
);
create index shared_conversations_expires_idx on public.shared_conversations (expires_at);
create index shared_conversations_created_idx on public.shared_conversations (created_at);

alter table public.shared_conversations enable row level security;
revoke all on table public.shared_conversations from anon, authenticated;

-- Removes the turns of shares past their expiry, and whole rows older than
-- 400 days. Returns how many shares lost their turns.
create function public.delete_expired_shares()
returns integer
language plpgsql
set search_path = ''
as $$
declare
  expired_count integer;
begin
  update public.shared_conversations
  set turns = null, deleted_at = now()
  where expires_at < now() and deleted_at is null;
  get diagnostics expired_count = row_count;
  delete from public.shared_conversations
  where created_at < now() - interval '400 days';
  return expired_count;
end;
$$;

-- First-touch source, now with share links: a first landing that carries a
-- shareId is 'share_link'. Same columns as before.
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

-- Virality for [p_from, p_to), UTC days (docs/dashboard-metrics.md):
-- links created, link opens, new browsers whose first landing came through a
-- share link (not the sharer's own browser or account), and those of them who
-- sent a message within 24 hours. The page works out i, c and K = i × c.
create function public.owner_virality(p_from date, p_to date, p_owner_ids uuid[])
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  range_start timestamptz := p_from::timestamp at time zone 'utc';
  range_end timestamptz := p_to::timestamp at time zone 'utc';
  result jsonb;
begin
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > 400 then
    raise exception 'A range is 1 to 400 days';
  end if;

  with owner_browsers as (
    select visitor_key from public.identity_links where user_id = any (p_owner_ids)
  ),
  created as (
    select * from public.shared_conversations shares
    where shares.created_at >= range_start and shares.created_at < range_end
      and (shares.creator_user_id is null or not shares.creator_user_id = any (p_owner_ids))
      and (shares.creator_visitor_key is null
        or shares.creator_visitor_key not in (select visitor_key from owner_browsers))
  ),
  clean as (
    select * from public.dashboard_clean_events(p_owner_ids)
  ),
  range_events as (
    select * from clean where occurred_at >= range_start and occurred_at < range_end
  ),
  share_page_views as (
    select * from range_events
    where event_type = 'landing_viewed' and properties ->> 'page' = 'share'
  ),
  first_landings as (
    select distinct on (visitor_key) visitor_key, occurred_at,
      properties ->> 'shareId' as share_id,
      properties ->> 'utmSource' as utm_source
    from clean
    where event_type = 'landing_viewed'
    order by visitor_key, occurred_at
  ),
  newcomers as (
    select visitors.visitor_key, visitors.first_seen_at, first_landings.share_id,
      first_landings.utm_source
    from public.dashboard_visitors(p_owner_ids) visitors
    join first_landings using (visitor_key)
    where visitors.first_seen_at >= range_start and visitors.first_seen_at < range_end
  ),
  -- A share link's own creator opening it is not a new visitor it brought.
  attributed as (
    select newcomers.* from newcomers
    left join public.shared_conversations shares on shares.share_id = newcomers.share_id
    where newcomers.share_id is not null
      and newcomers.visitor_key is distinct from shares.creator_visitor_key
      and not exists (
        select 1 from public.identity_links links
        where links.visitor_key = newcomers.visitor_key
          and links.user_id = shares.creator_user_id
      )
  ),
  activated as (
    select attributed.* from attributed
    where exists (
      select 1 from clean messages
      where messages.visitor_key = attributed.visitor_key
        and messages.event_type = 'message_sent'
        and messages.occurred_at < attributed.first_seen_at + interval '24 hours'
    )
  )
  select jsonb_build_object(
    'linksCreated', (select count(*) from created),
    'chatLinksCreated', (select count(*) from created where scope = 'chat'),
    'sharers', (select count(distinct coalesce(creator_user_id::text, creator_visitor_key))
      from created),
    'linkOpens', (select count(*) from share_page_views),
    'linkOpenVisitors', (select count(distinct visitor_key) from share_page_views),
    'attributedNewVisitors', (select count(*) from attributed),
    'activatedNewVisitors', (select count(*) from activated),
    'imageShareNewVisitors', (select count(*) from newcomers
      where utm_source = 'share_image'),
    'activeVisitors', (select count(distinct visitor_key) from range_events
      where event_type = 'message_sent'),
    'topShares', coalesce((
      select jsonb_agg(jsonb_build_object('shareId', share_id, 'newVisitors', newcomer_count,
        'activated', activated_count) order by activated_count desc, newcomer_count desc)
      from (
        select attributed.share_id, count(*) as newcomer_count,
          count(*) filter (where attributed.visitor_key in
            (select visitor_key from activated)) as activated_count
        from attributed group by attributed.share_id
        order by 3 desc, 2 desc limit 10
      ) top
    ), '[]'::jsonb)
  ) into result;
  return result;
end;
$$;

revoke execute on function public.delete_expired_shares() from public, anon, authenticated;
revoke execute on function public.owner_virality(date, date, uuid[])
from public, anon, authenticated;
grant execute on function public.delete_expired_shares() to service_role;
grant execute on function public.owner_virality(date, date, uuid[]) to service_role;
