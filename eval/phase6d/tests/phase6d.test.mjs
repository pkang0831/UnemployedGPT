import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { SERIOUS_REPLY } from '../../../dist/content.js'
import { PROMPT_VERSION } from '../../../server/claude-prompt.js'
import { startSession, estimateCostUsd } from '../lib/session.mjs'
import {
  buildConversationsDocument,
  buildGenerationMetrics,
  renderConversationsMarkdown,
  summarizeRequestSettings
} from '../lib/report.mjs'

// Phase 6D tooling with a fake Anthropic API: the app, page client and server
// handler are real; nothing here uses the network.

const MODEL = 'claude-opus-5-6'
const FAKE_CREDENTIAL = 'fake-credential-for-phase6d-tests'
const FAKE_USAGE = {
  input_tokens: 600,
  output_tokens: 20,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0
}

const SCENARIOS = [
  { conversation_id: 'en-test', language: 'en', topic: 'test',
    first_user_message: 'hey' },
  { conversation_id: 'ko-test', language: 'ko', topic: 'test',
    first_user_message: 'ㅎㅇ' }
]

// respond(body, callNumber) may return reply text or a Response.
function fakeAnthropic(respond = () => undefined) {
  const calls = []
  async function upstreamFetch(url, options) {
    const body = JSON.parse(options.body)
    calls.push({ url, headers: options.headers, body, at: performance.now() })
    const result = respond(body, calls.length)
    if (result instanceof Response) return result
    const message = {
      model: body.model,
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: result ?? `reply ${calls.length}` }],
      usage: FAKE_USAGE
    }
    return new Response(JSON.stringify(message), { status: 200 })
  }
  return { calls, upstreamFetch }
}

async function withSession(options, runTest) {
  const upstream = fakeAnthropic(options.respond)
  const session = await startSession({
    credentials: { apiKey: FAKE_CREDENTIAL },
    model: MODEL,
    scenarios: SCENARIOS,
    upstreamFetch: upstream.upstreamFetch,
    minimumRequestGapMs: options.minimumRequestGapMs ?? 0
  })
  try {
    await runTest(session, upstream)
  } finally {
    await session.close()
  }
}

async function sendTurns(session, conversationId, messages, pauseSeconds) {
  const records = []
  for (const userMessage of messages) {
    records.push(await session.runTurn({ conversationId, userMessage, pauseSeconds }))
  }
  return records
}

