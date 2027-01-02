-- analytics_events: a repeated event is stored once, old events are deleted,
-- text does not fit a column, and browser roles cannot read it.
begin;
insert into public.analytics_events (event_id, schema_version, event_type, occurred_at,
  visitor_key, session_id, app_version, ui_language)
values
  ('keep', 1, 'session_started', now() - interval '399 days', repeat('a', 64), 's', '0.4.0', 'en'),
  ('old', 1, 'session_started', now() - interval '401 days', repeat('a', 64), 's', '0.4.0', 'en')
on conflict (event_id) do nothing;
insert into public.analytics_events (event_id, schema_version, event_type, occurred_at,
  visitor_key, session_id, app_version, ui_language)
values ('keep', 1, 'session_started', now(), repeat('a', 64), 's', '0.4.0', 'en')
on conflict (event_id) do nothing;
set local role service_role;
do $$
begin
  assert (select count(*) from public.analytics_events) = 2;
  assert public.delete_old_analytics_events(400) = 1;
  assert (select array_agg(event_id) from public.analytics_events) = array['keep'];
end;
$$;
reset role;
do $$
begin
  begin
    insert into public.analytics_events (event_id, schema_version, event_type, occurred_at,
      visitor_key, session_id, app_version, ui_language)
    values ('x', 1, 'I want to quit', now(), repeat('a', 64), 's', '0.4.0', 'en');
    raise exception 'text was accepted as an event type';
  exception when check_violation then
    null;
  end;
  if has_table_privilege('anon', 'public.analytics_events', 'select') then
    raise exception 'anon can read usage stats';
  end if;
end;
$$;
rollback;
