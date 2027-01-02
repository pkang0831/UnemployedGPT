# Owner dashboard: metric definitions

The page is `/owner`. Only accounts listed in `OWNER_USER_IDS` can open it;
everyone else gets 404. The numbers come from `owner_dashboard` in Supabase
(migration `owner_dashboard`) and are turned into rates by `dist/owner.js`.
The SQL is checked against hand-worked numbers in `tests/sql/dashboard.test.sql`.

## Conventions

- **Range:** UTC days, `[from, to)`. The default is the last 30 days including
  today. At most 400 days.
- **Excluded everywhere in usage numbers:**
  - events flagged `is_bot`
  - events from the owner's accounts
  - events from any browser an owner account ever used, found through
    `identity_links` (this covers the owner browsing logged out)

  Visitors who leave at once are **not** excluded.
- **Filters:**
  - Language (`ui_language` of each event) and source (the browser's first-touch
    source) apply to every usage number.
  - Persona, model and prompt apply to reply-level numbers: humor and its
    breakdowns.
  - Money numbers come from the ledger and `usage_records` and ignore all filters.
- **Sample sizes:** every rate shows `numerator / denominator`. Below 30 it is
  marked 표본 적음 (too few). The page never claims a difference is significant.
- **A visitor** is a browser (`visitor_key`, the hashed visitor cookie). One
  person on two devices counts twice.

## Acquisition

| Metric | Definition |
| --- | --- |
| Unique visitors | browsers with any event in the range |
| New visitors | browsers whose first event ever falls in the range |
| Returning visitors | unique − new |
| New accounts | `auth.users` created in the range, owner excluded. Filters do not apply. |
| Sources | new visitors by first-touch source: the UTM source of the first landing, else `share_link` when it carries a share id, else `referral` when it carries a referral id, else its referring host, else `direct`, or `unknown` without a landing event |
| Visitor → account | new accounts ÷ new visitors |

## Engagement

| Metric | Definition |
| --- | --- |
| Active visitor | a browser that sent at least one message that day |
| DAU (average) | mean over every day of the range of active visitors that day, zero days included |
| WAU / MAU | distinct active visitors in the 7 / 30 days before `to` |
| DAU/MAU | mean DAU over the 30 days before `to` ÷ MAU |
| Messages per session | message_sent per session, over every session with an event in the range. Sessions without messages count as 0. Median and mean. |
| Active session time | per session, the sum of gaps of at most 5 minutes between its events. Median and mean. |
| Conversation depth | for each chat with `conversation_started` in the range, its highest question number (a retry keeps its number). P50 and P90. |
| Reached 3 / 5 / 10 / 20 turns | conversations started in the range with depth ≥ N ÷ those conversations |
| First-message conversion | new visitors who sent a message before `to` ÷ new visitors |
| D1 / D7 / D30 retention | new visitors of the range (matching the filters within the range) with any event on exactly day 1 / 7 / 30 after their first day ÷ those whose day 1 / 7 / 30 is over |

## Humor (per shown reply, `reply_received` in the range)

| Metric | Definition |
| --- | --- |
| Funny / meh rate | replies whose **last** vote (a removal included) is funny / meh ÷ replies |
| Feedback participation | replies with any vote event ÷ replies |
| Votes per reply | vote events, removals included ÷ replies |
| Copy rate | replies copied at least once ÷ replies |
| Regeneration rate | `reply_regenerated` for those replies ÷ replies. A retry is not counted as negative. |
| Continuation rate | replies followed in the same chat by a question with a higher number ÷ replies |
| Share completion | `share_completed` (the share sheet reported success) ÷ `share_clicked` (the dialog opened), in the range |
| Breakdowns | the same counts by persona, UI language, and response source / model / prompt version |

## Monetization (credit ledger)

Stripe test-mode sessions (`cs_test_…`) and the owner's accounts are left out.

