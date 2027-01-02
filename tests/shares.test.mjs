import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { Readable } from 'node:stream'
import { createAuth } from '../server/auth.js'
import {
  createShares, escapeHtml, SHARE_DAYS, SHARES_PER_VISITOR_PER_HOUR
} from '../server/shares.js'
import { fakeSupabase, USER_ID } from './supabase-fake.mjs'

// Share links (server/shares.js): making one, its public page and deleting
// it. See docs/sharing.md.

const NOW = Date.parse('2027-01-02T12:00:00.000Z')
const SITE = 'https://unemployedgpt.example'
const VISITOR_ID = 'f'.repeat(64)
const sha256 = text => createHash('sha256').update(text).digest('hex')

function sharedTurn(overrides = {}) {
  return {
    prompt: 'Can you do my taxes?',
    reply: 'I can do your taxes the way I do everything: later.',
    generator: 'claude',
    personaId: 'lazy',
    moodId: 'unemployed',
    ...overrides
  }
}

function bootShares() {
  const clock = { now: NOW }
  const supabaseFake = fakeSupabase({ now: () => clock.now })
  const logLines = []
  const auth =
    createAuth({ supabase: supabaseFake.client, siteOrigin: SITE, now: () => 0 })
  // Two servers with one Supabase; call uses the first unless told otherwise.
  const servers = [0, 1].map(() => createShares({
    supabase: supabaseFake.client, auth, siteOrigin: SITE,
    now: () => clock.now, log: line => logLines.push(line)
  }))

  async function call(method, path, options = {}) {
    const { body, loggedIn = false, visitorId = VISITOR_ID, server = 0 } = options
    const shares = servers[server]
    const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    request.method = method
    request.url = path
    const cookies = []
    if (visitorId) cookies.push('__Host-visitor=' + visitorId)
    if (loggedIn) cookies.push('__Host-session=' + supabaseFake.seedSession())
    request.headers = { 'content-type': 'application/json', cookie: cookies.join('; ') }
    const response = {
      headers: {},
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
      end(data) {
        this.body = data
        this.writableEnded = true
      }
    }
    const pathOnly = path.split('?')[0]
    assert.ok(shares.handles(pathOnly))
    await shares.handle(request, response, pathOnly)
    const isJson = response.headers['content-type']?.startsWith('application/json')
    return {
      status: response.statusCode,
      headers: response.headers,
      body: isJson ? JSON.parse(response.body) : response.body
    }
  }

  const create = (share, options) =>
    call('POST', '/api/shares/create', { body: JSON.stringify(share), ...options })

  return { call, create, supabaseFake, clock, logLines }
}

