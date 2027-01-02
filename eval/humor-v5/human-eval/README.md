# Blind human comparison (v4 vs v5 pilot transcripts)

Open `index.html` in any browser (no server, no network). Send raters only
that file. `key.json` says which side code is which version; keep it away from
raters, and use it only when analysing exported votes.

- Modes: first reply only (same opener, one reply each, no simulated user)
  and full conversation (later user turns were written by a simulated user
  and differ between sides; the page says so). Pairs whose conversation had
  leaked simulator text are offered in first-reply mode only
  (`key.json` → `firstReplyOnly`).
- Left/right order is random per rater and kept across visits. Votes store
  the chosen conversation's code, not its position.
- Progress stays in the browser's localStorage; "Export votes" downloads JSON.
- Rebuild after new transcripts: `node human-eval/build.mjs` (new codes, new
  key).
