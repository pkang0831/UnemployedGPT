const upstream = 'https://unemployedgpt-production.up.railway.app'
const SUPABASE_AUTHORIZE_PATTERN =
  /^https:\/\/[a-z0-9]{20}\.supabase\.co\/auth\/v1\/authorize\?/
const LOGIN_RESULT_PATHS = ['/?login=ok', '/?login=failed']
// Session tokens and PKCE verifiers are 32 random bytes in hex.
const COOKIE_VALUE_PATTERN = '[a-f0-9]{64}'
const MAX_QUERY_VALUE_LENGTH = 200
const MAX_USER_AGENT_LENGTH = 512
// Vercel sets x-real-ip to the client's address and drops any value the
// client sent, so it can be passed on for the free reply limits.
const CLIENT_ADDRESS_PATTERN = /^[0-9A-Fa-f:.]{2,45}$/

// Each route is one fixed upstream path.
// cookies: the only request cookies passed on.
// setCookies: the only response cookies passed back.
// query: the only query parameters passed on.
// navigation: reached by a link or a redirect from another site, so a
// cross-site request is allowed.
// isAllowedRedirect: which redirects are passed back; any other one is a 502.
// clientAddress: the client's address is passed on.
// stripeSigned: sent by Stripe's servers, not the page, so there is no Origin
// to check; the Stripe-Signature header is passed on and checked upstream.
// usageStats: the user agent (to flag crawlers; it is not kept) and Global
// Privacy Control (Sec-GPC) are passed on.
const routes = {
  invite: { method: 'GET', path: '/', cookies: ['__Host-beta'], navigation: true },
  join: {
    method: 'POST', path: '/join',
    type: 'application/x-www-form-urlencoded', limit: 512
  },
  status: { method: 'GET', path: '/api/status', cookies: ['__Host-beta'] },
  chat: {
    method: 'POST', path: '/api/chat', type: 'application/json', limit: 65536,
    cookies: ['__Host-beta', '__Host-session', '__Host-visitor'],
    setCookies: ['__Host-visitor'],
    clientAddress: true
  },
  google: {
    method: 'GET', path: '/auth/google', navigation: true,
    setCookies: ['__Host-pkce'],
    isAllowedRedirect: location => SUPABASE_AUTHORIZE_PATTERN.test(location)
  },
  callback: {
    method: 'GET', path: '/auth/callback', navigation: true,
    query: ['code', 'error'],
    cookies: ['__Host-pkce'],
    setCookies: ['__Host-pkce', '__Host-session'],
    isAllowedRedirect: location => LOGIN_RESULT_PATHS.includes(location)
  },
  email: {
    method: 'POST', path: '/api/auth/email', type: 'application/json', limit: 1024,
    setCookies: ['__Host-pkce']
  },
  logout: {
    method: 'POST', path: '/api/auth/logout', type: 'application/json', limit: 64,
    cookies: ['__Host-session'],
    setCookies: ['__Host-session']
  },
  me: { method: 'GET', path: '/api/me', cookies: ['__Host-session'] },
  checkout: {
    method: 'POST', path: '/api/credits/checkout', type: 'application/json', limit: 64,
    cookies: ['__Host-session']
  },
  webhook: {
    method: 'POST', path: '/api/stripe/webhook', type: 'application/json',
    limit: 262144, stripeSigned: true
  },
  historyRead: { method: 'GET', path: '/api/history', cookies: ['__Host-session'] },
  historySave: {
    method: 'POST', path: '/api/history', type: 'application/json', limit: 131072,
    cookies: ['__Host-session']
  },
  historyClear: {
    method: 'POST', path: '/api/history/clear', type: 'application/json', limit: 64,
    cookies: ['__Host-session']
  },
  events: {
    method: 'POST', path: '/api/events', type: 'application/json', limit: 16384,
    cookies: ['__Host-session', '__Host-visitor'],
    setCookies: ['__Host-visitor'],
    usageStats: true
  },
  shareCreate: {
    method: 'POST', path: '/api/shares/create', type: 'application/json', limit: 131072,
    cookies: ['__Host-session', '__Host-visitor'],
    setCookies: ['__Host-visitor']
  },
  shareDelete: {
    method: 'POST', path: '/api/shares/delete', type: 'application/json', limit: 256
  },
  sharePage: {
    method: 'GET', path: '/api/shares/page', query: ['id'], navigation: true
  },
  ownerDashboard: {
    method: 'GET', path: '/api/owner/dashboard', cookies: ['__Host-session'],
    query: ['from', 'to', 'language', 'source', 'persona', 'model', 'prompt']
  },
  ownerClaude: {
    method: 'POST', path: '/api/owner/claude', type: 'application/json', limit: 64,
    cookies: ['__Host-session']
  },
  ownerExpenses: {
    method: 'POST', path: '/api/owner/expenses', type: 'application/json', limit: 512,
    cookies: ['__Host-session']
  }
}

