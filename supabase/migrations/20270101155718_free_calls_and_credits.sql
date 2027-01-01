-- Free Claude replies per UTC day and spending credits. Both run as the caller
-- (the server's service_role); nobody else may call them.

create index daily_usage_day_idx on public.daily_usage (day);

-- Takes one free reply for today from every subject at once, or from none:
-- false when any subject has reached its limit. Callers list 'total' first,
-- so concurrent calls queue on that row instead of deadlocking.
create function public.take_free_call(p_subjects text[], p_limits integer[])
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  today date := (now() at time zone 'utc')::date;
  subject_count integer := coalesce(array_length(p_subjects, 1), 0);
  subject_index integer;
  used_today integer;
begin
  if subject_count = 0 or subject_count <> coalesce(array_length(p_limits, 1), 0) then
    raise exception 'Each subject needs one limit';
  end if;
  for subject_index in 1 .. subject_count loop
    insert into public.daily_usage (subject, day)
    values (p_subjects[subject_index], today)
    on conflict (subject, day) do nothing;
    -- A subject's first row of the day: drop rows nobody needs any more.
    if found then
      delete from public.daily_usage where day < today - 2;
    end if;
    select count into used_today
    from public.daily_usage
    where subject = p_subjects[subject_index] and day = today
    for update;
    if used_today >= p_limits[subject_index] then
      return false;
    end if;
  end loop;
  update public.daily_usage
  set count = count + 1
  where day = today and subject = any (p_subjects);
  return true;
end;
$$;

-- Records what one Claude reply cost the user and lowers the balance, which
-- is returned. The server asks Claude only while the balance is above zero,
-- so the last reply may take it a little below.
create function public.spend_credits(
  p_user_id uuid,
  p_amount_nano_usd bigint,
  p_model text,
  p_input_tokens integer,
  p_output_tokens integer
)
returns bigint
language plpgsql
set search_path = ''
as $$
declare
  new_balance bigint;
begin
  if p_amount_nano_usd <= 0 then
    raise exception 'A reply costs a positive amount';
  end if;
  insert into public.credit_ledger
    (user_id, kind, amount_nano_usd, model, input_tokens, output_tokens)
  values
    (p_user_id, 'usage', -p_amount_nano_usd, p_model, p_input_tokens, p_output_tokens);
  insert into public.credit_balances (user_id, balance_nano_usd)
  values (p_user_id, -p_amount_nano_usd)
  on conflict (user_id) do update
  set balance_nano_usd = public.credit_balances.balance_nano_usd - p_amount_nano_usd,
      updated_at = now()
  returning balance_nano_usd into new_balance;
  return new_balance;
end;
$$;

revoke execute on function public.take_free_call(text[], integer[])
from public, anon, authenticated;
revoke execute on function public.spend_credits(uuid, bigint, text, integer, integer)
from public, anon, authenticated;
grant execute on function public.take_free_call(text[], integer[]) to service_role;
grant execute on function public.spend_credits(uuid, bigint, text, integer, integer)
to service_role;
