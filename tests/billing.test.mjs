import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { Readable } from 'node:stream'
import { createAuth } from '../server/auth.js'
import {
  createBilling, CHECKOUTS_PER_MINUTE, CREDIT_PACK_CENTS
} from '../server/billing.js'
import {
  createStripeClient, readStripeConfig, verifyWebhook, WEBHOOK_TOLERANCE_SECONDS
} from '../server/stripe.js'
import { fakeSupabase, USER_EMAIL, USER_ID } from './supabase-fake.mjs'

// Buying credits (server/billing.js, server/stripe.js) with a fake Stripe and
// a fake Supabase. Nothing here uses the network or moves money.

const SITE_ORIGIN = 'https://site.example'
const STRIPE_KEY = 'sk_test_' + 'a'.repeat(24)
const WEBHOOK_SECRET = 'whsec_' + 'b'.repeat(32)
const CHECKOUT_URL = 'https://checkout.stripe.com/c/pay/cs_test_abc'
const NOW_SECONDS = 1_798_800_000
const FIVE_DOLLARS_NANO = 5_000_000_000

// Records Checkout Session requests. answer builds the response.
const checkoutCreated = () => Response.json({ id: 'cs_test_abc', url: CHECKOUT_URL })

function fakeStripe(answer = checkoutCreated) {
  const requests = []
  let errorBodyReads = 0
  async function fetchImpl(url, options) {
    requests.push({ url, options, form: new URLSearchParams(options.body) })
    const response = answer()
    if (response.ok) return response
    const readBody = async () => {
      errorBodyReads++
      return {}
    }
    return { ok: false, status: response.status, json: readBody, text: readBody }
  }
  return { fetchImpl, requests, errorBodyReads: () => errorBodyReads }
}

function sign(body, { secret = WEBHOOK_SECRET, timestamp = NOW_SECONDS } = {}) {
  const signature =
    createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
  return `t=${timestamp},v1=${signature}`
}

function checkoutEvent({
  type = 'checkout.session.completed',
  id = 'cs_test_abc',
  paymentStatus = 'paid',
  userId = USER_ID,
  amountTotal = CREDIT_PACK_CENTS,
  currency = 'usd'
} = {}) {
  return JSON.stringify({
    id: 'evt_test_1',
    type,
    data: {
      object: {
        id,
        object: 'checkout.session',
        mode: 'payment',
        payment_status: paymentStatus,
        client_reference_id: userId,
        amount_total: amountTotal,
        currency,
        customer_details: { email: USER_EMAIL }
      }
    }
  })
}

function bootBilling({ stripeAnswer, failingPaths } = {}) {
  const supabaseFake = fakeSupabase({ failingPaths })
  const stripeFake = fakeStripe(stripeAnswer)
  const clock = { now: NOW_SECONDS * 1000 }
  const logLines = []
  const auth = createAuth({
    supabase: supabaseFake.client, siteOrigin: SITE_ORIGIN, now: () => clock.now
  })
  const billing = createBilling({
    stripe: createStripeClient({
      secretKey: STRIPE_KEY, fetchImpl: stripeFake.fetchImpl
    }),
    webhookSecret: WEBHOOK_SECRET,
    supabase: supabaseFake.client,
    auth,
    siteOrigin: SITE_ORIGIN,
    now: () => clock.now,
    log: line => logLines.push(line)
  })

  async function post(path, { body = '{}', headers = {} } = {}) {
    const request = Readable.from([Buffer.from(body)])
    request.method = 'POST'
    request.url = path
    request.headers = { 'content-type': 'application/json', ...headers }
    const response = {
      headers: {},
      writableEnded: false,
      destroyed: false,
      setHeader(name, value) { this.headers[name.toLowerCase()] = value },
      writeHead(statusCode) { this.statusCode = statusCode; return this },
      end(data) {
        this.body = data
        this.writableEnded = true
      }
    }
    assert.ok(billing.handles(path))
    await billing.handle(request, response, path)
    return { status: response.statusCode, body: JSON.parse(response.body) }
  }

  function loggedInCookie() {
    return { cookie: '__Host-session=' + supabaseFake.seedSession() }
  }

  function sendWebhook(body, signatureHeader = sign(body)) {
    return post('/api/stripe/webhook',
      { body, headers: { 'stripe-signature': signatureHeader } })
  }

  return {
    post, sendWebhook, loggedInCookie, supabaseFake, stripeFake, clock, logLines
  }
}

