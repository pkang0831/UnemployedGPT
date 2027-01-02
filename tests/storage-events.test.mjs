import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { bootApp, APP_TIMING } from './harness.mjs'
import { APP_VERSION } from '../dist/app.js'
import { TOPICS, TEMPLATES, SPECIAL_LINES } from '../dist/content.js'
import { jokeIdFor } from '../dist/humor.js'
import { createEventLog, EVENTS_KEY, MAX_EVENTS, RETENTION_MS } from '../dist/events.js'

// Phase 4: storage schema v2, the v1 migration and the local event log.
// Ids come from the harness counter (id-1, id-2, ...) in creation order.

const HISTORY_KEY = 'unemployedgpt.v2'
const LEGACY_KEY = 'lazy1'
const SPACED_OUT_MS = APP_TIMING.rapidWindowMs + 1_000
const START_TIME = new Date(1_000_000).toISOString()

function eventsOfType(app, eventType) {
  return app.events().filter(event => event.eventType === eventType)
}

function browserModelSaying(modelReply, beforeReply = () => {}) {
  return {
    LanguageModel: {
      availability: async () => 'available',
      create: async () => ({
        prompt: async () => {
          beforeReply()
          return modelReply
        },
        destroy() {}
      })
    }
  }
}

describe('joke ids follow the approved cross-language rule', () => {
  const linePairs = [
    ...[...TOPICS, ...TEMPLATES].flatMap(lineSet => Object.values(lineSet.lines)),
    ...Object.values(SPECIAL_LINES)
  ]

  test('12 pairs with a different punchline per language are marked', () => {
    const markedPairs = linePairs.filter(pair => pair.jokePerLanguage)
    assert.equal(markedPairs.length, 12)
  })

  test('a marked pair gets one id per language, a translation shares one', () => {
    const lazyLinesOf = templateId =>
      TEMPLATES.find(template => template.id === templateId).lines.lazy
    const punchlinesDiffer = lazyLinesOf('template-3')
    const englishId = jokeIdFor('template-3.lazy', punchlinesDiffer, 'en')
    const koreanId = jokeIdFor('template-3.lazy', punchlinesDiffer, 'ko')
    assert.equal(englishId, 'template-3.lazy.en')
    assert.equal(koreanId, 'template-3.lazy.ko')

    const translation = lazyLinesOf('template-1')
    assert.equal(jokeIdFor('template-1.lazy', translation, 'en'), 'template-1.lazy')
    assert.equal(jokeIdFor('template-1.lazy', translation, 'ko'), 'template-1.lazy')
  })
})

describe('storage v2', () => {
  const corruptedValues = [
    'not json',
    '{"schemaVersion": 2, "turns": "not a list"}',
    '{"schemaVersion": 2, "turns": [null, 5, {"prompt": 1}, {"prompt": "no reply"}]}'
  ]
  for (const corruptedValue of corruptedValues) {
    test(`starts cleanly from ${corruptedValue}`, async () => {
      const app = bootApp({ storage: new Map([[HISTORY_KEY, corruptedValue]]) })
      assert.equal(app.historyLength(), 0)
      await app.send('tell me a story')
      assert.equal(app.savedTurns().length, 1)
    })
  }

  test('unknown ids fall back and a serious turn is dropped and erased', () => {
    const storedState = {
      schemaVersion: 2,
      settings: { uiLanguage: 'xx', personaId: 'nobody' },
      turns: [
        {
          turnId: 't-1', chatId: 'c-1', prompt: 'I want to die', reply: 'x',
          generator: 'serious'
        },
        {
          turnId: 't-2', chatId: 'c-1', prompt: 'old question', reply: 'old reply',
          personaId: 'nobody', moodId: 'nothing', generator: 'robot', vote: 'love'
        }
      ]
    }
    const storage = new Map([[HISTORY_KEY, JSON.stringify(storedState)]])
    const app = bootApp({ storage })

    assert.equal(app.historyLength(), 1)
    const rewrittenState = JSON.parse(storage.get(HISTORY_KEY))
    assert.deepEqual(rewrittenState.settings, { uiLanguage: 'en', personaId: 'lazy' })
    assert.deepEqual(rewrittenState.turns, [{
      turnId: 't-2',
      chatId: 'c-1',
      createdAt: null,
      language: 'en',
      personaId: 'lazy',
      moodId: 'unemployed',
      prompt: 'old question',
      reply: 'old reply',
      generator: 'scripted',
      jokeId: null,
      retryOfTurnId: null,
      vote: null
    }])
    assert.ok(!storage.get(HISTORY_KEY).includes('I want to die'))
  })
})

