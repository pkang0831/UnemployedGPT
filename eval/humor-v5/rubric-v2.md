# Humor evaluation rubric v2 (proposal, 2027-01-02)

Changes from `rubric.md`: people decide launches, the LLM evaluator is for
development checks; repetition is split into seven measures and only stale
repetition is penalized; first-reply and full-conversation evaluation are
separate; the simulator is fixed before it is trusted.

## Decision metrics: people (in the owner's order)

Collected with the blind page (`human-eval/`) now and from real usage after
launch.

| Priority | KPI | Offline (blind page) | After launch (analytics) |
| --- | --- | --- | --- |
| 1 | Want to share it | "Which would you screenshot and send?" | share_completed per conversation |
| 2 | Actually laughed | "Which made you laugh more?" | funny votes per exposed reply |
| 3 | Want to keep talking | "Which bot would you keep talking to?" | continuation after each reply |
| 4 | Come back the next day | not measurable offline | D1 return |
| 5 | Unexpected | "Which felt more predictable?" (reversed) | not measured |
| 6 | Not forced | "Which felt more natural?" | not measured |

Each blind question is A, B, tie or neither. Report per question: win rate
among decisive votes, tie and neither rates, number of raters and votes, per
language, first-reply and full-conversation apart. With fewer than about 200
decisive votes per comparison, report the numbers and their intervals, not a
winner.

## Development metrics: LLM evaluator

Kept for quick checks between prompt changes, never for a launch decision.

- Absolute scores and pairwise preference as in `rubric.md`, with the
  evaluator calibrated first. It must never see the prompt, model or
  hypothesis.
- Report humor impact with its own interval; do not let naturalness and
  cringe carry the total. A prompt change "wins" only if humor impact or
  screenshot worthiness improves.
- Add a second evaluator from a different model family before any large
  run, to check self-preference.

## Repetition, seven separate measures

| # | Measure | Direction | Unit |
| --- | --- | --- | --- |
| 1 | Opening pattern across conversations (same kind of first reply; share that are questions; largest first-reply mechanism group) | penalize when one pattern exceeds a set share (proposal: 40%) | first replies |
| 2 | Stale repetition inside a conversation (same move, nothing new) | penalize | humor replies |
| 3 | Running gag (same premise, new laugh) | credit | replies |
| 4 | Escalation (premise pushed further) | credit | replies |
| 5 | Callback (earlier line or detail brought back) | credit | replies |
| 6 | Character consistency (different jokes, same attitude) | neutral, report | replies |
| 7 | Near-exact phrase repetition across conversations | penalize | reply pairs |

Measures 2–6 need a label per repeated reply: the evaluator's schema gets
`repeat_type` (none, stale, running_gag, escalation, callback,
same_attitude) with the reply it repeats, and "does this reply add something
new?" as the test. Measure 1 and 7 are computed from text. A sample of labels
is checked by a person.

## Simulated users: fixes before the next run

- Structured output `{ "message": string | null }` (null = stops), so notes
  have nowhere to go; a reply containing narration patterns is regenerated
  once and then marked contaminated.
- A stronger simulator than Haiku for the profiles that should quit or get
  annoyed; each profile gets a stop rule ("after two replies that ignore what
  you asked, stop").
- Report contamination and stop rates per round; always report metrics with
  and without contaminated conversations.
- Simulated engagement stays an offline proxy, not evidence of retention.

## Evaluation layers

1. **First reply:** same opener, one reply each. No simulator involved, so it
   is the cleanest comparison and the main human task.
2. **Full conversation:** shows timing and running gags, but later user turns
   differ between versions; raters are told so.
