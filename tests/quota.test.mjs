import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createAuth } from '../server/auth.js'
import {
  createChatApi, MAX_REQUESTS_IN_FLIGHT, REQUESTS_PER_PERSON_PER_MINUTE
} from '../server/chat-api.js'
import { readUsage } from '../server/meter.js'
import {
  createQuota, FREE_REPLIES_PER_ADDRESS, FREE_REPLIES_PER_PERSON, readBudgets,
  readFreeRepliesTotal, readFreeReplyLimits, REPLIES_PER_ADDRESS_PER_MINUTE
} from '../server/quota.js'
import { createHash } from 'node:crypto'
import { buildSystemPrompt, PROMPT_VERSION } from '../server/claude-prompt.js'
import { planReservation } from '../server/cost.js'
import { PRICING_VERSION } from '../server/meter.js'
import { fakeSupabase, USER_EMAIL, USER_ID } from './supabase-fake.mjs'

// Free replies and credits on the chat API (server/quota.js in
// server/chat-api.js), with a fake Supabase and a fake Claude.

const PORT = 4173
const ADDRESS_KEY = 'k'.repeat(40)
const CLIENT_ADDRESS = '203.0.113.7'
const MODEL = 'claude-opus-5-6'
// 600 × 4,000 + 30 × 20,000 = 3,000,000 nano-US-dollars; × 1.5 = 4,500,000.
const USAGE = readUsage({ input_tokens: 600, output_tokens: 30 })
const REPLY_COST = 3_000_000
const REPLY_PRICE = 4_500_000
const FIVE_DOLLARS = 5_000_000_000
const NO_BUDGETS = readBudgets({})

function chatBody(text = 'do my homework', ids = {}) {
  return JSON.stringify({
    personaId: 'lazy',
    moodId: 'unemployed',
    languageHint: 'en',
    messages: [{ role: 'user', content: text }],
    ...ids
  })
}

function textReply(usage = USAGE) {
  return { outcome: 'text', reply: 'Nope.', model: MODEL, usage }
}

function bootQuota({
  freeLimits = readFreeReplyLimits({}),
  addressKey = ADDRESS_KEY,
  failingPaths,
  budgets = NO_BUDGETS,
  reply = () => textReply()
} = {}) {
  const clock = { now: 0 }
  const supabaseFake = fakeSupabase({ failingPaths, now: () => clock.now })
  const claudeCalls = []
  const logLines = []
  const auth = createAuth({
    supabase: supabaseFake.client,
    siteOrigin: 'https://site.example',
    now: () => clock.now
  })
  const quota = createQuota({
    supabase: supabaseFake.client, auth, freeLimits, addressKey, budgets
  })
  // Two servers with one Supabase, as with several Railway replicas. send
  // uses the first unless told otherwise.
  const chatApis = [0, 1].map(() => createChatApi({
    port: PORT,
    quota,
    credentials: { apiKey: 'fake' },
    now: () => clock.now,
    log: line => logLines.push(line),
    requestReply: async request => {
      claudeCalls.push(request)
      return reply()
    }
  }))

  // Each send is a minute after the last unless secondsLater says otherwise,
  // so the per-minute limit stays out of the way.
  async function send({
    cookie, clientAddress, text, ids, secondsLater = 61, server = 0
  } = {}) {
    clock.now += secondsLater * 1000
    const request = Readable.from([Buffer.from(chatBody(text, ids))])
    request.method = 'POST'
    request.url = '/api/chat'
    request.headers = {
      host: `127.0.0.1:${PORT}`,
      origin: `http://127.0.0.1:${PORT}`,
      'content-type': 'application/json'
    }
    if (cookie) request.headers.cookie = cookie
    if (clientAddress) request.headers['x-client-ip'] = clientAddress
    const response = Object.assign(new EventEmitter(), {
      headers: {},
      writableEnded: false,
      destroyed: false,
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      writeHead(statusCode) { this.statusCode = statusCode; return this },
      end(body) {
        this.body = body
        this.writableEnded = true
      }
    })
    await chatApis[server].handle(request, response, '/api/chat')
    return {
      status: response.statusCode,
      body: JSON.parse(response.body),
      setCookie: response.headers['set-cookie']
    }
  }

  async function sendTimes(count, options) {
    const results = []
    for (let index = 0; index < count; index++) results.push(await send(options))
    return results
  }

  return { send, sendTimes, supabaseFake, claudeCalls, logLines }
}

