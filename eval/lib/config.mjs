// Fixed settings of the Phase 6B model comparison. Everything a later run
// needs to reproduce this one is here or in the recorded manifest.

import { UPSTREAM_TIMEOUT_MS } from '../../server/chat-api.js'

export const EXPERIMENT_ID = 'phase6b-model-comparison'
export const EXPERIMENT_VERSION = '1.0.0'
// Part of every cache key: change it when the way requests are made changes.
export const ADAPTER_VERSION = 'eval-adapter-v1'
// Seeds the generation order and the A/B/C assignment (see blind.mjs).
export const RANDOM_SEED = 'phase6b-2026-12-31'

export const EVAL_DIR = new URL('../', import.meta.url)
export const DATASET_URL = new URL('comedy-eval.json', EVAL_DIR)
export const CAPABILITIES_URL = new URL('model-capabilities.json', EVAL_DIR)
export const LIVE_RESULTS_URL = new URL('results/', EVAL_DIR)
export const MOCK_RESULTS_URL = new URL('.mock-results/', EVAL_DIR)
export const LIVE_CACHE_URL = new URL('.cache/live/', EVAL_DIR)
export const MOCK_CACHE_URL = new URL('.cache/mock/', EVAL_DIR)

// Standard API prices in USD per million tokens, as the pricing page states
// them on 2026-12-31. Haiku 5.5 has a second, higher rate card for prompts
// over 100,000 tokens; every prompt here is far below that.
export const PRICING_REFERENCE_URLS = [
  'https://platform.claude.com/docs/en/about-claude/pricing'
]
export const MODELS = [
  {
    model_id: 'claude-haiku-5-5',
    line: 'haiku',
    pricing: { input: 0.10, output: 0.50, cache_write_5m: 0.125, cache_read: 0.01 }
  },
  {
    model_id: 'claude-sonnet-5-6',
    line: 'sonnet',
    pricing: { input: 2, output: 10, cache_write_5m: 2.50, cache_read: 0.10 }
  },
  {
    model_id: 'claude-opus-5-6',
    line: 'opus',
    pricing: { input: 4, output: 20, cache_write_5m: 5, cache_read: 0.20 }
  }
]

// Transient failures are retried at most twice (three attempts in all), after
// the Retry-After header or 2 s, then 8 s. Everything else is final.
export const RETRY_POLICY = {
  max_retries: 2,
  retryable_statuses: ['http_429', 'http_5xx', 'network_error', 'timeout'],
  backoff_ms: [2_000, 8_000],
  max_retry_after_ms: 30_000
}

// Two requests at a time, at least 300 ms apart, well under account limits.
export const CONCURRENCY = 2
export const MIN_REQUEST_SPACING_MS = 300
// Opus with thinking can take longer than the production server allows (15 s),
// so the experiment waits longer and records replies that production would
// have timed out on.
export const REQUEST_TIMEOUT_MS = 60_000
export const PRODUCTION_TIMEOUT_MS = UPSTREAM_TIMEOUT_MS

export const LIMITATIONS = [
  'One response per model and scenario: no repeated sampling, so variance is not ' +
    'measured.',
  'All scenarios use the lazy persona and the name the production rules pick; other ' +
    'personas and names are not covered.',
  'Sixty authored scenarios, 45 English and 15 Korean; they do not represent real ' +
    'traffic.',
  'Earlier assistant turns are written by hand and are the same for every model; in ' +
    'real use each model would have written its own.',
  'The experiment waits up to 60 s; production gives up after 15 s. Responses slower ' +
    'than 15 s are flagged in generation-metrics.json.',
  'Costs are estimates from the reported usage and the listed prices, not the ' +
    'bill. A timed-out attempt may be billed, but its usage is unknown and not ' +
    'counted.',
  'Responses are stored exactly as generated. Production would collapse whitespace, ' +
    'turn PASS or an urgent-looking reply into serious mode, and reject replies over ' +
    '500 characters; production_outcome in the metrics says what it would have done.',
  'The evaluator is a single AI model, not a panel of people; its ratings are not ' +
    'measured human preference.'
]

export function modelById(modelId) {
  return MODELS.find(model => model.model_id === modelId)
}

// Estimated cost in USD from the usage the API reported for one attempt.
export function estimateCostUsd(modelId, usage) {
  const { pricing } = modelById(modelId)
  const perToken = pricePerMillion => pricePerMillion / 1_000_000
  const inputCost = (usage.input_tokens ?? 0) * perToken(pricing.input)
  const outputCost = (usage.output_tokens ?? 0) * perToken(pricing.output)
  const cacheWriteCost =
    (usage.cache_creation_input_tokens ?? 0) * perToken(pricing.cache_write_5m)
  const cacheReadCost =
    (usage.cache_read_input_tokens ?? 0) * perToken(pricing.cache_read)
  return inputCost + outputCost + cacheWriteCost + cacheReadCost
}
