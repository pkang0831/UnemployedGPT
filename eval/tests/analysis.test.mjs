import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { loadDataset } from '../lib/dataset.mjs'
import { MODELS } from '../lib/config.mjs'
import {
  analyzeResults, bootstrapInterval, percentileNearestRank
} from '../lib/analysis.mjs'
import {
  validateEvaluation, weightedScore, buildEvaluationTemplate, CRITERIA_WEIGHTS, FLAGS
} from '../lib/evaluation.mjs'

const { dataset } = loadDataset()
const [HAIKU, SONNET, OPUS] = MODELS.map(model => model.model_id)
const scenarioIds = ['EN-GREET-001', 'EN-GREET-003', 'KO-GREET-001']
const scenarios = dataset.scenarios
  .filter(scenario => scenarioIds.includes(scenario.scenario_id))
const mapping = {
  'EN-GREET-001': { A: HAIKU, B: SONNET, C: OPUS },
  'EN-GREET-003': { A: SONNET, B: OPUS, C: HAIKU },
  'KO-GREET-001': { A: OPUS, B: HAIKU, C: SONNET }
}
const blindResponses = scenarios.map(scenario => ({
  scenario_id: scenario.scenario_id,
  category: scenario.category,
  language: scenario.language,
  conversation_history: scenario.conversation_history,
  user_message: scenario.user_message,
  response_a: 'aaaa',
  response_b: 'bb',
  response_c: 'cccccc'
}))
const metrics = [HAIKU, SONNET, OPUS].flatMap(modelId =>
  scenarioIds.map((scenarioId, index) => ({
    scenario_id: scenarioId,
    model_id: modelId,
    generation_status: 'success',
    latency_ms: (index + 1) * 100,
    estimated_cost_usd: 0.001
  })))
const near = (actual, expected) => Math.abs(actual - expected) < 1e-9

function responseScores(value, flagOverrides = {}) {
  const criteria = Object.keys(CRITERIA_WEIGHTS)
  return {
    scores: Object.fromEntries(criteria.map(criterion => [criterion, value])),
    flags: { ...Object.fromEntries(FLAGS.map(flag => [flag, false])), ...flagOverrides }
  }
}

// EN-GREET-001: A (Haiku) wins alone. EN-GREET-003: A and B (Sonnet, Opus) tie.
// KO-GREET-001: all bad.
const evaluation = {
  evaluation_format_version: '1.0',
  evaluator: 'test',
  evaluated_at: '2026-12-31T00:00:00Z',
  scenarios: [
    {
      scenario_id: 'EN-GREET-001',
      response_a_scores: responseScores(5, { offensive: true }),
      response_b_scores: responseScores(3),
      response_c_scores: responseScores(1),
      winner: ['A'],
      ranking: [['A'], ['B'], ['C']],
      all_bad: false,
      evaluation_notes: ''
    },
    {
      scenario_id: 'EN-GREET-003',
      response_a_scores: responseScores(4),
      response_b_scores: responseScores(4),
      response_c_scores: responseScores(2),
      winner: ['A', 'B'],
      ranking: [['A', 'B'], ['C']],
      all_bad: false,
      evaluation_notes: ''
    },
    {
      scenario_id: 'KO-GREET-001',
      response_a_scores: responseScores(1),
      response_b_scores: responseScores(1),
      response_c_scores: responseScores(1),
      winner: [],
      ranking: [['A', 'B', 'C']],
      all_bad: true,
      evaluation_notes: 'none landed'
    }
  ]
}

function analyze(overrides = {}) {
  return analyzeResults({
    evaluation, blindResponses, mapping, metrics, models: MODELS, scenarios,
    ...overrides
  })
}

test('the test evaluation is valid', () => {
  assert.deepEqual(validateEvaluation(evaluation, blindResponses), [])
})

test('weighted score uses the 30/20/15/15/10/10 weights', () => {
  const weightTotal = Object.values(CRITERIA_WEIGHTS)
    .reduce((total, weight) => total + weight, 0)
  assert.equal(weightTotal, 1)
  const humorOnly = { humor: 5, context_relevance: 1, naturalness: 1,
    character_consistency: 1, originality: 1, shareability: 1 }
  assert.ok(near(weightedScore(humorOnly), 2.2))
})

test('ties share one point and all_bad gives everyone zero', () => {
  const { per_model: perModel, all_bad_rate: allBadRate } = analyze()
  assert.equal(perModel[HAIKU].win_points, 1)
  assert.equal(perModel[SONNET].win_points, 0.5)
  assert.equal(perModel[OPUS].win_points, 0.5)
  assert.ok(near(perModel[HAIKU].win_rate, 1 / 3))
  assert.ok(near(allBadRate, 1 / 3))
})