describe('making a share link', () => {
  test('a reply becomes a link with a delete key; only its hash is stored',
    async () => {
      const { create, supabaseFake, logLines } = bootShares()
      const answer = await create(
        { scope: 'reply', language: 'en', turns: [sharedTurn()] }, { loggedIn: true })

      assert.equal(answer.status, 200)
      const { shareId, url, deleteKey, expiresAt } = answer.body
      assert.match(shareId, /^[A-Za-z0-9_-]{12}$/)
      assert.equal(url, `${SITE}/s/${shareId}`)
      assert.match(deleteKey, /^[a-f0-9]{64}$/)
      assert.equal(Date.parse(expiresAt), NOW + SHARE_DAYS * 24 * 60 * 60 * 1000)
      const row = supabaseFake.shares.get(shareId)
      assert.equal(row.delete_key_hash, sha256(deleteKey))
      assert.equal(row.creator_visitor_key, sha256(VISITOR_ID))
      assert.equal(row.creator_user_id, USER_ID)
      assert.deepEqual(row.turns, [sharedTurn()])
      assert.ok(!JSON.stringify(logLines).includes('taxes'), 'no text in the log')
    })

  test('ten long Korean turns fit, within the saved-turn limits', async () => {
    const { create } = bootShares()
    const koreanTurn = sharedTurn({ prompt: '가'.repeat(1000), reply: '나'.repeat(2000) })
    const turns = Array.from({ length: 10 }, () => koreanTurn)
    const body = JSON.stringify({ scope: 'chat', language: 'ko', turns })
    assert.ok(Buffer.byteLength(body) > 90_000, 'about 90 KB of UTF-8')
    assert.equal((await create({ scope: 'chat', language: 'ko', turns })).status, 200)
  })

  test('a chat link takes up to 10 turns; a reply link exactly one', async () => {
    const { create } = bootShares()
    const statusFor = async (scope, count) => {
      const turns = Array.from({ length: count }, () => sharedTurn())
      return (await create({ scope, language: 'en', turns })).status
    }
    assert.equal(await statusFor('chat', 10), 200)
    assert.equal(await statusFor('chat', 11), 400)
    assert.equal(await statusFor('reply', 2), 400)
  })

  test('unknown fields, wrong ids, empty or too long text are refused', async () => {
    const { create, supabaseFake } = bootShares()
    const refused = [
      { scope: 'reply', language: 'en', turns: [sharedTurn({ personaId: 'boss' })] },
      { scope: 'reply', language: 'fr', turns: [sharedTurn()] },
      { scope: 'reply', language: 'en', turns: [sharedTurn({ reply: ' ' })] },
      { scope: 'reply', language: 'en',
        turns: [sharedTurn({ prompt: 'x'.repeat(1001) })] },
      { scope: 'reply', language: 'en', turns: [{ ...sharedTurn(), vote: 'funny' }] },
      { scope: 'reply', language: 'en', turns: [sharedTurn()], extra: 1 }
    ]
    for (const share of refused) {
      assert.equal((await create(share)).status, 400, JSON.stringify(share))
    }
    assert.equal(supabaseFake.shares.size, 0)
  })

  test('serious-mode text is never shared', async () => {
    const { create, supabaseFake } = bootShares()
    const answer = await create({ scope: 'reply', language: 'en',
      turns: [sharedTurn({ prompt: 'i want to die' })] })
    assert.deepEqual(answer.body, { status: 'error', code: 'serious_content' })
    assert.equal(supabaseFake.shares.size, 0)
  })

  test(`a browser makes at most ${SHARES_PER_VISITOR_PER_HOUR} links an hour`,
    async () => {
    const { create, call, clock } = bootShares()
    const share = { scope: 'reply', language: 'en', turns: [sharedTurn()] }
    for (let made = 0; made < SHARES_PER_VISITOR_PER_HOUR - 1; made++) {
      assert.equal((await create(share)).status, 200)
    }
    // Deleting a link does not give it back.
    const last = await create(share)
    const { shareId, deleteKey } = last.body
    await call('POST', '/api/shares/delete',
      { body: JSON.stringify({ shareId, deleteKey }) })
    // Counted in Supabase, so the other server refuses too.
    const onOtherServer = await call('POST', '/api/shares/create',
      { body: JSON.stringify(share), server: 1 })
    assert.equal(onOtherServer.status, 429)
    assert.deepEqual(onOtherServer.body, { status: 'error', code: 'rate_limited' })
    assert.equal((await create(share)).status, 429)
    assert.equal((await create(share, { visitorId: 'b'.repeat(64) })).status, 200)
    clock.now += 30 * 60 * 1000
    assert.equal((await create(share)).status, 429)
    clock.now += 30 * 60 * 1000
    assert.equal((await create(share)).status, 200)
    })

  test('expired links are cleaned up at most once a day', async () => {
    const { create, supabaseFake, clock } = bootShares()
    const share = { scope: 'reply', language: 'en', turns: [sharedTurn()] }
    await create(share)
    await create(share)
    assert.equal(supabaseFake.counts.shareCleanups, 1)
    clock.now += 24 * 60 * 60 * 1000
    await create(share)
    assert.equal(supabaseFake.counts.shareCleanups, 2)
  })
})

describe('the shared page', () => {
  async function makeAndOpen(turns, language = 'en') {
    const booted = bootShares()
    const made = await booted.create({ scope: 'chat', language, turns })
    const page = await booted.call('GET', `/api/shares/page?id=${made.body.shareId}`)
    return { ...booted, made, page }
  }

  test('shows the turns escaped, with link previews and no indexing', async () => {
    const { made, page } = await makeAndOpen([sharedTurn({
      prompt: 'Is <script>alert(1)</script> a good idea?',
      reply: 'Only if "nothing" is a plan.',
      moodId: 'wtf'
    })])

    assert.equal(page.status, 200)
    assert.equal(page.headers['x-robots-tag'], 'noindex')
    assert.ok(!page.body.includes('<script>alert(1)</script>'))
    const escapedQuestion = 'Is &lt;script&gt;alert(1)&lt;/script&gt; a good idea?'
    assert.ok(page.body.includes(escapedQuestion))
    assert.ok(page.body.includes('<meta name="robots" content="noindex">'))
    const description = 'Only if &quot;nothing&quot; is a plan.'
    assert.ok(page.body.includes(
      `<meta property="og:description" content="${description}">`))
    assert.ok(page.body.includes(`<meta property="og:image" content="${SITE}/og.png">`))
    assert.ok(page.body.includes(`href="/?s=${made.body.shareId}"`), 'Ask it yourself')
    assert.ok(page.body.includes('ChatWTF'), 'the name that answered')
    assert.ok(page.body.includes('src="/share-page.js"'))
  })

  test('a Korean share gets a Korean page', async () => {
    const { page } = await makeAndOpen([sharedTurn()], 'ko')
    assert.ok(page.body.includes('<html lang="ko">'))
    assert.ok(page.body.includes('나도 물어보기'))
  })

  test('a missing, malformed or expired link shows "gone" with 404', async () => {
    const { call, clock, made } = await makeAndOpen([sharedTurn()])
    assert.equal((await call('GET', '/api/shares/page?id=AAAAAAAAAAAA')).status, 404)
    assert.equal((await call('GET', '/api/shares/page?id=../../etc')).status, 404)
    clock.now += (SHARE_DAYS + 1) * 24 * 60 * 60 * 1000
    const expired = await call('GET', `/api/shares/page?id=${made.body.shareId}`)
    assert.equal(expired.status, 404)
    assert.ok(expired.body.includes('This share is gone'))
  })
})

