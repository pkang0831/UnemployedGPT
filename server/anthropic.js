import { readUsage } from './meter.js'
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
export const MAX_TOKENS = 1024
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

// Resolves with { outcome: 'text', reply, model } or another outcome:
// refused, truncated, empty, bad_response, http_error (with httpStatus),
// unreachable or aborted. model is the one the API says answered. usage holds
// the token counts (meter.js readUsage) whenever a response body was read, so
// requests that were billed but not shown are counted too. Error bodies are
// never read, so nothing from them can be logged or passed on.
export async function requestClaudeReply({
  credentials,
  model = DEFAULT_CLAUDE_MODEL,
  system,
  messages,
  // The prompt's structured answer (claude-prompt.js RESPONSE_FORMAT). With
  // it, the reply is the candidate the model picked and plan holds the move,
  // the pick and the candidate count, never the candidates' text.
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
  result.usage = readUsage(message?.usage)
  return result
}

// Only text blocks are read: a response can start with thinking blocks.
// model is the one the response names (it prices the usage), else the one
// that was asked for.
function readMessage(message, requestedModel, expectsPlan) {
  const hasModelName =
    typeof message?.model === 'string' && MODEL_NAME_PATTERN.test(message.model)
  const model = hasModelName ? message.model : requestedModel
  const stopReason = message?.stop_reason
  if (stopReason === 'refusal') return { outcome: 'refused', model }
  if (stopReason === 'max_tokens') return { outcome: 'truncated', model }
  if (stopReason !== 'end_turn' || !Array.isArray(message.content)) {
    return { outcome: 'bad_response', model }
  }

  const textParts = message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
  let text = textParts.join(' ')
  let plan = null
  if (expectsPlan) {
    const picked = readPlan(text)
    if (!picked) return { outcome: 'bad_response', model }
    ;({ reply: text, plan } = picked)
  }
  // One line: the share card wraps on spaces and cannot draw line breaks.
  const reply = text.replace(/\s+/g, ' ').trim()
  if (!reply) return { outcome: 'empty', model }
  const result = { outcome: 'text', reply, model }
  if (plan) result.plan = plan
  return result
}

const COMEDY_MOVES = [
  'land_it', 'bait', 'deadpan', 'deflect', 'self_deprecate', 'character_reaction',
  'literal', 'complicity', 'callback_escalate', 'plain'
]

// The picked candidate and the plan, or null when the JSON is not what the
// format asked for. A broken answer is never guessed at.
function readPlan(text) {
  let answer
  try {
    answer = JSON.parse(text)
  } catch {
    return null
  }
  const candidates = answer?.candidates
  const hasCandidates = Array.isArray(candidates) && candidates.length > 0 &&
    candidates.every(candidate => typeof candidate === 'string')
  const hasMove = COMEDY_MOVES.includes(answer?.move) &&
    typeof answer.already_setup === 'boolean'
  if (!hasCandidates || !hasMove) return null
  const pick = answer.pick
  if (!Number.isInteger(pick) || pick < 0 || pick >= candidates.length) return null
  return {
    reply: candidates[pick],
    plan: { move: answer.move, alreadySetup: answer.already_setup, pick,
      candidateCount: candidates.length }
  }
}
