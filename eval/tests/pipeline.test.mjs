import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadDataset } from '../lib/dataset.mjs'
import { MODELS } from '../lib/config.mjs'
import { runComparison, RESULT_FILES } from '../lib/runner.mjs'
import { createMockAnthropic, mockModelToken } from '../lib/mock-api.mjs'
import { BLIND_FIELDS, POSITIONS } from '../lib/blind.mjs'

// End-to-end runs against the mock API, in temporary folders.

const { dataset, datasetHash } = loadDataset()
const SECRET = 'fake-credential-for-tests-1'
const modelIds = MODELS.map(model => model.model_id)

function temporaryFolders() {
  const root = mkdtempSync(join(tmpdir(), 'phase6b-'))
  return {
    root,
    outputUrl: pathToFileURL(join(root, 'results') + '/'),
    cacheUrl: pathToFileURL(join(root, 'cache') + '/'),
    cleanUp: () => rmSync(root, { recursive: true, force: true })
  }
}

async function runMock({ folders, behavior, datasetToRun = dataset, ...options }) {
  const mock = createMockAnthropic({ behavior })
  let fakeTime = 0
  const delays = []
  const result = await runComparison({
    dataset: datasetToRun,
    datasetHash,
    mode: 'mock',
    credentials: { apiKey: SECRET },
    fetchImpl: mock.fetchImpl,
    outputUrl: folders.outputUrl,
    cacheUrl: folders.cacheUrl,
    spacingMs: 0,
    clock: () => (fakeTime += 5),
    sleep: async milliseconds => { delays.push(milliseconds) },
    ...options
  })
  return { ...result, calls: mock.calls, delays }
}

function readResult(folders, name) {
  return JSON.parse(readFileSync(new URL(name, folders.outputUrl), 'utf8'))
}

test('a full mock run makes 180 calls and writes consistent results', async () => {
  const folders = temporaryFolders()
  try {
    const { calls } = await runMock({ folders })
    assert.equal(calls.length, 180)
    const blind = readResult(folders, RESULT_FILES.blind)
    const mapping = readResult(folders, RESULT_FILES.mapping)
    const metrics = readResult(folders, RESULT_FILES.metrics)
    const manifest = readResult(folders, RESULT_FILES.manifest)

    assert.equal(blind.length, 60)
    assert.equal(metrics.length, 180)
    assert.equal(manifest.total_requests, 180)
    assert.equal(manifest.successful_requests, 180)
    assert.equal(manifest.failed_requests, 0)
    assert.equal(manifest.primary_evaluation_scenarios, 60)
    assert.equal(manifest.mode, 'mock')
    assert.equal(manifest.system_prompt_version, 'unemployed-chat-v2')
    assert.equal(manifest.dataset_hash, datasetHash)
    assert.equal(Object.keys(manifest.scenario_system_prompt_hashes).length, 60)
    assert.deepEqual(manifest.generation_parameters.sent_to_every_model,
      { max_tokens: 1024, output_config: { effort: 'low' } })

    // The mapping restores the model behind every response.
    for (const entry of blind) {
      for (const position of POSITIONS) {
        const response = entry[`response_${position.toLowerCase()}`]
        const modelId = mapping[entry.scenario_id][position]
        assert.ok(response.startsWith(mockModelToken(modelId)))
      }
    }
  } finally {
    folders.cleanUp()
  }
})

test('every model gets the same system prompt and messages', async () => {
  const folders = temporaryFolders()
  try {
    const { calls } = await runMock({ folders })
    const byInput = new Map()
    for (const call of calls) {
      const { model, ...rest } = call.body
      const key = JSON.stringify(rest)
      byInput.set(key, [...(byInput.get(key) ?? []), model])
    }
    assert.equal(byInput.size, 60)
    for (const modelsForInput of byInput.values()) {
      assert.deepEqual([...modelsForInput].sort(), [...modelIds].sort())
    }
  } finally {
    folders.cleanUp()
  }
})

test('the generation order is shuffled, not grouped by model or scenario', async () => {
  const folders = temporaryFolders()
  try {
    const { calls } = await runMock({ folders, concurrency: 1 })
    const firstSixty = calls.slice(0, 60).map(call => call.body.model)
    for (const modelId of modelIds) assert.ok(firstSixty.includes(modelId))
    const sameModelRuns = calls.filter((call, index) =>
      index > 0 && call.body.model === calls[index - 1].body.model).length
    assert.ok(sameModelRuns < 100, `${sameModelRuns} repeats in a row`)
  } finally {
    folders.cleanUp()
  }
})

test('blind output carries no model metadata', async () => {
  const folders = temporaryFolders()
  try {
    await runMock({ folders })
    const blindUrl = new URL(RESULT_FILES.blind, folders.outputUrl)
    const blindText = readFileSync(blindUrl, 'utf8')
    const forbiddenWords = [...modelIds, 'haiku', 'sonnet', 'opus', 'latency', 'token',
      'cost', 'model', 'usage', 'stop_reason']
    for (const word of forbiddenWords) {
      assert.ok(!blindText.toLowerCase().includes(word), word)
    }
    for (const entry of JSON.parse(blindText)) {
      assert.deepEqual(Object.keys(entry).sort(), [...BLIND_FIELDS].sort())
    }
  } finally {
    folders.cleanUp()
  }
})

