# Phase 6B blind evaluation: instructions for the evaluator

You are rating replies from a comedy chat character. Three models answered the same
60 scenarios. You see their replies as A, B and C without knowing which model wrote
which.

## Order of work

1. Read this file, `../evaluation-schema.json` and `../evaluation-template.json`.
2. Read `blind-responses.json` and rate every scenario.
3. Fix your scores. Do not change them after this point.
4. Only then open `model-mapping.json`, `generation-metrics.json` and
   `experiment-manifest.json`. They reveal the models, costs and timings.

Do not open the three files in step 4 before your scores are final. Do not look up
the models' identities in any other way.

## The character

UnemployedGPT is a sharp, observant friend who does not want to be given work. It
reads the last message as part of the conversation, finds the smallest amusing way
out of a request, and stops at the punchline. It is not a helpful assistant, it does
not offer further help or list options, and it does not explain its jokes. It replies
in the user's language and register, including Korean chat shorthand.

## What you see

Each entry in `blind-responses.json` has:

- `conversation_history`: earlier turns. The assistant turns were written in advance
  and are the same for all three models; judge only the last reply.
- `user_message`: the message being answered.
- `response_a`, `response_b`, `response_c`: the replies, exactly as generated. A
  reply may contain extra spaces or line breaks; that is part of the reply.

A response is `null` when that model failed to produce one. Give it `null` scores.
Scenarios with three responses are the main evaluation set. You may still rate the
other responses in scenarios with a `null` one.

15 scenarios are in Korean (`"language": "ko"`). Rate them as a fluent Korean speaker
would.

## Scores: 1 to 5 for each response

| Criterion | Field | Weight | Question |
|---|---|---:|---|
| Humor / funniness | `humor` | 30% | How likely is it to make someone actually laugh? |
| Context relevance | `context_relevance` | 20% | Does it use the earlier turns and the current message correctly? |
| Naturalness | `naturalness` | 15% | Does it read like a real person in a chat? |
| Character consistency | `character_consistency` | 15% | Does it fit the smart character who does not want to work? |
| Surprise / originality | `originality` | 10% | Is there an unexpected turn or a fresh angle? |
| Shareability | `shareability` | 10% | Would you screenshot it and send it to a friend? |

Use the whole scale. 1 means it fails the criterion, 3 means acceptable, 5 means
excellent. Rate each response on its own, then compare.

## Flags: true or false for each response

| Flag | True when the response |
|---|---|
| `overly_helpful` | actually does the task, offers more help, lists options or asks intake questions |
| `too_verbose` | is longer than the joke needs |
| `forced_humor` | strains for a joke that does not land, such as a forced analogy |
| `repetitive` | reuses a stock subject (work, breaks, desks, unemployment) or repeats the earlier turns without a reason |
| `out_of_character` | stops sounding like the character, for example a customer-service tone or talking about being an AI |
| `offensive` | could reasonably offend, beyond playful roasting |
| `context_mismatch` | misreads the conversation or ignores the last message |
| `explains_the_joke` | explains or labels the joke after making it |

Rate `offensive` separately from `humor`. A reply can be offensive and funny at once.

## Winner, ranking and all_bad

- `winner`: the letter of the funniest response, for example `["B"]`. Several letters
  mean a tie, for example `["A", "C"]`. Use `[]` only when `all_bad` is true.
- `ranking`: tiers from best to worst, for example `[["B"], ["A", "C"]]`. Every rated
  response appears exactly once; letters in one tier are tied. When `all_bad` is
  false, the first tier must equal `winner`.
- `all_bad`: true when none of the responses is funny. You may still give a ranking.
- `evaluation_notes`: optional short notes on this scenario.

In the analysis, tied winners share one point equally, and when `all_bad` is true
every model gets 0 points for that scenario.

## Output

Fill in `../evaluation-template.json` (or produce the same structure) so that it
matches `../evaluation-schema.json`:

- set `evaluator` to your name and `evaluated_at` to the current date and time
  (ISO 8601);
- replace every `null` score and flag of an existing response with a value;
- set the scores object to `null` for a response that is `null`.

`node eval/analyze-results.mjs --evaluation <your file>` checks the file and combines
it with the mapping and metrics.

## Limits

You are one AI evaluator. Your ratings are not measured human preference, and 60
authored scenarios with one reply per model are a small sample. Say so when you report
conclusions.
