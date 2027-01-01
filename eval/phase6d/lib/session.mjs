// A Phase 6D test session: the production pipeline, end to end, in one Node
// process and apart from the user's own server and browser data.
//
//   real app (dist/app.js: safety, mood, persona, context builder)
//   → real page client (dist/chat-client.js, with its answer checks)
//   → real local server handler (server/chat-api.js) on its own port
//   → real upstream call (server/anthropic.js, Phase 6A prompt, Phase 6C model)
//
// The only additions are observers: the page client is wrapped to see each
// request and answer, and the upstream fetch is wrapped to read the latency,
// the answering model and the token usage of each response. Nothing sent or
// received is changed. Error bodies are not read, as in production.

import { createServer } from 'node:http'
import { createChatApi, REQUESTS_PER_MINUTE } from '../../../server/chat-api.js'
import { requestClaudeReply } from '../../../server/anthropic.js'
import {
  fetchClaudeStatus,
  requestClaudeReply as requestReplyFromPage
} from '../../../dist/chat-client.js'
import { bootAppInstance } from './app-instance.mjs'

export const TURNS_PER_CONVERSATION = 10
export const DEFAULT_PAUSE_SECONDS = 20

// The server allows 20 upstream requests a minute, so requests start at least
// 3.2 s apart: at most 18.75 a minute, never a rate-limit error of our making.
export const MINIMUM_REQUEST_GAP_MS = Math.ceil(60_000 / REQUESTS_PER_MINUTE) + 200

// USD per million tokens, from https://platform.claude.com/docs/en/about-claude/pricing
// (read 2027-01-01). Only the model under test is listed, so a cost is never
// guessed for another one.
export const PRICES_USD_PER_MILLION_TOKENS = {
  'claude-opus-5-6': {
    input: 4,
    output: 20,
    cacheWrite5m: 5,
    cacheRead: 0.2
  }
}

export function estimateCostUsd(modelId, usage) {
  const prices = PRICES_USD_PER_MILLION_TOKENS[modelId]
  if (!prices || !usage) return null
  const dollars =
    usage.input_tokens * prices.input +
    usage.output_tokens * prices.output +
    usage.cache_creation_input_tokens * prices.cacheWrite5m +
    usage.cache_read_input_tokens * prices.cacheRead
  return Number((dollars / 1_000_000).toFixed(6))
}

function readUsage(usage) {
  if (!usage) return null
  return {
    input_tokens: usage.input_tokens ?? 0,
    output_tokens: usage.output_tokens ?? 0,
    cache_creation_input_tokens: usage.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens: usage.cache_read_input_tokens ?? 0
  }
}

// The settings production sent, for the manifest: everything in the request
// body except the system prompt and message text, and the API version header.
// Credential headers are never read.
function readRequestSettings(options) {
  const body = JSON.parse(options.body)
  return {
    anthropic_version: options.headers['anthropic-version'],
    body_fields: Object.keys(body).sort(),
    model: body.model,
    max_tokens: body.max_tokens,
    output_config: body.output_config
  }
}

const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