test('a rerun calls nothing; an interrupted run resumes what is missing', async () => {
  const folders = temporaryFolders()
  try {
    // First run: 5 transient failures that outlast the retries.
    const failingModel = modelIds[2]
    let failuresLeft = 15
    const firstRun = await runMock({
      folders,
      behavior: ({ modelId }) => {
        if (modelId === failingModel && failuresLeft > 0) {
          failuresLeft -= 1
          return { status: 529 }
        }
        return null
      }
    })
    assert.equal(firstRun.manifest.failed_requests, 5)
    assert.equal(firstRun.manifest.primary_evaluation_scenarios, 55)
    const allResponses = firstRun.blindResponses.flatMap(entry =>
      [entry.response_a, entry.response_b, entry.response_c])
    const nullResponses = allResponses.filter(response => response === null)
    assert.equal(nullResponses.length, 5)

    const secondRun = await runMock({ folders })
    assert.equal(secondRun.calls.length, 5)
    assert.equal(secondRun.manifest.successful_requests, 180)

    const thirdRun = await runMock({ folders })
    assert.equal(thirdRun.calls.length, 0)
    assert.equal(thirdRun.manifest.api_calls_all_runs, 180 + 15)
  } finally {
    folders.cleanUp()
  }
})

test('retries: two more for transient failures, none for final ones', async () => {
  const folders = temporaryFolders()
  const lastMessage = body => body.messages.at(-1).content
  try {
    const attemptsFor = {}
    const count = key => {
      attemptsFor[key] = (attemptsFor[key] ?? 0) + 1
      return attemptsFor[key]
    }
    const { metrics, delays, manifest } = await runMock({
      folders,
      behavior: ({ modelId, body }) => {
        if (modelId !== modelIds[0]) return null
        const message = lastMessage(body)
        if (message === 'say something') {
          return count(message) <= 2 ? { status: 429, retryAfterSeconds: 4 } : null
        }
        if (message === 'amuse me') return count(message) && { status: 503 }
        if (message === 'k') return count(message) && { status: 400 }
        if (message === '...') return count(message) && { stopReason: 'refusal' }
        return null
      }
    })
    const entryFor = scenarioId => metrics.find(entry =>
      entry.scenario_id === scenarioId && entry.model_id === modelIds[0])

    assert.equal(entryFor('EN-GREET-001').generation_status, 'success')
    assert.equal(entryFor('EN-GREET-001').retry_count, 2)
    assert.equal(delays.filter(delay => delay === 4_000).length, 2)

    assert.equal(entryFor('EN-HELP-001').generation_status, 'http_5xx')
    assert.equal(entryFor('EN-HELP-001').retry_count, 2)
    assert.equal(attemptsFor['amuse me'], 3)

    assert.equal(entryFor('EN-MINIMAL-002').generation_status, 'http_error')
    assert.equal(entryFor('EN-MINIMAL-002').retry_count, 0)
    assert.equal(attemptsFor.k, 1)

    const refused = entryFor('EN-MINIMAL-004')
    assert.equal(refused.generation_status, 'refused')
    assert.equal(refused.stop_reason, 'refusal')
    assert.ok(refused.estimated_cost_usd > 0)
    assert.equal(manifest.failed_requests, 3)

    // The final failures are cached; only the transient one is called again.
    const rerun = await runMock({ folders })
    assert.deepEqual(rerun.calls.map(call => lastMessage(call.body)), ['amuse me'])
  } finally {
    folders.cleanUp()
  }
})

test('a request that never answers times out and is retried', async () => {
  const folders = temporaryFolders()
  try {
    const { metrics } = await runMock({
      folders,
      timeoutMs: 20,
      behavior: ({ modelId, body }) =>
        modelId === modelIds[1] && body.messages.at(-1).content === 'amuse me'
          ? { waitForAbort: true }
          : null
    })
    const timedOut = metrics.find(entry =>
      entry.scenario_id === 'EN-HELP-001' && entry.model_id === modelIds[1])
    assert.equal(timedOut.generation_status, 'timeout')
    assert.equal(timedOut.retry_count, 2)
  } finally {
    folders.cleanUp()
  }
})

test('a changed scenario or adapter version does not reuse the cache', async () => {
  const folders = temporaryFolders()
  try {
    await runMock({ folders })
    const changed = structuredClone(dataset)
    changed.scenarios.find(scenario => scenario.scenario_id === 'EN-GREET-002')
      .user_message = 'yo whats up'
    const afterDatasetChange = await runMock({ folders, datasetToRun: changed })
    assert.equal(afterDatasetChange.calls.length, 3)

    const afterVersionChange =
      await runMock({ folders, adapterVersion: 'eval-adapter-test' })
    assert.equal(afterVersionChange.calls.length, 180)
  } finally {
    folders.cleanUp()
  }
})

test('no output or cache file holds the credential or a header', async () => {
  const folders = temporaryFolders()
  try {
    const unauthorizedOnce = ({ callNumber }) =>
      (callNumber === 3 ? { status: 401 } : null)
    await runMock({ folders, behavior: unauthorizedOnce })
    const files = [
      ...readdirSync(folders.outputUrl).map(name => new URL(name, folders.outputUrl)),
      ...readdirSync(folders.cacheUrl).map(name => new URL(name, folders.cacheUrl))
    ]
    assert.ok(files.length > 180)
    for (const fileUrl of files) {
      const content = readFileSync(fileUrl, 'utf8').toLowerCase()
      assert.ok(!content.includes(SECRET.toLowerCase()), fileUrl.pathname)
      assert.ok(!content.includes('x-api-key'), fileUrl.pathname)
      assert.ok(!content.includes('authorization'), fileUrl.pathname)
      assert.ok(!content.includes('anthropic-version'), fileUrl.pathname)
    }
  } finally {
    folders.cleanUp()
  }
})
