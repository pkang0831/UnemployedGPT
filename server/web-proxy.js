const upstream = 'https://unemployedgpt-production.up.railway.app'
const routes = {
  invite: ['GET', '/'],
  join: ['POST', '/join', 'application/x-www-form-urlencoded', 512],
  status: ['GET', '/api/status'],
  chat: ['POST', '/api/chat', 'application/json', 65536]
}

// Preserve the browser's host-only session. Never forward unrelated cookies,
// authorization headers, user-supplied URLs or arbitrary redirect targets.
export function endpoint(name, fetchImpl = fetch) {
  const [method, path, type, limit] = routes[name]
  return async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store')
    const stop = code => res.writeHead(code).end()
    if (req.method !== method) return stop(405)
    if (req.headers['sec-fetch-site'] === 'cross-site' && name !== 'invite') return stop(403)
    const headers = {}
    const session = /(?:^|;\s*)__Host-beta=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')
    if (session && name !== 'join') headers.cookie = '__Host-beta=' + session[1]
    let body
    try {
      if (type) {
        if (!req.headers.host || req.headers.origin !== 'https://' + req.headers.host) return stop(403)
        if (req.headers['content-type']?.split(';')[0] !== type) return stop(415)
        const chunks = []
        let length = 0
        for await (const chunk of req) {
          length += chunk.length
          if (length > limit) return stop(413)
          chunks.push(chunk)
        }
        body = Buffer.concat(chunks)
        headers.origin = upstream
        headers['content-type'] = type
      }
      const result = await fetchImpl(upstream + path, {
        method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(17500)
      })
      if (name === 'join' && result.status === 303) {
        const cookie = result.headers.get('set-cookie')
        if (!cookie?.startsWith('__Host-beta=')) return stop(502)
        res.setHeader('Set-Cookie', cookie)
        res.setHeader('Location', '/')
        return stop(303)
      }
      if (name === 'invite' && result.ok && session) {
        const html = await result.text()
        if (html.includes('src="main.js"')) {
          res.setHeader('Location', '/')
          return stop(303)
        }
        res.setHeader('Content-Type', 'text/html; charset=utf-8')
        return res.writeHead(result.status).end(html)
      }
      res.setHeader('Content-Type', result.headers.get('content-type') || 'text/plain')
      return res.writeHead(result.status).end(await result.text())
    } catch {
      return stop(502)
    }
  }
}
