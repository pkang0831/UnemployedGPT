// Every paid request of the experiment goes through here, so every one is in
// the cost ledger and none can pass the budget.
// Generation reuses the production call (server/anthropic.js) through its
// fetchImpl hook; the simulator and the evaluator use callModel below.
import { appendFileSync, existsSync, readFileSync } from 'node:fs'

const MESSAGES_URL = 'https://api.anthropic.com/v1/messages'
const API_VERSION = '2026-10-21'
export const BUDGET_NANO_USD = 8_000_000_000

// Nano-USD per token: input, output, cache write, cache read.
// https://platform.claude.com/docs/en/about-claude/pricing (cached 2026-12-10)
const RATES = {
  'claude-opus-5-6': [4000, 20000, 5000, 400],
  'claude-sonnet-5-6': [2000, 10000, 2500, 200],
  'claude-haiku-5-5': [100, 500, 125, 10]
}

export function costOf(model, usage) {
  const rate = RATES[model]
  if (!rate || !usage) return null
  const counts = [
    usage.input_tokens ?? 0,
    usage.output_tokens ?? 0,
    usage.cache_creation_input_tokens ?? 0,
    usage.cache_read_input_tokens ?? 0
  ]
  return counts.reduce((total, count, index) => total + count * rate[index], 0)
}

export function createLedger(path, budgetNanoUsd = BUDGET_NANO_USD) {
  function entries() {
    if (!existsSync(path)) return []
    return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean)
      .map(line => JSON.parse(line))
  }
  function spentNanoUsd() {
    return entries().reduce((total, entry) => total + (entry.costNanoUsd ?? 0), 0)
  }
  // Refuses a call whose worst case would pass the budget.
  function assertRoom(worstCaseNanoUsd, purpose) {
    const spent = spentNanoUsd()
    if (spent + worstCaseNanoUsd > budgetNanoUsd) {
      throw new Error(`Budget stop before ${purpose}: spent ${spent / 1e9} USD`)
    }
  }
  function record(entry) {
    appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n')
  }
  return { entries, spentNanoUsd, assertRoom, record }
}

export function readAuthHeaders(environment) {
  if (environment.ANTHROPIC_API_KEY) return { 'x-api-key': environment.ANTHROPIC_API_KEY }
  if (environment.ANTHROPIC_AUTH_TOKEN) {
    return { authorization: 'Bearer ' + environment.ANTHROPIC_AUTH_TOKEN }
  }
  throw new Error('Set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN.')
}

// One Messages request for the simulator or the evaluator. Resolves with
// { text, stopReason, usage, costNanoUsd, latencyMs } and records the cost.
export async function callModel({
  authHeaders, ledger, purpose, model, system, messages,
  maxTokens, effort = 'low', format = null
}) {
  const rate = RATES[model]
  // Worst case: a generous input estimate plus every output token.
  const inputEstimate = Math.ceil((system.length + JSON.stringify(messages).length) / 2)
  ledger.assertRoom(inputEstimate * rate[0] + maxTokens * rate[1], purpose)

  const outputConfig = format ? { effort, format } : { effort }
  const startedAt = Date.now()
  const response = await fetch(MESSAGES_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'anthropic-version': API_VERSION,
      ...authHeaders
    },
    body: JSON.stringify({
      model, max_tokens: maxTokens, output_config: outputConfig, system, messages
    })
  })
  const latencyMs = Date.now() - startedAt
  const body = await response.json().catch(() => null)
  const usage = body?.usage ?? null
  const costNanoUsd = costOf(model, usage)
  ledger.record({ purpose, model, status: response.status, usage, costNanoUsd, latencyMs })
  if (!response.ok) {
    throw new Error(`${purpose}: HTTP ${response.status} ${body?.error?.type ?? ''}`)
  }
  const text = (body.content ?? [])
    .filter(block => block.type === 'text')
    .map(block => block.text)
    .join('')
  return { text, stopReason: body.stop_reason, usage, costNanoUsd, latencyMs }
}

// A fetch for server/anthropic.js that checks the budget and records usage,
// so generation runs the production code path unchanged.
export function meteredFetch({ ledger, purpose, model, maxTokens = 1024 }) {
  const rate = RATES[model]
  return async (url, init) => {
    const inputEstimate = Math.ceil(init.body.length / 2)
    ledger.assertRoom(inputEstimate * rate[0] + maxTokens * rate[1], purpose)
    const startedAt = Date.now()
    const response = await fetch(url, init)
    const latencyMs = Date.now() - startedAt
    const body = await response.clone().json().catch(() => null)
    const usage = body?.usage ?? null
    ledger.record({
      purpose, model, status: response.status, usage,
      costNanoUsd: costOf(model, usage), latencyMs
    })
    return response
  }
}
