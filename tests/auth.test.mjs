import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  createAuth, EMAIL_LINKS_PER_MINUTE, LOGIN_FAILED_PATH, LOGIN_OK_PATH
} from '../server/auth.js'
import { readSupabaseConfig } from '../server/supabase.js'
import {
  fakeSupabase, PUBLISHABLE_KEY, SECRET_KEY, SUPABASE_URL, USER_EMAIL, USER_ID
} from './supabase-fake.mjs'

// Login on the server (server/auth.js) with the real Supabase client
// (server/supabase.js) talking to a fake Supabase. Nothing here uses the network.

const SITE_ORIGIN = 'https://site.example'
const CALLBACK_URL = SITE_ORIGIN + '/auth/callback'
const DAY_MS = 24 * 60 * 60 * 1000

function fakeResponse() {
  return {
    statusCode: null,
    headers: {},
    body: '',
    writableEnded: false,
    destroyed: false,
    setHeader(name, value) { this.headers[name.toLowerCase()] = value },
    writeHead(statusCode, headers = {}) {
      this.statusCode = statusCode
      for (const [name, value] of Object.entries(headers)) {
        this.headers[name.toLowerCase()] = value
      }
      return this
    },
    end(body = '') {
      this.body = String(body)
      this.writableEnded = true
    },
    json() { return JSON.parse(this.body) },
    setCookies() { return [this.headers['set-cookie'] ?? []].flat() }
  }
}

function bootAuth({ configured = true, failingPaths } = {}) {
  const supabaseFake = fakeSupabase({ failingPaths })
  const clock = { now: Date.UTC(2027, 0, 1) }
  const logLines = []
  const auth = createAuth({
    supabase: configured ? supabaseFake.client : null,
    siteOrigin: configured ? SITE_ORIGIN : undefined,
    now: () => clock.now,
    log: line => logLines.push(line)
  })

  async function visit(method, url, { cookie, body, contentType } = {}) {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    request.method = method
    request.url = url
    request.headers = {}
    if (cookie) request.headers.cookie = cookie
    if (body !== undefined) {
      request.headers['content-type'] = contentType ?? 'application/json'
    }
    const path = url.split('?')[0]
    assert.ok(auth.handles(path), path)
    const response = fakeResponse()
    await auth.handle(request, response, path)
    return response
  }

  async function logInWithGoogle() {
    const started = await visit('GET', '/auth/google')
    const codeVerifier = cookieValue(started.setCookies(), '__Host-pkce')
    const finished = await visit('GET', '/auth/callback?code=good-code',
      { cookie: '__Host-pkce=' + codeVerifier })
    const sessionToken = cookieValue(finished.setCookies(), '__Host-session')
    return { codeVerifier, sessionToken }
  }

  return { visit, logInWithGoogle, supabaseFake, clock, logLines }
}

function cookieValue(setCookies, name) {
  const cookie = setCookies.find(value => value.startsWith(name + '='))
  return cookie?.split(';')[0].slice(name.length + 1)
}

function s256(text) {
  return createHash('sha256').update(text).digest('base64url')
}

function sha256Hex(text) {
  return createHash('sha256').update(text).digest('hex')
}

describe('login settings', () => {
  const validEnv = {
    SUPABASE_URL,
    SUPABASE_PUBLISHABLE_KEY: PUBLISHABLE_KEY,
    SUPABASE_SECRET_KEY: SECRET_KEY,
    SITE_ORIGIN
  }

  test('no settings means no login; partial or odd settings stop the server', () => {
    assert.equal(readSupabaseConfig({}), null)
    assert.deepEqual(readSupabaseConfig(validEnv), {
      supabaseUrl: SUPABASE_URL,
      publishableKey: PUBLISHABLE_KEY,
      secretKey: SECRET_KEY,
      siteOrigin: SITE_ORIGIN
    })
    const brokenSettings = [
      { SUPABASE_SECRET_KEY: undefined },
      { SUPABASE_URL: 'http://abcdefghijklmnopqrst.supabase.co' },
      { SUPABASE_URL: 'https://example.com' },
      { SUPABASE_PUBLISHABLE_KEY: SECRET_KEY },
      { SUPABASE_SECRET_KEY: PUBLISHABLE_KEY },
      { SITE_ORIGIN: 'http://site.example' },
      { SITE_ORIGIN: SITE_ORIGIN + '/' }
    ]
    for (const change of brokenSettings) {
      assert.throws(() => readSupabaseConfig({ ...validEnv, ...change }),
        JSON.stringify(change))
    }
  })
})

