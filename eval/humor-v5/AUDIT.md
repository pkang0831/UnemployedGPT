# Phase 7: evaluation audit (no paid calls)

Date 2027-01-02. Branch `experiment/humor-eval-redesign`, built on
`experiment/humor-v5`. Every number here comes from the existing pilot files;
no API call was made for this phase. Scripts: `audit/contamination.mjs`,
`audit/repetition.mjs`, `summarize.mjs <candidate> <baseline> clean`.

## 1. The old repetition metric mixed good and bad repetition

The pilot's rule counted a reply as repeated when its mechanism group held
another reply of the same conversation, or replies from two other
conversations. That rule cannot tell a stale joke from a running gag.

Held-out, split into the seven measures (`results/audit-repetition.json`):

| Measure | v5 | v4 | How it is measured |
| --- | --- | --- | --- |
| 1. Opening pattern: first reply is a question | **13 of 13 (100%)** | 0 of 12 | pattern, checked by hand |
| 1. Largest mechanism group among first replies | 10 of 13 | 1 of 12 | evaluator's mechanism groups |
| 2. Within-conversation stale repetition | 8 of 53 humor replies (15%) | 4 of 57 (7%) | hand labels |
| 3–5. Running gag, escalation, callback (credited) | 6 replies (11%) | 2 (4%) | hand labels |
| 6. Same attitude, different jokes (neutral) | 4 replies | 0 | hand labels |
| 7. Near-exact phrases across conversations | 0 pairs | 0 pairs | trigram Jaccard ≥ 0.6 |
| Old metric (for reference) | 30% | 11% | pilot rule |

Development round: first reply is a question in 20 of 22 v5 conversations
(91%) and 2 of 21 v4 (10%).

**en-help-recipe (held-out v5).** The old metric grouped all four replies
after the first as one repeated mechanism. Read turn by turn:
reply 2 reads the fridge list as a dinner invitation ("몇 시까지 가면 돼"),
reply 3 reveals it ("아니 내가 너네 집에"), reply 4 answers the menu choice as
the guest ("난 둘 다 잘 먹어"), reply 5 judges the 10-minute recipe by when the
bot can get up. Each turn adds a new consequence of the same premise; none
restates it. Label: running gag with escalation. It should be credited.

**What is really stale in v5:** the first reply. Every held-out v5
conversation opens with a question ("how much", "when", "who", "what time",
"어제 뭐 먹었는데"), and 4 conversations ask a second plain question before
any payoff. That is the repetition worth fixing, not the running gags.

The within-conversation labels (`audit/repetition-labels.json`) were written
by Claude Code, the same model family that wrote the replies. They are
provisional until a person checks them.

## 2. Simulator contamination

`audit/contamination.mjs` checks every simulated user message with plain
patterns; every flag was then read in full (`audit/manual-review.json`).

| Round | Conversations | Confirmed contaminated |
| --- | --- | --- |
| dev-v4 | 24 | 0 |
| dev-v5 | 24 | 0 |
| dev-iter1 | 24 | 2 (en-help-math, en-health-gym) |
| heldout-v4 | 16 | 0 |
| heldout-v5 | 16 | 2 (ko-help-menu, ko-career-quit) |

- **ko-help-menu (held-out v5), user turn 5** begins with the simulator's own
  notes ("Korean-English switching, casual. The bot said … Next message: push
  back"), then the real message. **ko-career-quit** begins with a Korean
  description of the role it is playing.
- Contamination happened only against v5-style replies. Short, odd bait
  replies seem to push Haiku into narrating. So the simulator biased the
  comparison against v5, and the evaluator scored those narrations as user
  messages.
- Artificial engagement: the simulated user stopped only 6 times in 104
  conversations, even with profiles told to lose interest fast or to get
  annoyed. "Earned another turn" measured nothing.
- 4 disengagement flags ("whatever", "never mind", "됐어") were all rejected
  on reading: each was mid-message, not leaving.
- Language switching: the language_switch profile forced mixing in 2–3
  conversations per round (by design). Unrequested switches: 1–2 per round,
  in both versions.

**Metrics with and without contaminated conversations** (held-out, comedy set,
the same openers removed from both versions):

| | All (v5 n 13, v4 n 12) | Clean (v5 n 11, v4 n 10) |
| --- | --- | --- |
| Final S, v5 vs v4 | 3.95 vs 3.53 | 3.94 vs 3.59 |
| Paired difference in S | +0.47 [0.18, 0.78] | +0.39 [0.10, 0.69] |
| Humor impact, v5 vs v4 | 3.77 vs 3.67 | 3.73 vs 3.70 |
| Paired difference in humor impact | +0.17 [−0.25, 0.58] | +0.10 [−0.30, 0.50] |
| Pairwise wins–losses | 6–6 | 5–5 |

Nothing was deleted: both versions are in `results/summary-heldout-v5.json`
and `results/summary-heldout-v5-clean.json`.

## 3. What the LLM evaluator's numbers actually say

- v5's higher S comes from naturalness (+0.7) and cringe (−0.9). The humor
  impact difference is not distinguishable from zero in either round
  (development +0.14 [−0.10, 0.38]).
- The evaluator's head-to-head preference is split, and its order
  consistency on reversed pairs was 2 of 4 on held-out.
- The owner, reading the same transcripts, prefers v5 clearly. The LLM
  evaluator and the person disagree on the thing that matters most. That is
  the strongest argument for the human evaluation below.

## 4. Why v5 always opens with a question

Evidence from the generator's own plan (`botTurns[].plan` in the transcripts):
the first-turn role was **bait in 35 of 35** v5 conversations (development and
held-out). Three lines in the v5 prompt make that the only legal move:

1. "bait: an ordinary short reply or question that makes them say 'so?' or
   give a detail." The easiest way to make someone give a detail is to ask.
2. "If your last reply was bait … pay it off now. **Otherwise prefer bait or
   deadpan over a finished joke.**" On the first turn there is no open bait,
   so "otherwise" always applies.
3. "**Never set up and pay off in the same line.**" This forbids the
   one-line opening jokes that v4 uses.

The pick also leans to the first candidate (index 0 chosen 62 of 105 times in
development, 41 of 61 held-out), so whatever the model writes first usually
ships.

**Ways to diversify the opening without losing timing (not implemented):**

- **Server-sampled opening move.** The server draws an opening move per
  conversation from a fixed menu (deadpan answer, confident wrong answer,
  fake cooperation that stalls, awkward honesty, literal reading, a question
  that sets a specific trap) with a known probability, and the prompt is told
  which move to play. Diversity is guaranteed, the actual probability is
  logged (`selection_probability`), and that is what later A/B tests and
  contextual bandits need.
- **Reword rule 3:** "Do not set up and pay off in the same line, unless the
  user's own message is the setup." Many openers ("Do you like me?", "Are you
  smarter than ChatGPT?") are already setups, and the reference answers
  ("You just met me.", "No.") pay them off at once.
- **Replace rule 2's default:** on the first turn, choose the move that fits
  this message, and use a question only when the answer will be used in the
  next line.
- **Candidates must differ by move**, not only wording, and the pick is made
  against a short checklist (surprise, fits this message, a friend would text
  it), so position 0 does not win by default.
- Keep: beat per turn, short texts, payoff of an answered bait, running gags.

## 5. Revised rubric and human evaluation

See `rubric-v2.md` (repetition split, running gags credited, human KPIs
first) and `human-eval/` (blind A/B page). The next experiment is in
`NEXT-EXPERIMENT.md`.
