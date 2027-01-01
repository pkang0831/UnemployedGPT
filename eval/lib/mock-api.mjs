// A stand-in for the Anthropic Messages API, for tests and --mock runs. It
// answers like the real API (status, usage, stop_reason, thinking block) and
// never touches the network. Reply texts carry an opaque per-model token, not
// the model name, so tests can check the A/B/C mapping.

import { createHash } from 'node:crypto'

export function mockModelToken(modelId) {
  return 'm' + createHash('sha256').update(modelId).digest('hex').slice(0, 8)
}

// behavior({ modelId, body, callNumber }) may return an override:
// { status } for an HTTP error, { retryAfterSeconds }, { stopReason },
// { text }, { waitForAbort: true } for a request that never answers.
export function createMockAnthropic({ behavior = () => null } = {}) {
  const calls = []
  async function fetchImpl(url, options) {
    const body = JSON.parse(options.body)
    const callNumber = calls.length + 1
    calls.push({ url, headers: options.headers, body })
    const override = behavior({ modelId: body.model, body, callNumber }) ?? {}

    if (override.waitForAbort) {
      return new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'AbortError')))
      })
    }
    if (override.status) {
      const headers = override.retryAfterSeconds === undefined
        ? {}
        : { 'retry-after': String(override.retryAfterSeconds) }
      const errorBody = JSON.stringify({ type: 'error' })
      return new Response(errorBody, { status: override.status, headers })
    }

    const lastMessage = body.messages.at(-1).content
    const defaultText = `${mockModelToken(body.model)} heard ` +
      `${body.messages.length} messages: ${lastMessage}`
    const text = override.text ?? defaultText
    const requestCharacters = body.system.length + JSON.stringify(body.messages).length
    const inputTokens = Math.ceil(requestCharacters / 4)
    const message = {
      id: `msg_mock_${callNumber}`,
      type: 'message',
      role: 'assistant',
      model: body.model,
      stop_reason: override.stopReason ?? 'end_turn',
      content: [
        { type: 'thinking', thinking: '', signature: 'mock' },
        { type: 'text', text }
      ],
      usage: {
        input_tokens: inputTokens,
        output_tokens: 40,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0
      }
    }
    return new Response(JSON.stringify(message), { status: 200 })
  }
  return { fetchImpl, calls }
}
