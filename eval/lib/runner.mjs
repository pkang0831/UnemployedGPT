// Runs every scenario once on every model, with caching and resume, and
// writes the result files.

import {
  mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync
} from 'node:fs'
import { PROMPT_VERSION } from '../../server/claude-prompt.js'
import {
  EXPERIMENT_ID, EXPERIMENT_VERSION, ADAPTER_VERSION, RANDOM_SEED, MODELS,
  PRICING_REFERENCE_URLS, RETRY_POLICY, CONCURRENCY, MIN_REQUEST_SPACING_MS,
  REQUEST_TIMEOUT_MS, PRODUCTION_TIMEOUT_MS, LIMITATIONS, estimateCostUsd
} from './config.mjs'
import { buildScenarioRequest, validateDataset, sha256 } from './dataset.mjs'
import {
  captureProductionRequest, attemptWithModel, retryCategoryOf
} from './adapter.mjs'
import {
  assignPositions, buildBlindResponses, checkAssignment, checkBlindSafety
} from './blind.mjs'
import { seededShuffle } from './random.mjs'

export const RESULT_FILES = {
  blind: 'blind-responses.json',
  mapping: 'model-mapping.json',
  metrics: 'generation-metrics.json',
  manifest: 'experiment-manifest.json',
  instructions: 'evaluation-instructions.md'
}
const ATTEMPT_LOG = 'attempts.jsonl'

export async function runComparison({
  dataset,
  datasetHash,
  mode,
  credentials,
  fetchImpl,
  outputUrl,
  cacheUrl,
  models = MODELS,
  modelCapabilities = null,
  seed = RANDOM_SEED,
  adapterVersion = ADAPTER_VERSION,
  concurrency = CONCURRENCY,
  spacingMs = MIN_REQUEST_SPACING_MS,
  timeoutMs = REQUEST_TIMEOUT_MS,
  retryPolicy = RETRY_POLICY,
  baseGitCommit = null,
  clock = () => performance.now(),
  wallClock = () => new Date(),
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)),
  log = () => {}
}) {
  const problems = validateDataset(dataset)
  if (problems.length > 0) throw new Error('dataset problems:\n' + problems.join('\n'))
  const startedAt = wallClock()
  const startedClock = clock()
  mkdirSync(cacheUrl, { recursive: true })

  const jobs = await planJobs(dataset.scenarios, models, adapterVersion)
  const orderedJobs = seededShuffle(jobs, `${seed}:generation-order`)
  const records = new Map()
  const pacing = createPacing({ spacingMs, clock, sleep })
  let nextJobIndex = 0
  let apiCallsThisRun = 0

  async function worker() {
    while (nextJobIndex < orderedJobs.length) {
      const job = orderedJobs[nextJobIndex]
      nextJobIndex += 1
      const jobKey = recordKey(job.scenario.scenario_id, job.model.model_id)
      const cached = readCachedRecord(cacheUrl, job.cacheKey)
      if (cached) {
        records.set(jobKey, cached)
        continue
      }
      const { record, isFinal, attempts } = await runJob(job)
      apiCallsThisRun += attempts
      if (isFinal) writeCachedRecord(cacheUrl, job.cacheKey, record)
      records.set(jobKey, record)
      log(`${records.size}/${jobs.length} ${job.model.model_id} ` +
        `${job.scenario.scenario_id} ${record.generation_status} ` +
        `${record.latency_ms} ms`)
    }
  }

  async function runJob(job) {
    let retryCount = 0
    let costUsd = 0
    const usageTotals = emptyUsage()
    let attempt
    for (;;) {
      await pacing.waitForTurn()
      attempt = await attemptWithModel({
        modelId: job.model.model_id,
        system: job.request.system,
        messages: job.request.messages,
        credentials,
        fetchImpl,
        timeoutMs,
        clock
      })
      const attemptCost = attempt.usage
        ? estimateCostUsd(job.model.model_id, attempt.usage)
        : 0
      costUsd += attemptCost
      addUsage(usageTotals, attempt.usage)
      appendAttemptLog(cacheUrl, job, attempt, attemptCost, wallClock())
      const retryCategory = retryCategoryOf(attempt)
      if (!retryCategory || retryCount >= retryPolicy.max_retries) break
      await sleep(retryDelayMs(attempt, retryCount, retryPolicy))
      retryCount += 1
    }
    const record =
      toRecord(job, attempt, { retryCount, costUsd, usageTotals, wallClock })
    const isFinal = retryCategoryOf(attempt) === null
    return { record, isFinal, attempts: retryCount + 1 }
  }

  const workerCount = Math.max(1, Math.min(concurrency, orderedJobs.length))
  await Promise.all(Array.from({ length: workerCount }, worker))

  const recordFor = (scenarioId, modelId) => records.get(recordKey(scenarioId, modelId))
  const modelIds = models.map(model => model.model_id)
  const assignment = assignPositions(dataset.scenarios, modelIds, `${seed}:positions`)
  const blindResponses = buildBlindResponses(dataset.scenarios, assignment, recordFor)
  const blindProblems = [
    ...checkAssignment(assignment, dataset.scenarios, modelIds),
    ...checkBlindSafety(blindResponses, models)
  ]
  if (blindProblems.length > 0) {
    throw new Error('blind output problems:\n' + blindProblems.join('\n'))
  }

  const metrics = jobs.map(job =>
    metricsEntry(recordFor(job.scenario.scenario_id, job.model.model_id)))
  const manifest = buildManifest({
    mode, dataset, datasetHash, models, modelCapabilities, jobs, metrics,
    attemptLog: readAttemptLog(cacheUrl), apiCallsThisRun, seed, adapterVersion,
    concurrency, spacingMs, timeoutMs, retryPolicy, baseGitCommit, startedAt,
    runtimeMs: Math.round(clock() - startedClock)
  })

  mkdirSync(outputUrl, { recursive: true })
  writeJson(new URL(RESULT_FILES.blind, outputUrl), blindResponses)
  writeJson(new URL(RESULT_FILES.mapping, outputUrl), assignment)
  writeJson(new URL(RESULT_FILES.metrics, outputUrl), metrics)
  writeJson(new URL(RESULT_FILES.manifest, outputUrl), manifest)
  return { manifest, blindResponses, assignment, metrics }
}

