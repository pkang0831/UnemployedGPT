// The server's only requests to Stripe: one Checkout Session per "add
// credits" click, to a fixed address, with the secret key from the
// environment. Like the other clients, it never reads an error body. Webhook
// signatures are checked here too, with node:crypto; no Stripe library.

import { createHmac, timingSafeEqual } from 'node:crypto'

export const STRIPE_TIMEOUT_MS = 10_000
// Stripe's own default: a signed event older than this is refused, so a
// recorded event cannot be replayed later.
export const WEBHOOK_TOLERANCE_SECONDS = 300

const CHECKOUT_SESSIONS_URL = 'https://api.stripe.com/v1/checkout/sessions'
const CHECKOUT_PAGE_PREFIX = 'https://checkout.stripe.com/'
const SECRET_KEY_PATTERN = /^(sk|rk)_(test|live)_[A-Za-z0-9]{10,200}$/
const WEBHOOK_SECRET_PATTERN = /^whsec_[A-Za-z0-9+/=]{10,200}$/

// null when buying credits is not set up. Only one of the two values, or a
// value of the wrong form, stops the server at start. mode is 'test' for a
// test key, where no real money moves.
export function readStripeConfig(env) {
  const { STRIPE_SECRET_KEY: secretKey, STRIPE_WEBHOOK_SECRET: webhookSecret } = env
  if (!secretKey && !webhookSecret) return null
  if (!secretKey || !webhookSecret) {
    throw new Error('Buying credits needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET.')
  }
  const isWellFormed = SECRET_KEY_PATTERN.test(secretKey) &&
    WEBHOOK_SECRET_PATTERN.test(webhookSecret)
  if (!isWellFormed) throw new Error('A Stripe setting has the wrong form.')
  const mode = secretKey.includes('_test_') ? 'test' : 'live'
  return { secretKey, webhookSecret, mode }
}

export function createStripeClient({ secretKey, fetchImpl = fetch }) {
  // The hosted payment page's address, or null when Stripe refused.
  // submitMessage is shown on Stripe's page next to the pay button.
  async function createCheckoutSession({
    userId, email, amountCents, productName, submitMessage, successUrl, cancelUrl
  }) {
    const form = new URLSearchParams({
      mode: 'payment',
      'line_items[0][quantity]': '1',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': String(amountCents),
      'line_items[0][price_data][product_data][name]': productName,
      // The webhook reads the buyer from this.
      client_reference_id: userId,
      'custom_text[submit][message]': submitMessage,
      success_url: successUrl,
      cancel_url: cancelUrl
    })
    if (email) form.set('customer_email', email)
    const response = await fetchImpl(CHECKOUT_SESSIONS_URL, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + secretKey,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: form.toString(),
      redirect: 'error',
      signal: AbortSignal.timeout(STRIPE_TIMEOUT_MS)
    })
    if (!response.ok) return null
    const session = await response.json()
    const url = session?.url
    return typeof url === 'string' && url.startsWith(CHECKOUT_PAGE_PREFIX) ? url : null
  }

  return { createCheckoutSession }
}

// The parsed event when the Stripe-Signature header proves that Stripe sent
// exactly this body within the tolerance; otherwise null. The header looks
// like "t=1700000000,v1=<hex>[,v1=<hex>]": an HMAC-SHA256 of "<t>.<body>"
// with the endpoint's signing secret.
export function verifyWebhook({ body, signatureHeader, webhookSecret, nowSeconds }) {
  const fields = (signatureHeader ?? '')
    .split(',')
    .map(field => field.trim().split('='))
  const timestamp = Number(fields.find(([name]) => name === 't')?.[1])
  const signatures = fields.filter(([name]) => name === 'v1').map(([, value]) => value)
  if (!Number.isSafeInteger(timestamp) || signatures.length === 0) return null
  if (Math.abs(nowSeconds - timestamp) > WEBHOOK_TOLERANCE_SECONDS) return null

  const expected = createHmac('sha256', webhookSecret)
    .update(`${timestamp}.${body}`)
    .digest()
  const isSignedByStripe = signatures.some(signature => {
    const given = Buffer.from(signature ?? '', 'hex')
    return given.length === expected.length && timingSafeEqual(given, expected)
  })
  if (!isSignedByStripe) return null
  try {
    return JSON.parse(body)
  } catch {
    return null
  }
}
