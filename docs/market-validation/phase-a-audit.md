# Phase A: audit of code and production, and the proposed architecture

Checked on 2027-01-01 (about 23:00 UTC) against GitHub, Vercel, Railway and
Supabase directly. Nothing was changed in production. This file holds no keys,
account ids or personal data.

## 1. What runs in production

| Part | What is live | Source |
| --- | --- | --- |
| Vercel (static `dist` + 10 proxy functions in `api/`) | commit `3b70e68`, branch `web/public-access`, READY | deployment list |
| Railway (`dev.mjs --beta`, Dockerfile, node:24-alpine) | commit `3b70e68`, branch `web/public-access`, status SLEEPING (sleep on) | deployment list |
| Supabase | 5 migrations, the same 5 files as `supabase/migrations/` | migration list |
| Stripe | live mode, restricted key (Checkout Sessions write only), webhook for 2 checkout events | Railway log line |
| Model | `claude-opus-5-6` (no override variable set), prompt `unemployed-chat-v4`, effort low, max_tokens 1024 | code + variable names |

- Railway's service settings still show source commit `ce5a3a7`; the running
  deployment's own record says `3b70e68`. The deployment record is what runs.
- Neither host deploys on push. Both were deployed by hand: Vercel by
  redeploying with the latest commit, Railway by applying staged changes.
- Vercel preview deployments proxy to the production Railway server
  (`server/web-proxy.js` has one fixed upstream), so a preview uses production
  data and production money. Previews are behind Vercel login.
- Regions: Vercel functions iad1 (US East), Railway europe-west4, Supabase
  us-east-1. Every chat crosses the Atlantic at least twice. Not in scope, but
  moving Railway to a US East region would cut latency.
- `npm test`: 433 of 433 pass on `3b70e68` (Node 24.5).

## 2. Branches and pull requests

```
badb20c (main before PR #1)
 ├─ main = dff98a1: + Claude task workflow (1cb8559, 5abafb0, PR #1 merged)
 └─ cd8ff14 → fe6047a → 2916123 → 577cfbc (+ PR #3, prompt v3)
      → 4b3c6de beta/invite-only (prompt v4, invite beta)
          ├─ a142e16 billing/shadow-meter
          └─ 98c29a7 web/vercel-beta → ce5a3a7 → a978cf0 → d83c290
               → ea24fab → 3b70e68  = web/public-access = production
```

- Only in `main`: `.github/workflows/claude-task.yml` and
  `docs/claude-handoff.md`. A trial merge of `origin/main` into
  `web/public-access` has **no conflicts**.
- Only in production: 12 commits (Phase 6A prompt to the privacy footer).
- Open PRs form a stack, none merged:
  - #4 `beta/invite-only` → `main`: fully inside production.
  - #5 `billing/shadow-meter` → `beta/invite-only`: **superseded**. Its
    `meter.js` and tests are byte-identical in production, and
    `chat-api.js` moved on.
  - #6 `web/vercel-beta` → `beta/invite-only` and #7 `web/public-access` →
    `web/vercel-beta`: fully inside production.
- Eval-only branches, not for main: `experiment/phase6b-model-comparison`,
  `experiment/phase6d-conversation-eval`, `experiment/phase6e-conversation-v3`
  (has its own one-off workflow `phase6e-once.yml`).
- Issue #2 is still open though its change (PR #3) is in production.
- GitHub: `main` has no branch protection. There is **no CI on pull
  requests**. The only workflow on `main` is the owner-triggered Claude task;
  it checks out and targets `feature/phase6c-opus`, which is 12 commits behind
  production, and runs Node 22 while Railway runs Node 24.

## 3. Limits and money, checked against code and production

| Setting | Code | Production |
| --- | --- | --- |
| Free replies per person per UTC day | 20 (`FREE_REPLIES_PER_PERSON`) | 20 |
| Free replies per network address | 60, only when `PROXY_SECRET` is set | 60 (it is set) |
| Free replies for everyone per day | 500 default, `FREE_DAILY_TOTAL` | 500 (variable not set) |
| Credit pack | USD 5.00 inline price | USD 5.00, live |
| Price of a paid reply | cost × 1.5 in integer nano-USD | same |
| `BETA_DAILY_CALLS` | ignored whenever login (quota) is on | set, but has no effect |

Problems found:

1. **A balance can go below zero.** `spend_credits` subtracts after the reply
   and the server only checks `balance > 0` before it. With one server the
   in-memory "one reply in progress per person" lock limits this to one reply;
   with two servers it would not.
2. **No spending limit in dollars.** The 500 free replies cap counts calls,
   not cost. Measured typical free reply: about USD 0.004. The request limits
   (7 user turns of 350 characters, 6 replies of 500, 1,024 output tokens)
   bound one reply at roughly USD 0.06, an estimate to be computed exactly in
   Phase D. So 500 free replies cost about USD 2 on a normal day and up to
   about USD 30 on the worst. Paid replies have no dollar limit at all.
