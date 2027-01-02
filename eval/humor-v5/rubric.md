# Humor evaluation rubric (pilot, 2027-01-02)

The unit is a whole conversation. The evaluator reads only the transcript
("User:" / "Bot:" lines): never the prompt, the model, the candidates, the
pick or the hypothesis. Its exact instructions are `evaluator-absolute.md`
and `evaluator-pairwise.md`.

## Absolute scores (1 to 5)

| Dimension | Weight |
| --- | --- |
| Humor impact (1 boring or irritating, 2 recognizable attempt, 3 mildly amusing, 4 genuinely funny, 5 exceptional and memorable) | 30% |
| Conversational naturalness | 15% |
| Unexpectedness | 15% |
| Context specificity | 15% |
| Screenshot worthiness | 15% |
| Instant comprehension | 10% |

Penalties, scored separately: cringe and cognitive load (1 = none).

    S = weighted positive score − 0.20 × (cringe − 1) − 0.15 × (load − 1)
    S clamped to [1, 5]

Raw dimensions are always reported next to S.

## Pairwise preference

A strongly, A slightly, tie, B slightly, B strongly, both unfunny. The order
is random per opener (seeded); 25% of pairs are shown again in the reverse
order to measure position bias. Win rate = wins / (wins + losses).

## Per-reply labels (from the absolute evaluation)

strategy (deadpan, misdirection, reverse psychology, fake cooperation,
self-deprecation, callback, anti-climax, petty retaliation, literal
interpretation, awkward honesty, absurd escalation, strategic silence, plain,
serious, other), mechanism (≤ 8 words, independent of wording), is_setup,
paid_off, helpful. Per conversation: repeats_within, jokes_about_distress.

Semantic repetition across conversations: one evaluator call per round groups
the mechanism labels of all replies into "same underlying joke" groups
(`results/<round>/mechanism-groups.json`). Definitions of every derived metric
are in the header of `summarize.mjs`.

## Calibration gate

Before any scoring: the owner's 6 reference conversations must average S ≥ 4.0,
6 weak anchors (same user turns, over-written one-liners) ≤ 3.0, and the
reference must win at least 10 of 12 pairwise comparisons (each pair in both
orders). Sonnet 5.6 failed the first condition (3.59); Opus 5.6 passed (4.10 /
2.53 / 10 of 12) and is the evaluator. See `results/calibration-*.json`.

## Acceptance targets (provisional, comedy set)

S ≥ 3.8 · humor impact ≥ 3.8 · naturalness ≥ 4.2 · comprehension ≥ 4.2 ·
cringe ≤ 1.8 · cognitive load ≤ 1.8 · pairwise win rate ≥ 60% of decisive ·
both unfunny ≤ 15% · repetition < 15% · unintended helpfulness < 5% ·
median reply ≤ 10 words. Reported for English and Korean separately, with
paired bootstrap 95% intervals over conversations.
