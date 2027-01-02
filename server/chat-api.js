// The local API behind the Claude chat: GET /api/status and POST /api/chat.
// For personal testing on this machine only. A request must come from the page
// this server serves, at most one goes to Anthropic at a time, and only a few
// per minute. Each chat request logs one line (status, model, message count,
// time), never the key, the chat text or upstream error bodies.

import { isUrgentMessage } from '../dist/safety.js'
import { isPassSignal } from '../dist/model.js'
import { MOODS, PERSONAS } from '../dist/content.js'
import { buildSystemPrompt, PROMPT_VERSION, RESPONSE_FORMAT } from './claude-prompt.js'
import { ALLOWED_CLAUDE_MODELS, DEFAULT_CLAUDE_MODEL } from './anthropic.js'
import { planReservation, usageRecord } from './cost.js'
import { priceUsage } from './meter.js'
import { REPLIES_PER_PERSON_PER_MINUTE } from './quota.js'

export const CHAT_PATH = '/api/chat'
export const STATUS_PATH = '/api/status'
export const MAX_BODY_BYTES = 32 * 1024
// The textarea limit in index.html. Both count UTF-16 code units.
export const MAX_PROMPT_LENGTH = 350
export const MAX_REPLY_LENGTH = 500
// Six earlier exchanges plus the new message (context.js).
export const MAX_MESSAGES = 13
export const UPSTREAM_TIMEOUT_MS = 15_000
// With login (quota.js) each person (account or browser) may have one reply
// in progress and REQUESTS_PER_PERSON_PER_MINUTE a minute, and the server at
// most MAX_REQUESTS_IN_FLIGHT at once. Without login nobody can be told
// apart, so everyone shares one person's allowance: one at a time and
// REQUESTS_PER_MINUTE a minute. These counts are this server's own; with
// login reserve_reply also enforces the per-person ones in Supabase for
// every server together, and this first check keeps floods off Supabase.
export const REQUESTS_PER_MINUTE = 20
export const REQUESTS_PER_PERSON_PER_MINUTE = REPLIES_PER_PERSON_PER_MINUTE
export const MAX_REQUESTS_IN_FLIGHT = 30
const EVERYONE = 'everyone'
// Old per-person windows are swept once there are this many.
const MAX_TRACKED_PEOPLE = 5_000

const MINUTE_MS = 60_000
// Sorted, as hasExactFields compares sorted keys. chatId and turnId let the
// cost of a request be tied to its chat; a page from before 2027-01-02 leaves
// them out.
const REQUEST_FIELDS = ['languageHint', 'messages', 'moodId', 'personaId']
const REQUEST_FIELDS_WITH_IDS =
  ['chatId', 'languageHint', 'messages', 'moodId', 'personaId', 'turnId']
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/
const MESSAGE_FIELDS = ['content', 'role']
const LANGUAGES = ['en', 'ko']