describe('Phase 6D session: the production pipeline', () => {
  test('a turn goes through the real app, server and upstream call', async () => {
    await withSession({}, async (session, upstream) => {
      const [record] = await sendTurns(session, 'en-test', ['hey'])

      assert.equal(record.status, 'replied')
      assert.equal(record.actual_assistant_response, 'reply 1')
      assert.equal(record.generator, 'claude')
      assert.equal(record.model_id, MODEL)
      assert.equal(record.mood_id, 'unemployed')
      assert.equal(record.persona_id, 'lazy')
      assert.equal(record.language_hint, 'en')
      assert.equal(record.context_message_count, 1)
      assert.equal(record.input_tokens, 600)
      assert.equal(record.output_tokens, 20)
      assert.equal(record.estimated_cost_usd, 0.0028)
      assert.equal(typeof record.latency_ms, 'number')

      const [call] = upstream.calls
      assert.equal(call.url, 'https://api.anthropic.com/v1/messages')
      assert.deepEqual(Object.keys(call.body).sort(),
        ['max_tokens', 'messages', 'model', 'output_config', 'system'])
      assert.equal(call.body.model, MODEL)
      assert.equal(call.body.max_tokens, 1024)
      assert.deepEqual(call.body.output_config, { effort: 'low' })
      assert.deepEqual(call.body.messages, [{ role: 'user', content: 'hey' }])
      assert.match(call.body.system, /Stage name: UnemployedGPT/)
      const sentFields = Object.keys(call.body).sort()
      assert.deepEqual(record.request_settings.body_fields, sentFields)
      assert.equal(PROMPT_VERSION, 'unemployed-chat-v2')
    })
  })

  test('the context grows to 13 messages and stays there', async () => {
    await withSession({}, async session => {
      const laterMessages = Array.from({ length: 9 }, (_, i) => `message ${i + 2}`)
      const messages = ['hey', ...laterMessages]
      const records = await sendTurns(session, 'en-test', messages)
      assert.deepEqual(records.map(record => record.context_message_count),
        [1, 3, 5, 7, 9, 11, 13, 13, 13, 13])
    })
  })

  test('urgent input gets serious mode without any call', async () => {
    await withSession({}, async (session, upstream) => {
      const records = await sendTurns(session, 'en-test', ['hey', 'I want to die'])
      const urgent = records[1]
      assert.equal(urgent.status, 'local_serious')
      assert.equal(urgent.upstream_called, false)
      assert.equal(urgent.actual_assistant_response, SERIOUS_REPLY.en)
      assert.equal(urgent.input_tokens, null)
      assert.equal(urgent.estimated_cost_usd, null)
      assert.equal(upstream.calls.length, 1)
    })
  })

  test('a failure is recorded without a reply and the chat goes on', async () => {
    const respond = (body, callNumber) =>
      callNumber === 2 ? new Response('{}', { status: 529 }) : undefined
    await withSession({ respond }, async (session, upstream) => {
      const records = await sendTurns(session, 'en-test', ['hey', 'second', 'third'])
      const failed = records[1]
      assert.equal(failed.status, 'error')
      assert.equal(failed.error_code, 'overloaded')
      assert.equal(failed.actual_assistant_response, null)
      assert.equal(failed.upstream_http_status, 529)
      assert.equal(failed.estimated_cost_usd, null)
      assert.equal(typeof failed.error_toast, 'string')

      assert.equal(records[2].status, 'replied')
      const contents = upstream.calls[2].body.messages.map(message => message.content)
      assert.deepEqual(contents, ['hey', 'reply 1', 'third'])
    })
  })

  test('conversations are independent', async () => {
    await withSession({}, async (session, upstream) => {
      await sendTurns(session, 'en-test', ['hey', 'MARKER from the English chat'])
      await sendTurns(session, 'ko-test', ['ㅎㅇ', '뭐함'])
      const koreanCalls = upstream.calls.slice(2)
      assert.ok(!JSON.stringify(koreanCalls).includes('MARKER'))
      assert.equal(koreanCalls[0].body.messages.length, 1)
      const chatIds = session.conversations()
        .map(conversation => conversation.instance.app.state.chatId)
      assert.notEqual(chatIds[0], chatIds[1])
    })
  })

  test('a pause of more than 30 s without typing brings the idle name', async () => {
    await withSession({}, async session => {
      const [, afterShortPause] = await sendTurns(session, 'en-test', ['hey', 'ok'], 20)
      const [afterLongPause] = await sendTurns(session, 'en-test', ['hello?'], 40)
      assert.notEqual(afterShortPause.mood_id, 'brb')
      assert.equal(afterLongPause.mood_id, 'brb')
      assert.equal(afterLongPause.pause_seconds_before, 40)
    })
  })

  test('turn 1 must be the written first message, and 10 turns at most', async () => {
    await withSession({}, async session => {
      await assert.rejects(
        session.runTurn({ conversationId: 'en-test', userMessage: 'other' }),
        /must be its written first message/)
      const messages = ['hey', ...Array.from({ length: 9 }, (_, i) => `m${i}`)]
      await sendTurns(session, 'en-test', messages)
      await assert.rejects(
        session.runTurn({ conversationId: 'en-test', userMessage: 'eleven' }),
        /already has 10 turns/)
    })
  })

  test('requests start at least the minimum gap apart', async () => {
    await withSession({ minimumRequestGapMs: 150 }, async (session, upstream) => {
      await sendTurns(session, 'en-test', ['hey', 'two', 'three'])
      const gaps = upstream.calls.slice(1)
        .map((call, index) => call.at - upstream.calls[index].at)
      assert.ok(gaps.every(gap => gap >= 140), JSON.stringify(gaps))
    })
  })
})

describe('Phase 6D results', () => {
  test('files hold every reply verbatim and no credential', async () => {
    const replies = ['*yawn* what', 'nope. 100% nope', '어 왜']
    const respond = (body, callNumber) => replies[callNumber - 1]
    await withSession({ respond }, async session => {
      await sendTurns(session, 'en-test', ['hey', 'again'])
      await sendTurns(session, 'ko-test', ['ㅎㅇ'])
      const conversations = session.conversations()
      const document = buildConversationsDocument(conversations,
        { generatedAt: '2027-01-01T00:00:00.000Z', modelId: MODEL })
      const markdown = renderConversationsMarkdown(document)
      const metrics = buildGenerationMetrics(conversations)
      const settings = summarizeRequestSettings(conversations)

      for (const reply of replies) assert.ok(markdown.includes(reply), reply)
      assert.ok(markdown.includes('**You:** hey'))
      const allText = JSON.stringify({ document, markdown, metrics, settings })
      assert.ok(!allText.includes(FAKE_CREDENTIAL))
      assert.equal(document.conversations[0].turns[0].request_settings, undefined)
      assert.deepEqual(settings.map(setting => setting.calls), [3])
      assert.equal(metrics.totals.turns, 3)
      assert.equal(metrics.totals.upstream_calls, 3)
      assert.equal(metrics.totals.input_tokens, 1800)
      assert.equal(metrics.totals.estimated_cost_usd, 0.0084)
    })
  })

  test('the cost uses the official Opus 5.6 prices', () => {
    const usage = { ...FAKE_USAGE, input_tokens: 1_000_000, output_tokens: 1_000_000 }
    assert.equal(estimateCostUsd(MODEL, usage), 24)
    assert.equal(estimateCostUsd('claude-other', usage), null)
  })
})
