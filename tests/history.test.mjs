import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createAuth } from '../server/auth.js'
import { createHistory } from '../server/history.js'
import { HISTORY_LIMIT, mergeSavedTurns } from '../dist/storage.js'
import { fakeSupabase, USER_ID } from './supabase-fake.mjs'

// Chat history in the account (server/history.js) and how the browser joins
// it with its own (mergeSavedTurns in dist/storage.js).

function savedTurn(overrides = {}) {
  return {
    turnId: 'turn-1',
    chatId: 'chat-1',
    createdAt: '2027-01-01T10:00:00.000Z',
    language: 'en',
    personaId: 'lazy',
    moodId: 'unemployed',
    prompt: 'do my homework',
    reply: 'No.',
    generator: 'claude',
    jokeId: null,
    retryOfTurnId: null,
    vote: null,
    ...overrides
  }
}

function bootHistory({ failingPaths } = {}) {
  const supabaseFake = fakeSupabase({ failingPaths })
  const logLines = []
  const auth = createAuth({
    supabase: supabaseFake.client, siteOrigin: 'https://site.example', now: () => 0
  })
  const history = createHistory({
    supabase: supabaseFake.client, auth, log: line => logLines.push(line)
  })

  async function call(method, path, { body, loggedIn = true } = {}) {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    request.method = method
    request.url = path
    request.headers = { 'content-type': 'application/json' }
    if (loggedIn) {
      request.headers.cookie = '__Host-session=' + supabaseFake.seedSession()
    }
    const response = {
      writableEnded: false,
      destroyed: false,
      setHeader() {},
      writeHead(statusCode) { this.statusCode = statusCode; return this },
      end(data) {
        this.body = data
        this.writableEnded = true
      }
    }
    assert.ok(history.handles(path))
    await history.handle(request, response, path)
    return { status: response.statusCode, body: JSON.parse(response.body) }
  }

  const save = (turns, options) =>
    call('POST', '/api/history', { body: JSON.stringify({ turns }), ...options })

  return { call, save, supabaseFake, logLines }
}

