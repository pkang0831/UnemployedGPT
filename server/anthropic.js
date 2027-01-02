import { measure } from './meter.js'
// The only server code that calls out: one Anthropic Messages API request per
// chat message, to a fixed address, with the model and limits chosen here.
// The browser never picks the key, model, system prompt or address; the model
// comes from the server's environment and must be on the allowed list.
// No SDK, because the project installs no dependencies; the SDK would also
// retry on its own, and failed requests must not be retried automatically.

const MESSAGES_URL = 'https://api.anthropic.com/v1/messages'
const API_VERSION = '2026-10-21'
// The models compared in the Phase 6B blind evaluation (eval/results). The
// default follows that evaluation; UNEMPLOYEDGPT_CLAUDE_MODEL may pick another
// of them, and anything else stops the server at start.
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-6'
export const ALLOWED_CLAUDE_MODELS = [
  'claude-opus-5-6',
  'claude-sonnet-5-6',
  'claude-haiku-5-5'
]
export const CLAUDE_MODEL_ENV = 'UNEMPLOYEDGPT_CLAUDE_MODEL'
// Thinking stays at the model default (adaptive) and effort is low, as the API
// guide recommends over turning thinking off. Thinking tokens count toward
// max_tokens, so the cap leaves room for them; the prompt keeps replies short
// and chat-api.js checks their length.
const MAX_TOKENS = 1024
const EFFORT = 'low'
const MODEL_NAME_PATTERN = /^[a-z0-9.-]{1,64}$/

// The model from the environment, or the default when it is unset or empty.
export function resolveClaudeModel(environment) {
  const requestedModel = environment[CLAUDE_MODEL_ENV]
  if (requestedModel === undefined || requestedModel === '') return DEFAULT_CLAUDE_MODEL
  if (ALLOWED_CLAUDE_MODELS.includes(requestedModel)) return requestedModel
  throw new Error(`${CLAUDE_MODEL_ENV}=${JSON.stringify(requestedModel)} is not ` +
    `allowed. Use one of: ${ALLOWED_CLAUDE_MODELS.join(', ')}.`)
}

// Credentials come from the environment only, in the order the official SDKs
// use: an API key first, then a Console sign-in token.
export function readCredentials(environment) {
  if (environment.ANTHROPIC_API_KEY) return { apiKey: environment.ANTHROPIC_API_KEY }
  if (environment.ANTHROPIC_AUTH_TOKEN) {
    return { authToken: environment.ANTHROPIC_AUTH_TOKEN }
  }
  return null
}

function credentialHeaders(credentials) {
  if (credentials.apiKey) return { 'x-api-key': credentials.apiKey }
  return { authorization: 'Bearer ' + credentials.authToken }
}

// With responseFormat (the v5 beat plan) the model answers in JSON; the reply
// is the candidate it picked, and plan holds the beat role, the pick and the
// candidate count, never the candidates' text.
// Resolves with { outcome: 'text', reply, model, plan } or another outcome:
// refused, truncated, empty, bad_response, http_error (with httpStatus),
// unreachable or aborted. model is the one the API says answered. Error
// bodies are never read, so nothing from them can be logged or passed on.
export async function requestClaudeReply({
  credentials,
  model = DEFAULT_CLAUDE_MODEL,
  system,
  messages,
  responseFormat = null,
  signal,
  fetchImpl = fetch
}) {
  const outputConfig = responseFormat
    ? { effort: EFFORT, format: responseFormat }
    : { effort: EFFORT }
  const requestBody = {
    model,
    max_tokens: MAX_TOKENS,
    output_config: outputConfig,
    system,
    messages
  }
  let response
  try {
    response = await fetchImpl(MESSAGES_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': API_VERSION,
        ...credentialHeaders(credentials)
      },
      body: JSON.stringify(requestBody),
      signal
    })
  } catch {
    return { outcome: signal?.aborted ? 'aborted' : 'unreachable' }
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    return { outcome: 'http_error', httpStatus: response.status }
  }
  let message
  try {
    message = await response.json()
  } catch {
    return { outcome: signal?.aborted ? 'aborted' : 'bad_response' }
  }
  const result = readMessage(message, model, Boolean(responseFormat))
  if (message?.usage) result.meter = measure(message.model, message.usage)
  return result
}

// Only text blocks are read: a response can start with thinking blocks.
function readMessage(message, requestedModel, expectsPlan) {
  const stopReason = message?.stop_reason
  if (stopReason === 'refusal') return { outcome: 'refused' }
  if (stopReason === 'max_tokens') return { outcome: 'truncated' }
  if (stopReason !== 'end_turn' || !Array.isArray(message.content)) {
    return { outcome: 'bad_response' }
  }

  const textParts = message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
  // One line: the share card wraps on spaces and cannot draw line breaks.
  const text = textParts.join(' ')
  let reply = text
  let plan
  if (expectsPlan) {
    const picked = readBeatPlan(text)
    if (!picked) return { outcome: 'bad_response' }
    ;({ reply, plan } = picked)
  }
  reply = reply.replace(/\s+/g, ' ').trim()
  if (!reply) return { outcome: 'empty' }

  const hasModelName =
    typeof message.model === 'string' && MODEL_NAME_PATTERN.test(message.model)
  const answeredModel = hasModelName ? message.model : requestedModel
  const result = { outcome: 'text', reply, model: answeredModel }
  if (plan) result.plan = plan
  return result
}

const BEAT_ROLES = ['bait', 'deadpan', 'payoff', 'deflect', 'plain']
// v6 (eval/humor-v5/V6-DESIGN.md) names a move instead of a beat role.
const V6_MOVES = [
  'land_it', 'bait', 'deadpan', 'deflect', 'self_deprecate', 'character_reaction',
  'literal', 'complicity', 'callback_escalate', 'plain'
]

// The picked candidate and the plan, or null when the JSON is not what the
// format asked for.
function readBeatPlan(text) {
  let answer
  try {
    answer = JSON.parse(text)
  } catch {
    return null
  }
  // A single-reply format has one `reply` and no candidates or pick.
  const isSingle = typeof answer?.reply === 'string' && answer.candidates === undefined
  if (isSingle) answer.pick = 0
  const candidates = isSingle ? [answer.reply] : answer?.candidates
  const hasCandidates = Array.isArray(candidates) && candidates.length > 0 &&
    candidates.every(candidate => typeof candidate === 'string')
  const isV5Plan = BEAT_ROLES.includes(answer.role)
  const isV6Plan = V6_MOVES.includes(answer.move) && typeof answer.already_setup === 'boolean'
  if (!hasCandidates || !(isV5Plan || isV6Plan)) return null
  const pick = answer.pick
  if (!Number.isInteger(pick) || pick < 0 || pick >= candidates.length) return null
  const plan = isV5Plan
    ? { role: answer.role, pick, candidateCount: candidates.length }
    : { move: answer.move, alreadySetup: answer.already_setup, pick,
        candidateCount: candidates.length }
  return { reply: candidates[pick], plan }
}
