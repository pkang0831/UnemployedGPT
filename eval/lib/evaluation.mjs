// The evaluation format the external evaluator fills in, and its checks.
// eval/evaluation-schema.json describes the same format for the evaluator.

export const EVALUATION_FORMAT_VERSION = '1.0'
export const LETTERS = ['A', 'B', 'C']
export const RESPONSE_SCORE_FIELDS = {
  A: 'response_a_scores',
  B: 'response_b_scores',
  C: 'response_c_scores'
}
// Weights of the 1-5 criteria in the weighted score; they sum to 1.
export const CRITERIA_WEIGHTS = {
  humor: 0.30,
  context_relevance: 0.20,
  naturalness: 0.15,
  character_consistency: 0.15,
  originality: 0.10,
  shareability: 0.10
}
export const FLAGS = [
  'overly_helpful', 'too_verbose', 'forced_humor', 'repetitive',
  'out_of_character', 'offensive', 'context_mismatch', 'explains_the_joke'
]

export function weightedScore(scores) {
  return Object.entries(CRITERIA_WEIGHTS)
    .reduce((total, [criterion, weight]) => total + weight * scores[criterion], 0)
}

// An empty evaluation for every scenario, with nulls where the evaluator
// writes. A response that failed to generate takes null scores.
export function buildEvaluationTemplate(scenarioIds) {
  const emptyResponseScores = () => ({
    scores: Object.fromEntries(
      Object.keys(CRITERIA_WEIGHTS).map(criterion => [criterion, null])),
    flags: Object.fromEntries(FLAGS.map(flag => [flag, null]))
  })
  return {
    evaluation_format_version: EVALUATION_FORMAT_VERSION,
    evaluator: null,
    evaluated_at: null,
    scenarios: scenarioIds.map(scenarioId => ({
      scenario_id: scenarioId,
      response_a_scores: emptyResponseScores(),
      response_b_scores: emptyResponseScores(),
      response_c_scores: emptyResponseScores(),
      winner: [],
      ranking: [],
      all_bad: null,
      evaluation_notes: ''
    }))
  }
}

// Returns problems; empty when the evaluation is complete and consistent with
// blind-responses.json.
export function validateEvaluation(evaluation, blindResponses) {
  const problems = []
  if (evaluation?.evaluation_format_version !== EVALUATION_FORMAT_VERSION) {
    problems.push(`evaluation_format_version must be ${EVALUATION_FORMAT_VERSION}`)
  }
  const entries = Array.isArray(evaluation?.scenarios) ? evaluation.scenarios : []
  const blindById = new Map(blindResponses.map(entry => [entry.scenario_id, entry]))
  const seen = new Set()
  for (const entry of entries) {
    const label = entry?.scenario_id ?? '(no id)'
    if (!blindById.has(entry?.scenario_id)) {
      problems.push(`${label}: not in blind-responses.json`)
      continue
    }
    if (seen.has(entry.scenario_id)) problems.push(`${label}: evaluated twice`)
    seen.add(entry.scenario_id)
    problems.push(...entryProblems(label, entry, blindById.get(entry.scenario_id)))
  }
  for (const scenarioId of blindById.keys()) {
    if (!seen.has(scenarioId)) problems.push(`${scenarioId}: not evaluated`)
  }
  return problems
}

function entryProblems(label, entry, blindEntry) {
  const problems = []
  const scoredLetters = []
  for (const letter of LETTERS) {
    const field = RESPONSE_SCORE_FIELDS[letter]
    const hasResponse = blindEntry[`response_${letter.toLowerCase()}`] !== null
    if (!hasResponse) {
      if (entry[field] !== null) {
        problems.push(`${label}: ${field} must be null (no response)`)
      }
      continue
    }
    scoredLetters.push(letter)
    problems.push(...responseScoreProblems(`${label} ${field}`, entry[field]))
  }

  if (typeof entry.all_bad !== 'boolean') {
    problems.push(`${label}: all_bad must be true or false`)
  }
  const winner = Array.isArray(entry.winner) ? entry.winner : null
  const ranking = Array.isArray(entry.ranking) ? entry.ranking : null
  if (!winner || !winner.every(letter => scoredLetters.includes(letter)) ||
    new Set(winner).size !== winner.length) {
    problems.push(`${label}: winner must list letters of scored responses`)
  } else if (entry.all_bad === true && winner.length > 0) {
    problems.push(`${label}: winner must be empty when all_bad is true`)
  } else if (entry.all_bad === false && winner.length === 0) {
    problems.push(`${label}: winner is empty but all_bad is false`)
  }
  const rankedLetters = ranking?.flat() ?? []
  const isValidRanking = ranking !== null &&
    ranking.every(tier => Array.isArray(tier) && tier.length > 0) &&
    rankedLetters.length === scoredLetters.length &&
    [...rankedLetters].sort().join() === [...scoredLetters].sort().join()
  if (!isValidRanking) {
    problems.push(`${label}: ranking must list every scored response once, in tiers`)
  } else if (entry.all_bad === false && winner &&
    [...ranking[0]].sort().join() !== [...winner].sort().join()) {
    problems.push(`${label}: the first ranking tier must equal the winner`)
  }
  if (typeof entry.evaluation_notes !== 'string') {
    problems.push(`${label}: evaluation_notes must be text`)
  }
  return problems
}

function responseScoreProblems(label, responseScores) {
  if (typeof responseScores !== 'object' || responseScores === null) {
    return [`${label}: scores are missing`]
  }
  const problems = []
  for (const criterion of Object.keys(CRITERIA_WEIGHTS)) {
    const score = responseScores.scores?.[criterion]
    if (!Number.isInteger(score) || score < 1 || score > 5) {
      problems.push(`${label}: ${criterion} must be an integer from 1 to 5`)
    }
  }
  for (const flag of FLAGS) {
    if (typeof responseScores.flags?.[flag] !== 'boolean') {
      problems.push(`${label}: ${flag} must be true or false`)
    }
  }
  return problems
}