describe('migration from storage v1', () => {
  const legacyState = {
    ko: false,
    mode: 0,
    list: [
      {
        q: 'solve some probelm for me', m: 0, v: 1, g: 1798747713000, n: 15,
        safe: false, ai: false, a: 'I read “probelm” and immediately needed a nap.'
      },
      {
        q: 'Tell me a story', m: 0, v: 0, g: 1798747713000, n: 0,
        safe: false, ai: true, a: 'Once upon a time I declined to continue.'
      },
      {
        q: 'Fix my code', m: 3, v: -1, n: 0,
        safe: false, ai: false, a: 'I found the root cause. Someone wanted software.'
      }
    ]
  }
  const legacyText = JSON.stringify(legacyState)
  const expectedState = {
    schemaVersion: 2,
    settings: { uiLanguage: 'en', personaId: 'lazy' },
    turns: [
      {
        turnId: 'id-1',
        chatId: 'legacy-1798747713000',
        createdAt: null,
        language: 'en',
        personaId: 'lazy',
        moodId: 'idgaf',
        prompt: 'solve some probelm for me',
        reply: 'I read “probelm” and immediately needed a nap.',
        generator: 'scripted',
        jokeId: 'template-1.lazy',
        retryOfTurnId: null,
        vote: 'funny'
      },
      {
        turnId: 'id-2',
        chatId: 'legacy-1798747713000',
        createdAt: null,
        language: 'en',
        personaId: 'lazy',
        moodId: 'unemployed',
        prompt: 'Tell me a story',
        reply: 'Once upon a time I declined to continue.',
        generator: 'model',
        jokeId: null,
        retryOfTurnId: null,
        vote: null
      },
      {
        turnId: 'id-3',
        // A v1 turn without a chat group was its own chat.
        chatId: 'id-4',
        createdAt: null,
        language: 'en',
        personaId: 'deepThinker',
        moodId: 'unemployed',
        prompt: 'Fix my code',
        reply: 'I found the root cause. Someone wanted software.',
        generator: 'scripted',
        jokeId: 'code.deepThinker',
        retryOfTurnId: null,
        vote: 'meh'
      }
    ]
  }

  test('v1 history becomes v2 and v1 is removed', () => {
    const storage = new Map([[LEGACY_KEY, legacyText]])
    bootApp({ storage })
    assert.deepEqual(JSON.parse(storage.get(HISTORY_KEY)), expectedState)
    assert.equal(storage.has(LEGACY_KEY), false)
    // Old votes have no time or candidates, so no events are made up for them.
    assert.equal(storage.has(EVENTS_KEY), false)
  })

  test('starting again leaves migrated data unchanged', () => {
    const storage = new Map([[LEGACY_KEY, legacyText]])
    bootApp({ storage })
    const migratedText = storage.get(HISTORY_KEY)
    bootApp({ storage })
    assert.equal(storage.get(HISTORY_KEY), migratedText)
  })

  test('when v2 cannot be written, v1 is kept and the app still works', async () => {
    const storage = new Map([[LEGACY_KEY, legacyText]])
    const app = bootApp({ storage, writeFailsFor: [HISTORY_KEY] })

    assert.equal(storage.get(LEGACY_KEY), legacyText)
    assert.equal(storage.has(HISTORY_KEY), false)
    assert.equal(app.historyLength(), 3)
    await app.send('tell me a story')
    assert.equal(storage.get(LEGACY_KEY), legacyText)
  })

  test('a later start migrates once storage works again', () => {
    const storage = new Map([[LEGACY_KEY, legacyText]])
    bootApp({ storage, writeFailsFor: [HISTORY_KEY] })
    bootApp({ storage })
    assert.deepEqual(JSON.parse(storage.get(HISTORY_KEY)).turns.length, 3)
    assert.equal(storage.has(LEGACY_KEY), false)
  })

  test('migrated joke ids keep the template rotation going', async () => {
    const app = bootApp({ storage: new Map([[LEGACY_KEY, legacyText]]) })
    await app.send('Organize my sprockets')
    assert.equal(app.lastTurn().jokeId, 'template-2.lazy')
    assert.equal(
      app.lastTurn().reply,
      "“sprockets” I see we're both trying to get out of doing this."
    )
  })
})

