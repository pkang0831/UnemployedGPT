# Layer 2: full conversations for B, D and E (plan, not run)

## Question

Layer 1 showed v6 makes first replies funny and varied, but first replies
cannot see v5's strength: bait that pays off on the next turn. Layer 2 asks:
**over a whole conversation, does v6 keep what v5 does well (timing, payoff,
running gags) while fixing its opening?** And does one reply per call (E)
hold up against three candidates (D) when the conversation goes on?

| | Prompt | Replies written per call |
| --- | --- | --- |
| B | v5 | 3 candidates + pick |
| D | v6 draft | 3 candidates + pick |
| E | v6 draft | 1 (`reply` field) |
| A (optional) | v4 | 1 |

Prompts exactly as in layer 1 (`prompts/v5` in the server, `prompts/v6-three.txt`,
`prompts/v6-single.txt`). No prompt change between layers.

## Openers

60 openers drawn from layer 1's 200 (30 English, 30 Korean; seeded, one per
language × intent cell where possible, setup and non-setup in layer-1
proportions). Reusing them links each conversation to its scored first reply;
it is allowed because v6 was not changed after layer 1. The same 60 go to
every condition, each with one simulated-user profile shared by all
conditions.

## Simulated user: fixes before any scored run

The pilot's simulator (Haiku, free text) leaked its notes into 4 conversations
and quit 6 times in 104. Changes:

1. **Sonnet 5.6** instead of Haiku.
2. **Structured output** `{ "message": string | null }`: null means the
   person stops. No free text around it, so notes have nowhere to go.
3. **Leak check** on every message (the `audit/contamination.mjs` patterns);
   a hit is regenerated once, then the conversation is marked contaminated.
4. **Stop rules per profile**, stated as conditions, for example: quitter
   stops after one reply that is not funny to them; annoyed stops after two
   replies that ignore what they asked; one-word never writes more than three
   words. Natural and the others may stop when a real person would.
5. **Simulator check (about USD 0.5):** 10 conversations with condition B,
   audited by the existing script and read in full, before the scored run.
   If contamination is above 1 in 10 or nobody ever stops, fix and re-check;
   the scored run does not start until it passes.

Up to 5 bot replies; the conversation also ends when the user stops or the
safety path ends it (identical in all conditions).

## Measurement

- **LLM evaluator** (claude-opus-5-6, calibrated, blind): absolute scores as
  before, plus the rubric-v2 repetition label on every reply: `repeat_type`
  (none, stale, running_gag, escalation, callback, same_attitude) and the
  reply it repeats. One mechanism-grouping call per condition for the
  opening pattern.
- **Pairwise** (random order, 25% reversed): D vs B, E vs B, D vs E.
- **From the transcripts, free:** first-reply question share, setups paid
  off, abandoned setups, running gags credited vs stale repeats, near-exact
  phrases, words per reply, helpfulness, and **earned another turn**: share
  of bot replies the simulated user answered (meaningful now that the
  simulator can quit; still an offline proxy, not retention).
- Every metric with and without contaminated conversations; English and
  Korean separately.
- **People:** the blind page rebuilt from these conversations for D vs B and
  E vs B, full-conversation mode, with the warning that later user turns
  differ. No API cost.

## Decision rules (fixed before the run)

v6 "keeps v5's multi-turn strength" if, against B, the lower bound of the
95% interval for the paired difference in S and in humor impact is above
−0.15 (non-inferiority), and its first reply is a question in under 40% of
conversations. E is "good enough to replace D" if E − D has a lower bound
above −0.15 on humor impact and screenshot worthiness. A winner beyond
non-inferiority is claimed only if the interval excludes 0. People's votes
are reported beside these and, where they disagree, decide the next step.

## Sample size

60 openers. With the pilot's spread of paired differences (about 0.5 per
conversation), the standard error of a difference is about 0.065, so the
non-inferiority margin of 0.15 is about 2.3 standard errors: enough for a
clear result if the true difference is near 0, not enough to rank D and E
if they differ by less than about 0.15. Pairwise with 60 comparisons: win
rate standard error about 6 points.

## Cost (measured prices)

Per bot reply, from the pilot and layer 1: the first reply costs as in
layer 1; later replies cost about 1.33 times more (longer context):
v5 ×3 USD 0.0074 then 0.0099; v6 ×3 0.0079 then about 0.0105; v6 ×1 0.0068
then about 0.0090; v4 0.0039 then 0.0053. Assumed 4 bot replies per
conversation (pilot 3.9–4.5; the new stop rules should lower it).

| Item | Calls | Estimate |
| --- | --- | --- |
| Generation, B + D + E, 60 conversations each | about 720 | USD 6.6 |
| Simulated user (Sonnet 5.6, about USD 0.002 a call, 10% regenerated) | about 590 | USD 1.2 |
| Simulator check (10 conversations) | | USD 0.5 |
| Absolute scoring with repetition labels (about USD 0.018) | 180 | USD 3.3 |
| Pairwise D–B, E–B, D–E (USD 0.0054 measured) | about 225 | USD 1.2 |
| Mechanism groups | 3 | USD 0.3 |
| **Total** | | **about USD 13** |

Proposed hard budget **USD 15** (about 15% for retries and estimate error),
with re-projection after the first 10% of generation calls.

Optional A (v4) for a four-way comparison: generation about USD 1.2,
scoring 1.1, pairwise D–A 0.4; **about USD 16, hard budget USD 18**.

## Latency

Per reply, as measured in layer 1 (medians): B 1.9 s, D 1.7 s, E 1.4 s
(v4 0.8 s). Later turns will be somewhat slower with more context; layer 2
reports the per-turn medians and p90.

## Limitations

- One evaluator from the generator's model family.
- Simulated users are still models; people's votes on full conversations are
  the check.
- Openers reused from layer 1 are not fresh; the v6 prompt was not changed in
  between, so the reuse does not favor it.
- 60 conversations per condition can show non-inferiority or a large
  difference, not a small one.

## To run (after approval)

1. Implement the simulator changes and `repeat_type` in the evaluator schema
   (free, with tests).
2. Simulator check on 10 conversations; stop if it fails.
3. Generate B, D, E; audit; score; pairwise; report with the decision rules.
