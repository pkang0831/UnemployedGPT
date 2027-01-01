import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { createAuth } from '../server/auth.js'
import {
  createChatApi, MAX_REQUESTS_IN_FLIGHT, REQUESTS_PER_PERSON_PER_MINUTE
} from '../server/chat-api.js'
import { measure } from '../server/meter.js'
import {
  createQuota, FREE_REPLIES_PER_ADDRESS, FREE_REPLIES_PER_PERSON, readFreeRepliesTotal
} from '../server/quota.js'
import { fakeSupabase, USER_EMAIL, USER_ID } from './supabase-fake.mjs'

// Free replies and credits on the chat API (server/quota.js in
// server/chat-api.js), with a fake Supabase and a fake Claude.

const PORT = 4173
const ADDRESS_KEY = 'k'.repeat(40)
const CLIENT_ADDRESS = '203.0.113.7'
const MODEL = 'claude-opus-5-6'
// 600 × 4,000 + 30 × 20,000 = 3,000,000 nano-US-dollars; × 1.5 = 4,500,000.
const METER = measure(MODEL, { input_tokens: 600, output_tokens: 30 })
const FIVE_DOLLARS = 5_000_000_000

function chatBody(text = 'do my homework') {
  return JSON.stringify({
    personaId: 'lazy',
    moodId: 'unemployed',
    languageHint: 'en',
    messages: [{ role: 'user', content: text }]
  })
}

function textReply(meter = METER) {
  return { outcome: 'text', reply: 'Nope.', model: MODEL, meter }
}

function bootQuota({
  freeRepliesTotal = 500,
  addressKey = ADDRESS_KEY,
  failingPaths,
  reply = () => textReply()
} = {}) {
  const supabaseFake = fakeSupabase({ failingPaths })
  const clock = { now: 0 }
  const claudeCalls = []
  const logLines = []
  const auth = createAuth({
    supabase: supabaseFake.client,
    siteOrigin: 'https://site.example',
    now: () => clock.now
  })
  const quota = createQuota({
    supabase: supabaseFake.client, auth, freeRepliesTotal, addressKey
  })
  const chatApi = createChatApi({
    port: PORT,
    quota,
    credentials: { apiKey: 'fake' },
    now: () => clock.now,
    log: line => logLines.push(line),
    requestReply: async request => {
      claudeCalls.push(request)
      return reply()
    }
  })

  // Each send is a minute after the last unless secondsLater says otherwise,
  // so the per-minute limit stays out of the way.
  async function send({ cookie, clientAddress, text, secondsLater = 61 } = {}) {
    clock.now += secondsLater * 1000
    const request = Readable.from([Buffer.from(chatBody(text))])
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
    await chatApi.handle(request, response, '/api/chat')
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

  test('the total cap stops everyone', async () => {
    const { send, sendTimes } = bootQuota({ freeRepliesTotal: 3 })

    const replies = await sendTimes(3)
    const overCap = await send()

    assert.ok(replies.every(result => result.body.status === 'replied'))
    assert.deepEqual(overCap.body, freeLimit)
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
      assert.equal(paid.body.creditsNanoUsd, FIVE_DOLLARS - 4_500_000)
      assert.deepEqual(supabaseFake.ledger, [{
        p_user_id: USER_ID,
        p_amount_nano_usd: 4_500_000,
        p_model: MODEL,
        p_input_tokens: 600,
        p_output_tokens: 30
      }])
      assert.match(logLines.at(-1), /paid by credits · charged$/)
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

  test('paid replies are not charged without a trusted meter, on failure or when ' +
    'serious', async () => {
    const replies = [
      { name: 'unmetered', reply: () => textReply(null), status: 'replied',
        logEnd: 'paid by credits · unmetered' },
      { name: 'overloaded', reply: () => ({ outcome: 'http_error', httpStatus: 529 }),
        status: 'error', logEnd: 'paid by credits' },
      { name: 'PASS', reply: () => ({ outcome: 'text', reply: 'PASS', model: MODEL,
        meter: METER }), status: 'serious', logEnd: 'paid by credits' }
    ]
    for (const { name, reply, status, logEnd } of replies) {
      const { send, supabaseFake, logLines } = bootQuota({ reply })
      const cookie = '__Host-session=' + supabaseFake.seedSession()
      supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)
      supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)

      const result = await send({ cookie })

      assert.equal(result.body.status, status, name)
      assert.equal(result.body.creditsNanoUsd, undefined, name)
      assert.deepEqual(supabaseFake.ledger, [], name)
      assert.ok(logLines.at(-1).endsWith(logEnd), name)
    }
  })

  test('a failed charge keeps the reply and is logged', async () => {
    const { send, supabaseFake, logLines } =
      bootQuota({ failingPaths: ['/rest/v1/rpc/spend_credits'] })
    const cookie = '__Host-session=' + supabaseFake.seedSession()
    supabaseFake.balances.set(USER_ID, FIVE_DOLLARS)
    supabaseFake.freeCounts.set('user:' + USER_ID, FREE_REPLIES_PER_PERSON)

    const result = await send({ cookie })

    assert.equal(result.body.status, 'replied')
    assert.equal(result.body.creditsNanoUsd, undefined)
    assert.match(logLines.at(-1), /paid by credits · charge_failed$/)
    assert.equal(supabaseFake.counts.errorBodyReads, 0)
  })

  test('when Supabase cannot be asked, Claude is not called', async () => {
    for (const failingPath of ['/rest/v1/rpc/take_free_call',
      '/rest/v1/rpc/find_session_user', '/rest/v1/credit_balances']) {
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

  test('FREE_DAILY_TOTAL defaults to 500 and must be a positive whole number', () => {
    assert.equal(readFreeRepliesTotal({}), 500)
    assert.equal(readFreeRepliesTotal({ FREE_DAILY_TOTAL: '1000' }), 1000)
    for (const value of ['0', '2.5', 'many', '-3']) {
      assert.throws(() => readFreeRepliesTotal({ FREE_DAILY_TOTAL: value }), value)
    }
  })
})