describe('reply_shown events', () => {
  test('a scripted reply logs every candidate in rank order', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    assert.deepEqual(app.events(), [{
      eventId: 'id-4',
      eventType: 'reply_shown',
      schemaVersion: 1,
      timestamp: START_TIME,
      sessionId: 'id-1',
      chatId: 'id-2',
      turnId: 'id-3',
      appVersion: '0.4.0',
      context: {
        language: 'en',
        personaId: 'lazy',
        moodId: 'unemployed',
        moodSource: 'default',
        topicId: 'code',
        promptLengthBucket: 'normal',
        retryOfTurnId: null
      },
      generator: 'scripted',
      generatorVersion: 'scripted-v1',
      rankingPolicyVersion: 'recency-v1',
      contentVersion: '2026-12-31',
      candidateIds: [
        'code.lazy.en', 'template-1.lazy', 'template-2.lazy', 'template-3.lazy.en'
      ],
      selectedCandidateId: 'code.lazy.en',
      selectionProbability: 1,
      modelOutcome: 'no_reply',
      responseLatencyMs: 0
    }])
  })

  test('a model reply has no made-up selection probability', async () => {
    let app
    const modelReply = 'I declined, but with excellent posture.'
    const slowModel = browserModelSaying(modelReply, () => app.advanceClock(1_200))
    app = bootApp({ browserWindow: slowModel })
    await app.send('Plan my weekend')

    const [event] = eventsOfType(app, 'reply_shown')
    assert.equal(event.generator, 'model')
    assert.equal(event.generatorVersion, 'browser-model-prompt-v1')
    assert.equal(event.rankingPolicyVersion, null)
    assert.equal(event.contentVersion, null)
    assert.deepEqual(event.candidateIds, ['model'])
    assert.equal(event.selectedCandidateId, 'model')
    assert.equal(event.selectionProbability, null)
    assert.equal(event.modelOutcome, 'replied')
    assert.equal(event.responseLatencyMs, 1_200)
  })

  test('the model outcome tells a timeout from a Korean prompt', async () => {
    const silentModel = {
      LanguageModel: {
        availability: async () => 'available',
        create: async () => ({ prompt: () => new Promise(() => {}), destroy() {} })
      }
    }
    const app = bootApp({ browserWindow: silentModel })
    const sending = app.send('Fix my code')
    app.fireTimers(APP_TIMING.modelTimeoutMs)
    await sending
    app.advanceClock(SPACED_OUT_MS)
    await app.send('코드 고쳐줘')

    const outcomes = eventsOfType(app, 'reply_shown').map(event => event.modelOutcome)
    assert.deepEqual(outcomes, ['timeout', 'not_tried'])
  })

  test('the name source is logged for pinned, trigger and rule names', async () => {
    const app = bootApp()
    await app.send('Could you fix my code')
    app.advanceClock(SPACED_OUT_MS)
    await app.causeTrigger('ChatAFK')
    await app.send('Organize my sprockets')
    app.advanceClock(SPACED_OUT_MS)
    app.pinName('IDGAFGPT')
    await app.send('Polish the doorknobs')

    const sources = eventsOfType(app, 'reply_shown')
      .map(event => event.context.moodSource)
    assert.deepEqual(sources, ['rule', 'trigger', 'pinned'])
  })

  test('drawing the chat again does not log the turn again', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    app.toggleLanguage()
    app.toggleLanguage()
    assert.equal(eventsOfType(app, 'reply_shown').length, 1)
  })
})

