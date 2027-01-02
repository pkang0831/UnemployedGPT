# Cost accounting and guardrails

Added 2027-01-02 (Phase D). Every Claude request on the hosted app is
reserved before it is sent and settled after it, in Supabase, so its cost is
known, budgets hold across servers, and a credit balance never goes below zero.
Money is integer nano-US-dollars (1 USD = 1,000,000,000) everywhere.

## Flow of one request

1. `server/chat-api.js` checks the request, urgency and this server's own
   rate limits: one request in progress and 10 a minute per person, 30 at
   once. These keep floods off Supabase; step 3 enforces the per-person ones
   for every server together.
2. `cost.js planReservation` works out the request's worst case. The prompt is
   counted as one token per UTF-8 byte of the system prompt and the messages,
   plus 256 tokens and 16 per message. Output is the full `max_tokens` (1,024).
   Both are priced at the model's input and output prices.
   - `reservedCostNanoUsd`: that cost.
   - `heldCreditNanoUsd`: its price at 1.5×.
3. `reserve_reply` (SQL) takes one advisory lock, so reservations from all
   servers happen one at a time. It then, in order:
   - returns `busy` when the same person (account or browser) has a request
     in progress, on any server: a reservation younger than 30 seconds (a
     request times out after 15)
   - returns `rate_limited` when the person already sent 10 requests to
     Claude this UTC minute, or their network address 30 (counted in
     `reply_rate`, added 2027-01-02)
   - returns `paused` when the kill switch is off
   - returns `budget` when an enforced day or month budget would be passed
   - counts the free reply (same counts as before) and returns `free`
   - returns `free_budget` when the person still has free replies but the
     site's free allowance ran out (the 500-a-day count, or an enforced free
     budget). Credits are never spent for someone who expected a free reply.
   - holds credit, up to `min(worst-case price, balance − other holds)`, and
     returns `credits`
   - otherwise returns `free_limit`
4. The request goes to Anthropic. `anthropic.js` returns the token counts
   whenever a response body was read, shown or not.
5. `cost.js usageRecord` prices the real usage (`meter.js`) and
   `settle_reply` (SQL), under the same lock, so concurrent settlements never miss
   each other's cost when they check the budget steps:
   - stores one `usage_records` row.
   - charges a shown credit reply `min(price, balance)`. The last reply of a
     balance is allowed, the balance stops at 0, and the rest is recorded as
     `absorbed_nano_usd` (owner decision 2027-01-01).
   - drops the reservation.
   - returns the new balance and any budget steps crossed for the first time.

The page answers locally for `free_limit`, `free_budget`, `budget_exhausted`
and `claude_paused`. The reply is labelled Scripted, a toast says why, and the
usage stats record the `fallbackReason`. For `busy` and `rate_limited` (429)
the page keeps the message and says to try again in a minute.

## Free replies

Set on Railway; the server logs the values at start and stops on a bad one.

| Variable | Default | Meaning |
| --- | --- | --- |
| `FREE_REPLIES_PER_ACCOUNT` | 20 | free Claude replies per logged-in account per UTC day |
| `FREE_REPLIES_PER_BROWSER` | 20 | per browser without login; 0 means only logged-in people get them |
| (per network address) | 3 × per browser | browsers without login on one address together |
| `FREE_DAILY_TOTAL` | 500 | free replies for everyone together per UTC day |

## Prices (`server/meter.js`, `PRICING_VERSION = anthropic-2027-01-02`)

USD per million tokens, standard API, checked against the pricing page on 2027-01-02:

| Model | Input | Output | Cache write 5 min | Cache write 1 h | Cache read |
| --- | --- | --- | --- | --- | --- |
| claude-opus-5-6 | 4 | 20 | 5 | 8 | 0.20 |
| claude-sonnet-5-6 | 2 | 10 | 2.50 | 4 | 0.10 |
| claude-haiku-5-5, prompt ≤ 100k | 0.10 | 0.50 | 0.125 | 0.20 | 0.01 |
| claude-haiku-5-5, prompt > 100k | 0.50 | 2.50 | 0.625 | 1 | 0.05 |