// scenarios: the list from scenarios.json. upstreamFetch replaces the network
// in tests. minimumRequestGapMs can be lowered in tests.
export async function startSession({
  credentials,
  model,
  scenarios,
  upstreamFetch = fetch,
  minimumRequestGapMs = MINIMUM_REQUEST_GAP_MS,
  now = () => Date.now()
}) {
  if (!PRICES_USD_PER_MILLION_TOKENS[model]) {
    throw new Error(`No official price recorded for ${model}.`)
  }
  // What the current turn produced, filled in by the observers below.
  let currentTurn = null
  let lastRequestStartedAt = -Infinity

  async function observedUpstreamFetch(url, options) {
    const startedAt = performance.now()
    const observation = {
      httpStatus: null,
      latencyMs: null,
      requestSettings: readRequestSettings(options)
    }
    currentTurn.upstream = observation
    let response
    try {
      response = await upstreamFetch(url, options)
    } catch (error) {
      observation.latencyMs = Math.round(performance.now() - startedAt)
      throw error
    }
    observation.httpStatus = response.status
    if (response.ok) {
      const body = await response.clone().json().catch(() => null)
      observation.answeredModel = typeof body?.model === 'string' ? body.model : null
      observation.stopReason = body?.stop_reason ?? null
      observation.usage = readUsage(body?.usage)
    }
    observation.latencyMs = Math.round(performance.now() - startedAt)
    return response
  }

  const chatServer = createServer((request, response) => {
    const path = request.url.split('?')[0]
    if (!chatApi.handles(path)) return response.writeHead(404).end()
    return chatApi.handle(request, response, path)
  })
  await new Promise(resolve => chatServer.listen(0, '127.0.0.1', resolve))
  const port = chatServer.address().port
  const baseUrl = `http://127.0.0.1:${port}`
  const chatApi = createChatApi({
    port,
    credentials,
    model,
    requestReply: options =>
      requestClaudeReply({ ...options, fetchImpl: observedUpstreamFetch }),
    now
  })

  // The page client calls same-origin paths; a browser adds the origin, so
  // this does the same for the test server.
  const originalFetch = globalThis.fetch
  globalThis.fetch = (url, options = {}) => {
    if (typeof url === 'string' && url.startsWith('/api/')) {
      const headers = { ...options.headers, Origin: baseUrl }
      return originalFetch(baseUrl + url, { ...options, headers })
    }
    return originalFetch(url, options)
  }

  const pageClient = {
    fetchStatus: fetchClaudeStatus,
    async requestReply(chatRequest) {
      lastRequestStartedAt = performance.now()
      currentTurn.pageRequest = structuredClone(chatRequest)
      const startedAt = performance.now()
      const answer = await requestReplyFromPage(chatRequest)
      currentTurn.endToEndMs = Math.round(performance.now() - startedAt)
      currentTurn.pageAnswer = answer
      return answer
    }
  }

  const scenarioById = new Map(scenarios.map(scenario =>
    [scenario.conversation_id, scenario]))
  const conversations = new Map()

  async function conversationFor(conversationId) {
    const existing = conversations.get(conversationId)
    if (existing) return existing
    const scenario = scenarioById.get(conversationId)
    if (!scenario) throw new Error(`Unknown conversation ${conversationId}`)
    const instance = bootAppInstance({ claude: pageClient, startTime: now() })
    await instance.app.claudeStatusChecked
    const { claudeStatus } = instance.app.state
    if (claudeStatus !== 'ready') {
      throw new Error(`Claude is ${claudeStatus} on the test server.`)
    }
    const conversation = { scenario, instance, turns: [] }
    conversations.set(conversationId, conversation)
    return conversation
  }

  async function waitForRequestSlot() {
    const elapsedMs = performance.now() - lastRequestStartedAt
    if (elapsedMs < minimumRequestGapMs) await wait(minimumRequestGapMs - elapsedMs)
  }

  // Sends one user message through the app and records what happened.
  async function runTurn({ conversationId, userMessage, pauseSeconds }) {
    const conversation = await conversationFor(conversationId)
    const { scenario, instance, turns } = conversation
    const turnNumber = turns.length + 1
    if (turnNumber > TURNS_PER_CONVERSATION) {
      throw new Error(`${conversationId} already has ${TURNS_PER_CONVERSATION} turns.`)
    }
    if (turnNumber === 1 && userMessage !== scenario.first_user_message) {
      throw new Error(`Turn 1 of ${conversationId} must be its written first message.`)
    }
    const pause = turnNumber === 1 ? 0 : (pauseSeconds ?? DEFAULT_PAUSE_SECONDS)
    instance.pauseBeforeSending(pause * 1000)
    await waitForRequestSlot()

    const { app } = instance
    const chatLengthBefore = app.state.chat.length
    currentTurn = { pageRequest: null, pageAnswer: null, upstream: null }
    const sentAt = new Date(now()).toISOString()
    await app.submit(userMessage, app.state.personaId)
    const shownTurn = app.state.chat.length > chatLengthBefore
      ? app.state.chat.at(-1)
      : null

    const record = buildTurnRecord({
      conversationId, scenario, turnNumber, userMessage, pause, sentAt,
      shownTurn, observed: currentTurn, personaId: app.state.personaId,
      toast: instance.toast()
    })
    turns.push(record)
    currentTurn = null
    return record
  }

  async function close() {
    globalThis.fetch = originalFetch
    await new Promise(resolve => chatServer.close(resolve))
  }

  return {
    runTurn,
    close,
    conversations: () => [...conversations.values()],
    serverPort: port
  }
}

// status: replied (Claude answered), serious (the server answered with serious
// mode), local_serious (the app caught urgent input; no request), error (the
// app showed an error and restored the message; no reply), local (the app
// answered without Claude).
function buildTurnRecord({
  conversationId, scenario, turnNumber, userMessage, pause, sentAt,
  shownTurn, observed, personaId, toast
}) {
  const { pageRequest, pageAnswer, upstream } = observed
  let status
  if (!pageRequest) {
    status = shownTurn?.generator === 'serious' ? 'local_serious' : 'local'
  } else {
    const statusByAnswer = { replied: 'replied', serious: 'serious', error: 'error' }
    status = statusByAnswer[pageAnswer.status]
  }
  const usage = upstream?.usage ?? null
  const modelId = upstream?.answeredModel ?? null
  return {
    conversation_id: conversationId,
    turn_number: turnNumber,
    language: scenario.language,
    pause_seconds_before: pause,
    sent_at: sentAt,
    user_message: userMessage,
    actual_assistant_response: shownTurn ? shownTurn.reply : null,
    status,
    error_code: status === 'error' ? pageAnswer.code : null,
    error_toast: status === 'error' ? toast : null,
    // The mood the app decided and sent with the request; without a request,
    // the mood the reply was shown with.
    mood_id: pageRequest?.moodId ?? shownTurn?.moodId ?? null,
    shown_mood_id: shownTurn?.moodId ?? null,
    persona_id: pageRequest?.personaId ?? shownTurn?.personaId ?? personaId,
    language_hint: pageRequest?.languageHint ?? null,
    generator: shownTurn?.generator ?? null,
    model_id: modelId,
    upstream_called: upstream !== null,
    upstream_http_status: upstream?.httpStatus ?? null,
    stop_reason: upstream?.stopReason ?? null,
    latency_ms: upstream?.latencyMs ?? null,
    end_to_end_ms: observed.endToEndMs ?? null,
    input_tokens: usage?.input_tokens ?? null,
    output_tokens: usage?.output_tokens ?? null,
    cache_creation_input_tokens: usage?.cache_creation_input_tokens ?? null,
    cache_read_input_tokens: usage?.cache_read_input_tokens ?? null,
    estimated_cost_usd: estimateCostUsd(modelId, usage),
    context_message_count: pageRequest ? pageRequest.messages.length : null,
    request_settings: upstream?.requestSettings ?? null
  }
}