describe('deleting a share link', () => {
  test('only the delete key deletes it', async () => {
    const { create, call, supabaseFake } = bootShares()
    const made = await create({ scope: 'reply', language: 'en', turns: [sharedTurn()] })
    const { shareId, deleteKey } = made.body

    const wrongKey = await call('POST', '/api/shares/delete',
      { body: JSON.stringify({ shareId, deleteKey: 'a'.repeat(64) }) })
    assert.equal(wrongKey.status, 404)
    assert.equal(supabaseFake.shares.size, 1)

    const rightKey = await call('POST', '/api/shares/delete',
      { body: JSON.stringify({ shareId, deleteKey }) })
    assert.deepEqual(rightKey.body, { status: 'ok' })
    // The turns are gone; who made it stays, so past attribution holds.
    const row = supabaseFake.shares.get(shareId)
    assert.equal(row.turns, null)
    assert.ok(row.deleted_at)
    assert.equal(row.creator_visitor_key, sha256(VISITOR_ID))
    const page = await call('GET', `/api/shares/page?id=${shareId}`)
    assert.equal(page.status, 404)
    const again = await call('POST', '/api/shares/delete',
      { body: JSON.stringify({ shareId, deleteKey }) })
    assert.equal(again.status, 404)
  })
})

describe('sharing config', () => {
  const vercelUrl = new URL('../vercel.json', import.meta.url)
  const vercelConfig = JSON.parse(readFileSync(vercelUrl))

  test('/s/<id> reaches the share page; old invite links go home', () => {
    assert.ok(vercelConfig.rewrites.some(rewrite =>
      rewrite.source === '/s/:id' && rewrite.destination === '/api/shares/page?id=:id'))
    assert.ok(vercelConfig.redirects.some(redirect =>
      redirect.source === '/api/invite' && redirect.destination === '/'))
  })

  test('HTML escaping covers the five special characters', () => {
    assert.equal(escapeHtml(`<a href="x" title='y'>&</a>`),
      '&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;')
  })
})

// ---- In the app ------------------------------------------------------------