describe('Stripe settings', () => {
  test('no settings means no credits for sale; one of two or odd values stop the ' +
    'server', () => {
    assert.equal(readStripeConfig({}), null)
    const withWebhook = secretKey =>
      ({ STRIPE_SECRET_KEY: secretKey, STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET })
    assert.deepEqual(readStripeConfig(withWebhook(STRIPE_KEY)),
      { secretKey: STRIPE_KEY, webhookSecret: WEBHOOK_SECRET, mode: 'test' })
    const liveKey = 'sk_live_' + 'a'.repeat(24)
    assert.equal(readStripeConfig(withWebhook(liveKey)).mode, 'live')
    const broken = [
      { STRIPE_SECRET_KEY: STRIPE_KEY },
      { STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET },
      withWebhook('pk_test_' + 'a'.repeat(24)),
      { STRIPE_SECRET_KEY: STRIPE_KEY, STRIPE_WEBHOOK_SECRET: 'b'.repeat(32) }
    ]
    for (const env of broken) {
      assert.throws(() => readStripeConfig(env), JSON.stringify(env))
    }
  })
})

describe('webhook signatures', () => {
  const body = checkoutEvent()
  const verify = (signatureHeader, nowSeconds = NOW_SECONDS) =>
    verifyWebhook({ body, signatureHeader, webhookSecret: WEBHOOK_SECRET, nowSeconds })

  test('a body signed with the endpoint secret is read', () => {
    assert.equal(verify(sign(body)).type, 'checkout.session.completed')
    const withOldSignatureToo =
      sign(body).replace(',v1=', ',v1=' + '0'.repeat(64) + ',v1=')
    assert.equal(verify(withOldSignatureToo).type, 'checkout.session.completed')
  })

  test('a wrong secret, a changed body, no signature or an old one is refused', () => {
    assert.equal(verify(sign(body, { secret: 'whsec_' + 'c'.repeat(32) })), null)
    assert.equal(verifyWebhook({ body: body + ' ', signatureHeader: sign(body),
      webhookSecret: WEBHOOK_SECRET, nowSeconds: NOW_SECONDS }), null)
    assert.equal(verify(undefined), null)
    assert.equal(verify('t=' + NOW_SECONDS), null)
    assert.equal(verify('v1=abc'), null)
    const old = NOW_SECONDS - WEBHOOK_TOLERANCE_SECONDS - 1
    assert.equal(verify(sign(body, { timestamp: old })), null)
    const oldestAllowed = NOW_SECONDS - WEBHOOK_TOLERANCE_SECONDS
    assert.notEqual(verify(sign(body, { timestamp: oldestAllowed })), null)
  })
})