export function createChatApi({
  port,
  beta = null,
  // quota.js on the hosted app with login: free replies and credits. Without
  // it, the beta's daily call budget (if any) applies instead.
  quota = null,
  credentials,
  model = DEFAULT_CLAUDE_MODEL,
  requestReply,
  now,
  upstreamTimeoutMs = UPSTREAM_TIMEOUT_MS,
  log = () => {}
}) {
  if (!ALLOWED_CLAUDE_MODELS.includes(model)) {
    throw new Error(`Claude model ${JSON.stringify(model)} is not allowed.`)
  }
  const allowedHosts = beta ? [new URL(beta.origin).host] : [`127.0.0.1:${port}`, `localhost:${port}`]
  const allowedOrigins = beta ? [beta.origin] : allowedHosts.map(host => 'http://' + host)
  const requestsPerMinute = quota ? REQUESTS_PER_PERSON_PER_MINUTE : REQUESTS_PER_MINUTE
  // This server's own counts (see above).
  const peopleInFlight = new Set()
  const recentRequestTimes = new Map()

  function handles(path) {
    return path === CHAT_PATH || path === STATUS_PATH
  }

  async function handle(request, response, path) {
    // Filled in while answering, for the log line; it never holds chat text.
    const details = {}
    let statusCode = 500
    let body = errorBody('server_error')
    try {
      ;[statusCode, body] = await respond(request, response, path, details)
    } catch {
      // Answered with the server_error set above.
    }
    sendJson(response, statusCode, body)
    if (path === CHAT_PATH) log(chatLogLine(statusCode, body, details))
  }

  async function respond(request, response, path, details) {
    if (!isFromThisPage(request)) return [403, errorBody('forbidden_origin')]
    if (path === STATUS_PATH) {
      if (request.method !== 'GET') return [405, errorBody('method_not_allowed')]
      // Whether a key is set, and which model the chat uses. Nothing is sent
      // to check either.
      return [200, { claude: credentials ? 'ready' : 'not_configured', model }]
    }

    if (request.method !== 'POST') return [405, errorBody('method_not_allowed')]
    if (!isJsonRequest(request)) return [415, errorBody('unsupported_media_type')]
    const bodyText = await readBody(request)
    if (bodyText === null) return [413, errorBody('too_large')]
    const chatRequest = parseChatRequest(bodyText)
    if (!chatRequest) return [400, errorBody('invalid_request')]
    details.messageCount = chatRequest.messages.length

    // The page checks this first. Checking again here means no urgent message
    // reaches Anthropic, even from an outdated page.
    const userMessages = chatRequest.messages.filter(message => message.role === 'user')
    if (userMessages.some(message => isUrgentMessage(message.content))) {
      return [200, { status: 'serious', reason: 'input' }]
    }
    if (!credentials) return [503, errorBody('not_configured')]
    let person = null
    if (quota) {
      try {
        person = await quota.identify(request, response)
      } catch {
        return [503, errorBody('quota_unavailable')]
      }
    }
    const personKey = person?.personKey ?? EVERYONE
    // Checked and marked with no await in between, so two requests of one
    // person cannot both get through.
    if (peopleInFlight.size >= MAX_REQUESTS_IN_FLIGHT) return [429, errorBody('busy')]
    if (peopleInFlight.has(personKey)) return [429, errorBody('busy')]
    if (!takeRateLimitSlot(personKey)) return [429, errorBody('rate_limited')]

    peopleInFlight.add(personKey)
    try {
      const system = buildSystemPrompt(chatRequest)
      let payment = null
      let reservation = null
      if (quota) {
        reservation = planReservation(model, system, chatRequest.messages)
        try {
          payment = await quota.reserve(person, reservation)
        } catch {
          return [503, errorBody('quota_unavailable')]
        }
        details.payment = payment.source ?? payment.refusal.code
        if (payment.refusal) {
          return [payment.refusal.statusCode, errorBody(payment.refusal.code)]
        }
      } else if (beta && !beta.reserve()) {
        return [429, errorBody('daily_limit')]
      }
      const { page, result, latencyMs } =
        await askClaude(chatRequest, system, response, details)
      const [statusCode, body] = page
      if (quota) {
        const record = usageRecord({
          requestId: reservation.requestId,
          requestedModel: model,
          chatRequest,
          result,
          outcome: recordedOutcome(result, body),
          replyShown: body.status === 'replied',
          latencyMs
        })
        details.record = record
        await settle(person, payment, record, body, details)
      } else {
        // No Supabase (the local server): the cost is only logged.
        const priced = priceUsage(result.model ?? model, result.usage ?? null)
        details.record = { usage: result.usage, ...priced }
      }
      return [statusCode, body]
    } finally {
      peopleInFlight.delete(personKey)
    }
  }

  // Records the request's cost and charges credits. The reply is kept even
  // when this fails; the log line says so.
  async function settle(person, payment, record, body, details) {
    try {
      const settled = await quota.settle(person, payment, record)
      const isPaidReply = payment.source === 'credits' && body.status === 'replied'
      if (isPaidReply && settled.creditsNanoUsd !== null) {
        body.creditsNanoUsd = settled.creditsNanoUsd
      }
      for (const alert of settled.alerts) log(budgetAlertLine(alert))
    } catch {
      details.settleFailed = true
    }
  }

  // The Host check stops DNS rebinding; the Origin and Sec-Fetch-Site checks
  // stop other websites. Browsers send Origin with every POST; the page's own
  // GET may leave it out.
  function isFromThisPage(request) {
    if (!allowedHosts.includes(request.headers.host)) return false
    const fetchSite = request.headers['sec-fetch-site']
    if (fetchSite !== undefined && fetchSite !== 'same-origin') return false
    const origin = request.headers.origin
    if (origin === undefined) return request.method === 'GET'
    return allowedOrigins.includes(origin)
  }

  function takeRateLimitSlot(personKey) {
    const currentTime = now()
    const isRecent = time => currentTime - time < MINUTE_MS
    if (recentRequestTimes.size > MAX_TRACKED_PEOPLE) {
      for (const [key, times] of recentRequestTimes) {
        if (!times.some(isRecent)) recentRequestTimes.delete(key)
      }
    }
    const recentTimes = (recentRequestTimes.get(personKey) ?? []).filter(isRecent)
    if (recentTimes.length >= requestsPerMinute) return false
    recentTimes.push(currentTime)
    recentRequestTimes.set(personKey, recentTimes)
    return true
  }

  // Resolves with { page, result, latencyMs }: what the page gets, what
  // Anthropic answered (with usage) and how long it took.
  async function askClaude(chatRequest, system, response, details) {
    const abortController = new AbortController()
    let timedOut = false
    const timeoutId = setTimeout(() => {
      timedOut = true
      abortController.abort()
    }, upstreamTimeoutMs)
    // The page gave up or closed: stop the upstream request too.
    const stopWhenPageLeaves = () => {
      if (!response.writableEnded) abortController.abort()
    }
    response.on('close', stopWhenPageLeaves)
    const startedAt = now()
    details.requestedModel = model
    try {
      const result = await requestReply({
        credentials,
        model,
        system,
        messages: chatRequest.messages,
        responseFormat: RESPONSE_FORMAT,
        signal: abortController.signal
      })
      details.answeredModel = result.model ?? null
      if (result.plan) details.plan = result.plan
      details.upstreamMs = now() - startedAt
      const page = toPageResult(result, timedOut)
      return { page, result, latencyMs: details.upstreamMs }
    } finally {
      clearTimeout(timeoutId)
      response.off('close', stopWhenPageLeaves)
    }
  }

  return { handles, handle }
}

