# Blind human comparison (v4 vs v5 pilot transcripts)

Open `index.html` in any browser: no server, no network, no dependencies.
Send raters only that file. `key.json` says which side code is which version;
keep it away from raters and use it only for analysis.

## For raters

About 3–5 minutes: pick a language, then 6 first-reply comparisons (same
message, one answer each) and 3 full conversations (the page warns that the
later user lines differ between sides). Three questions each: which made you
laugh more, which would you send to a friend, which would you keep talking
to; A, B, tie or both bad. At the end, download the answers file and send it
back. An anonymous rater id is created in the browser; no names are asked.

## For the organizer

- 40 sets (20 Korean, 20 English) of 9 comparisons, balanced so each pair is
  shown about equally often. Hand out sets evenly with a link fragment:
  `index.html#set=ko-03`, `index.html#set=en-11`. Without one, the page draws
  a random set for the chosen language.
- A full conversation and a first reply in one set never use the same
  opener. Pairs whose conversation had leaked simulator text appear as first
  replies only (`key.json` → `firstReplyOnly`).
- Put the returned `votes-*.json` files in one folder and run
  `node human-eval/aggregate.mjs <folder>`. It reports per mode, language
  and question the v5/v4/tie/both-bad counts and v5's win rate among decisive
  votes with a 95% interval from a crossed bootstrap over raters and openers.
- This is a direction check, not a launch decision: 10–20 raters give
  90–180 votes in total.
- Rebuilding (`node human-eval/build.mjs`) makes new codes and a new key;
  votes from an older build only match the older key.
