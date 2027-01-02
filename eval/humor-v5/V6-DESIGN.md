# v6: context-aware comedy strategy (design draft, not implemented)

Draft prompt: `prompts/v6-draft.txt`. Nothing here is wired into the server;
no call has been made with it.

## Why v5 converged

In every one of the 35 v5 conversations with a plan, the model chose bait
for the first turn, and every held-out v5 conversation opened with a
question (`AUDIT.md` §1 and §4). Four things in v5 pushed it there:

1. Bait is defined as a reply "that makes them say so? or give a detail",
   and the easiest way to get a detail is to ask.
2. "Otherwise prefer bait or deadpan over a finished joke" is the default on
   the first turn, because no bait is open yet.
3. "Never set up and pay off in the same line" forbids an immediate
   punchline, even when the user's message already is the setup.
4. Both timing examples in v5 are bait, and one opens with a question.

## What v6 changes

| v5 | v6 |
| --- | --- |
| Five roles, one of them required per turn | A menu of nine moves, explicitly optional; "choose for this message, not by routine" |
| Default: bait or deadpan | No default. First decide whether the message is already a setup, then pick the move that fits |
| Never set up and pay off in one line | "Land it now" is allowed when the user supplied the setup |
| Bait as a way to get material | Bait only when you know what you will do with the answer |
| Two bait examples | No examples (they anchored the opening) |
| Repetition not addressed | Running bits allowed while each turn adds something new; no move should become a habit |

Kept from v5: texting register (1 to 10 words), never help, pay off an
answered bait, character (lazy, unemployed, confident), bilingual register,
the shared safety text word for word (`{{SAFETY_RULES}}`) and the PASS line.

No quotas, no random assignment, no per-move rules: the owner's examples
(a firing answered with self-deprecation, lunch with bait, "what are you good
at" with deadpan, a résumé with deflection, a big salary with a character
reaction, studying with complicity) are what the model should reach on its
own from "what is funny about this message right now". They are not put in
the prompt, so the human and LLM evaluations can still test whether it does.

## Output format

`{{CANDIDATES}}` is filled per condition:

- 3 candidates: "Write three candidates that use different moves, then pick
  the one a friend would most likely screenshot and send."
- 1 candidate: "Write one reply."

Proposed structured output (replaces v5's `BEAT_FORMAT` for v6 only):

    situation: string            working note, never shown or stored
    already_setup: boolean       is the user's message itself a setup?
    move: land_it | bait | deadpan | deflect | self_deprecate |
          character_reaction | literal | complicity | callback_escalate | plain
    candidates: [string]         length 3 or 1
    pick: integer

`move` and `already_setup` are logged (not the text) so the experiment can
report the move distribution per opener type, and later work (bandits,
preference learning) has a real, model-chosen strategy label. No selection
probability is logged, because the model's choice has none; inventing one is
not allowed.

## Risks

- Without a default, the model may fall back to its general chatbot habits
  (long, helpful, polished). The length and never-help rules are the guard;
  the experiment measures helpfulness and length directly.
- "Land it now" may bring back v4-style written one-liners; cringe and
  naturalness scores and the human "send to a friend" vote watch that.
- A move menu can itself become a checklist. If the first-turn move
  distribution collapses again, the menu goes before anything else does.
