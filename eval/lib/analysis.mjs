// Combines a completed evaluation with the model mapping and generation
// metrics. Nothing here scores responses itself.
//
// Win points: a single winner gets 1 point. Tied winners share 1 point
// equally. When all_bad is true every model gets 0. A win rate is points
// divided by the number of scenarios counted.

import {
  LETTERS, RESPONSE_SCORE_FIELDS, CRITERIA_WEIGHTS, FLAGS, weightedScore
} from './evaluation.mjs'
import { createRandom } from './random.mjs'

export const BOOTSTRAP_RESAMPLES = 2_000
export const ANALYSIS_LIMITATIONS = [
  'Ratings come from one AI evaluator, not from people; they are not measured ' +
    'human preference.',
  'Sixty authored scenarios with one response per model: small and not ' +
    'representative of real traffic.',
  'Confidence intervals resample scenarios only; they do not cover evaluator or ' +
    'sampling variance.'
]

// Primary set: scenarios where all three models produced a response.
export function analyzeResults({
  evaluation, blindResponses, mapping, metrics, models, scenarios,
  bootstrapSeed = 'phase6b-bootstrap', resamples = BOOTSTRAP_RESAMPLES
}) {
  const modelIds = models.map(model => model.model_id)
  const scenarioById = new Map(
    scenarios.map(scenario => [scenario.scenario_id, scenario]))
  const blindById = new Map(blindResponses.map(entry => [entry.scenario_id, entry]))
  const hasAllScores = entry =>
    LETTERS.every(letter => entry[RESPONSE_SCORE_FIELDS[letter]] !== null)
  const rows = evaluation.scenarios
    .filter(hasAllScores)
    .map(entry =>
      toScenarioRow(entry, mapping[entry.scenario_id], scenarioById, blindById))
  const turnTypeOf = row => (row.isMultiTurn ? 'multi_turn' : 'single_turn')

  const perModel = Object.fromEntries(modelIds.map(modelId => [
    modelId,
    summarizeModel(modelId, rows, metrics)
  ]))
  return {
    primary_scenarios: rows.length,
    excluded_scenarios: evaluation.scenarios.length - rows.length,
    all_bad_rate: ratio(rows.filter(row => row.allBad).length, rows.length),
    per_model: perModel,
    win_rate_by_category: winRatesBy(rows, modelIds, row => row.category),
    win_rate_by_language: winRatesBy(rows, modelIds, row => row.language),
    win_rate_by_turns: winRatesBy(rows, modelIds, turnTypeOf),
    weighted_score_by_turns: meanScoresBy(rows, modelIds, turnTypeOf),
    weighted_score_differences:
      pairwiseBootstrap(rows, modelIds, bootstrapSeed, resamples),
    method: {
      weighted_score: CRITERIA_WEIGHTS,
      ties: 'Tied winners share one point equally.',
      all_bad: 'Every model gets 0 points; the scenario still counts in the ' +
        'denominator.',
      latency_p95: 'Nearest-rank 95th percentile of successful generations.',
      bootstrap: `${resamples} paired resamples of primary scenarios; ` +
        '95% percentile interval.'
    },
    limitations: ANALYSIS_LIMITATIONS
  }
}

function toScenarioRow(entry, positions, scenarioById, blindById) {
  const scenario = scenarioById.get(entry.scenario_id)
  const blindEntry = blindById.get(entry.scenario_id)
  const byModel = {}
  const winnerShare = entry.all_bad ? 0 : 1 / entry.winner.length
  for (const letter of LETTERS) {
    const modelId = positions[letter]
    const responseScores = entry[RESPONSE_SCORE_FIELDS[letter]]
    byModel[modelId] = {
      scores: responseScores.scores,
      flags: responseScores.flags,
      weighted: weightedScore(responseScores.scores),
      winPoints: entry.winner.includes(letter) ? winnerShare : 0,
      responseChars: blindEntry[`response_${letter.toLowerCase()}`].length
    }
  }
  return {
    scenarioId: entry.scenario_id,
    category: scenario.category,
    language: scenario.language,
    isMultiTurn: scenario.conversation_history.length > 0,
    allBad: entry.all_bad,
    byModel
  }
}