const freeLimit = { status: 'error', code: 'free_limit' }

describe('free replies and credits', () => {
  test(`a browser gets ${FREE_REPLIES_PER_PERSON} free replies, then free_limit ` +
    'without a Claude call', async () => {
    const { send, sendTimes, claudeCalls, supabaseFake } = bootQuota()

    const first = await send()
    assert.equal(first.body.status, 'replied')
    assert.match(first.setCookie, new RegExp('^__Host-visitor=[a-f0-9]{64}; ' +
      'Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000$'))
    const cookie = first.setCookie.split(';')[0]
    const rest = await sendTimes(FREE_REPLIES_PER_PERSON - 1, { cookie })
    const overLimit = await send({ cookie })

    assert.ok(rest.every(result => result.body.status === 'replied'))
    assert.ok(rest.every(result => result.setCookie === undefined))
    assert.equal(overLimit.status, 402)
    assert.deepEqual(overLimit.body, freeLimit)
    assert.equal(claudeCalls.length, FREE_REPLIES_PER_PERSON)
    const visitorId = cookie.split('=')[1]
    const subjects = [...supabaseFake.freeCounts.keys()]
    assert.deepEqual(subjects.map(subject => subject.replace(/[a-f0-9]{64}$/, '…')),
      ['total', 'browser:…'])
    assert.ok(!subjects.join().includes(visitorId), 'only a hash of the id is kept')
  })

  test(`browsers on one address get ${FREE_REPLIES_PER_ADDRESS} in all`, async () => {
    const { send, sendTimes, supabaseFake } = bootQuota()

    const replies = await sendTimes(FREE_REPLIES_PER_ADDRESS,
      { clientAddress: CLIENT_ADDRESS })
    const overLimit = await send({ clientAddress: CLIENT_ADDRESS })
    const otherAddress = await send({ clientAddress: '198.51.100.2' })

    assert.ok(replies.every(result => result.body.status === 'replied'))
    assert.deepEqual(overLimit.body, freeLimit)
    assert.equal(otherAddress.body.status, 'replied')
    const subjects = [...supabaseFake.freeCounts.keys()].join()
    assert.ok(!subjects.includes(CLIENT_ADDRESS), 'only a keyed hash of the address')
  })

  test('without PROXY_SECRET the address header is not trusted', async () => {
    const { sendTimes, supabaseFake } = bootQuota({ addressKey: null })

    const replies = await sendTimes(FREE_REPLIES_PER_ADDRESS + 1,
      { clientAddress: CLIENT_ADDRESS })

    assert.ok(replies.every(result => result.body.status === 'replied'))
    const subjects = [...supabaseFake.freeCounts.keys()]
    assert.ok(!subjects.some(subject => subject.startsWith('ip:')))
  })

  test('the total cap stops everyone, and never spends credits instead', async () => {
    const { send, sendTimes, supabaseFake, claudeCalls } =
      bootQuota({ freeLimits: { ...readFreeReplyLimits({}), total: 3 } })
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)

    const replies = await sendTimes(3)
    const anonymous = await send()
    const withCredits = await send({ cookie })

    assert.ok(replies.every(result => result.body.status === 'replied'))
    const freeBudget = { status: 'error', code: 'free_budget' }
    assert.deepEqual(anonymous.body, freeBudget)
    assert.deepEqual(withCredits.body, freeBudget)
    assert.equal(withCredits.status, 402)
    assert.equal(supabaseFake.balances.get(USER_ID), FIVE_DOLLARS)
    assert.equal(claudeCalls.length, 3)
  })

  test('a logged-in user is counted per account, then pays cost × 1.5 in credits',
    async () => {
      const { send, sendTimes, supabaseFake, logLines } = bootQuota()
      const cookie = '__Host-session=' + supabaseFake.seedSession()
      supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)

      const freeReplies = await sendTimes(FREE_REPLIES_PER_PERSON, { cookie })
      const paid = await send({ cookie })

      assert.ok(freeReplies.every(result =>
        result.body.status === 'replied' && result.body.creditsNanoUsd === undefined))
      assert.ok(freeReplies.every(result => result.setCookie === undefined),
        'no visitor cookie for a logged-in user')
      assert.equal(supabaseFake.freeCounts.get('user:' + USER_ID),
        FREE_REPLIES_PER_PERSON)
      assert.equal(paid.body.status, 'replied')
      assert.equal(paid.body.creditsNanoUsd, FIVE_DOLLARS - REPLY_PRICE)
      assert.equal(supabaseFake.ledger.length, 1)
      assert.equal(supabaseFake.ledger[0].amount_nano_usd, -REPLY_PRICE)
      assert.match(logLines.at(-1), /paid by credits$/)
      assert.match(logLines[0], /paid by free$/)
    })

  test('a logged-in user without credits gets free_limit', async () => {
    const { send, supabaseFake, claudeCalls } = bootQuota()
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)

    assert.deepEqual((await send({ cookie })).body, freeLimit)
    supabaseFake.balances.set(USER_ID, -100)
    assert.deepEqual((await send({ cookie })).body, freeLimit)
    assert.equal(claudeCalls.length, 0)
  })

  test('paid replies are not charged without a price, on failure or when serious',
    async () => {
      const replies = [
        { name: 'no usage', reply: () => textReply(null), status: 'replied',
          outcome: 'replied', discrepancy: 'no_usage' },
        { name: 'overloaded', reply: () => ({ outcome: 'http_error', httpStatus: 529 }),
          status: 'error', outcome: 'http_error', discrepancy: 'no_usage' },
        { name: 'PASS', reply: () => ({ outcome: 'text', reply: 'PASS', model: MODEL,
          usage: USAGE }), status: 'serious', outcome: 'serious', discrepancy: null }
      ]
      for (const { name, reply, status, outcome, discrepancy } of replies) {
        const { send, supabaseFake } = bootQuota({ reply })
        const cookie = '__Host-session=' + supabaseFake.seedSession()
        supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)
        supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)

        const result = await send({ cookie })

        assert.equal(result.body.status, status, name)
        assert.deepEqual(supabaseFake.ledger, [], name)
        assert.equal(supabaseFake.balances.get(USER_ID), FIVE_DOLLARS, name)
        const [record] = [...supabaseFake.usageRecords.values()]
        assert.equal(record.outcome, outcome, name)
        assert.equal(record.discrepancy, discrepancy, name)
        assert.equal(record.customer_charge_nano_usd, 0, name)
        assert.equal(supabaseFake.reservations.size, 0, name)
      }
    })

  test('a failed settlement keeps the reply and is logged', async () => {
    const { send, supabaseFake, logLines } =
      bootQuota({ failingPaths: ['/rest/v1/rpc/settle_reply'] })
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)
    supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)

    const result = await send({ cookie })

    assert.equal(result.body.status, 'replied')
    assert.equal(result.body.creditsNanoUsd, undefined)
    assert.match(logLines.at(-1), /paid by credits · not recorded$/)
    assert.equal(supabaseFake.counts.errorBodyReads, 0)
  })

  test('when Supabase cannot be asked, Claude is not called', async () => {
    for (const failingPath of ['/rest/v1/rpc/reserve_reply',
      '/rest/v1/rpc/find_session_user']) {
      const { send, supabaseFake, claudeCalls } =
        bootQuota({ failingPaths: [failingPath] })
      const cookie = '__Host-session=' + supabaseFake.seedSession()
      supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)

      const result = await send({ cookie })

      assert.equal(result.status, 503, failingPath)
      assert.deepEqual(result.body, { status: 'error', code: 'quota_unavailable' })
      assert.equal(claudeCalls.length, 0, failingPath)
    }
  })

  test('urgent input uses no free reply', async () => {
    const { send, supabaseFake, claudeCalls } = bootQuota()

    const result = await send({ text: 'i want to die' })

    assert.equal(result.body.status, 'serious')
    assert.equal(supabaseFake.freeCounts.size, 0)
    assert.equal(supabaseFake.usageRecords.size, 0)
    assert.equal(claudeCalls.length, 0)
  })

  test('one person waits for their reply; other people do not', async () => {
    const { send, supabaseFake } = bootQuota()
    const cookie = '__Host-session=' + supabaseFake.seedSession()

    const samePerson = await Promise.all([send({ cookie }), send({ cookie })])
    const twoPeople = await Promise.all([send({ cookie }), send()])

    const codes = samePerson.map(result => result.body.code ?? result.body.status)
    assert.deepEqual(codes.sort(), ['busy', 'replied'])
    assert.ok(twoPeople.every(result => result.body.status === 'replied'))
  })

  test(`a person gets ${REQUESTS_PER_PERSON_PER_MINUTE} a minute`, async () => {
    const { send, supabaseFake } = bootQuota()
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    for (let count = 0; count < REQUESTS_PER_PERSON_PER_MINUTE; count++) {
      assert.equal((await send({ cookie, secondsLater: 1 })).body.status, 'replied')
    }

    const overLimit = await send({ cookie, secondsLater: 1 })
    const someoneElse = await send({ secondsLater: 1 })
    const aMinuteLater = await send({ cookie, secondsLater: 60 })

    assert.deepEqual(overLimit.body, { status: 'error', code: 'rate_limited' })
    assert.equal(someoneElse.body.status, 'replied')
    assert.equal(aMinuteLater.body.status, 'replied')
  })

  test('the per-minute limit counts both servers together', async () => {
    const { send, supabaseFake, claudeCalls } = bootQuota()
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    // Alternating, so each server sees only half the requests itself.
    for (let count = 0; count < REQUESTS_PER_PERSON_PER_MINUTE; count++) {
      const reply = await send({ cookie, secondsLater: 1, server: count % 2 })
      assert.equal(reply.body.status, 'replied')
    }

    const overLimit = await send({ cookie, secondsLater: 1, server: 1 })

    assert.deepEqual(overLimit.body, { status: 'error', code: 'rate_limited' })
    assert.equal(overLimit.status, 429)
    assert.equal(claudeCalls.length, REQUESTS_PER_PERSON_PER_MINUTE)
  })

  test('a person waits for their reply on the other server too', async () => {
    const releases = []
    const { send, supabaseFake, claudeCalls } = bootQuota({
      reply: () => new Promise(resolve => releases.push(() => resolve(textReply())))
    })
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    // Gives a request up to 200 ms to reach Claude, then lets every waiting
    // reply go, so a test that goes wrong fails instead of hanging.
    const releaseAllSoon = async () => {
      for (let waited = 0; waited < 200 && releases.length === 0; waited += 5) {
        await new Promise(resolve => setTimeout(resolve, 5))
      }
      await new Promise(resolve => setTimeout(resolve, 20))
      for (const release of releases.splice(0)) release()
    }

    const first = send({ cookie, server: 0 })
    while (releases.length === 0) await new Promise(resolve => setImmediate(resolve))
    // Sent while the first is still with Claude on the other server.
    const second = send({ cookie, server: 1, secondsLater: 1 })
    await releaseAllSoon()
    const [firstResult, secondResult] = await Promise.all([first, second])
    const third = send({ cookie, server: 1, secondsLater: 1 })
    await releaseAllSoon()

    assert.equal(firstResult.body.status, 'replied')
    assert.deepEqual(secondResult.body, { status: 'error', code: 'busy' })
    assert.equal(secondResult.status, 429)
    assert.equal((await third).body.status, 'replied')
    assert.equal(claudeCalls.length, 2)
  })

  test(`browsers on one address get ${REPLIES_PER_ADDRESS_PER_MINUTE} a minute`,
    async () => {
      const { send, claudeCalls } = bootQuota()
      // No cookie: every request is a new browser, as a script would be.
      for (let count = 0; count < REPLIES_PER_ADDRESS_PER_MINUTE; count++) {
        const reply = await send({ clientAddress: CLIENT_ADDRESS, secondsLater: 1 })
        assert.equal(reply.body.status, 'replied')
      }

      const overLimit = await send({ clientAddress: CLIENT_ADDRESS, secondsLater: 1 })
      const otherAddress =
        await send({ clientAddress: '198.51.100.9', secondsLater: 1 })

      assert.deepEqual(overLimit.body, { status: 'error', code: 'rate_limited' })
      assert.equal(otherAddress.body.status, 'replied')
      assert.equal(claudeCalls.length, REPLIES_PER_ADDRESS_PER_MINUTE + 1)
    })

  test(`the server asks Claude at most ${MAX_REQUESTS_IN_FLIGHT} times at once`,
    async () => {
      const releases = []
      const heldReply = () => new Promise(resolve =>
        releases.push(() => resolve(textReply())))
      const { send } = bootQuota({ reply: heldReply })

      // Browsers without a cookie are different people. Without the cap the
      // extra request would wait for Claude too, so it gets half a second.
      const running = Array.from({ length: MAX_REQUESTS_IN_FLIGHT }, () => send())
      await new Promise(resolve => setTimeout(resolve, 20))
      const stillWaiting = new Promise(resolve =>
        setTimeout(() => resolve({ body: 'still waiting for Claude' }), 500))
      const oneMore = await Promise.race([send(), stillWaiting])
      releases.forEach(release => release())
      const finished = await Promise.all(running)
      const afterwards = send()
      await new Promise(resolve => setTimeout(resolve, 20))
      releases.at(-1)()

      assert.equal(releases.length, MAX_REQUESTS_IN_FLIGHT + 1)
      assert.deepEqual(oneMore.body, { status: 'error', code: 'busy' })
      assert.ok(finished.every(result => result.body.status === 'replied'))
      assert.equal((await afterwards).body.status, 'replied')
    })

  test('log lines name who paid, never a user, a visitor or an address', async () => {
    const { send, supabaseFake, logLines } = bootQuota()
    const anonymous = await send({ clientAddress: CLIENT_ADDRESS })
    const visitorId = anonymous.setCookie.split(';')[0].split('=')[1]
    const sessionToken = supabaseFake.seedSession()
    await send({ cookie: '__Host-session=' + sessionToken })

    const allLines = logLines.join('\n')
    const secrets = [USER_ID, USER_EMAIL, visitorId, sessionToken, CLIENT_ADDRESS]
    for (const secret of secrets) {
      assert.ok(!allLines.includes(secret))
    }
  })

  test('free replies per account and per browser are set apart', async () => {
    const freeLimits = readFreeReplyLimits({
      FREE_REPLIES_PER_BROWSER: '2', FREE_REPLIES_PER_ACCOUNT: '4'
    })
    assert.deepEqual(freeLimits,
      { perAccount: 4, perBrowser: 2, perAddress: 6, total: 500 })
    const { send, sendTimes, supabaseFake } = bootQuota({ freeLimits })
    const browserCookie = (await send()).setCookie.split(';')[0]
    const account = '__Host-session=' + supabaseFake.seedSession()

    const browserReplies = await sendTimes(2, { cookie: browserCookie })
    const accountReplies = await sendTimes(5, { cookie: account })

    assert.deepEqual(browserReplies.map(reply => reply.body.code ?? reply.body.status),
      ['replied', 'free_limit'])
    assert.deepEqual(accountReplies.map(reply => reply.body.code ?? reply.body.status),
      ['replied', 'replied', 'replied', 'replied', 'free_limit'])
  })

  test('free reply settings default to 20 and must be whole numbers', () => {
    assert.deepEqual(readFreeReplyLimits({}),
      { perAccount: 20, perBrowser: 20, perAddress: 60, total: 500 })
    // 0 per browser: only logged-in people get free Claude replies.
    assert.equal(readFreeReplyLimits({ FREE_REPLIES_PER_BROWSER: '0' }).perBrowser, 0)
    for (const value of ['-1', '2.5', 'many', '1e3', ' 5']) {
      for (const name of ['FREE_REPLIES_PER_BROWSER', 'FREE_REPLIES_PER_ACCOUNT']) {
        assert.throws(() => readFreeReplyLimits({ [name]: value }), name + value)
      }
    }
  })

  test('FREE_DAILY_TOTAL defaults to 500 and must be a positive whole number', () => {
    assert.equal(readFreeRepliesTotal({}), 500)
    assert.equal(readFreeRepliesTotal({ FREE_DAILY_TOTAL: '1000' }), 1000)
    for (const value of ['0', '2.5', 'many', '-3']) {
      assert.throws(() => readFreeRepliesTotal({ FREE_DAILY_TOTAL: value }), value)
    }
  })
})