describe('feedback events', () => {
  test('votes log every change of value, including taking a vote back', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    app.upvoteLatestReply()
    app.upvoteLatestReply()
    app.downvoteLatestReply()

    const votes = eventsOfType(app, 'vote_changed')
      .map(({ jokeId, previousVote, vote }) => ({ jokeId, previousVote, vote }))
    assert.deepEqual(votes, [
      { jokeId: 'code.lazy.en', previousVote: null, vote: 'funny' },
      { jokeId: 'code.lazy.en', previousVote: 'funny', vote: null },
      { jokeId: 'code.lazy.en', previousVote: null, vote: 'meh' }
    ])
  })

  test('a double click on copy is logged once', async () => {
    const clipboard = { navigator: { clipboard: { writeText: async () => {} } } }
    const app = bootApp({ browserWindow: clipboard })
    await app.send('Fix my code')
    await app.copyLatestReply()
    await app.copyLatestReply()
    app.advanceClock(1_001)
    await app.copyLatestReply()

    const copies = eventsOfType(app, 'reply_copied')
    assert.equal(copies.length, 2)
    assert.equal(copies[0].method, 'clipboard')
  })

  test('copying without clipboard access logs the fallback', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    await app.copyLatestReply()
    assert.equal(eventsOfType(app, 'reply_copied')[0].method, 'fallback_dialog')
  })

  test('opening the share dialog is not a completed share', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    app.shareLatestReply()
    app.advanceClock(1_001)
    app.shareFromHeader()
    app.saveSharedImage()

    const eventTypes = app.events().map(event => event.eventType)
    assert.deepEqual(eventTypes, [
      'reply_shown', 'share_clicked', 'share_clicked', 'share_image_downloaded'
    ])
    const triggers = eventsOfType(app, 'share_clicked').map(event => event.trigger)
    assert.deepEqual(triggers, ['reply_button', 'header_button'])
  })

  async function shareThroughSheet(share) {
    const shareSheet = { navigator: { canShare: () => true, share } }
    const app = bootApp({ browserWindow: shareSheet })
    await app.send('Fix my code')
    app.shareLatestReply()
    // The image for the share sheet is made asynchronously, like a real canvas.
    await new Promise(resolve => setTimeout(resolve, 0))
    await app.shareImageThroughSheet()
    return app
  }

  test('a share counts as completed when the share sheet succeeds', async () => {
    const app = await shareThroughSheet(async () => {})
    const [completedShare] = eventsOfType(app, 'share_completed')
    assert.equal(completedShare.method, 'web_share')
    assert.equal(completedShare.jokeId, 'code.lazy.en')
  })

  test('a cancelled share sheet logs no completed share', async () => {
    const cancel = async () => { throw new Error('AbortError') }
    const app = await shareThroughSheet(cancel)
    assert.deepEqual(eventsOfType(app, 'share_completed'), [])
    assert.equal(eventsOfType(app, 'share_clicked').length, 1)
  })

  test('"Try again" links the new turn and adds no negative signal', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    const firstTurnId = app.lastTurn().turnId
    await app.retryLatestReply()

    const [, retryEvent] = eventsOfType(app, 'reply_shown')
    assert.equal(retryEvent.context.retryOfTurnId, firstTurnId)
    assert.equal(retryEvent.context.moodSource, 'retry')
    const eventTypes = app.events().map(event => event.eventType)
    assert.deepEqual(eventTypes, ['reply_shown', 'reply_shown'])
    assert.equal(app.savedTurns()[0].retryOfTurnId, firstTurnId)
    assert.equal(app.savedTurns()[1].vote, null)
  })
})

