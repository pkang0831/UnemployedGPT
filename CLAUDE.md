# UnemployedGPT developer guide

## Product

Make the refusal funny and specific to the question. Keep punchlines short. Preserve the English and Korean UI, the parody disclosure, and the serious fallback for distress. New jokes should target the absurdity of the task or the bot's laziness. The user likes direct Korean explanations and readable code.

## Local workflow

- Node 20+, no install. Run `npm test` before and after edits. Run `npm run dev` for loopback HTTP on port 4173.
- Edit the tracked source in dist/ directly. No bundler. Do not delete dist/. For new files update the local server allowlist and script order.
- index.html runs the inline theme script first, then jokes.js and app.js as classic scripts. They share top-level bindings. Keep load order intact during extraction.
- The original code is dense. Prefer small named functions. Separate formatting from behavior changes. This copy is independent of the hosted app.

## State and call flow

- submit → urgent keyword check → decide → change (pin override) → localAI or joke → save → refresh. A 470 ms display delay runs alongside a model attempt. The 4200 ms timeout does not cancel generation.
- moods[n] and quips[n] share indexes. These labels are not separate ML models. Persona m is independent. Each topic in jokes.js has English and Korean strings split on | in Lazy, Corporate, Senior Dev, Deep Thinker order.
- localStorage.lazy1 stores ko, mode and list. Each turn has q (prompt), a (reply), n (name index), m (persona), g (chat group), v (vote), ai and safe. Old turns may lack g or n. Preserve indexes or migrate saved turns. The separate appearance key is light, dark or system.
- Do not log prompts, send temporary conversations to analytics, or put API keys in browser code. The current ratings are local only. Any cloud generation feature would need a server-side credential, explicit data handling and a fallback.
- tests/app.test.mjs uses Node VM stubs. It checks state, not browser layout, installed model output or real clipboard/download behavior. Check those separately when relevant. No production credentials are included.

## Known follow-ups, only when requested

1. Extract the state transition function with explicit event time. Idle, tab-switch, downvote and erased-draft states can stick across sends. Specify how each resets and test it. Preserve manual pinning.
2. Test the safety fallback for false positives and missed distress. A regex is insufficient for a public launch.
3. For an optional model integration, keep the default offline path. Preserve bilingual output and a visible indicator of the actual generator. Compare relevant jokes against canned baselines before tuning any model.
