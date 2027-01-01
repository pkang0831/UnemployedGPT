-- Adds a Stripe purchase to the user's credits, once per Checkout Session.
-- Returns false when that session was already granted, so a repeated webhook
-- adds nothing. Only the server (service_role) may call it.
create function public.grant_purchase_credits(
  p_user_id uuid,
  p_amount_nano_usd bigint,
  p_checkout_session_id text
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  ledger_id bigint;
begin
  if p_amount_nano_usd <= 0 then
    raise exception 'A purchase adds a positive amount';
  end if;
  insert into public.credit_ledger
    (user_id, kind, amount_nano_usd, stripe_checkout_session_id)
  values
    (p_user_id, 'purchase', p_amount_nano_usd, p_checkout_session_id)
  on conflict (stripe_checkout_session_id) do nothing
  returning id into ledger_id;
  if ledger_id is null then
    return false;
  end if;
  insert into public.credit_balances (user_id, balance_nano_usd)
  values (p_user_id, p_amount_nano_usd)
  on conflict (user_id) do update
  set balance_nano_usd = public.credit_balances.balance_nano_usd + p_amount_nano_usd,
      updated_at = now();
  return true;
end;
$$;

revoke execute on function public.grant_purchase_credits(uuid, bigint, text)
from public, anon, authenticated;
grant execute on function public.grant_purchase_credits(uuid, bigint, text)
to service_role;
