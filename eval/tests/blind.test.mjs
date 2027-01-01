import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadDataset } from '../lib/dataset.mjs'
import { MODELS, RANDOM_SEED } from '../lib/config.mjs'
import {
  assignPositions, buildBlindResponses, checkAssignment, checkBlindSafety,
  BLIND_FIELDS, POSITIONS
} from '../lib/blind.mjs'

const { dataset } = loadDataset()
const modelIds = MODELS.map(model => model.model_id)
const seed = `${RANDOM_SEED}:positions`

test('each model takes A, B and C exactly 20 times, and twice per category', () => {
  const assignment = assignPositions(dataset.scenarios, modelIds, seed)
  assert.deepEqual(checkAssignment(assignment, dataset.scenarios, modelIds), [])
  for (const modelId of modelIds) {
    for (const position of POSITIONS) {
      const count = Object.values(assignment)
        .filter(placed => placed[position] === modelId).length
      assert.equal(count, 20, `${modelId} at ${position}`)
    }
  }
})

test('every scenario has each model once', () => {
  const assignment = assignPositions(dataset.scenarios, modelIds, seed)
  for (const [scenarioId, placed] of Object.entries(assignment)) {
    assert.deepEqual(Object.values(placed).sort(), [...modelIds].sort(), scenarioId)
  }
})

test('the assignment is reproducible from the seed and changes with it', () => {
  const first = assignPositions(dataset.scenarios, modelIds, seed)
  const again = assignPositions(dataset.scenarios, modelIds, seed)
  const otherSeed = assignPositions(dataset.scenarios, modelIds, 'another-seed')
  assert.deepEqual(again, first)
  assert.notDeepEqual(otherSeed, first)
})

test('the assignment does not depend on the dataset order', () => {
  const assignment = assignPositions(dataset.scenarios, modelIds, seed)
  const reordered = assignPositions([...dataset.scenarios].reverse(), modelIds, seed)
  assert.deepEqual(reordered, assignment)
})

test('blind responses hold only the allowed fields and match the mapping', () => {
  const assignment = assignPositions(dataset.scenarios, modelIds, seed)
  const isFailed = (scenarioId, modelId) =>
    scenarioId === 'EN-GREET-001' && modelId === modelIds[1]
  const replyText = (scenarioId, modelId) =>
    `reply of ${modelIds.indexOf(modelId)} for ${scenarioId}`
  const recordFor = (scenarioId, modelId) => ({
    generation_status: isFailed(scenarioId, modelId) ? 'refused' : 'success',
    raw_text: replyText(scenarioId, modelId)
  })
  const blind = buildBlindResponses(dataset.scenarios, assignment, recordFor)
  assert.deepEqual(checkBlindSafety(blind, MODELS), [])
  for (const entry of blind) {
    assert.deepEqual(Object.keys(entry).sort(), [...BLIND_FIELDS].sort())
    for (const position of POSITIONS) {
      const modelId = assignment[entry.scenario_id][position]
      const response = entry[`response_${position.toLowerCase()}`]
      const expected = isFailed(entry.scenario_id, modelId)
        ? null
        : replyText(entry.scenario_id, modelId)
      assert.equal(response, expected)
    }
  }
})

test('the safety check catches model metadata in blind output', () => {
  const leaky = [{
    scenario_id: 'EN-GREET-001', category: 'greetings_small_talk', language: 'en',
    conversation_history: [], user_message: 'hi from claude-opus-5-6',
    response_a: 'a', response_b: 'b', response_c: 'c', latency_ms: 10
  }]
  const problems = checkBlindSafety(leaky, MODELS).join('\n')
  assert.match(problems, /unexpected fields/)
  assert.match(problems, /claude-opus-5-6/)
})