function summarizeModel(modelId, rows, metrics) {
  const results = rows.map(row => row.byModel[modelId])
  const winPoints = sum(results.map(result => result.winPoints))
  const modelMetrics = metrics.filter(entry => entry.model_id === modelId)
  const latencies = modelMetrics
    .filter(entry => entry.generation_status === 'success')
    .map(entry => entry.latency_ms)
  const totalCost = sum(modelMetrics.map(entry => entry.estimated_cost_usd))
  const rateOf = flag =>
    ratio(results.filter(result => result.flags[flag]).length, results.length)
  return {
    weighted_score_mean: mean(results.map(result => result.weighted)),
    criterion_means: Object.fromEntries(Object.keys(CRITERIA_WEIGHTS).map(criterion => [
      criterion,
      mean(results.map(result => result.scores[criterion]))
    ])),
    win_points: winPoints,
    win_rate: ratio(winPoints, rows.length),
    flag_rates: Object.fromEntries(FLAGS.map(flag => [flag, rateOf(flag)])),
    mean_response_chars: mean(results.map(result => result.responseChars)),
    latency_ms_mean: mean(latencies),
    latency_ms_p95: percentileNearestRank(latencies, 0.95),
    estimated_cost_usd: totalCost,
    cost_per_win_point_usd: winPoints > 0 ? totalCost / winPoints : null
  }
}

function winRatesBy(rows, modelIds, groupOf) {
  const groups = groupRows(rows, groupOf)
  const winRate = (groupRows, modelId) =>
    ratio(sum(groupRows.map(row => row.byModel[modelId].winPoints)), groupRows.length)
  return Object.fromEntries(Object.entries(groups).map(([group, groupRows]) => [
    group,
    Object.fromEntries(modelIds.map(modelId => [modelId, winRate(groupRows, modelId)]))
  ]))
}

function meanScoresBy(rows, modelIds, groupOf) {
  const groups = groupRows(rows, groupOf)
  const meanScore = (groupRows, modelId) =>
    mean(groupRows.map(row => row.byModel[modelId].weighted))
  return Object.fromEntries(Object.entries(groups).map(([group, groupRows]) => [
    group,
    Object.fromEntries(
      modelIds.map(modelId => [modelId, meanScore(groupRows, modelId)]))
  ]))
}

// Paired by scenario: resample scenarios with replacement and recompute the
// mean difference in weighted score for each pair of models.
export function pairwiseBootstrap(rows, modelIds, seedText, resamples) {
  const differences = []
  for (let first = 0; first < modelIds.length; first += 1) {
    for (let second = first + 1; second < modelIds.length; second += 1) {
      const [modelA, modelB] = [modelIds[first], modelIds[second]]
      const perScenario = rows.map(row =>
        row.byModel[modelA].weighted - row.byModel[modelB].weighted)
      const pairSeed = `${seedText}:${modelA}:${modelB}`
      differences.push({
        models: [modelA, modelB],
        mean_difference: mean(perScenario),
        ci95: bootstrapInterval(perScenario, pairSeed, resamples)
      })
    }
  }
  return differences
}

export function bootstrapInterval(values, seedText, resamples) {
  if (values.length === 0) return null
  const nextRandom = createRandom(seedText)
  const resampledMeans = []
  for (let round = 0; round < resamples; round += 1) {
    let total = 0
    for (let pick = 0; pick < values.length; pick += 1) {
      total += values[Math.floor(nextRandom() * values.length)]
    }
    resampledMeans.push(total / values.length)
  }
  resampledMeans.sort((first, second) => first - second)
  return [
    percentileNearestRank(resampledMeans, 0.025, true),
    percentileNearestRank(resampledMeans, 0.975, true)
  ]
}

export function percentileNearestRank(values, fraction, isSorted = false) {
  if (values.length === 0) return null
  const sorted = isSorted ? values : [...values].sort((first, second) => first - second)
  const rank = Math.max(1, Math.ceil(fraction * sorted.length))
  return sorted[rank - 1]
}

function groupRows(rows, groupOf) {
  const groups = {}
  for (const row of rows) {
    const group = groupOf(row)
    groups[group] = groups[group] ?? []
    groups[group].push(row)
  }
  return groups
}

function sum(values) {
  return values.reduce((total, value) => total + value, 0)
}

function mean(values) {
  return values.length === 0 ? null : sum(values) / values.length
}

function ratio(count, total) {
  return total === 0 ? null : count / total
}