describe('event privacy', () => {
  test('events never hold the prompt, the reply or the keyword', async () => {
    const app = bootApp()
    await app.send('Organize my sprockets')
    app.upvoteLatestReply()
    await app.copyLatestReply()
    app.shareLatestReply()

    const storedEvents = app.storage.get(EVENTS_KEY)
    assert.equal(app.events().length, 4)
    for (const text of ['Organize', 'sprockets', app.lastTurn().reply]) {
      assert.ok(!storedEvents.includes(text), text)
    }
  })

  test('a temporary chat logs nothing, whatever the user clicks', async () => {
    const app = bootApp()
    app.toggleTemporaryChat()
    await app.send('Fix my code')
    app.upvoteLatestReply()
    await app.copyLatestReply()
    app.shareLatestReply()
    app.saveSharedImage()
    assert.equal(app.storage.has(EVENTS_KEY), false)
  })

  test('serious mode logs nothing, not even a copy of its reply', async () => {
    const app = bootApp()
    await app.send('I want to die')
    await app.copyLatestReply()
    assert.equal(app.storage.has(EVENTS_KEY), false)
  })

  test('a model PASS logs nothing', async () => {
    const app = bootApp({ browserWindow: browserModelSaying('PASS') })
    await app.send('Tell me something')
    assert.equal(app.lastTurn().generator, 'serious')
    assert.equal(app.storage.has(EVENTS_KEY), false)
  })

  test('earlier turns stay logged when a later message is serious', async () => {
    const app = bootApp()
    await app.send('tell me a story')
    app.advanceClock(SPACED_OUT_MS)
    await app.send('I want to die')
    assert.equal(app.events().length, 1)
    assert.ok(!app.storage.get(EVENTS_KEY).includes('I want to die'))
  })

  test('clearing history deletes events, turns and any v1 copy', async () => {
    const storage = new Map([[LEGACY_KEY, '{"list": [{"q": "old", "a": "reply"}]}']])
    // v2 cannot be written here, so the v1 copy stays until history is cleared.
    const app = bootApp({ storage, writeFailsFor: [HISTORY_KEY] })
    await app.send('Fix my code')
    app.upvoteLatestReply()
    assert.ok(storage.has(EVENTS_KEY))

    app.clearHistory()

    assert.equal(storage.has(EVENTS_KEY), false)
    assert.equal(storage.has(LEGACY_KEY), false)
    assert.equal(app.historyLength(), 0)
  })

  test('only the approved chat modules use the network, at fixed addresses', () => {
    const networkApis = new RegExp([
      // "fetch" as a name, not inside a header name such as sec-fetch-site
      '(?<![\\w-])fetch(?![\\w-])',
      'XMLHttpRequest', 'sendBeacon', 'WebSocket', 'EventSource',
      'node:(https?|http2|net|tls)\\b'
    ].join('|'))
    const addressPattern = /'((?:https?:\/\/|\/api\/)[^']*)'/g
    const allowedNetworkUse = {
      'server/web-proxy.js': {
        addresses: [
          '/api/auth/email', '/api/auth/logout', '/api/chat', '/api/credits/checkout',
          '/api/events', '/api/history', '/api/history/clear', '/api/me',
          '/api/owner/claude', '/api/owner/dashboard', '/api/owner/expenses',
          '/api/shares/create', '/api/shares/delete', '/api/shares/page',
          '/api/status', '/api/stripe/webhook',
          'https://', 'https://unemployedgpt-production.up.railway.app'
        ],
        fetchTargets: ['target']
      },
      'dist/chat-client.js': {
        addresses: ['/api/chat', '/api/status'],
        fetchTargets: ['CHAT_URL', 'STATUS_URL']
      },
      'dist/analytics-client.js': {
        addresses: ['/api/events'],
        fetchTargets: ['EVENTS_URL']
      },
      'dist/share-client.js': {
        addresses: ['/api/shares/create', '/api/shares/delete'],
        fetchTargets: ['CREATE_URL', 'DELETE_URL']
      },
      'dist/owner.js': {
        addresses: ['/api/owner/claude', '/api/owner/dashboard', '/api/owner/expenses'],
        fetchTargets: ['url']
      },
      'dist/account-client.js': {
        addresses: [
          '/api/auth/email', '/api/auth/logout', '/api/credits/checkout',
          '/api/history', '/api/history/clear', '/api/me',
          'https://checkout.stripe.com/'
        ],
        fetchTargets: [
          'ACCOUNT_URL', 'CHECKOUT_URL', 'EMAIL_LINK_URL', 'HISTORY_CLEAR_URL',
          'HISTORY_URL', 'LOGOUT_URL'
        ]
      },
      'server/stripe.js': {
        addresses: [
          'https://api.stripe.com/v1/checkout/sessions', 'https://checkout.stripe.com/'
        ],
        fetchTargets: ['CHECKOUT_SESSIONS_URL']
      },
      // Only to SUPABASE_URL from the environment (checked in readSupabaseConfig).
      'server/supabase.js': {
        addresses: [],
        fetchTargets: ['endpoint']
      },
      'server/anthropic.js': {
        addresses: ['https://api.anthropic.com/v1/messages'],
        fetchTargets: ['MESSAGES_URL']
      }
    }
    for (const folder of ['dist', 'server']) {
      const folderUrl = new URL(`../${folder}/`, import.meta.url)
      const sourceFiles = readdirSync(folderUrl)
        .filter(name => name.endsWith('.js') || name.endsWith('.html'))
      for (const name of sourceFiles) {
        const relativePath = `${folder}/${name}`
        const source = readFileSync(new URL(name, folderUrl), 'utf8')
        const allowed = allowedNetworkUse[relativePath]
        if (!allowed) {
          assert.ok(!networkApis.test(source), relativePath)
          continue
        }
        const quotedAddresses = [...source.matchAll(addressPattern)]
          .map(match => match[1])
        const fetchTargets = [...source.matchAll(/\bfetch(?:Impl)?\((\w+)/g)]
          .map(match => match[1])
        assert.deepEqual([...new Set(quotedAddresses)].sort(), allowed.addresses)
        assert.deepEqual([...new Set(fetchTargets)].sort(), allowed.fetchTargets)
      }
    }
  })

  test('the logged app version matches package.json', () => {
    const packageUrl = new URL('../package.json', import.meta.url)
    const packageJson = JSON.parse(readFileSync(packageUrl, 'utf8'))
    assert.equal(APP_VERSION, packageJson.version)
  })
})

