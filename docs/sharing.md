# Sharing and share attribution

Added 2027-01-02 on the founder's priorities: share a conversation as an image
and as a link, and measure the viral coefficient K = i × c. Owner decisions
(2027-01-02):

- A link shares "this reply" by default, or "the whole chat" (up to 10 turns).
- A link is kept 90 days.
- Link previews use one brand image (`dist/og.png`).

## Image

- The share dialog draws the card (`share-card.js`). It offers **Save PNG** and,
  where the browser has a share sheet, **Share image**. The card carries a small
  `unemployedgpt.com` watermark in its bottom-right corner (added 2027-01-02).
- The share sheet also gets the address `/?utm_source=share_image`. Visits from
  shared images count as source `share_image`, apart from links.
- Nothing is stored on the server.

## Link

1. **Share a link** appears in the share dialog on the hosted app, for a saved
   turn. So it never appears for a temporary chat or a serious-mode exchange.
2. The user picks **This reply** or **The whole chat (up to 10)**, then sees a
   preview of exactly the turns the page will show, with a note: public to
   anyone who has the link, not listed by search engines, gone after 90 days,
   deletable sooner. Nothing is sent until **Create public link**; **Back**
   returns to the choice.
3. `POST /api/shares/create` (`server/shares.js`) checks every turn:
   - the fields are prompt, reply, generator, persona and mood
   - lengths follow the saved-turn limits
   - urgent text is refused (`serious_content`)
   - at most 20 links an hour per browser, deleted ones included: the SQL
     function `create_share` counts and stores in one transaction, one request
     per browser at a time, so neither several servers nor parallel requests
     get past it
   It stores the turns in `shared_conversations` with the SHA-256 of a new
   delete key, the creator's hashed visitor cookie and account, and the expiry.
   It returns the link and the delete key. A request may be up to 128 KB: ten
   turns of 1,000 + 2,000 Korean characters are about 90 KB.
4. The page keeps the delete key in `unemployedgpt.shares.v1` (`share-keys.js`)
   and shows the link with **Share link** (only where there is a share sheet;
   it opens from that click, as browsers require), **Copy link** and **Delete
   link**. Copying is not counted as sharing.
5. `/s/<id>` is rewritten to `/api/shares/page?id=<id>`. The server renders:
   - the turns, escaped
   - Open Graph tags: the first question as title, the first reply as
     description, `og.png` as image
   - `noindex`
   - a link to `/privacy` for reports
   - **Ask it the same thing**, which goes to `/?s=<id>#ask=<first question>`
     (at most 350 characters; the part after `#` never reaches a server), and
     **or ask your own question**, which goes to `/?s=<id>`
6. `share-page.js` on that page:
   - sends `landing_viewed` with `shareId` and `page: 'share'`, under the same
     opt-out and Global Privacy Control rules as the app
   - shows **Delete this share** only where the delete key is stored
7. The app puts an `#ask=` question in the box, unsent, reads `?s=<id>` and
   adds `shareId` and `page: 'app'` to its own `landing_viewed`. It then takes
   `#ask`, and `s` like UTM words, out of the address.
8. Deleting a share, by its creator or at expiry (`delete_expired_shares`,
   once a day per server), removes its turns and sets `deleted_at`. The row
   stays, without content, so past attribution and K do not change. Rows older
   than 400 days, the usage stats' retention, are removed entirely.

Usage-stats events:

- `share_link_created` (scope, turn count)
- `share_link_copied`
- `share_completed` with method `link_share`, only when the share sheet
  reports success

## Attribution and K

`owner_virality` (SQL) and the dashboard's **바이럴** section; definitions are
in docs/dashboard-metrics.md.

- A new visitor is **brought by a link** when their first landing ever carries
  a `shareId`. It does not count when:
  - it is the link creator's own browser, or
  - it is a browser tied to the creator's account through `identity_links`
- A brought visitor is **activated** when they send a message within 24 hours
  of their first event.
- The formulas:
  - **i** = brought new visitors ÷ active visitors in the range
  - **c** = activated ÷ brought
  - **K** = i × c = activated ÷ active
- Image shares are counted on their own, as new visitors with the
  `share_image` UTM source. They are not part of K.

## Limits

- The 12-function limit of the Vercel Hobby plan is reached again:
  - `api/invite.js` became a redirect in `vercel.json` to make room for
    `api/shares/[action].js`
  - the next new route has to share a function or needs the Pro plan
- The delete key lives in one browser. Clearing site data there leaves
  deletion to the 90-day expiry or an email to the owner.
- There is no report button and no moderation queue. Reports go to the
  privacy page's contact address.