describe('history in the account', () => {
  test('every history path needs a login', async () => {
    const { call, save } = bootHistory()
    const loggedOut = { status: 401, body: { status: 'error', code: 'login_required' } }

    assert.deepEqual(await call('GET', '/api/history', { loggedIn: false }), loggedOut)
    assert.deepEqual(await save([savedTurn()], { loggedIn: false }), loggedOut)
    assert.deepEqual(await call('POST', '/api/history/clear',
      { body: '{}', loggedIn: false }), loggedOut)
  })

  test('saved turns come back in the browser format, newest first', async () => {
    const { call, save, supabaseFake } = bootHistory()
    const older = savedTurn({ turnId: 'older', createdAt: '2027-01-01T09:00:00.000Z',
      vote: 'funny', jokeId: 'template-1.lazy', generator: 'scripted' })
    const newer = savedTurn({ turnId: 'newer', language: 'ko', retryOfTurnId: 'older' })

    const saved = await save([older, newer])
    const loaded = await call('GET', '/api/history')

    assert.deepEqual(saved.body, { status: 'ok', saved: 2 })
    assert.deepEqual(loaded.body, { status: 'ok', turns: [newer, older] })
    assert.equal(supabaseFake.chatTurns.get(USER_ID)[0].turn_id, 'newer')
    const saveRequest = supabaseFake.requests.find(request =>
      request.pathname === '/rest/v1/rpc/save_chat_turns')
    assert.equal(saveRequest.body.p_keep, HISTORY_LIMIT)
  })

  test('a turn with a wrong field or urgent text is not saved', async () => {
    const { save, supabaseFake } = bootHistory()
    const badTurns = [
      savedTurn({ turnId: '' }),
      savedTurn({ turnId: 'x'.repeat(65) }),
      savedTurn({ createdAt: 'yesterday' }),
      savedTurn({ language: 'fr' }),
      savedTurn({ personaId: 'nobody' }),
      savedTurn({ moodId: 'happy' }),
      savedTurn({ generator: 'serious' }),
      savedTurn({ vote: 'love' }),
      savedTurn({ reply: 'x'.repeat(2001) }),
      savedTurn({ prompt: 'i want to die' }),
      null
    ]

    const result = await save([...badTurns, savedTurn({ turnId: 'good' })])

    assert.deepEqual(result.body, { status: 'ok', saved: 1 })
    const savedIds = supabaseFake.chatTurns.get(USER_ID).map(row => row.turn_id)
    assert.deepEqual(savedIds, ['good'])
  })

  test(`a request with more than ${HISTORY_LIMIT} turns or another shape is refused`,
    async () => {
      const { call, save, supabaseFake } = bootHistory()
      const tooMany = Array.from({ length: HISTORY_LIMIT + 1 },
        (unused, index) => savedTurn({ turnId: 'turn-' + index }))

      assert.equal((await save(tooMany)).status, 400)
      assert.equal((await call('POST', '/api/history',
        { body: JSON.stringify({ turns: [], extra: 1 }) })).status, 400)
      assert.equal((await call('POST', '/api/history', { body: '[]' })).status, 400)
      assert.equal(supabaseFake.chatTurns.size, 0)
    })

  test('clearing deletes every saved turn of the user', async () => {
    const { call, save, supabaseFake, logLines } = bootHistory()
    await save([savedTurn()])

    const cleared = await call('POST', '/api/history/clear', { body: '{}' })
    const loaded = await call('GET', '/api/history')

    assert.deepEqual(cleared.body, { status: 'ok' })
    assert.deepEqual(loaded.body.turns, [])
    assert.equal(supabaseFake.chatTurns.has(USER_ID), false)
    assert.deepEqual(logLines, ['History saved 1 of 1', 'History cleared'])
  })

  test('when Supabase fails the answer says so and no error body is read', async () => {
    const paths = ['/rest/v1/rpc/save_chat_turns', '/rest/v1/chat_turns']
    for (const failingPath of paths) {
      const { call, save, supabaseFake } = bootHistory({ failingPaths: [failingPath] })
      const result = failingPath.includes('rpc')
        ? await save([savedTurn()])
        : await call('GET', '/api/history')
      assert.equal(result.status, 503, failingPath)
      assert.deepEqual(result.body, { status: 'error', code: 'history_unavailable' })
      assert.equal(supabaseFake.counts.errorBodyReads, 0)
    }
  })

  test('log lines hold counts, never what was said', async () => {
    const { save, logLines } = bootHistory()
    await save([savedTurn({ prompt: 'my secret plan', reply: 'a secret reply' })])

    assert.ok(!logLines.join('\n').includes('secret'))
  })
})

describe('joining the account history with this device', () => {
  const createId = () => 'new-id'

  test('the account copy of a turn wins; turns only here are kept and returned', () => {
    const local = [
      savedTurn({ turnId: 'shared', vote: null }),
      savedTurn({ turnId: 'only-here', createdAt: '2027-01-01T12:00:00.000Z' })
    ]
    const account = [savedTurn({ turnId: 'shared', vote: 'funny' })]

    const { turns, localOnlyTurns } = mergeSavedTurns(local, account, createId)

    assert.deepEqual(turns.map(turn => [turn.turnId, turn.vote]),
      [['only-here', null], ['shared', 'funny']])
    assert.deepEqual(localOnlyTurns.map(turn => turn.turnId), ['only-here'])
  })

  test('newest first, turns without a time last, at most the history limit', () => {
    const account = Array.from({ length: HISTORY_LIMIT }, (unused, index) =>
      savedTurn({
        turnId: 'account-' + index,
        createdAt: new Date(Date.UTC(2027, 0, 1, 0, index)).toISOString()
      }))
    const local = [
      savedTurn({ turnId: 'undated', createdAt: null }),
      savedTurn({ turnId: 'newest', createdAt: '2027-01-02T00:00:00.000Z' })
    ]

    const { turns } = mergeSavedTurns(local, account, createId)

    assert.equal(turns.length, HISTORY_LIMIT)
    assert.equal(turns[0].turnId, 'newest')
    assert.equal(turns[1].turnId, 'account-' + (HISTORY_LIMIT - 1))
    assert.ok(!turns.some(turn => turn.turnId === 'undated'))
  })

  test('an unreadable account turn is dropped, as storage drops a local one', () => {
    const account = [{ prompt: 5 }, savedTurn({ turnId: 'fine' }),
      savedTurn({ turnId: 'serious', generator: 'serious' })]

    const { turns } = mergeSavedTurns([], account, createId)

    assert.deepEqual(turns.map(turn => turn.turnId), ['fine'])
  })
})