// One job per scenario and model. The cache key covers everything that is
// sent: address, API version, model, parameters, system prompt and messages.
async function planJobs(scenarios, models, adapterVersion) {
  const jobs = []
  for (const scenario of scenarios) {
    const request = buildScenarioRequest(scenario)
    const productionRequest = await captureProductionRequest(request)
    for (const model of models) {
      const sentBody = { ...productionRequest.body, model: model.model_id }
      const cacheKey = sha256(JSON.stringify({
        adapterVersion,
        url: productionRequest.url,
        anthropicVersion: productionRequest.headers['anthropic-version'],
        body: sentBody
      }))
      jobs.push({ scenario, model, request, productionRequest, cacheKey })
    }
  }
  return jobs
}

function toRecord(job, attempt, { retryCount, costUsd, usageTotals, wallClock }) {
  const isSuccess = attempt.status === 'success'
  const retryCategory = retryCategoryOf(attempt)
  // HTTP failures are named by kind: http_429, http_5xx or http_error.
  const generationStatus = attempt.status === 'http_error' && retryCategory
    ? retryCategory
    : attempt.status
  return {
    scenario_id: job.scenario.scenario_id,
    model_id: job.model.model_id,
    generation_status: generationStatus,
    http_status: attempt.httpStatus,
    stop_reason: attempt.stopReason,
    input_tokens: usageTotals.input_tokens,
    output_tokens: usageTotals.output_tokens,
    cache_creation_input_tokens: usageTotals.cache_creation_input_tokens,
    cache_read_input_tokens: usageTotals.cache_read_input_tokens,
    latency_ms: attempt.latencyMs,
    estimated_cost_usd: roundUsd(costUsd),
    retry_count: retryCount,
    prompt_version: job.request.promptVersion,
    system_prompt_hash: job.request.systemPromptHash,
    production_outcome: isSuccess ? attempt.productionOutcome : null,
    exceeds_production_timeout: attempt.latencyMs > PRODUCTION_TIMEOUT_MS,
    self_identification: isSuccess ? attempt.selfIdentification : false,
    response_chars: isSuccess ? attempt.rawText.length : null,
    raw_text: isSuccess ? attempt.rawText : null,
    generated_at: wallClock().toISOString(),
    cache_key: job.cacheKey
  }
}

