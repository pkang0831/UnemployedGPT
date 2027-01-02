# Next experiment: proposal (not run, needs approval)

## Question

Is v5 funnier than v4 to people, and which part of v5 does it: the prompt
architecture (beat per turn) or the candidate generation (three candidates and
a pick)? Does a diversified opening fix v5's one weakness without losing the
rest?

## Conditions

| | Prompt | Candidates | Separates |
| --- | --- | --- | --- |
| A | v4 (production) | 1 | baseline |
| B | v5 original | 3 + pick | the pilot's v5 |
| C | v5 + diversified opening (AUDIT.md §4: server-sampled opening move with a logged probability, reworded setup rule) | 3 + pick | opening fix: C vs B |
| D | v5 original | 1 (same JSON format, `candidates` of length 1) | candidate generation: B vs D; architecture alone: D vs A |

Same generator (claude-opus-5-6, effort low), persona, stage name and shared
safety text in all four. The "no automatic serious mode" change stays out.

## Data

- **Fresh openers:** 200 new ones written before the run (100 English, 100
  Korean, same intent categories plus new ones), never seen by the prompt
  engineer; the 40 pilot openers stay as development data. All existing
  results are kept unchanged.
- Split: 40 development (for C's opening menu only), 160 confirmation.

## Two layers

1. **First reply (main).** One reply per condition to each opener. No
   simulator, so no contamination and no later-turn differences.
2. **Full conversation (secondary).** Up to 5 replies with the fixed
   simulator (`rubric-v2.md`: structured output, stop rules, Sonnet 5.6),
   on a 60-opener subset.

## Evaluation

- **People decide.** The blind page (`human-eval/`) rebuilt from the new
  transcripts, first-reply mode first. Target: at least 5 raters and about
  200 decisive votes per comparison (B vs A, C vs B, B vs D). 200 votes detect
  a 60% vs 50% preference with 80% power at α 0.05; fewer votes are
  reported as intervals, not winners. Korean and English reported apart.
- **LLM evaluator for development checks:** absolute + pairwise as in
  `rubric-v2.md`, with the new repetition labels; a second evaluator from a
  different model family on a 20% sample to check self-preference.

## Estimated cost (measured pilot prices)

Per generated reply: v4 USD 0.0050, v5 with three candidates 0.0093, v5 with
one candidate about 0.007 (estimate: same input, about half the output).

| Stage | Size | Generation | Simulator | LLM evaluation | Total |
| --- | --- | --- | --- | --- | --- |
| 1. First reply | 200 openers × 4 | about 6.2 | 0 | about 3.5 | **about USD 10** |
| 2. Full conversation | 60 openers × 4, ≤ 5 replies | about 8.5 | about 1.3 | about 5.5 | **about USD 15** |
| Both | | | | | **about USD 25** |

Human evaluation costs nothing in API. A hard budget stop as in the pilot,
with the numbers re-projected after the first 10% of calls.

## Latency (pilot medians)

v4 1.2 s, v5 with three candidates 2.6 s (p90 3.5 s); v5 with one candidate
expected between them, to be measured. If D is as funny as B to people,
single-candidate halves the price and the wait.

## Limitations

- Human raters recruited from friends are not the target audience and may
  know the owner's taste; report who rated.
- First-reply judgments miss running gags and timing, which is where v5 is
  strongest; the full-conversation layer covers that with simulator caveats.
- The LLM evaluator and the generator share a model family; the second
  evaluator only samples that risk.
- C's opening menu is written by the prompt engineer on development openers
  only; results on confirmation openers are the ones that count.
- Offline preference is not retention. The launch decision uses the
  analytics KPIs (shares, funny votes, continuation, D1 return) after real
  traffic.
