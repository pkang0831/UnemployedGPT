// The only page code that uses the network. It talks to the local server that
// served this page (same origin), never to another host, and only when the
// user opens the Claude chat setting or sends in a Claude chat they started.

export const CLIENT_TIMEOUT_MS = 18_000

const CHAT_URL = '/api/chat'
const STATUS_URL = '/api/status'
const MAX_REPLY_LENGTH = 500
const GENERATOR_VERSION_PATTERN = /^[a-z0-9./-]{1,100}$/
const ERROR_CODE_PATTERN = /^[a-z_]{1,40}$/

// 'ready', 'not_configured', or 'unavailable' when no local server answers.
export async function fetchClaudeStatus() {
  try {
    const response = await fetch(STATUS_URL, { cache: 'no-store' })
    const answer = await response.json()
    const knownStates = ['ready', 'not_configured']
    return knownStates.includes(answer?.claude) ? answer.claude : 'unavailable'
  } catch {
    return 'unavailable'
  }
}

// Resolves with { status: 'replied', reply, generatorVersion },
// { status: 'serious' } or { status: 'error', code }. It never rejects.
export async function requestClaudeReply(
  chatRequest,
  { timeoutMs = CLIENT_TIMEOUT_MS } = {}
) {
  const abortController = new AbortController()
  const timeoutId = setTimeout(() => abortController.abort(), timeoutMs)
  const failure = code =>
    ({ status: 'error', code: abortController.signal.aborted ? 'timeout' : code })
  try {
    let response
    try {
      response = await fetch(CHAT_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(chatRequest),
        cache: 'no-store',
        signal: abortController.signal
      })
    } catch {
      return failure('network')
    }
    try {
      return readChatAnswer(await response.json())
    } catch {
      return failure('bad_response')
    }
  } finally {
    clearTimeout(timeoutId)
  }
}

// Keeps only the expected fields of the server's answer.
export function readChatAnswer(answer) {
  if (answer?.status === 'replied' && isUsableAnswer(answer)) {
    const { reply, generatorVersion } = answer
    return { status: 'replied', reply, generatorVersion }
  }
  if (answer?.status === 'serious') return { status: 'serious' }
  const hasErrorCode =
    typeof answer?.code === 'string' && ERROR_CODE_PATTERN.test(answer.code)
  if (answer?.status === 'error' && hasErrorCode) {
    return { status: 'error', code: answer.code }
  }
  return { status: 'error', code: 'bad_response' }
}

function isUsableAnswer({ reply, generatorVersion }) {
  const isUsableReply = typeof reply === 'string' &&
    reply.trim() !== '' && reply.length <= MAX_REPLY_LENGTH
  const isUsableVersion = typeof generatorVersion === 'string' &&
    GENERATOR_VERSION_PATTERN.test(generatorVersion)
  return isUsableReply && isUsableVersion
}