// One line per chat request, for example
// "Claude chat 200 replied · claude-opus-5-6 · 3 messages · 1234 ms ·
// tokens=600/30 cost_nanoUSD=3000000 price_nanoUSD=4500000 · paid by free".
// Only the outcome, the model ids, the message count, the time, numeric usage
// and who paid; never a user, a visitor, an address or any text.
function chatLogLine(statusCode, body, details) {
  const outcome = body.status === 'error'
    ? body.code
    : [body.status, body.reason].filter(Boolean).join(' ')
  const parts = [`Claude chat ${statusCode} ${outcome}`]
  if (details.requestedModel) {
    const answeredBySomeoneElse = details.answeredModel &&
      details.answeredModel !== details.requestedModel
    parts.push(answeredBySomeoneElse
      ? `${details.requestedModel} (answered by ${details.answeredModel})`
      : details.requestedModel)
  }
  if (details.messageCount) parts.push(`${details.messageCount} messages`)
  if (details.upstreamMs !== undefined) parts.push(`${details.upstreamMs} ms`)
  if (details.record?.usage) parts.push(usageLogText(details.record))
  if (details.plan) {
    const { move, pick, candidateCount } = details.plan
    parts.push(`move=${move} pick=${pick + 1}/${candidateCount}`)
  }
  if (details.payment) parts.push('paid by ' + details.payment)
  if (details.settleFailed) parts.push('not recorded')
  return parts.join(' · ')
}

function usageLogText({ usage, costNanoUsd, priceNanoUsd, discrepancy }) {
  const { input, output, cacheWrite5m, cacheWrite1h, cacheRead } = usage
  const texts = [`tokens=${input}/${output}`]
  if (cacheWrite5m + cacheWrite1h + cacheRead > 0) {
    texts.push(`cache=${cacheWrite5m}/${cacheWrite1h}/${cacheRead}`)
  }
  if (costNanoUsd === null) {
    texts.push(`unpriced=${discrepancy}`)
  } else {
    texts.push(`cost_nanoUSD=${costNanoUsd} price_nanoUSD=${priceNanoUsd}`)
  }
  return texts.join(' ')
}

// "Budget alert: total_day 75% (15000000000 of 20000000000 nano-USD)"
function budgetAlertLine({ budget, percent, spentNanoUsd, limitNanoUsd }) {
  return `Budget alert: ${budget} ${percent}% ` +
    `(${spentNanoUsd} of ${limitNanoUsd} nano-USD)`
}

// What happened to a request, for usage_records.
function recordedOutcome(result, body) {
  if (result.outcome !== 'text') {
    return result.outcome === 'aborted' ? body.code : result.outcome
  }
  if (body.status === 'replied') return 'replied'
  if (body.status === 'serious') return 'serious'
  return body.code
}