A usage is never priced by guessing. These get no cost and a discrepancy
instead:

| Case | Discrepancy |
| --- | --- |
| No usage in the response | `no_usage` |
| An unknown model | `unknown_model` |
| A service tier other than standard | `unknown_service_tier` |
| Cache writes without their 5-minute / 1-hour split | `unknown_cache_duration` |
| An amount too large for exact integers | `too_large` |

A shown credit reply without a price is not charged; its discrepancy is `unpriced`.

## Discrepancies in `usage_records.discrepancy`

| Value | Meaning |
| --- | --- |
| `no_usage` | Anthropic returned no usage, for example an HTTP error or an unreadable body |
| `usage_unknown_after_abort` | the request was stopped (timeout or page left) before a response; Anthropic may still bill what was generated |
| `unknown_model`, `unknown_service_tier`, `unknown_cache_duration`, `too_large` | usage could not be priced |
| `unpriced` | a shown credit reply was not charged because it had no price |
| `charge_capped` | the balance covered only part of the price; see `absorbed_nano_usd` |
| `exceeded_reservation` | the real cost was above the reservation |
| `reservation_missing` | settled without a live reservation, for example a reservation older than 15 minutes |

## Budgets

Set on Railway. Amounts are USD as plain decimals. An unset amount means no
budget.

| Variable | Meaning |
| --- | --- |
| `FREE_DAILY_BUDGET_USD` | cost of free replies per UTC day |
| `DAILY_BUDGET_USD` | cost of all replies per UTC day |
| `MONTHLY_BUDGET_USD` | cost of all replies per UTC month |
| `BUDGET_MODE` | `alert` (default) measures and reports only; `enforce` also stops Claude |

- A budget's use is the settled cost in the period, plus live reservations
  (younger than 15 minutes).
- At 50, 75, 90 and 100 % of each budget:
  - the server logs one line, for example
    `Budget alert: total_day 75% (15000000000 of 20000000000 nano-USD)`
  - the alert is stored in `budget_alerts`, once per budget, period and step
- The owner approved 5 / 20 / 300 USD in alert mode (2027-01-01). These values
  are set at release, not before.

## Kill switch

`cost_controls.claude_enabled`. It takes effect from the next request on every
server, with no redeploy. Turn it off with the button on `/owner`, or in SQL:

```sql
update public.cost_controls set claude_enabled = false, updated_at = now() where id = 1;
```

## Money, kept apart

| Item | Where |
| --- | --- |
| Provider expense (all replies, free and paid, shown or not) | `usage_records.provider_cost_nano_usd` |
| Unmetered requests | `usage_records` rows with cost null, by discrepancy |
| Customer credit deduction = recognized usage revenue | `usage_records.customer_charge_nano_usd`, and `credit_ledger` rows of kind `usage` |
| Absorbed price (last reply of a balance) | `usage_records.absorbed_nano_usd` |
| Gross payment receipts | `credit_ledger` rows of kind `purchase` |
| Outstanding prepaid credit | the sum of `credit_balances.balance_nano_usd` |
| Infrastructure and other monthly costs | `operating_expenses`, entered by the owner |
| Stripe fees, refunds, disputes | not recorded yet |

Stripe fees need "Balance transactions: read" on the restricted key. Refunds and
disputes need those webhook events. Both are dashboard changes for the owner.

Net contribution margin for a period:

    recognized usage revenue − provider expense − Stripe fees − operating expenses

A 1.5× price does not guarantee a profit. Free replies, unshown replies and
absorbed prices are all provider expense with no revenue.

## Known limits

- The reservation's one-token-per-byte prompt count is a safety margin, not a
  measured fact. `exceeded_reservation` shows whether it ever falls short.
- A free reply is counted at reservation and not returned when the request
  fails. This is the same as before.
- `take_free_call` and `spend_credits` stay in the database for servers still
  on older code during a deploy. The new code does not call them.
- Memory-only limits (per-person rate and concurrency) still count per server.
  The budgets and credit holds do not: they hold across servers.
