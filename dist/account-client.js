// Login state for the hosted app. Same-origin requests to the app server
// only; the login cookie is HttpOnly, so this code never sees a token. Google
// login is a page visit to /auth/google, not a request from here.

const ACCOUNT_URL = '/api/me'
const EMAIL_LINK_URL = '/api/auth/email'
const LOGOUT_URL = '/api/auth/logout'
const CHECKOUT_URL = '/api/credits/checkout'
const HISTORY_URL = '/api/history'
const HISTORY_CLEAR_URL = '/api/history/clear'
const CHECKOUT_PAGE_PREFIX = 'https://checkout.stripe.com/'
const EMAIL_LINK_RESULTS = ['invalid_email', 'rate_limited']
const CHECKOUT_ERRORS = ['login_required', 'rate_limited']

// { login: false } when the server has no login, else
// { login: true, email, creditsNanoUsd, creditsForSale }, where email and
// creditsNanoUsd are null when logged out. null when the server cannot say.
// It never rejects.
export async function fetchAccount() {
  try {
    const response = await fetch(ACCOUNT_URL, { cache: 'no-store' })
    const answer = await response.json()
    if (answer?.status !== 'ok' || typeof answer.login !== 'boolean') return null
    const email = typeof answer.email === 'string' ? answer.email : null
    const creditsNanoUsd =
      Number.isSafeInteger(answer.creditsNanoUsd) ? answer.creditsNanoUsd : null
    const creditsForSale = answer.creditsForSale === true
    return { login: answer.login, email, creditsNanoUsd, creditsForSale }
  } catch {
    return null
  }
}

// 'sent', 'invalid_email', 'rate_limited' or 'failed'. It never rejects.
export async function sendLoginLink(email) {
  try {
    const response = await fetch(EMAIL_LINK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      cache: 'no-store'
    })
    const answer = await response.json()
    if (answer?.status === 'sent') return 'sent'
    return EMAIL_LINK_RESULTS.includes(answer?.code) ? answer.code : 'failed'
  } catch {
    return 'failed'
  }
}

// true once the server has ended the session. It never rejects.
export async function logOut() {
  try {
    const response = await fetch(LOGOUT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      cache: 'no-store'
    })
    const answer = await response.json()
    return answer?.status === 'logged_out'
  } catch {
    return false
  }
}

// { url } of Stripe's payment page to visit, or { code }: 'login_required',
// 'rate_limited' or 'failed'. It never rejects.
export async function startCheckout() {
  try {
    const response = await fetch(CHECKOUT_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      cache: 'no-store'
    })
    const answer = await response.json()
    const url = answer?.url
    if (answer?.status === 'ok' && typeof url === 'string' &&
      url.startsWith(CHECKOUT_PAGE_PREFIX)) {
      return { url }
    }
    return { code: CHECKOUT_ERRORS.includes(answer?.code) ? answer.code : 'failed' }
  } catch {
    return { code: 'failed' }
  }
}

// The turns saved in the account, newest first, or null when the server
// cannot say. They are checked again by storage.js before use.
export async function fetchHistory() {
  try {
    const response = await fetch(HISTORY_URL, { cache: 'no-store' })
    const answer = await response.json()
    return answer?.status === 'ok' && Array.isArray(answer.turns) ? answer.turns : null
  } catch {
    return null
  }
}

// Saves these turns (new ones, changed votes) to the account. true when
// saved. It never rejects.
export async function saveHistory(turns) {
  return answeredOk(() => fetch(HISTORY_URL, jsonPost(JSON.stringify({ turns }))))
}

// Deletes every turn saved in the account. true when deleted.
export async function clearSavedHistory() {
  return answeredOk(() => fetch(HISTORY_CLEAR_URL, jsonPost('{}')))
}

function jsonPost(body) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
    cache: 'no-store'
  }
}

async function answeredOk(send) {
  try {
    const answer = await (await send()).json()
    return answer?.status === 'ok'
  } catch {
    return false
  }
}