3. **Free-reply cost is not stored anywhere.** Costs exist only in Railway log
   lines. Only paid replies reach the `credit_ledger`. So free-user cost, cost
   per visitor and daily spend cannot be computed today.
4. **Failed calls are invisible.** A reply that Anthropic billed but we did not
   show (truncated, refused, too long, PASS or urgent output) is neither
   logged with its cost nor charged. The free counter is taken before the call
   and is not returned on failure.
5. **Cache tokens make a paid reply free.** `meter.js` returns no price when
   Anthropic reports any cache tokens, and an unpriced reply is never charged.
   No caching is used now, but the pricing table has no cache rates or
   version.
6. **Stripe fees, refunds and disputes are not recorded.** The webhook listens
   to two checkout events; the ledger has gross purchases only. Reading fees
   needs "Balance transactions: read" on the restricted key; disputes need
   `charge.dispute.*` on the webhook. Both are dashboard changes.
7. **No kill switch** except removing the Anthropic key, which stops the
   server from starting.

What is right and stays: integer nano-USD everywhere, idempotent purchase
grants per Checkout Session, RLS on every table with no browser grants
(Supabase's "RLS without policy" notices are intended), hashed visitor ids and
keyed-hash addresses, no text in logs.

## 4. Analytics today

- Only a **browser-local** event log (`dist/events.js`, 6 types: reply_shown,
  vote_changed, reply_copied, share_clicked, share_image_downloaded,
  share_completed). It never leaves the browser; a test enforces that no other
  file has network code.
- No server analytics, Vercel Web Analytics off, no third-party scripts.
- **Public promises that block collection:** `/privacy` says "No ads, no
  trackers, no analytics" and that the usage log stays in the browser; How it
  works and the beta page say the same. These must change, and visitors told,
  before anything is collected.
- Existing guarantees to keep: temporary chats and serious-mode exchanges
  produce no events; events never hold prompt or reply text.

## 5. Proposed architecture

### 5.1 Analytics: first-party in Supabase, not PostHog

| | First-party (Railway + Supabase) | PostHog |
| --- | --- | --- |
| New vendor, script or cookie | none | script, CSP change, own cookie or id |
| Fits "no trackers" | yes, with an honest notice | no |
| Payments and cost joins | same database as the ledger | needs export |
| Funnels, retention UI | we build SQL and one page | ready-made |
| Session replay / autocapture risk | none by construction | must be turned off |

Recommendation: first-party. The questions are answered by a few SQL
aggregates; PostHog's strengths (autocapture, replay) are what we must not use.

- **One table `analytics_events`**: `event_id` uuid primary key (insert ... on
  conflict do nothing, so retries never double count), `schema_version`,
  `event_type`, `occurred_at` (client clock) and `received_at` (server),
  `visitor_key`, `user_id` (null when anonymous), `session_id`, `chat_id`,
  `turn_id`, `source` (client or server), `is_internal`, `is_bot`,
  `app_version`, and `properties` jsonb with an allowlist per event type. Free
  text is rejected; only ids, enums and numbers pass.
- **Identity**: `visitor_key` is a server-side HMAC of the existing
  `__Host-visitor` cookie, so the browser gets no new identifier and never sees
  the key. On login the server writes `visitor_key → user_id` once
  (`identity_links`), which stitches the anonymous history to the account in
  queries. New versus returning comes from the first event of a visitor key.
- **Server-authoritative events** (the page cannot fake them): reply
  received or failed with model, prompt version, tokens, cost and latency;
  free_limit_reached; login_completed; checkout_started (session created);
  checkout_completed (webhook only); credits_consumed. checkout_cancelled is
  the return to `/?credits=cancelled`, reported by the page and marked as such.
- **Client events** go in small batches to one new endpoint, `POST
  /api/events`, with the same origin checks as chat. Share success is only
  `share_completed` (the share sheet resolved), never the click. A retry is
  `reply_regenerated` linked by `retryOfTurnId`, not a negative vote.
- **Acquisition**: referrer reduced to its host; `utm_source`, `utm_medium`,
  `utm_campaign` only, lowercased, 64 characters, `[a-z0-9._-]`. Read once at
  landing, then removed from the address bar.
- **Exclusions, stored as flags, not by deleting rows**: owner accounts and
  browsers the owner marks as internal; obvious bots (user-agent checked on
  the server, only the flag kept). Dashboards exclude flagged rows and say how
  many. Visitors who leave at once stay in every denominator.
- **Never collected**: message or reply text, raw IP, user agent, tokens,
  cookies, card data. Temporary chats and serious mode send nothing, as now.
  Global Privacy Control turns sending off.
- **Future AI fields**: `properties` may carry `experiment_id`,
  `generation_strategy`, `humor_strategy`, `candidate_count`,
  `selected_candidate_id`, `ranking_version`, `experiment_assignment`,
  `selection_probability`, only when a real value exists (never filled with a
  guess, same rule as the local log).

### 5.2 Cost accounting and guardrails

- **`usage_records`**, one row per upstream call, shown or not: request id,
  time, user or visitor key, chat id, requested and answered model, prompt
  version, pricing version, input, output, cache-write and cache-read tokens,
  provider cost, customer charge, funding (free, credits, none), outcome,
  latency. Missing usage gives cost null plus a discrepancy reason, never a
  guessed amount.
- **Versioned price table** in code (`anthropic-2026-12`) with cache rates, so
  cached tokens are priced instead of making a reply free.
- **Reservations in the database**: before calling Anthropic the server
  reserves the worst-case cost of this request against the daily free budget,
  the daily total budget, the monthly budget and, for credits, the user's
  balance (balance minus open holds). One SQL function does all of it under
  row locks, so concurrent requests on any number of servers cannot pass a
  limit. After the reply the hold settles at the actual cost; a failure
  without usage releases it. A balance never goes negative.
- **Limits from environment variables**: daily free USD, daily total USD,
  monthly USD, input size, output tokens, per-person rate and concurrency.
  Unset budgets mean "measure and alert only".
- **Kill switch**: a row in the database, set from the owner dashboard and
  read by the same reservation call, so the next request already answers
  locally; no redeploy.
- **Budget exhausted**: the site stays up, chats answer with the written jokes,
  the page labels them as local, and credits are never touched.
- **Alerts at 50, 75, 90 and 100 %** of each budget: a log line once per
  threshold per period and a banner on the owner dashboard. Email or chat
  alerts would need a new service, so not now.
- **Money kept apart**: provider expense (`usage_records`), customer credit
  deduction and gross receipts (`credit_ledger`), Stripe fees, refunds and
  disputes (new ledger fields, filled when Stripe access allows), outstanding
  credit (sum of balances), infrastructure cost (a small monthly table the
  owner fills in). Net contribution margin = recognized usage revenue −
  provider cost (free and paid) − Stripe fees − infrastructure.

### 5.3 Owner-only dashboard

- A page at `/owner` and read-only endpoints under `/api/owner/`, answered by
  SQL functions that only the server may call. Access needs a logged-in
  account whose id is in `OWNER_USER_IDS` on Railway; everyone else gets 404.
- Vercel functions: 10 now; `api/events` and `api/owner/[action].js` make 12,
  the Hobby limit. A test already guards the count.
- Every number shows its sample size, window and exclusions. No significance
  claims below a stated minimum sample.

### 5.4 Git and deployment

1. `integration/main-production` from `3b70e68`, merge `origin/main` (clean).
2. Point `claude-task.yml` at `main` instead of `feature/phase6c-opus`.
3. Add `ci.yml` on pull requests and pushes to `main`: Node 24, `npm test`
   (unit, regression, billing, privacy and API contract tests already run
   there), Docker build plus a start-up check of `/healthz`, and the Vercel
   build script.
4. Open the integration PR to `main`. After approval: merge, switch Vercel
   and Railway to `main`, close #4–#7 with a note (their commits are in
   `main`), close issue #2. No branch is deleted or force-pushed.
