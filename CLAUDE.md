# UnemployedGPT developer guide

## Product

Make the refusal funny and specific to the question. Keep punchlines short. Preserve the English and Korean UI, the parody disclosure, and the serious fallback for distress. New jokes should target the absurdity of the task or the bot's laziness. Playful roasting of the user is intentional; keep existing lines such as "몰라, 이 게으른 자식아." The user likes direct Korean explanations and readable code.

## Local workflow

- Node 20+, no install. Run `npm test` before and after edits. Run `npm run dev` for loopback HTTP on port 4173. The app uses ES modules, so it needs this server; opening index.html from disk does not work.
- Edit the tracked source in dist/ directly. No bundler. Do not delete dist/. For a new module, add it to the allowlist in dev.mjs and to the modulepreload links in index.html.
- index.html runs the inline theme script first so the theme applies before paint, then loads main.js as a module. main.js calls startApp() in app.js with the real document, window, storage and timers. Keep all mutable state inside startApp so tests can start isolated copies.
- Modules: content.js (moods, personas, topics, templates, special lines, serious reply; data only), behavior.js (decideMood, pure), safety.js (isUrgentMessage), humor.js (generateCandidates, rankCandidates, pickScriptedReply), model.js (browser LanguageModel), storage.js, icons.js, art.js, share-card.js, app.js (screen, state and events).
- Prefer small named functions. Separate formatting from behavior changes. This copy is independent of the hosted app.

## State and call flow

- submit → isUrgentMessage → decideMood → changeMood (pin override) → askBrowserModel or pickScriptedReply → save → refresh. A 470 ms display delay runs alongside a model attempt. The 4200 ms timeout does not cancel generation.
- MOODS and PERSONAS in content.js have stable string ids, but saved turns still store array positions (n, m), so do not reorder them. Moods are labels, not separate ML models.
- Topic, mood and persona are independent inputs to humor.js. Each candidate records the dimensions it depends on. Ranking is separate from generation so it can be replaced later. Do not treat "Try again" as negative feedback.
- localStorage.lazy1 stores ko, mode and list. Each turn has q (prompt), a (reply), n (name index), m (persona), g (chat group), v (vote), ai and safe. Old turns may lack g or n. Preserve indexes or migrate saved turns. The separate appearance key is light, dark or system.
- Do not log prompts, send temporary conversations to analytics, or put API keys in browser code. The current ratings are local only. Any cloud generation feature would need a server-side credential, explicit data handling and a fallback.
- A serious-mode exchange (the urgent prompt and its reply) must not be saved to history, feedback or analytics. Earlier turns in the same chat stay saved. Not implemented yet; tracked in tests/known-bugs.test.mjs.
- tests/harness.mjs starts the app through startApp with a fake document, storage, clock and timers. characterization.test.mjs locks current behavior. known-bugs.test.mjs holds strict expected-failure tests: a fix makes them fail until they become plain tests. Tests check state, not browser layout, installed model output or real clipboard/download behavior. Check those separately when relevant. No production credentials are included.

## Known follow-ups, only when requested

1. Extract the state transition function with explicit event time. Idle, tab-switch, downvote and erased-draft states can stick across sends. Specify how each resets and test it. Preserve manual pinning.
2. Test the safety fallback for false positives and missed distress. A regex is insufficient for a public launch.
3. For an optional model integration, keep the default offline path. Preserve bilingual output and a visible indicator of the actual generator. Compare relevant jokes against canned baselines before tuning any model.
