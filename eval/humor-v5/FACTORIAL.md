# Factorial experiment: prompt architecture × candidate count (not run)

Replaces `NEXT-EXPERIMENT.md`, which could not separate the two factors.

## Conditions

|  | 3 candidates + pick | 1 candidate |
| --- | --- | --- |
| **v5 prompt** | B | C |
| **v6 prompt** (`V6-DESIGN.md`) | D | E |

A (v4, production, one reply) is the reference. B–E form a 2 × 2 design.

- Prompt effect = mean(D, E) − mean(B, C)
- Candidate effect = mean(B, D) − mean(C, E)
- Interaction = (D − E) − (B − C): does candidate generation matter more for
  one prompt than for the other?
- Product question: is E (cheapest v6) as funny as B, and funnier than A?

Same generator (claude-opus-5-6, effort low), persona, stage name and safety
text in all five. C and E use the same JSON format with one candidate, so the
format itself is not a difference.

## Openers

200 fresh openers (100 English, 100 Korean), written before the run and
matched across all five conditions: every condition answers the same opener.
They include messages that are already setups ("are you smarter than…",
"do you like me") and ones that are not, labeled in advance, so v6's
"land it now" can be checked where it should apply. Existing pilot data and
openers stay untouched.

## Layers and measurement

1. **First reply, 200 openers × 5 conditions (main).** No simulator.
   - LLM evaluator (calibrated, blind): absolute scores per reply and the
     repetition measures of `rubric-v2.md`. Analysed as a linear mixed model
     (condition fixed; opener random), giving the three effects with
     intervals; a crossed bootstrap over openers as a check.
   - First-turn move distribution per condition (from the logged plan for
     B–E, from evaluator labels for A), and the share of questions.
2. **Full conversation, 60 openers × 5 conditions (secondary).** Fixed
   simulator (structured output, stop rules, Sonnet 5.6); contamination
   audit before any scoring; metrics with and without flagged
   conversations.
3. **People.** The blind page rebuilt for the comparisons that decide
   something: E vs A, E vs B, D vs B. With 10–20 raters × 9 comparisons,
   expect 90–180 votes in total: enough to see a large preference and its
   direction, not enough to estimate the interaction from human votes.
   The interaction is estimated from the LLM layer; people confirm the
   product question.

## Sample size

- LLM layer: in the pilot the paired difference in S between two versions
  had a spread of about 0.5 per conversation (held-out interval width with
  n 12). With 200 openers that gives a standard error of about 0.04, enough
  to see a difference of about 0.1; the interaction is about twice as noisy
  (about 0.08), so only an interaction of about 0.2 or more will show. First
  replies may spread differently; the estimate is re-checked after the first
  10%.
- Human layer: as above, directional only. About 200 decisive votes per
  comparison would detect 60% vs 50% with 80% power.

## Cost (pilot prices per reply: v4 USD 0.0050, v5 3-candidate 0.0093; 1 candidate about 0.007 and v6 3-candidate about 0.0095 are estimates)

| Layer | Generation | Simulator | LLM evaluation | Total |
| --- | --- | --- | --- | --- |
| 1. First reply, 200 × 5 | about 7.6 | 0 | about 10 (absolute about 6, pairwise E–A, E–B, D–B about 3, second evaluator about 1) | about USD 18 |
| 2. Full conversation, 60 × 5 | about 10.2 | about 1.7 | about 7 (absolute about 5, pairwise about 2) | about USD 19 |
| Both | | | | **about USD 37** |

Hard budget stop as in the pilot; re-projection after the first 10% of
calls; layer 1 can run alone (about USD 18).

## Latency (pilot medians; C and E to be measured)

A 1.2 s · B 2.6 s (p90 3.5 s) · D expected like B · C and E expected
between A and B. E is the option that could cut price and wait together.

## Limitations

- The LLM evaluator shares a model family with the generator; a second
  evaluator from another family scores a 20% sample.
- First replies miss running gags; layer 2 covers them with simulator
  caveats.
- The v6 prompt is a draft; any change to it after seeing layer-1 results
  needs new openers for confirmation.
- Friends as raters are not the target audience; report who rated.
