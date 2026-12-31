# UnemployedGPT developer guide

## Product

Make the refusal funny and specific to the question. Keep punchlines short. Preserve the English and Korean UI, the parody disclosure, and the serious fallback for distress. New jokes should target the absurdity of the task or the bot's laziness. Playful roasting of the user is intentional; keep existing lines such as "몰라, 이 게으른 자식아." The user likes direct Korean explanations and readable code.

## Local workflow

- Node 20+, no install. Run `npm test` before and after edits. Run `npm run dev` for loopback HTTP on port 4173. The app uses ES modules, so it needs this server; opening index.html from disk does not work.
- Edit the tracked source in dist/ directly. No bundler. Do not delete dist/. For a new module, add it to the allowlist in dev.mjs and to the modulepreload links in index.html.
- index.html runs the inline theme script first so the theme applies before paint, then loads main.js as a module. main.js calls startApp() in app.js with the real document, window, storage and timers. Keep all mutable state inside startApp so tests can start isolated copies.
- Modules: content.js (moods, personas, topics, templates, special lines, serious reply; data only), behavior.js (decideMood, pure), safety.js (isUrgentMessage), text.js (normalizeForMatching), humor.js (generateCandidates, rankCandidates, pickScriptedReply), model.js (browser LanguageModel), storage.js, icons.js, art.js, share-card.js, app.js (screen, state and events).
- Prefer small named functions. Separate formatting from behavior changes. This copy is independent of the hosted app.

## State and call flow

- submit → isUrgentMessage → decideMood → changeMood (pin override) → askBrowserModel or pickScriptedReply → save → refresh. A 470 ms display delay runs alongside a model attempt. The 4200 ms timeout aborts generation and destroys the model session.
- Idle time, a tab switch, a downvote, an erased draft and a persona switch are one-shot triggers: registerTrigger shows the name at once and the next send uses it up, even when a higher rule wins. A new chat drops it. A pinned name still wins.
- All pattern matching (mood rules, topics, safety) runs on normalizeForMatching(text): NFC, full-width ASCII to plain, curly quotes to straight. Not NFKC, which would break standalone jamo such as "ㅋ" or "ㅎㅇ". Display and storage keep the original text.
- MOODS and PERSONAS in content.js have stable string ids, but saved turns still store array positions (n, m), so do not reorder them. Moods are labels, not separate ML models.
- Topic, mood and persona are independent inputs to humor.js. Each candidate records the dimensions it depends on. Ranking is separate from generation so it can be replaced later. Topic lines and templates are ranked by joke id, never by the finished sentence: identifyScriptLine maps a saved reply back to its id, with any text in place of "@". Unused lines come first, the line used last never repeats next, and when every line was used, the one used longest ago returns. Do not treat "Try again" as negative feedback.
- localStorage.lazy1 stores ko, mode and list. Each turn has q (prompt), a (reply), n (name index), m (persona), g (chat group), v (vote), ai and safe. Old turns may lack g or n. Preserve indexes or migrate saved turns. loadSavedState validates everything it reads, falls back to index 0 for unknown names or personas, drops unreadable turns, and rewrites storage when it drops any. The separate appearance key is light, dark or system.
- Do not log prompts, send temporary conversations to analytics, or put API keys in browser code. The current ratings are local only. Any cloud generation feature would need a server-side credential, explicit data handling and a fallback.
- Serious mode overrides every personality setting: the reply shows UnemployedGPT with a neutral icon, whatever name is pinned or persona is chosen. A serious-mode exchange (the urgent prompt and its reply) is never saved to history, feedback or analytics, and ones saved by older versions are dropped on load. Earlier turns in the same chat stay saved. A model reply of PASS (any case or punctuation) also triggers serious mode.
- tests/harness.mjs starts the app through startApp with a fake document, storage, clock and timers. characterization.test.mjs locks current behavior. regressions.test.mjs covers the Phase 3 fixes, the urgent-message corpus and the topic cases; add every new miss or false alarm there. Tests check state, not browser layout, installed model output or real clipboard/download behavior. Check those separately when relevant. No production credentials are included.

## Known follow-ups, only when requested

1. Urgent-message detection is a phrase list with a regression corpus. It is still insufficient for a public launch; review it with real examples or replace it with a classifier.
2. For an optional model integration, keep the default offline path. Preserve bilingual output and a visible indicator of the actual generator. Compare relevant jokes against canned baselines before tuning any model.
