import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { readdirSync } from 'node:fs'
import { endpoint } from '../server/web-proxy.js'

async function run(name, overrides = {}, send = () => { throw Error() }) {
  const req = Readable.from([Buffer.from('code=example')])
  req.method = 'POST'
  req.headers = { host: 'app.example', origin: 'https://app.example',
    'content-type': 'application/x-www-form-urlencoded', ...overrides }
  const res = {
    setHeader(k, v) { this[k] = v },
    writeHead(status) { this.status = status; return this },
    end(data) { this.data = data }
  }
  await endpoint(name, send)(req, res)
  return res
}

test('reject cross-origin form and mismatched payload', async () => {
  assert.equal((await run('join', { origin: 'https://other.example' })).status, 403)
  assert.equal((await run('chat')).status, 415)
})

test('only beta cookie goes to the fixed chat endpoint', async () => {
  const cookie = '__Host-beta=' + 'a'.repeat(64)
  const result = await run('chat', { cookie: 'other=secret; ' + cookie,
    'content-type': 'application/json' }, async (url, options) => {
    assert.equal(url, 'https://unemployedgpt-production.up.railway.app/api/chat')
    assert.equal(options.headers.cookie, cookie)
    assert.equal(options.headers.origin, new URL(url).origin)
    return Response.json({ code: 'invite_required' }, { status: 401 })
  })
  assert.equal(result.status, 401)
})

test('join response sets host-only cookie and redirects locally', async () => {
  const cookie = '__Host-beta=' + 'a'.repeat(64) + '; Path=/; Secure; HttpOnly; SameSite=Strict'
  const result = await run('join', {}, async () =>
    new Response(null, { status: 303, headers: { 'set-cookie': cookie } }))
  assert.equal(result.status, 303)
  assert.equal(result.Location, '/')
  assert.equal(result['Set-Cookie'], cookie)
})

// GET routes and the login routes. getResponse answers for the upstream.
async function runGet(name, { url = '/', cookie, fetchSite } = {}, getResponse) {
  const req = Readable.from([])
  req.method = 'GET'
  req.url = url
  req.headers = { host: 'app.example' }
  if (cookie) req.headers.cookie = cookie
  if (fetchSite) req.headers['sec-fetch-site'] = fetchSite
  const res = {
    setHeader(k, v) { this[k] = v },
    writeHead(status) { this.status = status; return this },
    end(data) { this.data = data }
  }
  const sent = []
  await endpoint(name, async (target, options) => {
    sent.push({ target, options })
    return getResponse()
  })(req, res)
  return { res, sent }
}

function redirectTo(location, setCookies = []) {
  const headers = new Headers({ location })
  for (const value of setCookies) headers.append('set-cookie', value)
  return new Response(null, { status: 303, headers })
}

const pkceCookie = '__Host-pkce=' + 'b'.repeat(64) +
  '; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=3600'
const sessionCookie = '__Host-session=' + 'c'.repeat(64) +
  '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000'
const authorizeUrl =
  'https://abcdefghijklmnopqrst.supabase.co/auth/v1/authorize?provider=google'

test('Google login passes back only a Supabase authorize redirect and the PKCE cookie',
  async () => {
    const { res, sent } = await runGet('google', { fetchSite: 'cross-site' }, () =>
      redirectTo(authorizeUrl, [pkceCookie, 'other=1; Path=/']))
    assert.equal(sent[0].target,
      'https://unemployedgpt-production.up.railway.app/auth/google')
    assert.equal(res.status, 303)
    assert.equal(res.Location, authorizeUrl)
    assert.deepEqual(res['Set-Cookie'], [pkceCookie])

    const elsewhere = await runGet('google', {}, () =>
      redirectTo('https://evil.example/auth/v1/authorize?x=1', [pkceCookie]))
    assert.equal(elsewhere.res.status, 502)
  })

