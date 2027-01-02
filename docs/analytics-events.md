# Usage stats: events, identity and exclusions

First-party usage stats for market validation, added 2027-01-02. No third-party
script, no cookie of its own, no session replay, no automatic capture: the page
sends only the events listed in `dist/analytics-schema.js`.

## Flow

1. `dist/app.js` calls `trackUsage` / `trackTurn` at the points listed below.
2. `dist/analytics.js` adds the envelope, keeps the session and queues events.
   A batch goes after 5 seconds, at 25 events, or when the tab is hidden (then
   with `keepalive`). A failed batch is not retried.
3. `dist/analytics-client.js` posts `{ events }` to `/api/events` (Vercel proxy
   route `events`, which passes on the session and visitor cookies, the user
   agent and `Sec-GPC`).
4. `server/analytics.js` checks every event against the schema and refuses the
   whole batch if one does not fit. It then inserts the batch into
   `analytics_events`; an `event_id` that is already stored is skipped.

## When nothing is sent

- A server without login (the local server), or one that did not answer.
- A temporary chat, for every event type.
- A serious-mode exchange: turn events are sent only for saved turns.
- The user turned usage stats off in Settings (`unemployedgpt.usage-stats` =
  `off`).
- The browser sends Global Privacy Control. The page sends nothing. The server
  also keeps nothing from a request with `Sec-GPC: 1`.

## Envelope (schema version 1)

| Field | Meaning |
| --- | --- |
| `eventId` | random id from the page; primary key, so repeats count once |
| `eventType` | one of the types below |
| `schemaVersion` | 1 |
| `occurredAt` | page clock, ISO time; refused if older than 24 h or more than 5 min ahead |
| `sessionId` | a new session starts after 30 minutes without events, shared by tabs |
| `chatId`, `turnId` | the app's ids, or null |
| `appVersion` | `APP_VERSION` in `dist/app.js` |
| `uiLanguage` | `en` or `ko` |
| `properties` | exactly the properties of its type |

The server adds these columns:

- `visitor_key`: SHA-256 of the `__Host-visitor` cookie, the same cookie that counts free replies.
- `user_id`: set when the visitor is logged in.
- `is_bot`: set when the user agent names a crawler or a scripted browser. The user agent itself is not kept.
- `is_internal`: set for accounts listed in `OWNER_USER_IDS`.
- `received_at`: the server's clock.

## Event types

| Type | Sent when | Properties |
| --- | --- | --- |
| `landing_viewed` | each page load on the hosted app | `referrerHost` (host only; null on a return from login or payment), `utmSource`, `utmMedium`, `utmCampaign` (lowercase words or null). Only when present: `utmContent` (`utm_content`), `referralId` (`?ref=`, else `?referral_id=`), `shareId` and `page` (docs/sharing.md). All are taken out of the address once read. |
| `session_started` | the first event of a session | none |
| `conversation_started` | the first saved turn of a chat | `chatMode` (`claude` or `local`) |
| `message_sent` | a saved turn, together with its reply | `turnNumber`, `promptLength` (characters), `language`, `personaId`, `isRetry` |
| `reply_received` | a saved turn's reply is shown | `turnNumber`, `responseSource` (`scripted`, `model`, `claude`), `generatorVersion`, `modelId`, `promptVersion`, `jokeId`, `personaId`, `moodId`, `moodSource`, `responseLatencyMs`, `fallbackReason` (`free_limit`, `free_budget`, `budget`, `paused` or null), `retryOfTurnId`, `candidateCount`, `selectionProbability` (1 for scripted, null otherwise), `rankingVersion`, `contentVersion` |
| `reply_failed` | a Claude request failed; the turn is undone | `turnNumber`, `errorCode`, `responseLatencyMs` |
| `reply_regenerated` | a "Try again" reply was shown | `retryOfTurnId`, `responseSource` |
| `persona_changed`, `language_changed` | the user changed them | from and to |
| `funny_vote`, `meh_vote`, `vote_removed` | a vote changed | `jokeId`, `responseSource`, `previousVote` |
| `reply_copied` | Copy | `jokeId`, `responseSource`, `method` |
| `share_clicked` | the share dialog opened; says nothing about sharing | `jokeId`, `responseSource`, `trigger` |
| `share_image_downloaded` | Save PNG | `jokeId`, `responseSource` |
| `share_completed` | the share sheet reported success | `jokeId`, `responseSource`, `method` |
| `free_limit_reached` | the server answered `free_limit` | none |
| `login_started` | Google button, or an email link was sent | `method` |
| `login_completed` | back with `?login=ok` and logged in | none |
| `checkout_started` | a Stripe payment page opened | none |
| `checkout_cancelled` | back with `?credits=cancelled` | none |