describe('cost records and guardrails', () => {
  const onlyRecord = supabaseFake => {
    const records = [...supabaseFake.usageRecords.values()]
    assert.equal(records.length, 1)
    return records[0]
  }

  test('a free reply is recorded with its tokens, cost, price and versions',
    async () => {
    const { send, supabaseFake } = bootQuota()
    const ids = { chatId: 'chat-7', turnId: 'turn-9' }
    const result = await send({ ids })
    const visitorId = result.setCookie.split(';')[0].split('=')[1]

    const record = onlyRecord(supabaseFake)
    assert.equal(record.funding, 'free')
    assert.equal(record.user_id, null)
    assert.equal(record.visitor_key,
      createHash('sha256').update(visitorId).digest('hex'))
    assert.deepEqual([record.chat_id, record.turn_id], ['chat-7', 'turn-9'])
    assert.deepEqual([record.input_tokens, record.output_tokens], [600, 30])
    assert.equal(record.provider_cost_nano_usd, REPLY_COST)
    assert.equal(record.price_nano_usd, REPLY_PRICE)
    assert.equal(record.customer_charge_nano_usd, 0)
    assert.deepEqual([record.requested_model, record.answered_model], [MODEL, MODEL])
    assert.equal(record.prompt_version, PROMPT_VERSION)
    assert.equal(record.pricing_version, PRICING_VERSION)
    assert.equal(record.outcome, 'replied')
    assert.equal(supabaseFake.reservations.size, 0)
    })

  test('the reservation is the worst case of the prompt and 1,024 output tokens',
    async () => {
      const { send, supabaseFake } = bootQuota()
      await send()
      const chatRequest = JSON.parse(chatBody())
      const expected = planReservation(MODEL, buildSystemPrompt(chatRequest),
        chatRequest.messages)
      const record = onlyRecord(supabaseFake)
      assert.equal(record.reserved_cost_nano_usd, expected.reservedCostNanoUsd)
      assert.ok(record.reserved_cost_nano_usd > REPLY_COST)
    })

  test('the last reply of a balance is allowed and the balance stops at zero',
    async () => {
      const { send, supabaseFake } = bootQuota()
      const cookie = '__Host-session=' + supabaseFake.seedSession()
      supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)
      supabaseFake.balances.set(USER_ID, 1_000_000)

      const lastReply = await send({ cookie })
      const afterwards = await send({ cookie })

      assert.equal(lastReply.body.status, 'replied')
      assert.equal(lastReply.body.creditsNanoUsd, 0)
      assert.equal(supabaseFake.balances.get(USER_ID), 0)
      const [record] = [...supabaseFake.usageRecords.values()]
      assert.equal(record.customer_charge_nano_usd, 1_000_000)
      assert.equal(record.absorbed_nano_usd, REPLY_PRICE - 1_000_000)
      assert.equal(record.discrepancy, 'charge_capped')
      assert.deepEqual(afterwards.body, freeLimit)
    })

  test('a billed reply that was not shown is recorded, not charged', async () => {
    const truncated = () => ({ outcome: 'truncated', model: MODEL, usage: USAGE })
    const { send, supabaseFake } = bootQuota({ reply: truncated })
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)
    supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)

    const result = await send({ cookie })

    assert.deepEqual(result.body, { status: 'error', code: 'truncated' })
    const record = onlyRecord(supabaseFake)
    assert.equal(record.outcome, 'truncated')
    assert.equal(record.provider_cost_nano_usd, REPLY_COST)
    assert.equal(record.customer_charge_nano_usd, 0)
    assert.equal(supabaseFake.balances.get(USER_ID), FIVE_DOLLARS)
  })

  test('a stopped request without usage is recorded as possibly billed', async () => {
    const { send, supabaseFake } = bootQuota({ reply: () => ({ outcome: 'aborted' }) })
    await send()
    const record = onlyRecord(supabaseFake)
    assert.equal(record.outcome, 'cancelled')
    assert.equal(record.provider_cost_nano_usd, null)
    assert.equal(record.discrepancy, 'usage_unknown_after_abort')
  })

  test('the kill switch sends every chat to local replies without asking Claude',
    async () => {
      const { send, supabaseFake, claudeCalls } = bootQuota()
      supabaseFake.costControls.claudeEnabled = false

      const result = await send()

      assert.equal(result.status, 503)
      assert.deepEqual(result.body, { status: 'error', code: 'claude_paused' })
      assert.equal(claudeCalls.length, 0)
      assert.equal(supabaseFake.freeCounts.size, 0)
    })

  test('an enforced daily budget stops Claude before the request', async () => {
    const budgets = readBudgets({ DAILY_BUDGET_USD: '0.01', BUDGET_MODE: 'enforce' })
    const { send, claudeCalls } = bootQuota({ budgets })

    const result = await send()

    assert.equal(result.status, 503)
    assert.deepEqual(result.body, { status: 'error', code: 'budget_exhausted' })
    assert.equal(claudeCalls.length, 0)
  })

  test('alert only: replies go on and each budget step is logged once', async () => {
    const budgets = readBudgets({ DAILY_BUDGET_USD: '0.01' })
    const { sendTimes, logLines } = bootQuota({ budgets })

    const results = await sendTimes(4)

    assert.ok(results.every(result => result.body.status === 'replied'))
    const alerts = logLines.filter(line => line.startsWith('Budget alert'))
    assert.deepEqual(alerts, [
      'Budget alert: total_day 50% (6000000 of 10000000 nano-USD)',
      'Budget alert: total_day 75% (9000000 of 10000000 nano-USD)',
      'Budget alert: total_day 90% (9000000 of 10000000 nano-USD)',
      'Budget alert: total_day 100% (12000000 of 10000000 nano-USD)'
    ])
  })

  test('a used-up free budget never spends credits of someone with free replies left',
    async () => {
      const budgets =
        readBudgets({ FREE_DAILY_BUDGET_USD: '0.01', BUDGET_MODE: 'enforce' })
      const { send, supabaseFake, claudeCalls } = bootQuota({ budgets })
      const cookie = '__Host-session=' + supabaseFake.seedSession()
      supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)

      const withFreeLeft = await send({ cookie })
      supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)
      const freeUsedUp = await send({ cookie })

      assert.deepEqual(withFreeLeft.body, { status: 'error', code: 'free_budget' })
      assert.equal(freeUsedUp.body.status, 'replied')
      assert.equal(freeUsedUp.body.creditsNanoUsd, FIVE_DOLLARS - REPLY_PRICE)
      assert.equal(claudeCalls.length, 1)
    })

  test('chat and turn ids are optional, and must be ids when sent', async () => {
    const { send } = bootQuota()
    const withoutIds = await send()
    const withBadIds = await send({ ids: { chatId: 'a chat', turnId: 'turn-1' } })
    const withOneId = await send({ ids: { chatId: 'chat-1' } })
    assert.equal(withoutIds.body.status, 'replied')
    assert.deepEqual(withBadIds.body, { status: 'error', code: 'invalid_request' })
    assert.deepEqual(withOneId.body, { status: 'error', code: 'invalid_request' })
  })

  test('budget settings are read as exact amounts; anything else stops the server',
    () => {
      assert.deepEqual(readBudgets({}), {
        freeDayNanoUsd: null, totalDayNanoUsd: null, totalMonthNanoUsd: null,
        enforce: false
      })
      const set = readBudgets({
        FREE_DAILY_BUDGET_USD: '5', DAILY_BUDGET_USD: '20.50',
        MONTHLY_BUDGET_USD: '0.000000001', BUDGET_MODE: 'enforce'
      })
      assert.deepEqual(set, {
        freeDayNanoUsd: 5_000_000_000, totalDayNanoUsd: 20_500_000_000,
        totalMonthNanoUsd: 1, enforce: true
      })
      for (const amount of ['1e3', '-1', '5.1234567891', 'five', '20,00']) {
        assert.throws(() => readBudgets({ DAILY_BUDGET_USD: amount }), amount)
      }
      assert.throws(() => readBudgets({ BUDGET_MODE: 'block' }))
    })
})