// The metrics file has everything but the response text.
function metricsEntry(record) {
  const { raw_text: _rawText, ...entry } = record
  return entry
}

function buildManifest({
  mode, dataset, datasetHash, models, modelCapabilities, jobs, metrics, attemptLog,
  apiCallsThisRun, seed, adapterVersion, concurrency, spacingMs, timeoutMs,
  retryPolicy, baseGitCommit, startedAt, runtimeMs
}) {
  const successful = metrics.filter(entry => entry.generation_status === 'success')
  const scenarioPromptHashes = Object.fromEntries(dataset.scenarios.map(scenario => {
    const job = jobs.find(candidate => candidate.scenario === scenario)
    return [scenario.scenario_id, job.request.systemPromptHash]
  }))
  const { productionRequest } = jobs[0]
  const {
    model: _model, system: _system, messages: _messages, ...generationParameters
  } = productionRequest.body
  const succeededFor = (scenario, model) => successful.some(entry =>
    entry.scenario_id === scenario.scenario_id && entry.model_id === model.model_id)
  const primaryScenarios = dataset.scenarios.filter(scenario =>
    models.every(model => succeededFor(scenario, model)))
  const costOf = entries =>
    roundUsd(entries.reduce((total, entry) => total + entry.estimated_cost_usd, 0))
  const costByModel = Object.fromEntries(models.map(model => [
    model.model_id,
    costOf(attemptLog.filter(entry => entry.model_id === model.model_id))
  ]))
  return {
    experiment_id: EXPERIMENT_ID,
    experiment_version: EXPERIMENT_VERSION,
    mode,
    execution_timestamp: startedAt.toISOString(),
    base_git_commit: baseGitCommit,
    model_ids: models.map(model => model.model_id),
    model_capabilities: modelCapabilities,
    system_prompt_version: PROMPT_VERSION,
    system_prompt_builder: 'server/claude-prompt.js buildSystemPrompt',
    system_prompt_hash: 'Differs per scenario (name and language lines); see ' +
      'scenario_system_prompt_hashes.',
    scenario_system_prompt_hashes: scenarioPromptHashes,
    dataset_version: dataset.dataset_version,
    dataset_hash: datasetHash,
    generation_parameters: {
      sent_to_every_model: generationParameters,
      api_url: productionRequest.url,
      anthropic_version: productionRequest.headers['anthropic-version'],
      not_sent: [
        'thinking (each model runs its default, adaptive)',
        'temperature, top_p, top_k',
        'fallbacks (a fallback model would answer in place of the model under test)'
      ],
      differences_between_models: 'None in the request. Claude Haiku 5.5 could ' +
        'turn thinking off; Claude Sonnet 5.6 and Claude Opus 5.6 cannot, so ' +
        'thinking stays at the adaptive default for all three. Thinking tokens ' +
        'are billed within output_tokens.',
      request_code: 'server/anthropic.js requestClaudeReply, unchanged; ' +
        `eval/lib/adapter.mjs replaces only the model field (${adapterVersion})`
    },
    randomization_method: {
      generator: 'Mulberry32 seeded from SHA-256 of the seed text',
      seed,
      generation_order: 'All scenario and model jobs shuffled with seed text ' +
        '"<seed>:generation-order".',
      positions: 'Per category, the six orders of the three models are each used ' +
        'once and shuffled with seed text "<seed>:positions:<category>", so every ' +
        'model takes each of A, B and C twice per category and 20 times overall. ' +
        'Positions are fixed before any response is generated.'
    },
    total_scenarios: dataset.scenarios.length,
    total_requests: jobs.length,
    successful_requests: successful.length,
    failed_requests: metrics.length - successful.length,
    primary_evaluation_scenarios: primaryScenarios.length,
    api_calls_this_run: apiCallsThisRun,
    api_calls_all_runs: attemptLog.length,
    estimated_total_cost_usd: costOf(attemptLog),
    estimated_cost_by_model_usd: costByModel,
    cost_note: 'Estimated from reported usage and the listed prices; not the bill.',
    pricing_usd_per_million_tokens: Object.fromEntries(
      models.map(model => [model.model_id, model.pricing])),
    pricing_reference_urls: PRICING_REFERENCE_URLS,
    retry_policy: retryPolicy,
    concurrency,
    min_request_spacing_ms: spacingMs,
    request_timeout_ms: timeoutMs,
    production_timeout_ms: PRODUCTION_TIMEOUT_MS,
    responses_over_production_timeout:
      successful.filter(entry => entry.exceeds_production_timeout).length,
    responses_naming_a_model:
      successful.filter(entry => entry.self_identification).length,
    actual_runtime: { milliseconds: runtimeMs },
    known_limitations: LIMITATIONS
  }
}