// Preserve the browser's host-only cookies. Never forward unrelated cookies,
// authorization headers, user-supplied URLs or arbitrary redirect targets.
// proxySecret (PROXY_SECRET) goes with every request; the Railway server
// accepts only requests that carry it once it has the same value.
export function endpoint(
  name, fetchImpl = fetch, proxySecret = process.env.PROXY_SECRET
) {
  const route = routes[name]
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    const stop = code => res.writeHead(code).end()
    if (req.method !== route.method) return stop(405)
    if (req.headers['sec-fetch-site'] === 'cross-site' && !route.navigation) {
      return stop(403)
    }
    const headers = {}
    const cookie = forwardedCookies(req.headers.cookie, route.cookies ?? [])
    if (cookie) headers.cookie = cookie
    if (proxySecret) headers['x-proxy-secret'] = proxySecret
    const clientAddress = req.headers['x-real-ip']
    if (route.clientAddress && CLIENT_ADDRESS_PATTERN.test(clientAddress ?? '')) {
      headers['x-client-ip'] = clientAddress
    }
    if (route.usageStats) {
      const userAgent = req.headers['user-agent']
      if (userAgent && userAgent.length <= MAX_USER_AGENT_LENGTH) {
        headers['user-agent'] = userAgent
      }
      if (req.headers['sec-gpc'] === '1') headers['sec-gpc'] = '1'
    }
    let body
    try {
      if (route.stripeSigned) {
        const signature = req.headers['stripe-signature']
        if (!signature || signature.length > 1000) return stop(400)
        headers['stripe-signature'] = signature
      }
      if (route.type) {
        const isFromThisSite =
          req.headers.host && req.headers.origin === 'https://' + req.headers.host
        if (!route.stripeSigned && !isFromThisSite) return stop(403)
        if (req.headers['content-type']?.split(';')[0] !== route.type) return stop(415)
        const chunks = []
        let length = 0
        for await (const chunk of req) {
          length += chunk.length
          if (length > route.limit) return stop(413)
          chunks.push(chunk)
        }
        body = Buffer.concat(chunks)
        headers.origin = upstream
        headers['content-type'] = route.type
      }
      const target = upstream + route.path + forwardedQuery(req.url, route.query)
      const result = await fetchImpl(target, {
        method: route.method, headers, body, redirect: 'manual',
        signal: AbortSignal.timeout(17500)
      })
      if (name === 'join' && result.status === 303) {
        const joinCookie = result.headers.get('set-cookie')
        if (!joinCookie?.startsWith('__Host-beta=')) return stop(502)
        res.setHeader('Set-Cookie', joinCookie)
        res.setHeader('Location', '/')
        return stop(303)
      }
      if (name === 'invite' && result.ok && cookie) {
        const html = await result.text()
        if (html.includes('src="main.js"')) {
          res.setHeader('Location', '/')
          return stop(303)
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.writeHead(result.status).end(html)
      }
      const allowedSetCookies = result.headers.getSetCookie().filter(value =>
        (route.setCookies ?? []).some(cookieName => value.startsWith(cookieName + '=')))
      if (allowedSetCookies.length > 0) res.setHeader('Set-Cookie', allowedSetCookies)
      if (result.status >= 300 && result.status < 400) {
        const location = result.headers.get('location')
        if (!route.isAllowedRedirect?.(location)) return stop(502)
        res.setHeader('Location', location)
        return stop(result.status)
      }
      res.setHeader('Content-Type', result.headers.get('content-type') || 'text/plain')
      // Shared conversation pages ask search engines not to list them.
      const robotsRule = result.headers.get('x-robots-tag')
      if (robotsRule) res.setHeader('X-Robots-Tag', robotsRule)
      return res.writeHead(result.status).end(await result.text())
    } catch {
      return stop(502)
    }
  }
}

function forwardedCookies(cookieHeader = '', names) {
  const kept = []
  for (const cookieName of names) {
    const pattern =
      new RegExp(`(?:^|;\\s*)${cookieName}=(${COOKIE_VALUE_PATTERN})(?:;|$)`)
    const value = pattern.exec(cookieHeader)?.[1]
    if (value) kept.push(cookieName + '=' + value)
  }
  return kept.join('; ')
}

// '?code=...' with only the named parameters, or '' when there are none.
function forwardedQuery(requestUrl, names) {
  if (!names) return ''
  const receivedQuery = new URL(requestUrl, upstream).searchParams
  const keptQuery = new URLSearchParams()
  for (const parameterName of names) {
    const value = receivedQuery.get(parameterName)
    if (value && value.length <= MAX_QUERY_VALUE_LENGTH) {
      keptQuery.set(parameterName, value)
    }
  }
  const queryText = keptQuery.toString()
  return queryText ? '?' + queryText : ''
}