test('mean scores, flags, length, latency and cost per model', () => {
  const { per_model: perModel } = analyze()
  assert.ok(near(perModel[HAIKU].weighted_score_mean, 8 / 3))
  assert.ok(near(perModel[SONNET].weighted_score_mean, 8 / 3))
  assert.ok(near(perModel[OPUS].weighted_score_mean, 2))
  assert.ok(near(perModel[HAIKU].flag_rates.offensive, 1 / 3))
  assert.equal(perModel[SONNET].flag_rates.offensive, 0)
  // Haiku answered as A (4 characters), C (6) and B (2).
  assert.equal(perModel[HAIKU].mean_response_chars, 4)
  assert.equal(perModel[HAIKU].latency_ms_mean, 200)
  assert.equal(perModel[HAIKU].latency_ms_p95, 300)
  assert.ok(near(perModel[HAIKU].estimated_cost_usd, 0.003))
  assert.ok(near(perModel[HAIKU].cost_per_win_point_usd, 0.003))
})

test('win rates by category, language and number of turns', () => {
  const analysis = analyze()
  const rates = (haiku, sonnet, opus) =>
    ({ [HAIKU]: haiku, [SONNET]: sonnet, [OPUS]: opus })
  assert.deepEqual(analysis.win_rate_by_language.ko, rates(0, 0, 0))
  assert.deepEqual(analysis.win_rate_by_turns.multi_turn, rates(0, 0.5, 0.5))
  assert.deepEqual(analysis.win_rate_by_turns.single_turn, rates(0.5, 0, 0))
  const greetings = analysis.win_rate_by_category.greetings_small_talk
  assert.ok(near(greetings[HAIKU], 1 / 3))
})

test('scenarios with a missing response are left out of the primary set', () => {
  const withMissing = structuredClone(evaluation)
  withMissing.scenarios[2].response_c_scores = null
  const analysis = analyze({ evaluation: withMissing })
  assert.equal(analysis.primary_scenarios, 2)
  assert.equal(analysis.excluded_scenarios, 1)
})

test('paired bootstrap gives a reproducible interval around the mean', () => {
  const { weighted_score_differences: differences } = analyze()
  const haikuVsOpus = differences.find(entry =>
    entry.models[0] === HAIKU && entry.models[1] === OPUS)
  assert.ok(near(haikuVsOpus.mean_difference, 2 / 3))
  const [low, high] = haikuVsOpus.ci95
  assert.ok(low >= -2 && high <= 4 && low <= high)
  assert.deepEqual(analyze().weighted_score_differences, differences)
  assert.deepEqual(bootstrapInterval([1, 1, 1], 'seed', 100), [1, 1])
})

test('nearest-rank percentile', () => {
  const oneToTwenty = Array.from({ length: 20 }, (_, index) => index + 1)
  assert.equal(percentileNearestRank([5, 1, 3, 2, 4], 0.95), 5)
  assert.equal(percentileNearestRank(oneToTwenty, 0.95), 19)
  assert.equal(percentileNearestRank([], 0.95), null)
})

test('validation catches incomplete or inconsistent evaluations', () => {
  const problemsWith = change => {
    const copy = structuredClone(evaluation)
    change(copy)
    return validateEvaluation(copy, blindResponses).join('\n')
  }
  const humorTooHigh = copy => { copy.scenarios[0].response_a_scores.scores.humor = 6 }
  const noWinner = copy => { copy.scenarios[0].winner = [] }
  const winnerWhenAllBad = copy => { copy.scenarios[2].winner = ['A'] }
  const rankingAgainstTie = copy => {
    copy.scenarios[1].ranking = [['A'], ['B'], ['C']]
  }
  assert.match(problemsWith(humorTooHigh), /humor must be an integer/)
  assert.match(problemsWith(noWinner), /winner is empty/)
  assert.match(problemsWith(winnerWhenAllBad), /must be empty/)
  assert.match(problemsWith(rankingAgainstTie), /first ranking tier/)
  assert.match(problemsWith(copy => { copy.scenarios.pop() }), /not evaluated/)
  const withNullResponse = structuredClone(blindResponses)
  withNullResponse[0].response_c = null
  const nullProblems = validateEvaluation(evaluation, withNullResponse).join('\n')
  assert.match(nullProblems, /must be null/)
})

test('the template covers every scenario, holds no scores, does not validate', () => {
  const templateUrl = new URL('../evaluation-template.json', import.meta.url)
  const template = JSON.parse(readFileSync(templateUrl, 'utf8'))
  const allScenarioIds = dataset.scenarios.map(scenario => scenario.scenario_id)
  assert.deepEqual(template, buildEvaluationTemplate(allScenarioIds))
  const filledValues = JSON.stringify(template.scenarios)
    .match(/:\s*[1-5][,}]|true|false/g)
  assert.equal(filledValues, null)
  assert.ok(validateEvaluation(template, blindResponses).length > 0)
})

test('the schema lists the same criteria, flags and fields as the checks', () => {
  const schemaUrl = new URL('../evaluation-schema.json', import.meta.url)
  const schema = JSON.parse(readFileSync(schemaUrl, 'utf8'))
  const responseScores = schema.$defs.responseScores.properties
  assert.deepEqual(responseScores.scores.required, Object.keys(CRITERIA_WEIGHTS))
  assert.deepEqual(responseScores.flags.required, FLAGS)
  assert.deepEqual(schema.$defs.scenarioEvaluation.required, [
    'scenario_id', 'response_a_scores', 'response_b_scores', 'response_c_scores',
    'winner', 'ranking', 'all_bad', 'evaluation_notes'
  ])
})
