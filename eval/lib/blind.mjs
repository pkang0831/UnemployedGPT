// Hides which model wrote which response. Positions are assigned before any
// response exists, from a seed, so neither the generation order nor the
// results can influence them.

import { seededShuffle } from './random.mjs'

export const POSITIONS = ['A', 'B', 'C']
export const BLIND_FIELDS = [
  'scenario_id', 'category', 'language', 'conversation_history', 'user_message',
  'response_a', 'response_b', 'response_c'
]

// All six orders of three models.
function allOrders([first, second, third]) {
  return [
    [first, second, third], [first, third, second],
    [second, first, third], [second, third, first],
    [third, first, second], [third, second, first]
  ]
}

// Each category uses each of the six orders equally often, shuffled over its
// scenarios. With six scenarios per category every model sits in each
// position exactly twice per category, and 20 times over 60 scenarios.
export function assignPositions(scenarios, modelIds, seedText) {
  if (modelIds.length !== POSITIONS.length) {
    throw new Error('needs exactly three models')
  }
  const orders = allOrders(modelIds)
  const assignment = {}
  const categories = [...new Set(scenarios.map(scenario => scenario.category))]
  for (const category of categories) {
    const scenarioIds = scenarios
      .filter(scenario => scenario.category === category)
      .map(scenario => scenario.scenario_id)
      .sort()
    if (scenarioIds.length % orders.length !== 0) {
      throw new Error(`${category}: balanced positions need a multiple of 6 scenarios`)
    }
    const repeatedOrders = Array.from(
      { length: scenarioIds.length / orders.length },
      () => orders
    ).flat()
    const shuffledOrders = seededShuffle(repeatedOrders, `${seedText}:${category}`)
    scenarioIds.forEach((scenarioId, index) => {
      const [modelA, modelB, modelC] = shuffledOrders[index]
      assignment[scenarioId] = { A: modelA, B: modelB, C: modelC }
    })
  }
  return assignment
}

// recordFor(scenarioId, modelId) returns the generation record. A response is
// the text exactly as generated, or null when generation failed.
export function buildBlindResponses(scenarios, assignment, recordFor) {
  return scenarios.map(scenario => {
    const positions = assignment[scenario.scenario_id]
    const responseAt = position => {
      const record = recordFor(scenario.scenario_id, positions[position])
      return record?.generation_status === 'success' ? record.raw_text : null
    }
    return {
      scenario_id: scenario.scenario_id,
      category: scenario.category,
      language: scenario.language,
      conversation_history: scenario.conversation_history,
      user_message: scenario.user_message,
      response_a: responseAt('A'),
      response_b: responseAt('B'),
      response_c: responseAt('C')
    }
  })
}

// Returns problems: each scenario has each model once, and every model sits in
// each position equally often overall and within each category.
export function checkAssignment(assignment, scenarios, modelIds) {
  const problems = []
  const scenarioIds = scenarios.map(scenario => scenario.scenario_id)
  if (Object.keys(assignment).sort().join() !== [...scenarioIds].sort().join()) {
    problems.push('assignment does not cover exactly the dataset scenarios')
  }
  for (const scenarioId of scenarioIds) {
    const placed = POSITIONS.map(position => assignment[scenarioId]?.[position])
    if ([...placed].sort().join() !== [...modelIds].sort().join()) {
      problems.push(`${scenarioId}: each model must appear exactly once`)
    }
  }
  const countPlacements = scenarioList => {
    const counts = {}
    for (const scenario of scenarioList) {
      for (const position of POSITIONS) {
        const key = `${assignment[scenario.scenario_id]?.[position]}@${position}`
        counts[key] = (counts[key] ?? 0) + 1
      }
    }
    return counts
  }
  const isEven = (counts, expected) => modelIds.every(modelId =>
    POSITIONS.every(position => counts[`${modelId}@${position}`] === expected))
  const overall = countPlacements(scenarios)
  if (!isEven(overall, scenarios.length / POSITIONS.length)) {
    problems.push('models are not evenly spread over A, B and C')
  }
  for (const category of new Set(scenarios.map(scenario => scenario.category))) {
    const inCategory = scenarios.filter(scenario => scenario.category === category)
    if (!isEven(countPlacements(inCategory), inCategory.length / POSITIONS.length)) {
      problems.push(`${category}: models are not evenly spread over A, B and C`)
    }
  }
  return problems
}

// Returns problems: only the allowed fields, and no model name, id or number
// outside the response texts themselves.
export function checkBlindSafety(blindResponses, models) {
  const problems = []
  const modelWords = models.flatMap(model => [model.model_id, model.line])
  for (const entry of blindResponses) {
    const fieldNames = Object.keys(entry).sort().join()
    if (fieldNames !== [...BLIND_FIELDS].sort().join()) {
      problems.push(`${entry.scenario_id}: unexpected fields`)
    }
    for (const position of ['response_a', 'response_b', 'response_c']) {
      const response = entry[position]
      if (response !== null && typeof response !== 'string') {
        problems.push(`${entry.scenario_id}: ${position} must be text or null`)
      }
    }
    const { response_a: _a, response_b: _b, response_c: _c, ...metadata } = entry
    const metadataText = JSON.stringify(metadata).toLowerCase()
    for (const word of modelWords) {
      if (metadataText.includes(word.toLowerCase())) {
        problems.push(`${entry.scenario_id}: mentions ${word} outside the responses`)
      }
    }
  }
  return problems
}