describe('buying credits', () => {
  test('checkout needs a login and opens a $5 Stripe Checkout', async () => {
    const { post, loggedInCookie, stripeFake, logLines } = bootBilling()

    const anonymous = await post('/api/credits/checkout')
    const started = await post('/api/credits/checkout', { headers: loggedInCookie() })

    assert.equal(anonymous.status, 401)
    assert.deepEqual(anonymous.body, { status: 'error', code: 'login_required' })
    assert.deepEqual(started.body, { status: 'ok', url: CHECKOUT_URL })
    assert.equal(stripeFake.requests.length, 1)
    const [{ url, options, form }] = stripeFake.requests
    assert.equal(url, 'https://api.stripe.com/v1/checkout/sessions')
    assert.equal(options.headers.Authorization, 'Bearer ' + STRIPE_KEY)
    assert.deepEqual(Object.fromEntries(form), {
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': '500',
      'line_items[0][price_data][product_data][name]': 'UnemployedGPT credits ($5)',
      client_reference_id: USER_ID,
      'custom_text[submit][message]': "No refunds. Ever. We're unemployed, not a " +
        'bank. 환불? 그런 거 없어. 우린 백수야. 결제하면 환불 안 돼.',
      success_url: SITE_ORIGIN + '/?credits=success',
      cancel_url: SITE_ORIGIN + '/?credits=cancelled',
      customer_email: USER_EMAIL
    })
    assert.deepEqual(logLines, ['Credits checkout started'])
  })

  test('a refused or odd Stripe answer is checkout_failed; its error body is not read',
    async () => {
      const answers = [
        () => new Response('{"error":{"message":"bad key"}}', { status: 401 }),
        () => Response.json({ url: 'https://evil.example/pay' }),
        () => Response.json({})
      ]
      for (const stripeAnswer of answers) {
        const { post, loggedInCookie, stripeFake } = bootBilling({ stripeAnswer })
        const headers = loggedInCookie()
        const result = await post('/api/credits/checkout', { headers })
        assert.equal(result.status, 502)
        assert.deepEqual(result.body, { status: 'error', code: 'checkout_failed' })
        assert.equal(stripeFake.errorBodyReads(), 0)
      }
    })

  test(`at most ${CHECKOUTS_PER_MINUTE} checkouts a minute`, async () => {
    const { post, loggedInCookie, clock } = bootBilling()
    const headers = loggedInCookie()
    for (let count = 0; count < CHECKOUTS_PER_MINUTE; count++) {
      assert.equal((await post('/api/credits/checkout', { headers })).status, 200)
    }
    assert.equal((await post('/api/credits/checkout', { headers })).status, 429)
    clock.now += 60_000
    assert.equal((await post('/api/credits/checkout', { headers })).status, 200)
  })

  test('a paid checkout adds what was paid, once, however often Stripe sends it',
    async () => {
      const { sendWebhook, supabaseFake, logLines } = bootBilling()
      const body = checkoutEvent()

      const first = await sendWebhook(body)
      const again = await sendWebhook(body)

      assert.deepEqual(first, { status: 200, body: { received: true } })
      assert.deepEqual(again, { status: 200, body: { received: true } })
      assert.equal(supabaseFake.balances.get(USER_ID), FIVE_DOLLARS_NANO)
      assert.deepEqual(supabaseFake.ledger, [{
        p_user_id: USER_ID,
        p_amount_nano_usd: FIVE_DOLLARS_NANO,
        p_checkout_session_id: 'cs_test_abc'
      }])
      assert.deepEqual(logLines, [
        'Stripe webhook checkout.session.completed granted',
        'Stripe webhook checkout.session.completed duplicate'
      ])
    })

  test('the credits are what was paid, not the list price', async () => {
    const { sendWebhook, supabaseFake } = bootBilling()

    await sendWebhook(checkoutEvent({ amountTotal: 250 }))

    assert.equal(supabaseFake.balances.get(USER_ID), 2_500_000_000)
  })

  test('a bank payment that succeeds later is added then', async () => {
    const { sendWebhook, supabaseFake } = bootBilling()

    await sendWebhook(checkoutEvent({ paymentStatus: 'unpaid' }))
    assert.equal(supabaseFake.balances.size, 0)
    const succeededLater = 'checkout.session.async_payment_succeeded'
    await sendWebhook(checkoutEvent({ type: succeededLater }))
    assert.equal(supabaseFake.balances.get(USER_ID), FIVE_DOLLARS_NANO)
  })

  test('other events, and checkouts not ours or not in USD, add nothing', async () => {
    const { sendWebhook, supabaseFake, logLines } = bootBilling()
    const bodies = [
      checkoutEvent({ type: 'payment_intent.succeeded' }),
      checkoutEvent({ currency: 'eur' }),
      checkoutEvent({ userId: 'not-a-user' }),
      checkoutEvent({ userId: null }),
      checkoutEvent({ amountTotal: 0 }),
      checkoutEvent({ id: 'pi_123' })
    ]
    for (const body of bodies) {
      const result = await sendWebhook(body)
      assert.deepEqual(result, { status: 200, body: { received: true } })
    }
    assert.equal(supabaseFake.ledger.length, 0)
    assert.ok(logLines.every(line => line.endsWith(' ignored')))
  })

  test('an unsigned or wrongly signed webhook is refused, adding nothing', async () => {
    const { sendWebhook, supabaseFake } = bootBilling()
    const body = checkoutEvent()

    const unsigned = await sendWebhook(body, '')
    const otherSecret = 'whsec_' + 'c'.repeat(32)
    const forged = await sendWebhook(body, sign(body, { secret: otherSecret }))

    assert.equal(unsigned.status, 400)
    assert.deepEqual(forged.body, { status: 'error', code: 'bad_signature' })
    assert.equal(supabaseFake.ledger.length, 0)
  })

  test('a failed grant answers 500, so Stripe sends the event again', async () => {
    const { sendWebhook, supabaseFake } =
      bootBilling({ failingPaths: ['/rest/v1/rpc/grant_purchase_credits'] })

    const result = await sendWebhook(checkoutEvent())

    assert.equal(result.status, 500)
    assert.equal(supabaseFake.counts.errorBodyReads, 0)
  })

  test('log lines never hold a user, an email address or an amount', async () => {
    const { post, sendWebhook, loggedInCookie, logLines } = bootBilling()
    await post('/api/credits/checkout', { headers: loggedInCookie() })
    await sendWebhook(checkoutEvent())

    const allLines = logLines.join('\n')
    for (const secret of [USER_ID, USER_EMAIL, 'cs_test_abc', '500', '5000000000']) {
      assert.ok(!allLines.includes(secret), secret)
    }
  })
})