describe('share links in the app', () => {
  const LINK = 'https://unemployedgpt.example/s/AbCdEfGhIjKl'

  async function bootHosted({ sharing, navigator = {}, search = '', clipboard } = {}) {
    const { bootApp } = await import('./harness.mjs')
    const createRequests = []
    const sharingClient = sharing ?? {
      createShareLink: async share => {
        createRequests.push(structuredClone(share))
        return {
          shareId: 'AbCdEfGhIjKl', url: LINK, deleteKey: 'k'.repeat(64),
          expiresAt: '2099-01-01T00:00:00.000Z'
        }
      }
    }
    const batches = []
    const replacements = []
    const storage = new Map()
    const app = bootApp({
      storage,
      sharing: sharingClient,
      account: {
        fetchAccount: async () =>
          ({ login: true, email: null, creditsNanoUsd: null, creditsForSale: false }),
        fetchHistory: async () => [],
        saveHistory: async () => true
      },
      analytics: {
        sendEvents: async events => {
          batches.push(structuredClone(events))
          return true
        },
        browserAsksNotToTrack: false
      },
      browserWindow: {
        location: { search, pathname: '/', hostname: 'unemployedgpt.example',
          origin: 'https://unemployedgpt.example' },
        history: { replaceState: (data, unused, url) => replacements.push(url) },
        navigator: { clipboard, ...navigator }
      }
    })
    await app.waitForAccount()
    const sentEvents = () => {
      app.setTabHidden(true)
      app.setTabHidden(false)
      return batches.flat()
    }
    return { app, createRequests, storage, sentEvents, replacements }
  }

  const settle = () => new Promise(resolve => setImmediate(resolve))

  test('a saved reply can be shared as a link; a temporary one cannot', async () => {
    const { app } = await bootHosted()
    await app.send('do my homework')
    app.shareLatestReply()
    assert.ok(app.buttonTitles().includes('Share a link'))

    const temporary = await bootHosted()
    temporary.app.toggleTemporaryChat()
    await temporary.app.send('do my homework')
    temporary.app.shareLatestReply()
    assert.ok(!temporary.app.buttonTitles().includes('Share a link'))
  })

  test('"This reply" sends only that turn\'s five fields and opens the share sheet',
    async () => {
      const shared = []
      const { app, createRequests, storage, sentEvents } = await bootHosted({
        navigator: { share: async data => { shared.push(data) } }
      })
      await app.send('do my homework')
      app.shareLatestReply()
      app.clickButton('Share a link')
      assert.ok(!app.buttonTitles().includes('The whole chat (up to 10)'),
        'one saved turn: no whole-chat choice')
      await app.clickButton('This reply')
      await settle()

      assert.equal(createRequests.length, 1)
      const [request] = createRequests
      assert.equal(request.scope, 'reply')
      assert.deepEqual(Object.keys(request.turns[0]).sort(),
        ['generator', 'moodId', 'personaId', 'prompt', 'reply'])
      assert.equal(request.turns[0].prompt, 'do my homework')
      assert.deepEqual(shared, [{ url: LINK }])
      const keys = JSON.parse(storage.get('unemployedgpt.shares.v1'))
      assert.equal(keys[0].shareId, 'AbCdEfGhIjKl')
      const types = sentEvents().map(event => event.eventType)
      assert.ok(types.includes('share_link_created'))
      assert.ok(types.includes('share_completed'))
    })

  test('without a share sheet the link is copied, which is not counted as shared',
    async () => {
      const copied = []
      const { app, sentEvents } = await bootHosted({
        clipboard: { writeText: async text => { copied.push(text) } }
      })
      await app.send('do my homework')
      app.shareLatestReply()
      app.clickButton('Share a link')
      await app.clickButton('This reply')

      assert.deepEqual(copied, [LINK])
      assert.equal(app.toast(), 'Link copied.')
      const types = sentEvents().map(event => event.eventType)
      assert.ok(types.includes('share_link_copied'))
      assert.ok(!types.includes('share_completed'))
    })

  test('"The whole chat" sends the chat\'s saved turns, oldest first', async () => {
    const { app, createRequests } = await bootHosted({
      clipboard: { writeText: async () => {} }
    })
    await app.send('first question')
    app.advanceClock(60_000)
    await app.send('second question')
    app.shareLatestReply()
    app.clickButton('Share a link')
    await app.clickButton('The whole chat (up to 10)')

    assert.equal(createRequests[0].scope, 'chat')
    assert.deepEqual(createRequests[0].turns.map(turn => turn.prompt),
      ['first question', 'second question'])
  })

  test('a refused share says why', async () => {
    const { app } = await bootHosted({
      sharing: { createShareLink: async () => ({ code: 'serious_content' }) }
    })
    await app.send('do my homework')
    app.shareLatestReply()
    app.clickButton('Share a link')
    await app.clickButton('This reply')
    assert.equal(app.toast(), "This conversation can't be shared.")
  })

  test('"Ask it yourself" from a share page: the landing names the share', async () => {
    const { sentEvents, replacements } = await bootHosted({ search: '?s=AbCdEfGhIjKl' })
    const landing = sentEvents().find(event => event.eventType === 'landing_viewed')
    assert.equal(landing.properties.shareId, 'AbCdEfGhIjKl')
    assert.equal(landing.properties.page, 'app')
    assert.deepEqual(replacements, ['/'])
  })
})

describe('sharing is described truthfully', () => {
  const privacyUrl = new URL('../dist/privacy.html', import.meta.url)
  const privacyPage = readFileSync(privacyUrl, 'utf8')

  test('the privacy page names share links, their keeping time and deletion', () => {
    assert.ok(privacyPage.includes('<h2>Share links</h2>'))
    assert.ok(privacyPage.includes('<h2>공유 링크</h2>'))
    assert.ok(privacyPage.includes(`deleted\nafter ${SHARE_DAYS} days`))
    assert.ok(privacyPage.includes(`대화는 ${SHARE_DAYS}일 뒤 지워지고`))
    assert.ok(privacyPage.includes('for 400 days, like the usage stats'))
  })

  test('the link preview image is a 1200 × 630 PNG', () => {
    const image = readFileSync(new URL('../dist/og.png', import.meta.url))
    assert.equal(image.subarray(1, 4).toString(), 'PNG')
    assert.equal(image.readUInt32BE(16), 1200)
    assert.equal(image.readUInt32BE(20), 630)
  })
})