test('the callback forwards only code and error and the PKCE cookie', async () => {
  const cookie = '__Host-session=' + 'c'.repeat(64) + '; __Host-pkce=' + 'b'.repeat(64)
  const { res, sent } = await runGet('callback', {
    url: '/auth/callback?code=abc-123&next=https://evil.example&error=',
    cookie,
    fetchSite: 'cross-site'
  }, () => redirectTo('/?login=ok', [sessionCookie, pkceCookie]))

  assert.equal(sent[0].target,
    'https://unemployedgpt-production.up.railway.app/auth/callback?code=abc-123')
  assert.equal(sent[0].options.headers.cookie, '__Host-pkce=' + 'b'.repeat(64))
  assert.equal(res.status, 303)
  assert.equal(res.Location, '/?login=ok')
  assert.deepEqual(res['Set-Cookie'], [sessionCookie, pkceCookie])

  const elsewhere = await runGet('callback', { url: '/auth/callback?code=a' }, () =>
    redirectTo('https://evil.example/'))
  assert.equal(elsewhere.res.status, 502)
})

test('/api/me forwards only the session cookie; chat refuses cross-site', async () => {
  const cookie = '__Host-beta=' + 'a'.repeat(64) + '; __Host-session=' + 'c'.repeat(64)
  const { res, sent } = await runGet('me', { cookie }, () =>
    Response.json({ status: 'ok', login: true, email: null }))
  assert.equal(sent[0].options.headers.cookie, '__Host-session=' + 'c'.repeat(64))
  assert.equal(res.status, 200)

  const crossSite = await run('chat', { 'sec-fetch-site': 'cross-site',
    'content-type': 'application/json' })
  assert.equal(crossSite.status, 403)
})

test('the email link response may set only the PKCE cookie', async () => {
  const jsonRequest = { 'content-type': 'application/json' }
  const result = await run('email', jsonRequest, async () => {
    const headers = new Headers({ 'content-type': 'application/json' })
    headers.append('set-cookie', pkceCookie)
    headers.append('set-cookie', sessionCookie)
    return new Response('{"status":"sent"}', { status: 200, headers })
  })
  assert.equal(result.status, 200)
  assert.deepEqual(result['Set-Cookie'], [pkceCookie])
})

test('chat passes on the session, visitor cookie, client address and proxy secret',
  async () => {
    const req = Readable.from([Buffer.from('{}')])
    req.method = 'POST'
    req.headers = {
      host: 'app.example',
      origin: 'https://app.example',
      'content-type': 'application/json',
      'x-real-ip': '203.0.113.7',
      'x-client-ip': '192.0.2.99',
      'x-proxy-secret': 'sent-by-the-browser',
      cookie: 'other=1; __Host-session=' + 'c'.repeat(64) + '; __Host-visitor=' +
        'd'.repeat(64)
    }
    const res = {
      setHeader(k, v) { this[k] = v },
      writeHead(status) { this.status = status; return this },
      end(data) { this.data = data }
    }
    const visitorCookie = '__Host-visitor=' + 'd'.repeat(64) +
      '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=31536000'
    let sentHeaders
    await endpoint('chat', async (target, options) => {
      sentHeaders = options.headers
      const headers = new Headers({ 'content-type': 'application/json' })
      headers.append('set-cookie', visitorCookie)
      headers.append('set-cookie', 'other=2; Path=/')
      return new Response('{"status":"replied"}', { status: 200, headers })
    }, 'proxy-secret-value')(req, res)

    assert.equal(sentHeaders.cookie,
      '__Host-session=' + 'c'.repeat(64) + '; __Host-visitor=' + 'd'.repeat(64))
    assert.equal(sentHeaders['x-client-ip'], '203.0.113.7')
    assert.equal(sentHeaders['x-proxy-secret'], 'proxy-secret-value')
    assert.deepEqual(res['Set-Cookie'], [visitorCookie])
  })

async function runUsageStats(name, extraHeaders) {
  const req = Readable.from([Buffer.from('{"events":[]}')])
  req.method = 'POST'
  req.headers = {
    host: 'app.example',
    origin: 'https://app.example',
    'content-type': 'application/json',
    'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605.1.15',
    'x-real-ip': '203.0.113.7',
    cookie: '__Host-session=' + 'c'.repeat(64) + '; __Host-visitor=' + 'd'.repeat(64),
    ...extraHeaders
  }
  const res = {
    setHeader(k, v) { this[k] = v },
    writeHead(status) { this.status = status; return this },
    end(data) { this.data = data }
  }
  let sent
  await endpoint(name, async (target, options) => {
    sent = { target, headers: options.headers }
    return Response.json({ status: 'ok', accepted: 0 })
  })(req, res)
  return { res, sent }
}

