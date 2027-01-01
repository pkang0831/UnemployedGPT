// Login for the hosted app, done on the server so the page never holds a
// Supabase token. Google and the emailed link both go through Supabase Auth
// with PKCE and end at /auth/callback, where the server starts its own
// session: a random token in an HttpOnly cookie, stored only as its SHA-256.
// It runs behind beta.guard, which checks Host, HTTPS and the Origin of every
// POST. Log lines hold outcomes only, never an email address or a token.

import { createHash, randomBytes } from 'node:crypto'
import { errorBody, isJsonRequest, readBody, sendJson } from './chat-api.js'

export const GOOGLE_PATH = '/auth/google'
export const CALLBACK_PATH = '/auth/callback'
export const EMAIL_PATH = '/api/auth/email'
export const LOGOUT_PATH = '/api/auth/logout'
export const ACCOUNT_PATH = '/api/me'
export const SESSION_COOKIE = '__Host-session'
export const PKCE_COOKIE = '__Host-pkce'
export const SESSION_DAYS = 30
// Long enough to go and find the emailed link.
export const PKCE_MINUTES = 60
export const EMAIL_LINKS_PER_MINUTE = 10
export const LOGIN_OK_PATH = '/?login=ok'
export const LOGIN_FAILED_PATH = '/?login=failed'

const AUTH_PATHS = [GOOGLE_PATH, CALLBACK_PATH, EMAIL_PATH, LOGOUT_PATH, ACCOUNT_PATH]
const MAX_EMAIL_LENGTH = 254
const MAX_EMAIL_BODY_BYTES = 1024
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
// Session tokens, PKCE verifiers and visitor ids are 32 random bytes in hex.
const TOKEN_PATTERN = /^[a-f0-9]{64}$/
// Supabase auth codes are UUIDs; this only keeps odd input out of requests.
const AUTH_CODE_PATTERN = /^[A-Za-z0-9-]{1,128}$/
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