| Metric | Definition |
| --- | --- |
| Gross receipts | sum of purchases in the range |
| Free limit → checkout | browsers with `free_limit_reached` in the range that later opened checkout in the range ÷ those browsers |
| Checkout completion | purchases in the range ÷ `checkout_started` events in the range. The two come from different sources, so this can pass 100 % on small numbers. |
| Paying conversion | payers in the range ÷ active visitors in the range, unfiltered |
| ARPU / ARPPU | gross receipts ÷ unfiltered active visitors / ÷ payers |
| Repeat purchase | buyers with ≥ 2 purchases up to `to` ÷ buyers up to `to` |
| Revenue by cohort | purchases up to `to` by the month the account was created |
| Outstanding credit | the sum of positive balances now. This is a liability. |

## Growth (launch, `owner_growth`)

Unfiltered: the language, source, persona, model and prompt filters do not
apply. Owner accounts and their browsers are left out, except in costs.

| Metric | Definition |
| --- | --- |
| Daily active users (average) | browsers that sent a message that day, averaged over the range (the engagement section's DAU without its filters) |
| New activated users | browsers whose first `message_sent` ever falls in the range |
| Average messages per user | `message_sent` in the range ÷ browsers that sent one |
| Share creation rate | browsers that made a share link, saved the image or shared it through the share sheet ÷ browsers that sent a message |
| Referral conversion rate | c from Virality: new visitors brought by share links who wrote within 24 hours ÷ those brought |
| D1 / D7 retention | as in Retention, without its filters |
| API cost per new activated user | the range's Claude cost, the owner's requests included ÷ new activated users |
| Today's API cost | UTC today, every request |
| Funnel | the eleven launch events, counted as docs/analytics-events.md lists |
| Campaigns | new visitors of the range by their first landing's `utm_source / medium / campaign / content` and referral id (only landings with a UTM source, content or referral id), with how many of them sent a message; at most 50 rows |
| Daily cost | Claude cost and requests per UTC day of the range |

## Virality (share links, `owner_virality`)

| Metric | Definition |
| --- | --- |
| Links created | share links made in the range, excluding owner accounts and their browsers. Chat links and distinct sharers are shown beside it. |
| Link opens | share-page landings in the range (`landing_viewed` with `page: 'share'`), and their distinct browsers. Repeat visits included. |
| Brought new visitors | new visitors of the range whose first landing ever carries a `shareId`. The link creator's own browser and browsers tied to the creator's account are excluded. |
| Activated | brought new visitors who sent a message within 24 hours of their first event |
| i (reach) | brought new visitors ÷ active visitors in the range |
| c (conversion) | activated ÷ brought |
| **K = i × c** | activated ÷ active visitors in the range |
| Image shares | new visitors whose first landing has UTM source `share_image`. Not part of K. |
| Top links | the 10 links with the most activated visitors |

## Costs (`usage_records`, every request, the owner's included)

| Metric | Definition |
| --- | --- |
| Today / this month | provider cost since UTC midnight / since the 1st |
| Projected month | this month's cost ÷ day of month × days in the month |
| Remaining month budget | `MONTHLY_BUDGET_USD` − this month's cost |
| Range cost, free / paid | provider cost of all requests in the range, by who paid |
| Cost per active visitor | range cost ÷ unfiltered active visitors |
| Cost per 1,000 replies | range cost ÷ shown replies × 1,000. Failed and unshown requests are in the cost, not in the count. |
| Revenue | credits charged in the range (recognized usage revenue) |
| Gross margin | revenue − cost of paid requests |
| Month net contribution | this month's revenue − all provider cost − operating expenses. Stripe fees are not recorded yet, so this is too high by them. |
| Break-even paid conversion | this month's (free cost + operating expenses) ÷ (active visitors × contribution per payer). Contribution per payer = (revenue − paid cost) ÷ payers. Shown only once someone has paid and that contribution is positive. |
| Tokens | P50 / P90 / P99 of input and output tokens. Output includes thinking. |
| Most expensive | the 10 costliest requests: time, model, outcome, tokens, cost. Ids only. |
| By model and prompt | requests, shown replies and cost per answered model and prompt version |
| Record differences | counts per `discrepancy` (docs/cost-accounting.md) |
| Alerts | budget steps reached today and this month |

## Controls on the page

- **Claude on/off:** the kill switch (`set_claude_enabled`). It asks for
  confirmation and takes effect from the next request.
- **Operating expense:** adds a row to `operating_expenses` (month, category,
  amount in USD, note). These rows feed net contribution and break-even.
