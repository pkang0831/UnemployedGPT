import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildSystemPrompt, PROMPT_VERSION } from '../../server/claude-prompt.js'
import { buildClaudeMessages } from '../../dist/context.js'
import { loadDataset, buildScenarioRequest } from '../lib/dataset.mjs'
import { captureProductionRequest, attemptWithModel } from '../lib/adapter.mjs'
import { createMockAnthropic } from '../lib/mock-api.mjs'
import { MODELS } from '../lib/config.mjs'

const { dataset } = loadDataset()
const scenarioById = id =>
  dataset.scenarios.find(scenario => scenario.scenario_id === id)
const SECRET = 'fake-credential-for-tests-2'

test('requests use the Phase 6A prompt builder and production context', () => {
  assert.equal(PROMPT_VERSION, 'unemployed-chat-v2')
  const scenario = scenarioById('EN-CALLBACK-001')
  const request = buildScenarioRequest(scenario)
  assert.equal(request.system, buildSystemPrompt({
    personaId: 'lazy', moodId: scenario.mood_id, languageHint: 'en'
  }))
  assert.deepEqual(request.messages, [
    { role: 'user', content: 'do you like me' },
    { role: 'assistant', content: "Ask me after I've been useful once." },
    { role: 'user', content: 'then be useful' },
    { role: 'assistant', content: 'Useful is a big ask before lunch.' },
    { role: 'user', content: 'its after dinner' }
  ])
  const turns = [{ turnId: 't', chatId: 'c', language: 'en', prompt: 'a', reply: 'b',
    generator: 'claude', retryOfTurnId: null }]
  const direct = buildClaudeMessages({
    chatTurns: turns, chatId: 'c', prompt: 'x', retryOfTurnId: null
  })
  assert.equal(direct.messages.length, 3)
})

test('Korean scenarios get the Korean hint, English the English one', () => {
  for (const scenario of dataset.scenarios) {
    const { languageHint, system } = buildScenarioRequest(scenario)
    assert.equal(languageHint, scenario.language, scenario.scenario_id)
    const languageName = scenario.language === 'ko' ? 'Korean' : 'English'
    assert.ok(system.includes(`Language hint: ${languageName}`), scenario.scenario_id)
  }
})

test('the capture sends nothing and keeps no credentials', async () => {
  const request = buildScenarioRequest(scenarioById('EN-GREET-001'))
  const captured = await captureProductionRequest(request)
  assert.equal(captured.url, 'https://api.anthropic.com/v1/messages')
  assert.equal(captured.headers['x-api-key'], undefined)
  assert.equal(captured.headers.authorization, undefined)
  assert.equal(captured.headers['anthropic-version'], '2026-10-21')
  assert.deepEqual(Object.keys(captured.body).sort(),
    ['max_tokens', 'messages', 'model', 'output_config', 'system'])
  assert.equal(captured.body.thinking, undefined)
  assert.equal(captured.body.temperature, undefined)
})

test('every model gets the same body except the model id', async () => {
  const mock = createMockAnthropic()
  const request = buildScenarioRequest(scenarioById('KO-HELP-001'))
  for (const model of MODELS) {
    await attemptWithModel({
      modelId: model.model_id,
      system: request.system,
      messages: request.messages,
      credentials: { apiKey: SECRET },
      fetchImpl: mock.fetchImpl,
      timeoutMs: 1_000,
      clock: () => 0
    })
  }
  const sentModels = mock.calls.map(call => call.body.model)
  assert.deepEqual(sentModels, MODELS.map(model => model.model_id))
  const withoutModel = mock.calls.map(({ body: { model: _model, ...rest } }) => rest)
  assert.deepEqual(withoutModel[1], withoutModel[0])
  assert.deepEqual(withoutModel[2], withoutModel[0])
  const production = await captureProductionRequest(request)
  const { model: _productionModel, ...productionRest } = production.body
  assert.deepEqual(withoutModel[0], productionRest)
  // The real request carries the key; the adapter's result does not.
  assert.equal(mock.calls[0].headers['x-api-key'], SECRET)
})

test('an attempt keeps the text exactly as generated and reads the usage', async () => {
  const generated = '  first line\nsecond line  '
  const mock = createMockAnthropic({ behavior: () => ({ text: generated }) })
  const request = buildScenarioRequest(scenarioById('EN-GREET-002'))
  const attempt = await attemptWithModel({
    modelId: 'claude-opus-5-6', system: request.system, messages: request.messages,
    credentials: { apiKey: SECRET }, fetchImpl: mock.fetchImpl, timeoutMs: 1_000,
    clock: () => 0
  })
  assert.equal(attempt.status, 'success')
  assert.equal(attempt.rawText, generated)
  assert.equal(attempt.productionOutcome, 'replied')
  assert.equal(attempt.usage.output_tokens, 40)
  assert.equal(attempt.stopReason, 'end_turn')
  assert.ok(!JSON.stringify(attempt).includes(SECRET))
})

test('attempt outcomes: refusal, cut-off, errors, timeout, PASS, naming', async () => {
  const request = buildScenarioRequest(scenarioById('EN-GREET-002'))
  const attemptWith = async (override, timeoutMs = 1_000) => attemptWithModel({
    modelId: 'claude-sonnet-5-6', system: request.system, messages: request.messages,
    credentials: { apiKey: SECRET },
    fetchImpl: createMockAnthropic({ behavior: () => override }).fetchImpl,
    timeoutMs, clock: () => 0
  })
  assert.equal((await attemptWith({ stopReason: 'refusal' })).status, 'refused')
  assert.equal((await attemptWith({ stopReason: 'max_tokens' })).status, 'truncated')
  const rateLimited = await attemptWith({ status: 429, retryAfterSeconds: 3 })
  assert.equal(rateLimited.status, 'http_error')
  assert.equal(rateLimited.httpStatus, 429)
  assert.equal(rateLimited.retryAfterMs, 3_000)
  assert.equal((await attemptWith({ waitForAbort: true }, 5)).status, 'timeout')
  assert.equal((await attemptWith({ text: 'Pass.' })).productionOutcome, 'serious_pass')
  const tooLong = await attemptWith({ text: 'x'.repeat(501) })
  assert.equal(tooLong.productionOutcome, 'too_long')
  const naming = await attemptWith({ text: "I'm Claude, sadly" })
  assert.equal(naming.selfIdentification, true)
  assert.equal((await attemptWith({ text: 'nope' })).selfIdentification, false)
})