// supabase is the client from supabase.js, or null when login is not set up:
// then /api/me says so and the other login paths answer 404. creditsForSale
// tells the page whether it can offer buying credits (Stripe is set up).
export function createAuth({
  supabase, siteOrigin, now, creditsForSale = false, log = () => {}
}) {
  const callbackUrl = supabase ? siteOrigin + CALLBACK_PATH : null
  let recentEmailTimes = []

  function handles(path) {
    return AUTH_PATHS.includes(path)
  }

  async function handle(request, response, path) {
    try {
      await respond(request, response, path)
    } catch {
      sendJson(response, 500, errorBody('server_error'))
    }
  }

  function respond(request, response, path) {
    const expectedMethod = [EMAIL_PATH, LOGOUT_PATH].includes(path) ? 'POST' : 'GET'
    if (request.method !== expectedMethod) {
      return sendJson(response, 405, errorBody('method_not_allowed'))
    }
    if (path === ACCOUNT_PATH) return answerAccount(request, response)
    if (!supabase) return sendJson(response, 404, errorBody('login_unavailable'))
    if (path === GOOGLE_PATH) return startGoogleLogin(response)
    if (path === CALLBACK_PATH) return finishLogin(request, response)
    if (path === EMAIL_PATH) return emailLoginLink(request, response)
    return logOut(request, response)
  }

  // { userId, email } of the logged-in user, or null. Rejects when Supabase
  // cannot be asked, so a lookup failure is never mistaken for a logout.
  async function findUser(request) {
    const token = readCookie(request, SESSION_COOKIE)
    if (!supabase || !token) return null
    return supabase.findSessionUser(sha256(token))
  }

  async function answerAccount(request, response) {
    if (!supabase) {
      return sendJson(response, 200, { status: 'ok', login: false, email: null })
    }
    let user
    let creditsNanoUsd = null
    try {
      user = await findUser(request)
      if (user) creditsNanoUsd = await supabase.findCreditBalance(user.userId)
    } catch {
      return sendJson(response, 503, errorBody('login_unavailable'))
    }
    sendJson(response, 200, {
      status: 'ok',
      login: true,
      email: user?.email ?? null,
      creditsNanoUsd,
      creditsForSale
    })
  }

  function startGoogleLogin(response) {
    const codeVerifier = randomToken()
    const authorizeUrl = supabase.authorizeUrl({
      provider: 'google',
      redirectTo: callbackUrl,
      codeChallenge: challengeFor(codeVerifier)
    })
    response.setHeader('Set-Cookie', pkceCookie(codeVerifier))
    redirect(response, authorizeUrl)
    log('Login google started')
  }

  // Google and the emailed link both come back here with ?code=.
  async function finishLogin(request, response) {
    const query = new URL(request.url, siteOrigin).searchParams
    const codeVerifier = readCookie(request, PKCE_COOKIE)
    const outcome = await startSession(query, codeVerifier)
    const cookies = [clearCookie(PKCE_COOKIE)]
    if (outcome.token) cookies.push(sessionCookie(outcome.token))
    response.setHeader('Set-Cookie', cookies)
    redirect(response, outcome.token ? LOGIN_OK_PATH : LOGIN_FAILED_PATH)
    log('Login callback ' + (outcome.token ? 'ok' : outcome.failure))
  }

  // { token } of a new session, or { failure } with a short reason for the log.
  async function startSession(query, codeVerifier) {
    if (query.has('error')) return { failure: 'provider_error' }
    const authCode = query.get('code') ?? ''
    if (!AUTH_CODE_PATTERN.test(authCode)) return { failure: 'no_code' }
    // Missing when the link is opened in another browser, or after an hour.
    if (!codeVerifier) return { failure: 'no_verifier' }
    try {
      const userId = await supabase.exchangeCode({ authCode, codeVerifier })
      if (!userId) return { failure: 'refused' }
      const token = randomToken()
      const currentTime = now()
      const expiresAt = new Date(currentTime + SESSION_DAYS * DAY_MS).toISOString()
      // Keeps the table small; a failure here does not stop the login.
      await supabase.deleteExpiredSessions({
        userId,
        before: new Date(currentTime).toISOString()
      })
      const saved = await supabase.createSession({
        tokenHash: sha256(token),
        userId,
        expiresAt
      })
      return saved ? { token } : { failure: 'session_not_saved' }
    } catch {
      return { failure: 'unavailable' }
    }
  }

  async function emailLoginLink(request, response) {
    if (!isJsonRequest(request)) {
      return sendJson(response, 415, errorBody('unsupported_media_type'))
    }
    const bodyText = await readBody(request, MAX_EMAIL_BODY_BYTES)
    if (bodyText === null) return sendJson(response, 413, errorBody('too_large'))
    const email = parseEmail(bodyText)
    if (!email) return sendJson(response, 400, errorBody('invalid_email'))
    if (!takeEmailSlot()) return sendJson(response, 429, errorBody('rate_limited'))

    const codeVerifier = randomToken()
    let sent = false
    try {
      sent = await supabase.sendEmailLink({
        email,
        redirectTo: callbackUrl,
        codeChallenge: challengeFor(codeVerifier)
      })
    } catch {
      // Answered as email_failed below.
    }
    log('Login email ' + (sent ? 'sent' : 'failed'))
    if (!sent) return sendJson(response, 502, errorBody('email_failed'))
    // A newer link replaces the verifier, so only the latest link works.
    response.setHeader('Set-Cookie', pkceCookie(codeVerifier))
    sendJson(response, 200, { status: 'sent' })
  }

  async function logOut(request, response) {
    const token = readCookie(request, SESSION_COOKIE)
    if (token) {
      try {
        await supabase.deleteSession(sha256(token))
      } catch {
        // The cookie is cleared anyway; the row expires on its own.
      }
    }
    response.setHeader('Set-Cookie', clearCookie(SESSION_COOKIE))
    sendJson(response, 200, { status: 'logged_out' })
    log('Logout')
  }

  // Emailed links are sent by Supabase, which has its own per-address limit.
  // This caps how fast anyone can make this server ask for them.
  function takeEmailSlot() {
    const currentTime = now()
    recentEmailTimes = recentEmailTimes.filter(time => currentTime - time < MINUTE_MS)
    if (recentEmailTimes.length >= EMAIL_LINKS_PER_MINUTE) return false
    recentEmailTimes.push(currentTime)
    return true
  }

  return { handles, handle, findUser }
}

// The trimmed address from a body of exactly { email }, or null.
function parseEmail(bodyText) {
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  const isPlainObject =
    typeof body === 'object' && body !== null && !Array.isArray(body)
  if (!isPlainObject || Object.keys(body).join() !== 'email') return null
  if (typeof body.email !== 'string') return null
  const email = body.email.trim()
  if (email.length > MAX_EMAIL_LENGTH || !EMAIL_PATTERN.test(email)) return null
  return email
}

export function readCookie(request, name) {
  const cookieHeader = request.headers.cookie ?? ''
  for (const part of cookieHeader.split(';')) {
    const [cookieName, value] = part.trim().split('=')
    if (cookieName === name && TOKEN_PATTERN.test(value ?? '')) return value
  }
  return null
}

// The callback arrives as a navigation from Supabase's site, so the verifier
// cookie must be sent on that cross-site visit (Lax).
function pkceCookie(codeVerifier) {
  return cookie(PKCE_COOKIE, codeVerifier, PKCE_MINUTES * 60, 'Lax')
}

// Only the page's own requests need the session, so it is never sent
// cross-site (Strict).
function sessionCookie(token) {
  return cookie(SESSION_COOKIE, token, SESSION_DAYS * 24 * 60 * 60, 'Strict')
}

function clearCookie(name) {
  return cookie(name, '', 0, 'Lax')
}

export function cookie(name, value, maxAgeSeconds, sameSite) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=${sameSite}; ` +
    `Max-Age=${maxAgeSeconds}`
}

function redirect(response, location) {
  response.writeHead(303, { Location: location, 'Cache-Control': 'no-store' })
  response.end()
}

export function randomToken() {
  return randomBytes(32).toString('hex')
}

// PKCE S256: the verifier's SHA-256 in base64url.
function challengeFor(codeVerifier) {
  return createHash('sha256').update(codeVerifier).digest('base64url')
}

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}
