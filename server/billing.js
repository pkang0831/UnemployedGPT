// Buying credits on the hosted app. POST /api/credits/checkout starts a Stripe
// Checkout for one fixed pack; Stripe's webhook (POST /api/stripe/webhook)
// adds the credits once the payment has gone through, once per Checkout
// Session. Card details never reach this server. Log lines hold outcomes and
// Stripe event types only, never a user, an email address or an amount.

import { errorBody, readBody, sendJson } from './chat-api.js'
import { verifyWebhook } from './stripe.js'

export const CHECKOUT_PATH = '/api/credits/checkout'
export const WEBHOOK_PATH = '/api/stripe/webhook'
export const CREDIT_PACK_CENTS = 500
export const CHECKOUTS_PER_MINUTE = 10
export const PURCHASE_OK_PATH = '/?credits=success'
export const PURCHASE_CANCELLED_PATH = '/?credits=cancelled'

const PRODUCT_NAME = 'UnemployedGPT credits ($5)'
// The no-refund rule (the user's decision, 2027-01-01), on Stripe's page right
// before paying, in both languages: the page cannot know which one is used.
const NO_REFUNDS_MESSAGE = "No refunds. Ever. We're unemployed, not a bank. " +
  '환불? 그런 거 없어. 우린 백수야. 결제하면 환불 안 돼.'
const NANO_USD_PER_CENT = 10_000_000
const MAX_WEBHOOK_BODY_BYTES = 256 * 1024
const MINUTE_MS = 60_000
// A Checkout paid by card completes at once; slower methods (bank debits)
// complete later with async_payment_succeeded.
const PAID_EVENT_TYPES = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded'
]
const EVENT_TYPE_PATTERN = /^[a-z_.]{1,80}$/
const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

// stripe is the client from stripe.js. It runs behind beta.guard, like login.
export function createBilling({
  stripe, webhookSecret, supabase, auth, siteOrigin, now, log = () => {}
}) {
  let recentCheckoutTimes = []

  function handles(path) {
    return path === CHECKOUT_PATH || path === WEBHOOK_PATH
  }

  async function handle(request, response, path) {
    if (request.method !== 'POST') {
      return sendJson(response, 405, errorBody('method_not_allowed'))
    }
    try {
      if (path === CHECKOUT_PATH) await startCheckout(request, response)
      else await receiveWebhook(request, response)
    } catch {
      sendJson(response, 500, errorBody('server_error'))
    }
  }

  async function startCheckout(request, response) {
    let user
    try {
      user = await auth.findUser(request)
    } catch {
      return sendJson(response, 503, errorBody('login_unavailable'))
    }
    if (!user) return sendJson(response, 401, errorBody('login_required'))
    if (!takeCheckoutSlot()) return sendJson(response, 429, errorBody('rate_limited'))

    let checkoutUrl = null
    try {
      checkoutUrl = await stripe.createCheckoutSession({
        userId: user.userId,
        email: user.email,
        amountCents: CREDIT_PACK_CENTS,
        productName: PRODUCT_NAME,
        submitMessage: NO_REFUNDS_MESSAGE,
        successUrl: siteOrigin + PURCHASE_OK_PATH,
        cancelUrl: siteOrigin + PURCHASE_CANCELLED_PATH
      })
    } catch {
      // Answered as checkout_failed below.
    }
    log('Credits checkout ' + (checkoutUrl ? 'started' : 'failed'))
    if (!checkoutUrl) return sendJson(response, 502, errorBody('checkout_failed'))
    sendJson(response, 200, { status: 'ok', url: checkoutUrl })
  }

  // Stripe retries an event until it gets a 2xx, so a 500 here means "send it
  // again later" and a 400 means "this was not from Stripe".
  async function receiveWebhook(request, response) {
    const body = await readBody(request, MAX_WEBHOOK_BODY_BYTES)
    if (body === null) return sendJson(response, 413, errorBody('too_large'))
    const event = verifyWebhook({
      body,
      signatureHeader: request.headers['stripe-signature'],
      webhookSecret,
      nowSeconds: Math.floor(now() / 1000)
    })
    if (!event) {
      log('Stripe webhook bad_signature')
      return sendJson(response, 400, errorBody('bad_signature'))
    }
    const eventType = EVENT_TYPE_PATTERN.test(event.type ?? '') ? event.type : 'unknown'
    const purchase = paidPurchaseFrom(event)
    if (!purchase) {
      log(`Stripe webhook ${eventType} ignored`)
      return sendJson(response, 200, { received: true })
    }
    let granted
    try {
      granted = await supabase.grantPurchaseCredits(purchase)
    } catch {
      log(`Stripe webhook ${eventType} grant_failed`)
      return sendJson(response, 500, errorBody('grant_failed'))
    }
    log(`Stripe webhook ${eventType} ${granted ? 'granted' : 'duplicate'}`)
    sendJson(response, 200, { received: true })
  }

  function takeCheckoutSlot() {
    const currentTime = now()
    recentCheckoutTimes =
      recentCheckoutTimes.filter(time => currentTime - time < MINUTE_MS)
    if (recentCheckoutTimes.length >= CHECKOUTS_PER_MINUTE) return false
    recentCheckoutTimes.push(currentTime)
    return true
  }

  return { handles, handle }
}

// { userId, amountNanoUsd, checkoutSessionId } for a paid Checkout of ours in
// US dollars, else null. The credits are what was actually paid.
function paidPurchaseFrom(event) {
  if (!PAID_EVENT_TYPES.includes(event?.type)) return null
  const session = event.data?.object
  const isPaidCheckout = session?.object === 'checkout.session' &&
    session.mode === 'payment' &&
    session.payment_status === 'paid' &&
    session.currency === 'usd'
  if (!isPaidCheckout) return null
  const { id, client_reference_id: userId, amount_total: amountCents } = session
  if (typeof id !== 'string' || !id.startsWith('cs_')) return null
  if (!USER_ID_PATTERN.test(userId ?? '')) return null
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) return null
  return {
    userId,
    amountNanoUsd: amountCents * NANO_USD_PER_CENT,
    checkoutSessionId: id
  }
}