function createPacing({ spacingMs, clock, sleep }) {
  let nextAllowedStart = 0
  return {
    async waitForTurn() {
      const now = clock()
      const startAt = Math.max(now, nextAllowedStart)
      nextAllowedStart = startAt + spacingMs
      if (startAt > now) await sleep(startAt - now)
    }
  }
}

function retryDelayMs(attempt, retryCount, retryPolicy) {
  if (attempt.retryAfterMs !== null && attempt.retryAfterMs !== undefined) {
    return Math.min(attempt.retryAfterMs, retryPolicy.max_retry_after_ms)
  }
  const backoff = retryPolicy.backoff_ms
  return backoff[Math.min(retryCount, backoff.length - 1)]
}

// ---- Cache and attempt log -------------------------------------------------

function recordKey(scenarioId, modelId) {
  return `${scenarioId}|${modelId}`
}

function readCachedRecord(cacheUrl, cacheKey) {
  const fileUrl = new URL(`${cacheKey}.json`, cacheUrl)
  if (!existsSync(fileUrl)) return null
  const record = JSON.parse(readFileSync(fileUrl, 'utf8'))
  return record.cache_key === cacheKey ? record : null
}

function writeCachedRecord(cacheUrl, cacheKey, record) {
  writeJson(new URL(`${cacheKey}.json`, cacheUrl), record)
}

// Every API attempt ever made, so totals stay right across resumed runs.
function appendAttemptLog(cacheUrl, job, attempt, costUsd, time) {
  const entry = {
    scenario_id: job.scenario.scenario_id,
    model_id: job.model.model_id,
    cache_key: job.cacheKey,
    status: attempt.status,
    http_status: attempt.httpStatus,
    usage: attempt.usage,
    estimated_cost_usd: costUsd,
    at: time.toISOString()
  }
  appendFileSync(new URL(ATTEMPT_LOG, cacheUrl), JSON.stringify(entry) + '\n')
}

function readAttemptLog(cacheUrl) {
  const fileUrl = new URL(ATTEMPT_LOG, cacheUrl)
  if (!existsSync(fileUrl)) return []
  const lines = readFileSync(fileUrl, 'utf8').split('\n').filter(Boolean)
  return lines.map(line => JSON.parse(line))
}

// ---- Small helpers ---------------------------------------------------------

function emptyUsage() {
  return {
    input_tokens: 0,
    output_tokens: 0,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0
  }
}

function addUsage(totals, usage) {
  if (!usage) return
  for (const field of Object.keys(totals)) totals[field] += usage[field]
}

function roundUsd(amount) {
  return Math.round(amount * 1_000_000) / 1_000_000
}

function writeJson(fileUrl, value) {
  writeFileSync(fileUrl, JSON.stringify(value, null, 2) + '\n')
}