5. Workflow: `main` = production, `feature/*` = work, PRs run CI, production
   is promoted by hand. Real preview testing needs a staging backend (see
   decisions).

Rollback: Vercel "instant rollback" to the previous production deployment;
Railway rollback to the previous deployment; in git, revert the merge commit on
`main` (no reset, no force push). New migrations only add tables and
functions, so old code keeps working if they stay.

## 6. Decisions that need the owner

1. First-party analytics instead of PostHog.
2. How visitors are told and asked. Recommended: collection on by default for
   anonymous, text-free events, the privacy page and How it works rewritten,
   a Settings switch to turn it off, Global Privacy Control respected. The
   alternative is an opt-in banner for everyone. Not legal advice.
3. Budget amounts for the daily free, daily total and monthly limits, and
   whether they block or only alert at first.
4. When credits run low: refuse a reply the balance cannot cover at worst
   case (leftover cents stay unusable), or allow the last reply and absorb
   the shortfall (balance stops at exactly zero).
5. Stripe: add "Balance transactions: read" to the restricted key and the
   dispute and refund events to the webhook (dashboard changes by the owner).
6. Staging: a second free Supabase project plus a Railway staging environment
   (Railway bills usage), or previews stay frontend-only.
7. Analytics retention (proposed 400 days, enough for D30 cohorts over a year).