- `turnNumber` counts each question once. A retry gets the number of the question it asked again. Only saved turns count, so in a chat longer than the saved history (60 turns) the numbers start later.
- `jokeId` is the app's own id for a written joke, such as `homework.lazy.en`. It shows which topic the scripted ranking matched, never the user's words.
- `reply_received` may later carry `experimentId`, `experimentAssignment`, `generationStrategy`, `humorStrategy` and `selectedCandidateId`. They appear only when a real value exists; they are never filled with a guess.

## Launch funnel events, worked out from these

The launch plan names eleven events. None is sent as its own event; each is
counted from the events above by `owner_growth` and `owner_virality`, so no
fact is stored twice (docs/dashboard-metrics.md, Growth).

| Launch name | Counted as |
| --- | --- |
| `landing_view` | `landing_viewed` |
| `first_message_sent` | a browser's first `message_sent` ever |
| `first_response_received` | a browser's first `reply_received` ever |
| `conversation_started` | `conversation_started` |
| `conversation_5_messages`, `conversation_10_messages` | a chat's `message_sent` with `turnNumber` 5 or 10 |
| `share_clicked` | `share_clicked` |
| `share_created` | `share_link_created` |
| `shared_link_opened` | `landing_viewed` with `page: 'share'` |
| `referred_user_activated` | a new browser whose first landing carries a `shareId` and that sent a message within 24 hours |
| `returning_user` | a browser seen on a later UTC day than its first |

## What comes from the server, not from page events

- **Payments and spent credits:** from `credit_ledger`, written by the Stripe webhook and by each paid reply.
  - `checkout_completed` = a `purchase` row.
  - `credits_consumed` = `usage` rows.
  - A repeat purchase = a user's second or later `purchase` row.
- **Model cost and tokens:** from the server's per-request usage records (Phase D).
- The page's `checkout_started` and `free_limit_reached` are funnel steps only. They are never used as revenue or usage.

## Identity

- Anonymous: the `visitor_key`. It lasts as long as the visitor cookie (1 year) and differs per browser and device.
- Logged in: every event also carries `user_id`. While logged in, the server writes `identity_links (visitor_key, user_id)` once per pair.
- Queries join a browser's events from before login to the account through `identity_links`.
- A browser used by two accounts links to both. Metrics count it as one visitor before login, and count each account from its own login on.
- Deleting an account sets `user_id` to null in `analytics_events` and deletes its `identity_links` rows.

## Exclusions

Rows are kept and flagged, never deleted, so dashboards can report how many they left out:

- `is_bot`: self-declared crawlers and scripted browsers. A bot that copies a real browser's user agent is not caught.
- `is_internal`: events from accounts in `OWNER_USER_IDS`. Dashboards also exclude visitors that `identity_links` ties to those accounts, which covers the owner's browsing while logged out.

Visitors who leave right away are not excluded.

## Retention

- Rows older than 400 days are deleted. Each server does this once a UTC day through `delete_old_analytics_events`.
- The page keeps only the session id, its last event time, and the on/off choice.