describe('login on the server', () => {
  test('without Supabase settings /api/me says there is no login', async () => {
    const { visit, supabaseFake } = bootAuth({ configured: false })

    assert.deepEqual((await visit('GET', '/api/me')).json(),
      { status: 'ok', login: false, email: null })
    assert.equal((await visit('GET', '/auth/google')).statusCode, 404)
    assert.equal(supabaseFake.requests.length, 0)
  })

  test('Google login keeps the PKCE verifier in a cookie and sends its S256 challenge',
    async () => {
      const { visit, supabaseFake } = bootAuth()

      const response = await visit('GET', '/auth/google')

      assert.equal(response.statusCode, 303)
      const location = new URL(response.headers.location)
      assert.equal(location.origin + location.pathname,
        SUPABASE_URL + '/auth/v1/authorize')
      assert.equal(location.searchParams.get('provider'), 'google')
      assert.equal(location.searchParams.get('redirect_to'), CALLBACK_URL)
      assert.equal(location.searchParams.get('code_challenge_method'), 's256')
      const [pkceCookie] = response.setCookies()
      assert.match(pkceCookie, new RegExp('^__Host-pkce=[a-f0-9]{64}; ' +
        'Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600$'))
      const codeVerifier = cookieValue(response.setCookies(), '__Host-pkce')
      assert.equal(location.searchParams.get('code_challenge'), s256(codeVerifier))
      // Building the address needs no request.
      assert.equal(supabaseFake.requests.length, 0)
    })

  test('the callback trades the code for a 30-day session and stores only its hash',
    async () => {
      const { visit, supabaseFake, clock } = bootAuth()
      const started = await visit('GET', '/auth/google')
      const codeVerifier = cookieValue(started.setCookies(), '__Host-pkce')

      const response = await visit('GET', '/auth/callback?code=good-code',
        { cookie: 'other=1; __Host-pkce=' + codeVerifier })

      assert.equal(response.statusCode, 303)
      assert.equal(response.headers.location, LOGIN_OK_PATH)
      const setCookies = response.setCookies()
      assert.ok(setCookies.includes(
        '__Host-pkce=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'))
      const sessionCookie =
        setCookies.find(value => value.startsWith('__Host-session='))
      assert.match(sessionCookie, new RegExp('^__Host-session=[a-f0-9]{64}; ' +
        'Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000$'))

      const exchange = supabaseFake.requests.find(request =>
        request.pathname === '/auth/v1/token')
      assert.equal(exchange.searchParams.get('grant_type'), 'pkce')
      assert.deepEqual(exchange.body,
        { auth_code: 'good-code', code_verifier: codeVerifier })
      assert.deepEqual(exchange.headers,
        { apikey: PUBLISHABLE_KEY, 'Content-Type': 'application/json' })

      const sessionToken = cookieValue(setCookies, '__Host-session')
      const insert = supabaseFake.requests.find(request =>
        request.pathname === '/rest/v1/sessions' && request.method === 'POST')
      assert.equal(insert.headers.apikey, SECRET_KEY)
      assert.deepEqual(insert.body, {
        token_hash: sha256Hex(sessionToken),
        user_id: USER_ID,
        expires_at: new Date(clock.now + 30 * DAY_MS).toISOString()
      })
      const everythingSent = JSON.stringify(supabaseFake.requests)
      assert.ok(!everythingSent.includes(sessionToken), 'the raw token never leaves')

      const cleanup = supabaseFake.requests.find(request =>
        request.pathname === '/rest/v1/sessions' && request.method === 'DELETE')
      assert.equal(cleanup.searchParams.get('user_id'), 'eq.' + USER_ID)
      assert.equal(cleanup.searchParams.get('expires_at'),
        'lt.' + new Date(clock.now).toISOString())
    })

  test('a failed callback sets no session and says so', async () => {
    const cases = [
      { name: 'no verifier cookie', url: '/auth/callback?code=good-code',
        withCookie: false },
      { name: 'no code', url: '/auth/callback' },
      { name: 'cancelled at Google',
        url: '/auth/callback?error=access_denied&code=good-code' },
      { name: 'code refused', url: '/auth/callback?code=bad-code' },
      { name: 'odd code', url: '/auth/callback?code=' + encodeURIComponent('a b') },
      { name: 'session not saved', url: '/auth/callback?code=good-code',
        failingPaths: ['/rest/v1/sessions'] },
      { name: 'Supabase down', url: '/auth/callback?code=good-code',
        failingPaths: ['/auth/v1/token'] }
    ]
    for (const { name, url, withCookie = true, failingPaths } of cases) {
      const { visit, supabaseFake } = bootAuth({ failingPaths })
      const started = await visit('GET', '/auth/google')
      const codeVerifier = cookieValue(started.setCookies(), '__Host-pkce')
      const cookie = withCookie ? '__Host-pkce=' + codeVerifier : undefined

      const response = await visit('GET', url, { cookie })

      assert.equal(response.headers.location, LOGIN_FAILED_PATH, name)
      assert.deepEqual(response.setCookies(),
        ['__Host-pkce=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'], name)
      assert.equal(supabaseFake.counts.errorBodyReads, 0, name)
    }
  })

  test('/api/me names the logged-in user; no cookie or an unknown one is logged out',
    async () => {
      const { visit, logInWithGoogle } = bootAuth()
      const { sessionToken } = await logInWithGoogle()

      const loggedOut = {
        status: 'ok', login: true, email: null, creditsNanoUsd: null, creditsForSale: false
      }

      assert.deepEqual((await visit('GET', '/api/me',
        { cookie: '__Host-session=' + sessionToken })).json(),
      { status: 'ok', login: true, email: USER_EMAIL, creditsNanoUsd: 0,
        creditsForSale: false })
      assert.deepEqual((await visit('GET', '/api/me')).json(), loggedOut)
      assert.deepEqual((await visit('GET', '/api/me',
        { cookie: '__Host-session=' + 'f'.repeat(64) })).json(), loggedOut)
    })

  test('a failed session lookup is a 503, not a logout, and its body is not read',
    async () => {
      const { visit, supabaseFake } =
        bootAuth({ failingPaths: ['/rest/v1/rpc/find_session_user'] })

      const response = await visit('GET', '/api/me',
        { cookie: '__Host-session=' + 'a'.repeat(64) })

      assert.equal(response.statusCode, 503)
      assert.deepEqual(response.json(), { status: 'error', code: 'login_unavailable' })
      assert.equal(supabaseFake.counts.errorBodyReads, 0)
    })

  test('an emailed link asks Supabase with PKCE and sets the verifier once sent',
    async () => {
      const { visit, supabaseFake } = bootAuth()

      const response = await visit('POST', '/api/auth/email',
        { body: JSON.stringify({ email: '  ' + USER_EMAIL + ' ' }) })

      assert.equal(response.statusCode, 200)
      assert.deepEqual(response.json(), { status: 'sent' })
      const [otp] = supabaseFake.requests
      assert.equal(otp.pathname, '/auth/v1/otp')
      assert.equal(otp.searchParams.get('redirect_to'), CALLBACK_URL)
      assert.equal(otp.headers.apikey, PUBLISHABLE_KEY)
      const codeVerifier = cookieValue(response.setCookies(), '__Host-pkce')
      assert.deepEqual(otp.body, {
        email: USER_EMAIL,
        create_user: true,
        code_challenge: s256(codeVerifier),
        code_challenge_method: 's256'
      })
    })

  test('an email request is checked before Supabase is asked', async () => {
    const { visit, supabaseFake } = bootAuth()
    const badBodies = [
      '{"email":"not-an-address"}',
      JSON.stringify({ email: USER_EMAIL, extra: true }),
      JSON.stringify({ email: 'a'.repeat(250) + '@x.co' }),
      JSON.stringify([USER_EMAIL]),
      'email=' + USER_EMAIL
    ]
    for (const body of badBodies) {
      const response = await visit('POST', '/api/auth/email', { body })
      assert.deepEqual(response.json(),
        { status: 'error', code: 'invalid_email' }, body)
    }
    const formResponse = await visit('POST', '/api/auth/email',
      { body: 'email=' + USER_EMAIL, contentType: 'application/x-www-form-urlencoded' })
    assert.equal(formResponse.statusCode, 415)
    assert.equal(supabaseFake.requests.length, 0)
  })

  test('a refused email request sets no verifier', async () => {
    const { visit, supabaseFake } = bootAuth({ failingPaths: ['/auth/v1/otp'] })

    const response = await visit('POST', '/api/auth/email',
      { body: JSON.stringify({ email: USER_EMAIL }) })

    assert.equal(supabaseFake.counts.errorBodyReads, 0)
    assert.equal(response.statusCode, 502)
    assert.deepEqual(response.json(), { status: 'error', code: 'email_failed' })
    assert.deepEqual(response.setCookies(), [])
  })

  test(`at most ${EMAIL_LINKS_PER_MINUTE} login emails a minute`, async () => {
    const { visit, clock } = bootAuth()
    const body = JSON.stringify({ email: USER_EMAIL })
    for (let count = 0; count < EMAIL_LINKS_PER_MINUTE; count++) {
      assert.equal((await visit('POST', '/api/auth/email', { body })).statusCode, 200)
    }

    const limited = await visit('POST', '/api/auth/email', { body })
    clock.now += 60_000
    const later = await visit('POST', '/api/auth/email', { body })

    assert.deepEqual(limited.json(), { status: 'error', code: 'rate_limited' })
    assert.equal(later.statusCode, 200)
  })

  test('logout deletes the session row and clears the cookie', async () => {
    const { visit, logInWithGoogle, supabaseFake } = bootAuth()
    const { sessionToken } = await logInWithGoogle()
    const cookie = '__Host-session=' + sessionToken

    const response = await visit('POST', '/api/auth/logout', { cookie, body: '{}' })

    assert.deepEqual(response.json(), { status: 'logged_out' })
    assert.deepEqual(response.setCookies(),
      ['__Host-session=; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=0'])
    assert.equal(supabaseFake.sessions.size, 0)
    assert.deepEqual((await visit('GET', '/api/me', { cookie })).json(), {
      status: 'ok', login: true, email: null, creditsNanoUsd: null, creditsForSale: false
    })
  })

  test('wrong methods are refused', async () => {
    const { visit } = bootAuth()

    assert.equal((await visit('POST', '/auth/google', { body: '{}' })).statusCode, 405)
    assert.equal((await visit('GET', '/api/auth/email')).statusCode, 405)
    assert.equal((await visit('GET', '/api/auth/logout')).statusCode, 405)
    assert.equal((await visit('POST', '/api/me', { body: '{}' })).statusCode, 405)
  })

  test('log lines hold outcomes only, never an address or a token', async () => {
    const { visit, logInWithGoogle, logLines } = bootAuth()
    const { codeVerifier, sessionToken } = await logInWithGoogle()
    await visit('POST', '/api/auth/email',
      { body: JSON.stringify({ email: USER_EMAIL }) })
    await visit('POST', '/api/auth/logout',
      { cookie: '__Host-session=' + sessionToken, body: '{}' })

    assert.deepEqual(logLines, [
      'Login google started', 'Login callback ok', 'Login email sent', 'Logout'
    ])
    const allLines = logLines.join('\n')
    for (const secret of [USER_EMAIL, codeVerifier, sessionToken]) {
      assert.ok(!allLines.includes(secret))
    }
  })
})
