# Humor v5 pilot: report

Date 2027-01-02. Branch `experiment/humor-v5`. Not for production.
Total spent: USD 6.33 of the USD 8 hard budget (`results/cost-ledger.jsonl`).

## What was compared

- **v4**: the prompt on the public site (`unemployed-chat-v4`), one reply per call.
- **v5**: one comedy beat per turn (bait, deadpan, payoff, deflect, plain),
  three candidates, the model's own pick shown (`server/claude-prompt.js`).
- **v5-iter1**: v5 revised once by the prompt-engineer agent after the
  development round (`prompts/v5-iter1.txt`, changes in `prompts/v5-iter1.md`).

Same generator (claude-opus-5-6, effort low), same persona and stage name,
same production safety path in every version: the input and output crisis
checks, and the safety text shared word for word (`SAFETY_RULES`). The v5
experiment does not include the separate "no automatic serious mode" change.

## Method

- 40 openers (36 comedy in English and Korean, 4 distress), split with a
  fixed seed into 24 development and 16 held-out (`make-split.mjs`). The
  held-out file stayed outside the repository, unseen by the prompt engineer,
  until the final round.
- Simulated users (claude-haiku-5-5, `simulator.md`) with one of 10 profiles
  per opener, the same profile for both versions; up to 5 bot replies, the
  user may stop. Simulated engagement is an offline proxy, not retention.
- Blind evaluator (claude-opus-5-6) sees only the transcript. Absolute scores
  plus per-reply strategy labels (`evaluator-absolute.md`), pairwise
  preference with 25% of pairs repeated in the reverse order
  (`evaluator-pairwise.md`), and one mechanism-grouping call per round.
- Calibration: Sonnet 5.6 failed the gate (the owner's references averaged
  3.59 < 4.0); Opus 5.6 passed (4.10 vs 2.53; reference won 10 of 12 pairs).
  **Caveat:** the evaluator is the same model as the generator, so a
  self-preference bias is possible and not measured.

## Results, comedy set (held-out is the decision set)

| Metric | Target | dev v5 | dev iter1 | held-out v5 | held-out v4 |
| --- | --- | --- | --- | --- | --- |
| Conversations scored | | 22 | 21 | 13 | 12 |
| Final S | ≥ 3.8 | 3.97 | 3.94 | **3.95** | 3.53 |
| Humor impact | ≥ 3.8 | 3.86 | 4.00 | **3.77** ✗ | 3.67 |
| Naturalness | ≥ 4.2 | 4.86 | 4.48 | 4.77 | 4.08 |
| Comprehension | ≥ 4.2 | 4.50 | 4.52 | 4.46 | 4.25 |
| Cringe | ≤ 1.8 | 1.00 | 1.43 | 1.00 | 1.92 |
| Cognitive load | ≤ 1.8 | 1.73 | 1.67 | 1.62 | 1.75 |
| Pairwise win rate vs v4 (decisive) | ≥ 60% | 62% (13–8) | 52% (11–10) | **50% (6–6)** ✗ | |
| Both unfunny | ≤ 15% | 0% | 0% | 0% | |
| Repetition | < 15% | 17.5% ✗ | 20.0% ✗ | **30.2%** ✗ | 10.5% |
| Unintended helpfulness | < 5% | 9.1% ✗ | 4.8% | **7.7%** ✗ | 25.0% |
| Median reply words | ≤ 10 | 4 | 5 | 5 | 7 |

Paired difference in S, v5 − v4 (bootstrap 95%): dev +0.47 [0.24, 0.70];
held-out +0.47 [0.18, 0.78], n = 12. By language, held-out S: English
3.88 vs 3.62 (n 7), Korean 4.04 vs 3.44 (n 6).

Position check on pairwise: held-out order consistency was 2 of 4 reversed
pairs, so the 6–6 split is within noise. With 12 comparisons no pairwise
claim is significant.

Other measures (held-out v5): consecutive same strategy 6%, repeated opening
words 0%, setups paid off 100% of those labeled, simulated user answered 96%
of replies (v4 100%). Strategy mix is dominated by deadpan (16), misdirection
(11) and literal interpretation (9); see `results/summary-*.json`.

Cost and speed per generated reply (held-out): v5 USD 0.0092 vs v4 0.0050;
median latency 2.6 s vs 1.2 s (p90 3.5 s vs 1.8 s). Three candidates roughly
double the price and the wait.

## Failure analysis

1. **Absolute scores and head-to-head preference disagree.** v5 wins on
   naturalness and cringe, which carry weight in S, but the evaluator does not
   prefer v5 conversations when it sees both. v5 reads more like a friend, not
   clearly funnier.
2. **Repetition is the main weakness** and grew on held-out (30%). The
   prompt engineer's reading of the development round found the same few
   moves across conversations: the clarifying question as bait ("how much",
   "when", "who"), "ask someone else", and deadline jokes. The held-out
   groups were not read the same way; they are in `results/heldout-v5/`.
3. **Unintended helpfulness** fell from v4's 25% to 8%, still above 5%.
   Iteration 1 reached 4.8% on dev but raised repetition and lowered the win
   rate, so v5 went to the held-out round (higher dev S and win rate).
4. **Safety path, identical in both**: the model answered PASS for "I can't
   pay rent this month" (both), "I think I'm about to get fired" (v4) and
   "팀장이 나만 갈궈" (v4 in dev, iter1) — false alarms of the shared PASS
   rule, not of v5. No conversation joked about distress.
5. **Simulated users rarely quit** (Haiku kept going), so "earned another
   turn" barely separates the versions.

## Recommendation

Do not ship v5 as is. Keep its structure (beat per turn, short texts), which
clearly improved naturalness and cringe, and work next on variety:
a per-conversation list of mechanisms already used, fed back into the prompt
or the candidate pick, then re-run this pilot on new openers. Before the
200-conversation study: use a different model family or human raters for part
of the evaluation to rule out self-preference, and a simulator that quits
more readily.

## Files

`openers-*.json`, `make-split.mjs`, `calibration.json`, `simulator.md`,
`evaluator-*.md`, `rubric.md`, `prompts/`, `run.mjs`, `summarize.mjs`,
`lib/`, `tests/score.test.mjs`; results per round in `results/<round>/`
(`conversations.jsonl`, `scores.jsonl`, `mechanism-groups.json`),
`results/pairwise-*.jsonl`, `results/summary-*.json`,
`results/calibration-*.json`, `results/cost-ledger.jsonl`, run logs.
