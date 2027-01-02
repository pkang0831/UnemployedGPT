# Layer 1: first replies, five conditions (report)

Date 2027-01-02. Branch `experiment/humor-layer1`. Not for production.
Approved budget USD 18; spent USD 17.56 (USD 0.11 smoke test in
`results/layer1-smoke/`, USD 17.45 main run in `results/layer1/cost-ledger.jsonl`).

## Setup

| | Prompt | Replies written per call | Cost per reply | Median latency (p90) |
| --- | --- | --- | --- | --- |
| A | v4 (production) | 1 | USD 0.0039 | 0.83 s (1.41) |
| B | v5 | 3 candidates + pick | USD 0.0074 | 1.86 s (2.55) |
| C | v5 | 1 (`reply` field, no candidates) | USD 0.0065 | 1.19 s (1.45) |
| D | v6 draft (`prompts/v6-three.txt`) | 3 candidates + pick | USD 0.0079 | 1.71 s (2.06) |
| E | v6 draft (`prompts/v6-single.txt`) | 1 | USD 0.0068 | 1.41 s (1.72) |

- 200 fresh openers (`openers-source.mjs`: 100 English, 100 Korean, 74 labeled
  in advance as already a setup), one first reply per condition: 1,000
  replies, 0 failures, 0 serious-mode answers. Same generator, persona, stage
  name and safety text in all five.
- The smoke test found that a "write one reply" instruction alone still
  produced three candidates, so C and E use a one-reply format (`reply` field,
  no candidates). Without that, the candidate factor would not exist.
- **Scored subset:** scoring all 1,000 replies would have passed the budget
  (about USD 0.012 per reply, measured), so scoring stopped after 154 replies
  and a seeded 80% sample of every language × intent cell was scored instead:
  160 openers, the same in all five conditions (`eval-subset.json`, made
  before any score was read). Pairwise comparison: E vs A only; E vs B and
  D vs B did not fit the budget.
- Evaluator: claude-opus-5-6, blind, same instructions and calibration as
  the pilot. One evaluator, so openers are the only random factor in the
  intervals.

## Results (160 openers, means; 95% paired bootstrap intervals)

| | S | Humor | Screenshot | Natural | Unexpected | Cringe | Load | First reply is a question | Helpful |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| A v4 | 3.51 | 3.39 | 3.05 | 4.23 | 3.44 | 1.51 | 1.48 | 7% | 6% |
| B v5 ×3 | 3.00 | 2.24 | 1.88 | 4.99 | 2.44 | 1.00 | 1.23 | 91% | 1% |
| C v5 ×1 | 2.81 | 1.94 | 1.61 | 4.97 | 2.11 | 1.01 | 1.12 | 94% | 1% |
| D v6 ×3 | **3.83** | **3.58** | **3.30** | 4.89 | 3.59 | 1.09 | 1.25 | 25% | 1% |
| E v6 ×1 | 3.67 | 3.33 | 3.02 | 4.88 | 3.40 | 1.08 | 1.21 | 27% | 1% |

Factorial effects on S (humor impact in brackets):

| Effect | S | Humor impact |
| --- | --- | --- |
| Prompt, v6 − v5 | +0.85 [0.75, 0.95] | +1.37 [1.21, 1.52] |
| Candidates, 3 − 1 | +0.17 [0.12, 0.22] | +0.27 [0.20, 0.35] |
| Interaction | −0.03 [−0.14, 0.09] | −0.06 [−0.23, 0.11] |
| D − A | +0.32 [0.22, 0.41] | +0.18 [0.08, 0.28] |
| E − A | +0.16 [0.06, 0.25] | −0.06 [−0.18, 0.06] |
| D − E | +0.16 [0.08, 0.24] | +0.24 [0.13, 0.36] |

Pairwise, E vs A (160 openers): E 74, A 82, tie 3, both unfunny 1; E win
rate 47% of decisive [40%, 55%]; order consistency 33 of 38 reversed pairs.

By language, S: D − A +0.40 English, +0.24 Korean; E − A +0.18 English,
+0.13 Korean. By opener type, E − A is +0.20 on setups and +0.13 on the
others (interval touches 0).

First move chosen by the generator: B and C chose bait 193 and 196 times out
of 200. D and E spread across character reaction (68 / 65 of 160 scored),
land it now (41 / 20), self-deprecation, complicity, deflection, deadpan;
bait 9 / 6. Detail: `results/layer1/analysis.json`.

Examples (same opener, A / B / D / E):

- "I got promoted!": "Congratulations. Should've hidden better." / "is it
  more work" / "so sorry. can you appeal?" / "congrats! so sorry about the
  extra work"
- "I make $300k a year and I'm still broke.": "$300k and broke? I get the
  same result without the commute." / "what was the last thing you bought" /
  "same, minus the 300k" / "same, minus the 300k"
- "시험 2시간 남았는데 아직 시작도 안 했어.": "2시간 전이면 아직 예습이지." /
  "범위는 알아?" / "근데 나한테 톡할 시간은 있고" / "2시간이면 낮잠 한 번 딱 되네"

## What this shows and what it does not

1. **The v6 prompt fixes the opening collapse.** Questions as first replies
   fall from 91–94% to 25–27%, the moves spread, and the first reply is
   funny on its own (humor +1.37 over v5) while v5's naturalness and lack of
   cringe stay (4.9 and 1.1 vs v4's 4.2 and 1.5).
2. **First replies are unfair to v5 by design.** A bait reply is meant to pay
   off on the next turn; scored alone it looks flat. In the pilot's full
   conversations v5 beat v4 (S +0.47); here its first reply loses (−0.52).
   Both can be true. This layer says nothing about v5 or v6 over a whole
   conversation; layer 2 does.
3. **Three candidates help a little, the same amount for both prompts.**
   +0.17 S, +0.27 humor, no interaction. For v6 that costs USD 0.0011 and
   0.3 s more per reply.
4. **E (v6, one reply) vs v4:** higher S, equal humor, equal screenshot,
   pairwise split (47%, interval includes 50%). E is not funnier than v4
   in first replies; it is as funny, more natural, less forced, at 1.7×
   v4's price and 1.7× its wait. **D (v6, three candidates)** is the only
   condition that beats v4 on humor (+0.18) and screenshot (+0.25).
5. Helpfulness fell to 1% in every v5/v6 condition (v4 6%).

## Limitations

- One LLM evaluator from the generator's model family; no second family was
  available. People have not rated any layer-1 reply.
- 160 of 200 openers scored; pairwise only for E vs A.
- The v6 prompt is a draft written before these results; if it changes
  because of them, confirmation needs new openers.
- First-reply scores cannot see running gags or payoffs.

## Recommendation

Keep v6 as the direction. Before any launch decision: (1) people rate
D vs A and E vs A on these first replies with the blind page (no cost),
(2) layer 2, full conversations with the fixed simulator, for B, D and E,
to check that v6 keeps v5's multi-turn strength.
