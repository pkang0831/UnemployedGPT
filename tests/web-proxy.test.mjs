import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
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