// What the page gets: a cleaned-up reply, a serious-mode signal or an error
// code. Never upstream error text.
function toPageResult(result, timedOut) {
  if (result.outcome === 'text') return replyResult(result)
  if (result.outcome === 'aborted') {
    // Without a timeout the page has left, and nothing can be sent.
    return [504, errorBody(timedOut ? 'timeout' : 'cancelled')]
  }
  if (result.outcome === 'http_error') {
    return [502, errorBody(codeForUpstreamStatus(result.httpStatus))]
  }
  const codesByOutcome = {
    refused: 'refused',
    truncated: 'truncated',
    empty: 'empty',
    unreachable: 'upstream_unavailable'
  }
  return [502, errorBody(codesByOutcome[result.outcome] ?? 'bad_response')]
}

function replyResult({ reply, model }) {
  // The model was asked to answer PASS in sensitive situations. By then the
  // message has already been sent, unlike the checks before the request.
  if (isPassSignal(reply)) return [200, { status: 'serious', reason: 'pass' }]
  // The same local patterns as a second check on what the model wrote. A dark
  // joke can match too; it is then replaced by the serious reply.
  if (isUrgentMessage(reply)) return [200, { status: 'serious', reason: 'output' }]
  if (reply.length > MAX_REPLY_LENGTH) return [502, errorBody('too_long')]
  const generatorVersion = `${model}/${PROMPT_VERSION}`
  return [200, { status: 'replied', reply, generatorVersion }]
}

function codeForUpstreamStatus(httpStatus) {
  if (httpStatus === 401 || httpStatus === 403) return 'auth'
  if (httpStatus === 429) return 'rate_limited'
  if (httpStatus === 529) return 'overloaded'
  if (httpStatus >= 500) return 'upstream_unavailable'
  return 'upstream_rejected'
}

// ---- Request checks --------------------------------------------------------

export function isJsonRequest(request) {
  const contentType = request.headers['content-type'] ?? ''
  const mediaType = contentType.split(';')[0].trim().toLowerCase()
  return mediaType === 'application/json'
}

// Resolves with the body text, or null when it is too large or unreadable.
// A too-large body is still read to the end so the answer can be sent.
export function readBody(request, maxBytes = MAX_BODY_BYTES) {
  return new Promise(resolve => {
    const chunks = []
    let receivedBytes = 0
    request.on('data', chunk => {
      receivedBytes += chunk.length
      if (receivedBytes <= maxBytes) chunks.push(chunk)
    })
    request.on('end', () => {
      if (receivedBytes > maxBytes) resolve(null)
      else resolve(Buffer.concat(chunks).toString('utf8'))
    })
    request.on('error', () => resolve(null))
  })
}

// Returns the request with only the expected fields, or null.
function parseChatRequest(bodyText) {
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  const hasIds = hasExactFields(body, REQUEST_FIELDS_WITH_IDS)
  if (!hasIds && !hasExactFields(body, REQUEST_FIELDS)) return null
  if (hasIds && !(ID_PATTERN.test(body.chatId) && ID_PATTERN.test(body.turnId))) {
    return null
  }
  const { personaId, moodId, languageHint, messages } = body
  if (!PERSONAS.some(persona => persona.id === personaId)) return null
  if (!MOODS.some(mood => mood.id === moodId)) return null
  if (!LANGUAGES.includes(languageHint)) return null
  if (!areValidMessages(messages)) return null
  const cleanMessages = messages.map(({ role, content }) => ({ role, content }))
  const request = { personaId, moodId, languageHint, messages: cleanMessages }
  if (hasIds) Object.assign(request, { chatId: body.chatId, turnId: body.turnId })
  return request
}

// 1 to 13 messages that start and end with the user and alternate roles.
function areValidMessages(messages) {
  if (!Array.isArray(messages)) return false
  const isOddCount = messages.length % 2 === 1
  if (!isOddCount || messages.length > MAX_MESSAGES) return false
  return messages.every((message, index) => {
    if (!hasExactFields(message, MESSAGE_FIELDS)) return false
    const expectedRole = index % 2 === 0 ? 'user' : 'assistant'
    if (message.role !== expectedRole) return false
    const { content } = message
    if (typeof content !== 'string' || content.trim() === '') return false
    const maxLength = expectedRole === 'user' ? MAX_PROMPT_LENGTH : MAX_REPLY_LENGTH
    return content.length <= maxLength
  })
}

function hasExactFields(value, fields) {
  const isPlainObject =
    typeof value === 'object' && value !== null && !Array.isArray(value)
  if (!isPlainObject) return false
  const sortedKeys = Object.keys(value).sort()
  return sortedKeys.length === fields.length &&
    sortedKeys.every((key, index) => key === fields[index])
}

// ---- Responses -------------------------------------------------------------

export function errorBody(code) {
  return { status: 'error', code }
}

export function sendJson(response, statusCode, body) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  response.end(JSON.stringify(body))
}
