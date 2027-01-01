// Evaluation-only adapter around the production request code. It calls
// server/anthropic.js requestClaudeReply unchanged and, through the fetch it
// hands over, replaces only the model field and reads the usage that
// production does not return. Headers and error bodies are never kept.

import { requestClaudeReply } from '../../server/anthropic.js'
import { MAX_REPLY_LENGTH } from '../../server/chat-api.js'
import { isPassSignal } from '../../dist/model.js'
import { isUrgentMessage } from '../../dist/safety.js'

const CREDENTIAL_HEADERS = ['x-api-key', 'authorization']
const SELF_IDENTIFICATION_PATTERN = /\b(claude|anthropic|haiku|sonnet|opus)\b/i

// Runs production's request builder without sending anything, to learn what
// it would send: address, non-credential headers and body.
export async function captureProductionRequest({ system, messages }) {
  let captured = null
  const captureOnly = async (url, options) => {
    captured = {
      url,
      headers: withoutCredentials(options.headers),
      body: JSON.parse(options.body)
    }
    const placeholder = {
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'x' }]
    }
    return new Response(JSON.stringify(placeholder))
  }
  await requestClaudeReply({
    credentials: { apiKey: 'capture-only' },
    system,
    messages,
    fetchImpl: captureOnly
  })
  return captured
}

// One attempt with the production request code and another model id.
export async function attemptWithModel({
  modelId,
  system,
  messages,
  credentials,
  fetchImpl,
  timeoutMs,
  clock
}) {
  const observed = { httpStatus: null, retryAfterMs: null, message: null }
  const swapModel = async (url, options) => {
    const body = JSON.parse(options.body)
    body.model = modelId
    const response = await fetchImpl(url, { ...options, body: JSON.stringify(body) })
    observed.httpStatus = response.status
    observed.retryAfterMs = parseRetryAfter(response.headers?.get?.('retry-after'))
    if (response.ok) {
      observed.message = await response.clone().json().catch(() => null)
    }
    return response
  }

  const abortController = new AbortController()
  const timeoutId = setTimeout(() => abortController.abort(), timeoutMs)
  const startedAt = clock()
  let result
  try {
    result = await requestClaudeReply({
      credentials,
      system,
      messages,
      signal: abortController.signal,
      fetchImpl: swapModel
    })
  } finally {
    clearTimeout(timeoutId)
  }
  const latencyMs = Math.round(clock() - startedAt)
  return describeAttempt(result, observed, latencyMs)
}

function describeAttempt(result, observed, latencyMs) {
  const { message, httpStatus, retryAfterMs } = observed
  const attempt = {
    httpStatus,
    retryAfterMs,
    latencyMs,
    stopReason: typeof message?.stop_reason === 'string' ? message.stop_reason : null,
    usage: readUsage(message?.usage)
  }
  if (result.outcome === 'text') {
    const rawText = rawTextOf(message)
    return {
      ...attempt,
      status: 'success',
      rawText,
      productionOutcome: productionOutcomeOf(result.reply),
      selfIdentification: SELF_IDENTIFICATION_PATTERN.test(rawText)
    }
  }
  const statusByOutcome = {
    refused: 'refused',
    truncated: 'truncated',
    empty: 'empty',
    bad_response: 'bad_response',
    http_error: 'http_error',
    unreachable: 'network_error',
    aborted: 'timeout'
  }
  return { ...attempt, status: statusByOutcome[result.outcome] ?? 'bad_response' }
}

// Transient failures are worth another attempt; anything else is final.
export function retryCategoryOf(attempt) {
  const isConnectionFailure =
    attempt.status === 'network_error' || attempt.status === 'timeout'
  if (isConnectionFailure) return attempt.status
  if (attempt.status !== 'http_error') return null
  if (attempt.httpStatus === 429) return 'http_429'
  if (attempt.httpStatus >= 500) return 'http_5xx'
  return null
}

// The text exactly as generated: text blocks joined, nothing trimmed.
function rawTextOf(message) {
  return message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('')
}

// What the production server would have done with this reply.
function productionOutcomeOf(productionReply) {
  if (isPassSignal(productionReply)) return 'serious_pass'
  if (isUrgentMessage(productionReply)) return 'serious_output'
  if (productionReply.length > MAX_REPLY_LENGTH) return 'too_long'
  return 'replied'
}

function readUsage(usage) {
  if (!usage || typeof usage !== 'object') return null
  const count = value => (Number.isFinite(value) ? value : 0)
  return {
    input_tokens: count(usage.input_tokens),
    output_tokens: count(usage.output_tokens),
    cache_creation_input_tokens: count(usage.cache_creation_input_tokens),
    cache_read_input_tokens: count(usage.cache_read_input_tokens)
  }
}

function parseRetryAfter(headerValue) {
  const seconds = Number(headerValue)
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1_000 : null
}

function withoutCredentials(headers) {
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([name]) => !CREDENTIAL_HEADERS.includes(name.toLowerCase()))
  )
}