test('usage stats pass on both cookies, the user agent and Sec-GPC, no address',
  async () => {
    const { res, sent } = await runUsageStats('events', { 'sec-gpc': '1' })
    assert.equal(res.status, 200)
    const railway = 'https://unemployedgpt-production.up.railway.app'
    assert.equal(sent.target, railway + '/api/events')
    assert.equal(sent.headers.cookie,
      '__Host-session=' + 'c'.repeat(64) + '; __Host-visitor=' + 'd'.repeat(64))
    assert.equal(sent.headers['user-agent'], 'Mozilla/5.0 (Macintosh) Safari/605.1.15')
    assert.equal(sent.headers['sec-gpc'], '1')
    assert.equal(sent.headers['x-client-ip'], undefined)
  })

test('only the usage-stats route passes on the user agent and Sec-GPC', async () => {
  const { sent } = await runUsageStats('historySave', { 'sec-gpc': '1' })
  assert.equal(sent.headers['user-agent'], undefined)
  assert.equal(sent.headers['sec-gpc'], undefined)
})

test('the owner dashboard passes on only its filters and the session cookie',
  async () => {
    const { sent } = await runGet('ownerDashboard', {
      url: '/api/owner/dashboard?from=2027-01-01&to=2027-01-31&source=reddit&token=x',
      cookie: 'other=1; __Host-visitor=' + 'd'.repeat(64) + '; __Host-session=' +
        'c'.repeat(64)
    }, () => Response.json({ status: 'ok' }))
    const railway = 'https://unemployedgpt-production.up.railway.app'
    assert.equal(sent[0].target,
      railway + '/api/owner/dashboard?from=2027-01-01&to=2027-01-31&source=reddit')
    assert.equal(sent[0].options.headers.cookie, '__Host-session=' + 'c'.repeat(64))
  })

test('no proxy secret is sent when none is set; only chat gets the address',
  async () => {
    const { sent } = await runGet('me', {}, () => Response.json({ status: 'ok' }))
    assert.equal(sent[0].options.headers['x-proxy-secret'], undefined)
    assert.equal(sent[0].options.headers['x-client-ip'], undefined)
  })

test('the Stripe webhook needs a signature, not an Origin, and keeps the exact body',
  async () => {
    const rawBody = '{"type":"checkout.session.completed","note":"  spaces kept "}'
    const makeRequest = headers => {
      const req = Readable.from([Buffer.from(rawBody)])
      req.method = 'POST'
      req.headers =
        { host: 'app.example', 'content-type': 'application/json', ...headers }
      return req
    }
    const makeResponse = () => ({
      setHeader(k, v) { this[k] = v },
      writeHead(status) { this.status = status; return this },
      end(data) { this.data = data }
    })
    let sent
    const send = async (target, options) => {
      sent = { target, options }
      return Response.json({ received: true })
    }

    const signed = makeResponse()
    await endpoint('webhook', send, 'proxy-secret-value')(
      makeRequest({ 'stripe-signature': 't=1,v1=abc' }), signed)
    assert.equal(signed.status, 200)
    assert.equal(sent.target,
      'https://unemployedgpt-production.up.railway.app/api/stripe/webhook')
    assert.equal(sent.options.body.toString(), rawBody)
    assert.equal(sent.options.headers['stripe-signature'], 't=1,v1=abc')
    assert.equal(sent.options.headers['x-proxy-secret'], 'proxy-secret-value')

    const unsigned = makeResponse()
    sent = undefined
    await endpoint('webhook', send)(makeRequest({}), unsigned)
    assert.equal(unsigned.status, 400)
    assert.equal(sent, undefined)
  })

test('checkout passes on only the session cookie and needs this site as Origin',
  async () => {
    const cookie =
      '__Host-session=' + 'c'.repeat(64) + '; __Host-visitor=' + 'd'.repeat(64)
    const result = await run('checkout', { 'content-type': 'application/json', cookie },
      async (target, options) => {
        assert.equal(options.headers.cookie, '__Host-session=' + 'c'.repeat(64))
        const url = 'https://checkout.stripe.com/c/pay/x'
        return Response.json({ status: 'ok', url })
      })
    assert.equal(result.status, 200)

    const crossOrigin = await run('checkout', { 'content-type': 'application/json',
      origin: 'https://other.example' })
    assert.equal(crossOrigin.status, 403)
  })

