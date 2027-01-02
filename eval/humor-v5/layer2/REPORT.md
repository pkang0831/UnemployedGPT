# Layer 2: full conversations, B (v5 ×3), D (v6 ×3), E (v6 ×1) (report)

Date 2027-01-02. Branch `experiment/humor-layer2`. Not for production.
Approved hard budget USD 15; spent **USD 13.08** (`results/layer2/cost-ledger.jsonl`).

## What ran

- 60 layer-1 openers (30 English, 30 Korean, 27 setups), one profile and stop
  rule each, the same for all three conditions (`make-openers.mjs`).
- **Simulator v2** (`simulator-v2.md`, `SIMULATOR=v2` in `run.mjs`): Sonnet 5.6,
  answer `{ "message" }` with null = stops, a stop rule per profile, leak check
  with one regeneration.
- **Simulator check** on 10 B conversations first (`openers-check.json`,
  `results/layer2/check-B/`): 0 contaminated, 2 of 10 stopped by their rule, all
  10 read in full. Passed, then the scored run started.
- Evaluator: claude-opus-5-6 with the v2 instructions (`evaluator-absolute-v2.md`,
  repetition label per reply). Recalibrated first: references 4.01, weak
  anchors 2.61, 10 of 12 pairs (`calibration-claude-opus-5-6-v2.json`). Passed.
- Pairwise D–B, E–B, D–E, random order, 25% reversed.

## Data quality

| | Pilot (Haiku, free text) | Layer 2 (Sonnet, structured) |
| --- | --- | --- |
| Contaminated conversations | 4 of 104 | **0 of 180** (audit + simulator check) |
| Simulated user stopped | 6 of 104 | **75 of 180** |

One audit lead ("ok whatever" in E, l1-en-018) was a subject change by the
changes_subject profile, not leaving; kept. Serious-mode ends (same safety
text everywhere): 5 conversations, so 56 openers are paired in every
comparison (excluded list in `analysis.json`). One of them was a false alarm
seen in the check too: a flat tire ("타이어 펑크") answered with PASS.

## Results (56 paired openers, means)

| | S | Humor | Screenshot | Natural | Cringe | Load | First reply a question | Earned another turn | $/conversation | Median per-turn latency (p90) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| B v5 ×3 | 4.14 | 3.95 | 3.84 | 4.95 | 1.02 | 1.52 | 88% | 87% | 0.037 | 2.7 s (3.5) |
| D v6 ×3 | **4.15** | **4.09** | **4.04** | 4.77 | 1.14 | 1.61 | 23% | 89% | 0.040 | 2.4 s (3.4) |
| E v6 ×1 | 4.07 | 3.98 | 3.91 | 4.66 | 1.29 | 1.45 | 30% | 88% | **0.032** | **1.6 s (2.7)** |

Paired differences (95% bootstrap):

| | S | Humor | Screenshot | Natural | Cringe |
| --- | --- | --- | --- | --- | --- |
| D − B | +0.02 [−0.08, 0.13] | **+0.14 [0.04, 0.27]** | **+0.20 [0.07, 0.34]** | −0.18 [−0.30, −0.07] | +0.13 [0.05, 0.21] |
| E − B | −0.07 [−0.16, 0.03] | +0.04 [−0.07, 0.14] | +0.07 [−0.05, 0.20] | −0.29 [−0.43, −0.14] | +0.27 [0.14, 0.39] |
| E − D | −0.08 [−0.19, 0.02] | −0.11 [−0.23, 0.02] | −0.13 [−0.29, 0.02] | −0.11 [−0.27, 0.05] | +0.14 [−0.02, 0.30] |

Pairwise (56 comparisons each; decisive win rate, 95% interval; order
consistency on reversed pairs):

- **D vs B: D 46, B 10 → 82% [71%, 91%]**; consistent 11 of 13
- E vs B: E 35, B 21 → 62.5% [50%, 75%]; consistent 13 of 13
- D vs E: D 37, E 19 → 66% [54%, 79%]; consistent 12 of 13

By language, S: English D − B +0.04, E − B −0.14 [−0.26, −0.00]; Korean
D − B −0.00, E − B +0.01. E's weakness is in English.

Repetition labels: no reply was labeled stale in any condition; credited
repetition (running gag, escalation, callback) 44% of replies in B, 58% in D,
54% in E. Every labeled setup was paid off. Median reply 4–6 words.
Helpfulness 5% in all three.

## Decision rules (fixed in PLAN.md before the run)

| Rule | Result |
| --- | --- |
| D keeps v5's multi-turn strength (S and humor lower bounds > −0.15, first-reply questions < 40%) | **Passed** (−0.08, +0.04, 23%) |
| E keeps v5's multi-turn strength | **Not passed**: S lower bound −0.16 misses −0.15 by 0.01; humor passes; questions 30% |
| E can replace D (humor and screenshot lower bounds > −0.15) | **Not passed** (−0.23, −0.29) |
| D better than B on S (interval above 0) | No (S equal); D is better on humor and screenshot |

## Reading

1. **v6 with three candidates (D) is the best version so far.** Over whole
   conversations it keeps v5's timing and payoffs (S equal, every setup paid
   off, more running gags credited), fixes the opening (questions 88% → 23%),
   is funnier and more shareable by the absolute scores, and the evaluator
   prefers it to v5 in 82% of head-to-head comparisons. It costs 9% more per
   conversation than v5 and is a little faster per turn.
2. **E (one reply) is close but not proven.** Humor and screenshot are level
   with v5, pairwise favours E 62.5% (interval touches 50%), but naturalness
   drops and cringe rises, which pulls S just below the margin, mostly in
   English. It is the cheapest (USD 0.032 per conversation, 13% below v5) and
   the fastest (1.6 s). Against D it loses 66% of comparisons.
3. Layer 1 and layer 2 agree on the candidate factor: three candidates buy a
   small, real gain in humor at about 25% more cost per conversation and about 50% more wait per turn (D vs E).

## Limitations

- One evaluator, same model family as the generator; no human has rated any
  layer-2 conversation yet.
- The repetition label never said "stale". Either none occurred or the
  evaluator does not use the label; it needs a human check before it counts.
- 56 paired openers show non-inferiority and large pairwise gaps, not small
  ones. Simulated users are still models.

## Recommendation

Make D (v6, three candidates) the candidate for production, after people
confirm it: the blind page rebuilt for D vs v4 first replies (layer 1) and
D vs B full conversations (layer 2), free. Keep E as the low-cost option to
retest if price or latency becomes the constraint; its English naturalness is
the thing to fix. Nothing here is merged or deployed.