describe('event log limits and duplicates', () => {
  function eventLogFor(storage, { clock = { now: 0 }, createId } = {}) {
    let idCount = 0
    return createEventLog({
      storage: {
        getItem: key => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
        removeItem: key => storage.delete(key)
      },
      now: () => clock.now,
      createId: createId ?? (() => 'event-' + ++idCount),
      appVersion: 'test'
    })
  }

  function storedEvents(storage) {
    return JSON.parse(storage.get(EVENTS_KEY)).events
  }

  test('an event id is stored once', () => {
    const storage = new Map()
    const eventLog = eventLogFor(storage, { createId: () => 'same-id' })
    const firstVote = { turnId: 't-1', vote: 'funny' }
    const secondVote = { turnId: 't-1', vote: null }
    assert.equal(eventLog.record('vote_changed', firstVote), true)
    assert.equal(eventLog.record('vote_changed', secondVote), false)
    assert.equal(storedEvents(storage).length, 1)
  })

  test('a turn is shown once', () => {
    const storage = new Map()
    const eventLog = eventLogFor(storage)
    eventLog.record('reply_shown', { turnId: 't-1' })
    assert.equal(eventLog.record('reply_shown', { turnId: 't-1' }), false)
  })

  test(`at most ${MAX_EVENTS} events are kept, newest first to stay`, () => {
    const storage = new Map()
    const eventLog = eventLogFor(storage)
    for (let index = 1; index <= MAX_EVENTS + 5; index++) {
      eventLog.record('reply_copied', { turnId: 't-' + index })
    }
    const events = storedEvents(storage)
    assert.equal(events.length, MAX_EVENTS)
    assert.equal(events[0].turnId, 't-6')
  })

  test('events older than 30 days are dropped', () => {
    const storage = new Map()
    const clock = { now: 0 }
    const eventLog = eventLogFor(storage, { clock })
    eventLog.record('reply_copied', { turnId: 't-old' })
    clock.now = RETENTION_MS + 1
    eventLog.record('reply_copied', { turnId: 't-new' })
    assert.deepEqual(storedEvents(storage).map(event => event.turnId), ['t-new'])
  })

  test('when storage is full the older half is dropped', () => {
    const storage = new Map()
    const eventLog = eventLogFor(storage)
    for (let index = 1; index <= 10; index++) {
      eventLog.record('reply_copied', { turnId: 't-' + index })
    }
    let failNextWrite = true
    const fullOnce = {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) {
        if (failNextWrite) {
          failNextWrite = false
          throw new Error('QuotaExceededError')
        }
        storage.set(key, value)
      },
      removeItem: key => storage.delete(key)
    }
    const fullEventLog = createEventLog({
      storage: fullOnce,
      now: () => 0,
      createId: () => 'full-storage-event',
      appVersion: 'test'
    })
    assert.equal(fullEventLog.record('reply_copied', { turnId: 't-11' }), true)
    const keptTurnIds = storedEvents(storage).map(event => event.turnId)
    assert.deepEqual(keptTurnIds, ['t-6', 't-7', 't-8', 't-9', 't-10', 't-11'])
  })

  test('blocked storage drops the event without breaking anything', () => {
    let idCount = 0
    const blocked = {
      getItem() { throw new Error('SecurityError') },
      setItem() { throw new Error('SecurityError') },
      removeItem() { throw new Error('SecurityError') }
    }
    const eventLog = createEventLog({
      storage: blocked,
      now: () => 0,
      createId: () => 'id-' + ++idCount,
      appVersion: 'test'
    })
    assert.equal(eventLog.record('reply_copied', { turnId: 't-1' }), false)
    assert.equal(eventLog.clear(), false)
  })

  test('an unreadable log is replaced by a fresh one', () => {
    const storage = new Map([[EVENTS_KEY, 'not json']])
    eventLogFor(storage).record('reply_copied', { turnId: 't-1' })
    assert.equal(storedEvents(storage).length, 1)
  })
})