test('history passes on only the session cookie; saving needs this site', async () => {
  const cookie =
    '__Host-visitor=' + 'd'.repeat(64) + '; __Host-session=' + 'c'.repeat(64)
  const { sent } = await runGet('historyRead', { cookie }, () =>
    Response.json({ status: 'ok', turns: [] }))
  assert.equal(sent[0].target,
    'https://unemployedgpt-production.up.railway.app/api/history')
  assert.equal(sent[0].options.headers.cookie, '__Host-session=' + 'c'.repeat(64))

  const saved = await run('historySave', { 'content-type': 'application/json', cookie },
    async (target, options) => {
      assert.equal(options.headers.cookie, '__Host-session=' + 'c'.repeat(64))
      return Response.json({ status: 'ok', saved: 0 })
    })
  assert.equal(saved.status, 200)
  const crossOrigin = await run('historyClear', { 'content-type': 'application/json',
    origin: 'https://other.example' })
  assert.equal(crossOrigin.status, 403)
})

test('the Vercel functions fit the Hobby plan limit of 12 per deployment', () => {
  const apiFolder = new URL('../api/', import.meta.url)
  const functionFiles = readdirSync(apiFolder, { recursive: true })
    .filter(name => name.endsWith('.js'))
  assert.ok(functionFiles.length <= 12, functionFiles.join(', '))
})

test('a shared link reaches the share page route under its original address',
  async () => {
    const { default: shares } = await import('../api/shares/[action].js')
    // A POST is refused by the page route (405) before any request leaves
    // the machine, so these calls never reach the network.
    const answer = async url => {
      const req = Readable.from([])
      req.method = 'POST'
      req.url = url
      req.headers = { host: 'app.example' }
      const res = {
        setHeader() {},
        writeHead(status) { this.status = status; return this },
        end() {}
      }
      await shares(req, res)
      return { status: res.status, forwardedUrl: req.url }
    }
    // Vercel leaves req.url as /s/<id> after the vercel.json rewrite.
    assert.deepEqual(await answer('/s/Ab-_0123456z'),
      { status: 405, forwardedUrl: '/api/shares/page?id=Ab-_0123456z' })
    assert.equal((await answer('/api/shares/page?id=Ab-_0123456z')).status, 405)
    assert.equal((await answer('/s/too-short')).status, 404)
    assert.equal((await answer('/s/Ab-_0123456z/extra')).status, 404)
  })

test('the share page passes on its id and its robots rule', async () => {
  const pageHeaders = {
    'content-type': 'text/html; charset=utf-8',
    'x-robots-tag': 'noindex'
  }
  const { res, sent } = await runGet('sharePage',
    { url: '/api/shares/page?id=Ab-_0123456z&extra=1' },
    () => new Response('<p>shared</p>', { headers: pageHeaders }))
  assert.equal(sent[0].target, 'https://unemployedgpt-production.up.railway.app' +
    '/api/shares/page?id=Ab-_0123456z')
  assert.equal(res.status, 200)
  assert.equal(res['X-Robots-Tag'], 'noindex')
})

test('one login function serves all four login paths by their last segment',
  async () => {
    const { default: auth } = await import('../api/auth/[action].js')
    const answer = async url => {
      const req = Readable.from([])
      req.method = 'GET'
      req.url = url
      req.headers = { host: 'app.example' }
      const res = {
        setHeader(k, v) { this[k] = v },
        writeHead(status) { this.status = status; return this },
        end() {}
      }
      await auth(req, res)
      return res.status
    }
    assert.equal(await answer('/api/auth/unknown'), 404)
    assert.equal(await answer('/api/auth/constructor'), 404)
    // Known actions reach their proxy route, which refuses a GET to a POST
    // path (or a POST to a GET path) before any request leaves the machine.
    assert.equal(await answer('/api/auth/email'), 405)
    assert.equal(await answer('/api/auth/logout'), 405)
  })
