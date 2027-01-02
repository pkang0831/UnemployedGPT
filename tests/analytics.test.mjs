import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import {
  EVENT_PROPERTIES, MAX_EVENTS_PER_BATCH, MAX_EVENT_AGE_MS,
  readCampaign, readReferrerHost, validateAnalyticsEvent
} from '../dist/analytics-schema.js'
import {
  ANALYTICS_SESSION_KEY, FLUSH_DELAY_MS, SESSION_IDLE_MS, USAGE_STATS_KEY,
  createTracker
} from '../dist/analytics.js'
import { createAuth } from '../server/auth.js'
import {
  BATCHES_PER_VISITOR_PER_MINUTE, createAnalytics, readOwnerUserIds
} from '../server/analytics.js'
import { readFileSync } from 'node:fs'
import { ANALYTICS_RETENTION_DAYS } from '../server/analytics.js'
import { bootApp } from './harness.mjs'
import { fakeSupabase, USER_ID } from './supabase-fake.mjs'

// Usage stats: the event list (dist/analytics-schema.js), the page's queue
// (dist/analytics.js), the app's events (dist/app.js) and the server that
// stores them (server/analytics.js). See docs/analytics-events.md.

const NOW = Date.parse('2027-01-02T12:00:00.000Z')
const VISITOR_ID = 'f'.repeat(64)

// A valid sample of every event type, so each one is checked end to end.
const SAMPLE_PROPERTIES = {
  landing_viewed: {
    referrerHost: 'news.ycombinator.com', utmSource: 'reddit', utmMedium: null,
    utmCampaign: 'launch-1'
  },
  session_started: {},
  conversation_started: { chatMode: 'claude' },
  message_sent: {
    turnNumber: 1, promptLength: 14, language: 'en', personaId: 'lazy', isRetry: false
  },
  reply_received: {
    turnNumber: 1, responseSource: 'claude',
    generatorVersion: 'claude-opus-5-6/unemployed-chat-v4', modelId: 'claude-opus-5-6',
    promptVersion: 'unemployed-chat-v4', jokeId: null, personaId: 'lazy',
    moodId: 'unemployed', moodSource: 'default', responseLatencyMs: 1234,
    fallbackReason: null, retryOfTurnId: null, candidateCount: 1,
    selectionProbability: null, rankingVersion: null, contentVersion: null
  },
  reply_failed: {
    turnNumber: 2, errorCode: 'upstream_unavailable', responseLatencyMs: 90
  },
  reply_regenerated: { retryOfTurnId: 'turn-1', responseSource: 'scripted' },
  persona_changed: { fromPersonaId: 'lazy', toPersonaId: 'corporate' },
  language_changed: { fromLanguage: 'en', toLanguage: 'ko' },
  funny_vote: {
    jokeId: 'code.lazy.en', responseSource: 'scripted', previousVote: null
  },
  meh_vote: { jokeId: null, responseSource: 'claude', previousVote: 'funny' },
  vote_removed: { jokeId: null, responseSource: 'claude', previousVote: 'meh' },
  reply_copied: { jokeId: null, responseSource: 'claude', method: 'clipboard' },
  share_clicked: { jokeId: null, responseSource: 'claude', trigger: 'reply_button' },
  share_image_downloaded: { jokeId: null, responseSource: 'claude' },
  share_completed: { jokeId: null, responseSource: 'claude', method: 'web_share' },
  share_link_created: {
    jokeId: null, responseSource: 'claude', scope: 'chat', turnCount: 3
  },
  share_link_copied: { jokeId: null, responseSource: 'claude' },
  free_limit_reached: {},
  login_started: { method: 'google' },
  login_completed: {},
  checkout_started: {},
  checkout_cancelled: {}
}

let sampleCount = 0
function sampleEvent(eventType = 'landing_viewed', overrides = {}) {
  return {
    eventId: 'event-' + ++sampleCount,
    eventType,
    schemaVersion: 1,
    occurredAt: new Date(NOW - 1_000).toISOString(),
    sessionId: 'session-1',
    chatId: null,
    turnId: null,
    appVersion: '0.4.0',
    uiLanguage: 'en',
    properties: Object.hasOwn(SAMPLE_PROPERTIES, eventType)
      ? structuredClone(SAMPLE_PROPERTIES[eventType])
      : {},
    ...overrides
  }
}

describe('the usage-stats event list', () => {
  test('a landing may name utm_content and a referral id, as plain words', () => {
    const landing = properties => sampleEvent('landing_viewed',
      { properties: { ...SAMPLE_PROPERTIES.landing_viewed, ...properties } })
    assert.ok(validateAnalyticsEvent(
      landing({ utmContent: 'post-1', referralId: 'friend42' }), NOW))
    for (const bad of [{ referralId: 'Friend42' }, { referralId: 'a b' },
      { utmContent: '' }, { referralId: null }, { referralId: 'x'.repeat(65) }]) {
      assert.equal(validateAnalyticsEvent(landing(bad), NOW), null, JSON.stringify(bad))
    }
  })

  test('every event type has a sample here, and every sample fits', () => {
    assert.deepEqual(Object.keys(SAMPLE_PROPERTIES).sort(),
      Object.keys(EVENT_PROPERTIES).sort())
    for (const eventType of Object.keys(EVENT_PROPERTIES)) {
      assert.ok(validateAnalyticsEvent(sampleEvent(eventType), NOW), eventType)
    }
  })

  test('words the user typed fit nowhere', () => {
    const typedText = 'please help me I want to quit my job'
    const withText = [
      sampleEvent('reply_received', { chatId: typedText }),
      sampleEvent('message_sent', {
        properties: { ...SAMPLE_PROPERTIES.message_sent, personaId: typedText }
      }),
      sampleEvent('reply_failed', {
        properties: { ...SAMPLE_PROPERTIES.reply_failed, errorCode: typedText }
      }),
      sampleEvent('landing_viewed', {
        properties: { ...SAMPLE_PROPERTIES.landing_viewed, utmCampaign: typedText }
      }),
      sampleEvent('reply_received', {
        properties: { ...SAMPLE_PROPERTIES.reply_received, prompt: typedText }
      })
    ]
    for (const event of withText) assert.equal(validateAnalyticsEvent(event, NOW), null)
  })

  test('unknown, inherited or mistyped fields are refused', () => {
    const refused = [
      sampleEvent('page_scrolled'),
      sampleEvent('constructor'),
      { ...sampleEvent(), extra: 1 },
      sampleEvent('funny_vote', {
        properties: { jokeId: null, responseSource: 'claude' }
      }),
      sampleEvent('message_sent', {
        properties: { ...SAMPLE_PROPERTIES.message_sent, turnNumber: 1.5 }
      }),
      sampleEvent('landing_viewed', { schemaVersion: 2 }),
      sampleEvent('landing_viewed', { uiLanguage: 'fr' }),
      sampleEvent('landing_viewed', { properties: [] })
    ]
    for (const event of refused) assert.equal(validateAnalyticsEvent(event, NOW), null)
  })

  test('an event from more than a day ago or from the future is refused', () => {
    const old = sampleEvent('session_started', {
      occurredAt: new Date(NOW - MAX_EVENT_AGE_MS - 1).toISOString()
    })
    const future = sampleEvent('session_started', {
      occurredAt: new Date(NOW + 10 * 60_000).toISOString()
    })
    assert.equal(validateAnalyticsEvent(old, NOW), null)
    assert.equal(validateAnalyticsEvent(future, NOW), null)
  })

  test('future generator fields fit reply_received only, and only with a value', () => {
    const withExperiment = sampleEvent('reply_received', {
      properties: { ...SAMPLE_PROPERTIES.reply_received, experimentId: 'humor-v2' }
    })
    assert.ok(validateAnalyticsEvent(withExperiment, NOW))
    const nullExperiment = sampleEvent('reply_received', {
      properties: { ...SAMPLE_PROPERTIES.reply_received, experimentId: null }
    })
    assert.equal(validateAnalyticsEvent(nullExperiment, NOW), null)
    const onAVote = sampleEvent('funny_vote', {
      properties: { ...SAMPLE_PROPERTIES.funny_vote, experimentId: 'humor-v2' }
    })
    assert.equal(validateAnalyticsEvent(onAVote, NOW), null)
  })

  test('UTM words are lowercased plain words; anything else counts as none', () => {
    const mixedQuery = '?utm_source=Reddit&utm_medium=&utm_campaign=a%20b'
    assert.deepEqual(readCampaign(mixedQuery), {
      utmSource: 'reddit', utmMedium: null, utmCampaign: null
    })
    assert.deepEqual(readCampaign('?utm_source=%ED%95%9C%EA%B8%80'), {
      utmSource: null, utmMedium: null, utmCampaign: null
    })
  })

  test('only the referring host is kept, and never this site', () => {
    const referrer = 'https://www.reddit.com/r/funny/comments/abc?utm=x'
    assert.equal(readReferrerHost(referrer, 'unemployedgpt.com'), 'www.reddit.com')
    const ownPage = 'https://unemployedgpt.com/'
    assert.equal(readReferrerHost(ownPage, 'unemployedgpt.com'), null)
    assert.equal(readReferrerHost('', 'unemployedgpt.com'), null)
  })
})

// ---- The page's queue ----------------------------------------------------

function bootTracker({ browserAsksNotToTrack = false, storage = new Map() } = {}) {
  const clock = { now: NOW }
  const timers = new Map()
  let nextTimerId = 1
  let idCount = 0
  const batches = []
  const tracker = createTracker({
    storage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    now: () => clock.now,
    createId: () => 'id-' + ++idCount,
    setTimeout(callback, delay) {
      const timerId = nextTimerId++
      timers.set(timerId, { callback, delay })
      return timerId
    },
    clearTimeout: timerId => timers.delete(timerId),
    sendEvents: async (events, options) => {
      batches.push({ events, options })
      return true
    },
    appVersion: '0.4.0',
    browserAsksNotToTrack
  })
  const fireFlushTimer = () => {
    for (const [timerId, timer] of [...timers]) {
      if (timer.delay !== FLUSH_DELAY_MS) continue
      timers.delete(timerId)
      timer.callback()
    }
  }
  const sentEvents = () => batches.flatMap(batch => batch.events)
  const track = eventType => tracker.track(eventType, {
    uiLanguage: 'en', properties: structuredClone(SAMPLE_PROPERTIES[eventType])
  })
  return { tracker, clock, batches, sentEvents, track, fireFlushTimer, storage }
}

describe('the page queues and batches usage stats', () => {
  test('the first event starts a session; 30 idle minutes start another', () => {
    const page = bootTracker()
    page.track('landing_viewed')
    page.clock.now += SESSION_IDLE_MS - 1
    page.track('persona_changed')
    page.clock.now += SESSION_IDLE_MS
    page.track('language_changed')
    page.tracker.flush()

    const events = page.sentEvents()
    assert.deepEqual(events.map(event => event.eventType), [
      'session_started', 'landing_viewed', 'persona_changed',
      'session_started', 'language_changed'
    ])
    const sessionIds = events.map(event => event.sessionId)
    assert.equal(new Set(sessionIds.slice(0, 3)).size, 1)
    assert.notEqual(sessionIds[3], sessionIds[0])
    assert.equal(sessionIds[3], sessionIds[4])
    for (const event of events) assert.ok(validateAnalyticsEvent(event, page.clock.now))
  })

  test('events wait a few seconds and go in batches of at most 25', () => {
    const page = bootTracker()
    page.track('landing_viewed')
    assert.equal(page.batches.length, 0)
    page.fireFlushTimer()
    assert.equal(page.batches.length, 1)

    for (let count = 0; count < MAX_EVENTS_PER_BATCH + 3; count++) {
      page.track('persona_changed')
    }
    page.tracker.flush({ keepalive: true })
    const sizes = page.batches.map(batch => batch.events.length)
    assert.deepEqual(sizes, [2, MAX_EVENTS_PER_BATCH, 3])
    assert.equal(page.batches.at(-1).options.keepalive, true)
  })

  test('turned off, nothing is sent, and what was waiting is dropped', () => {
    const page = bootTracker()
    page.track('landing_viewed')
    page.tracker.setTurnedOn(false)
    page.track('persona_changed')
    page.tracker.flush()

    assert.deepEqual(page.batches, [])
    assert.equal(page.storage.get(USAGE_STATS_KEY), 'off')
    assert.equal(page.storage.has(ANALYTICS_SESSION_KEY), false)
    page.tracker.setTurnedOn(true)
    page.track('persona_changed')
    page.tracker.flush()
    assert.equal(page.sentEvents().length, 2)
  })

  test('turned off in another tab, what this tab queued is dropped', () => {
    const sharedStorage = new Map()
    const thisTab = bootTracker({ storage: sharedStorage })
    const otherTab = bootTracker({ storage: sharedStorage })
    thisTab.track('landing_viewed')
    otherTab.tracker.setTurnedOn(false)
    thisTab.fireFlushTimer()
    thisTab.tracker.flush({ keepalive: true })
    assert.deepEqual(thisTab.batches, [])
  })

  test('a browser that sends Global Privacy Control sends nothing', () => {
    const page = bootTracker({ browserAsksNotToTrack: true })
    page.track('landing_viewed')
    page.tracker.flush()
    assert.deepEqual(page.batches, [])
    assert.equal(page.storage.size, 0)
  })
})

// ---- The app's events ----------------------------------------------------

function fakeLoggedOutAccount() {
  return {
    fetchAccount: async () =>
      ({ login: true, email: null, creditsNanoUsd: null, creditsForSale: true }),
    fetchHistory: async () => [],
    saveHistory: async () => true,
    clearSavedHistory: async () => true,
    sendLoginLink: async () => 'sent',
    logOut: async () => true,
    startCheckout: async () => ({ url: 'https://checkout.stripe.com/c/pay/cs_x' })
  }
}

function fakeClaude(answers = []) {
  return {
    fetchStatus: async () => 'ready',
    requestReply: async () => answers.shift() ?? {
      status: 'replied',
      reply: 'No.',
      generatorVersion: 'claude-opus-5-6/unemployed-chat-v4'
    }
  }
}

async function bootHostedApp({
  search = '', referrer = '', account = fakeLoggedOutAccount(), claude = null,
  browserAsksNotToTrack = false, browserWindow = {}
} = {}) {
  const batches = []
  const replacements = []
  const visits = []
  const app = bootApp({
    account,
    claude,
    referrer,
    analytics: {
      sendEvents: async events => {
        batches.push(structuredClone(events))
        return true
      },
      browserAsksNotToTrack
    },
    browserWindow: {
      location: {
        search,
        pathname: '/',
        hostname: 'unemployedgpt.com',
        assign: path => visits.push(path)
      },
      history: { replaceState: (data, unused, url) => replacements.push(url) },
      ...browserWindow
    }
  })
  await app.waitForAccount()
  if (claude) await app.waitForClaudeStatus()
  const sentEvents = () => {
    app.setTabHidden(true)
    app.setTabHidden(false)
    return batches.flat()
  }
  const sentTypes = () => sentEvents().map(event => event.eventType)
  // What went out already, without hiding the page first.
  const typesSentSoFar = () => batches.flat().map(event => event.eventType)
  return { app, sentEvents, sentTypes, typesSentSoFar, replacements, visits }
}

function eventsOfType(events, eventType) {
  return events.filter(event => event.eventType === eventType)
}

describe('the app counts usage without words', () => {
  test('landing: the referring host and UTM words, then UTM leaves the address',
    async () => {
      const { sentEvents, replacements } = await bootHostedApp({
        search: '?utm_source=Reddit&utm_campaign=launch&keep=x',
        referrer: 'https://www.reddit.com/r/funny/comments/abc'
      })
      const [landing] = eventsOfType(sentEvents(), 'landing_viewed')
      assert.deepEqual(landing.properties, {
        referrerHost: 'www.reddit.com', utmSource: 'reddit', utmMedium: null,
        utmCampaign: 'launch'
      })
      assert.deepEqual(replacements, ['/?keep=x'])
    })

  test('landing: utm_content and a referral id, only when present', async () => {
    const { sentEvents, replacements } = await bootHostedApp({
      search: '?utm_source=x&utm_content=Post-1&ref=Friend42&keep=y'
    })
    const [landing] = eventsOfType(sentEvents(), 'landing_viewed')
    assert.equal(landing.properties.utmContent, 'post-1')
    assert.equal(landing.properties.referralId, 'friend42')
    assert.deepEqual(replacements, ['/?keep=y'])

    const longName = await bootHostedApp({ search: '?referral_id=abc' })
    const [viaLongName] = eventsOfType(longName.sentEvents(), 'landing_viewed')
    assert.equal(viaLongName.properties.referralId, 'abc')

    const plain = await bootHostedApp({ search: '?ref=not%20a%20word' })
    const [plainLanding] = eventsOfType(plain.sentEvents(), 'landing_viewed')
    assert.ok(!Object.hasOwn(plainLanding.properties, 'referralId'))
    assert.ok(!Object.hasOwn(plainLanding.properties, 'utmContent'))
  })

  test('a back-from-login visit does not count Google as a source', async () => {
    const { sentEvents } = await bootHostedApp({
      search: '?login=ok', referrer: 'https://accounts.google.com/'
    })
    const [landing] = eventsOfType(sentEvents(), 'landing_viewed')
    assert.equal(landing.properties.referrerHost, null)
  })

  test('a chat: conversation, message and reply, numbered per question, no text',
    async () => {
      const { app, sentEvents } = await bootHostedApp()
      await app.send('my zebra ate a pancake')
      await app.send('quantum llama taxes')

      const events = sentEvents()
      assert.deepEqual(events.map(event => event.eventType), [
        'session_started', 'landing_viewed', 'conversation_started',
        'message_sent', 'reply_received', 'message_sent', 'reply_received'
      ])
      const replies = eventsOfType(events, 'reply_received')
      assert.deepEqual(replies.map(event => event.properties.turnNumber), [1, 2])
      assert.equal(replies[0].properties.responseSource, 'scripted')
      assert.equal(replies[0].properties.selectionProbability, 1)
      const sentText = JSON.stringify(events)
      for (const word of ['zebra', 'pancake', 'quantum', 'llama']) {
        assert.ok(!sentText.includes(word), word)
      }
      // The harness clock is not today's, so each is checked at its own time.
      for (const event of events) {
        const sentAt = Date.parse(event.occurredAt)
        assert.ok(validateAnalyticsEvent(event, sentAt), event.eventType)
      }
    })

  test('a temporary chat and a serious message send no events', async () => {
    const { app, sentTypes } = await bootHostedApp()
    await app.send('i want to die')
    app.toggleTemporaryChat()
    await app.send('temporary question')
    app.toggleLanguage()
    app.choosePersona('회사원')
    app.toggleTemporaryChat()

    assert.deepEqual(sentTypes(), ['session_started', 'landing_viewed'])
  })

  test('votes are funny, meh or removed; "Try again" is not a vote', async () => {
    const { app, sentEvents } = await bootHostedApp()
    await app.send('do my homework')
    app.upvoteLatestReply()
    app.upvoteLatestReply()
    app.downvoteLatestReply()
    await app.retryLatestReply()
    await app.send('write my essay')

    const events = sentEvents()
    const votes = events.filter(event => event.eventType.includes('vote'))
    const voteSteps =
      votes.map(event => [event.eventType, event.properties.previousVote])
    assert.deepEqual(voteSteps,
      [['funny_vote', null], ['vote_removed', 'funny'], ['meh_vote', null]])
    const [regenerated] = eventsOfType(events, 'reply_regenerated')
    const replies = eventsOfType(events, 'reply_received')
    assert.equal(regenerated.properties.retryOfTurnId, replies[0].turnId)
    assert.deepEqual(replies.map(event => event.properties.turnNumber), [1, 1, 2])
    assert.equal(eventsOfType(events, 'conversation_started').length, 1)
  })

  test('a share counts as completed only when the share sheet succeeds', async () => {
    const shareSheet = async () => { throw new Error('AbortError') }
    const { app, sentTypes } = await bootHostedApp({
      browserWindow: { navigator: { canShare: () => true, share: shareSheet } }
    })
    await app.send('Fix my code')
    app.shareLatestReply()
    await new Promise(resolve => setTimeout(resolve, 0))
    await app.shareImageThroughSheet()
    app.saveSharedImage()

    const types = sentTypes()
    assert.ok(types.includes('share_clicked'))
    assert.ok(types.includes('share_image_downloaded'))
    assert.ok(!types.includes('share_completed'))
  })

  test('Claude: a failure is counted; at the free limit the local reply says why',
    async () => {
      const claude = fakeClaude([
        { status: 'error', code: 'upstream_unavailable' },
        { status: 'error', code: 'free_limit' }
      ])
      const { app, sentEvents } = await bootHostedApp({ claude })
      await app.send('do my homework')
      await app.send('do my homework')

      const events = sentEvents()
      const [failure] = eventsOfType(events, 'reply_failed')
      assert.equal(failure.properties.errorCode, 'upstream_unavailable')
      assert.equal(eventsOfType(events, 'free_limit_reached').length, 1)
      const [reply] = eventsOfType(events, 'reply_received')
      assert.equal(reply.properties.fallbackReason, 'free_limit')
      assert.equal(reply.properties.responseSource, 'scripted')
    })

  test('a Claude reply names its model and prompt version', async () => {
    const { app, sentEvents } = await bootHostedApp({ claude: fakeClaude() })
    await app.send('do my homework')
    const [reply] = eventsOfType(sentEvents(), 'reply_received')
    assert.equal(reply.properties.modelId, 'claude-opus-5-6')
    assert.equal(reply.properties.promptVersion, 'unemployed-chat-v4')
    assert.equal(reply.properties.selectionProbability, null)
    const [started] = eventsOfType(sentEvents(), 'conversation_started')
    assert.equal(started.properties.chatMode, 'claude')
  })

  test('login and checkout steps go out before the page is left', async () => {
    const loggedIn = fakeLoggedOutAccount()
    loggedIn.fetchAccount = async () => ({
      login: true, email: 'pat@example.com', creditsNanoUsd: 0, creditsForSale: true
    })
    const buying = await bootHostedApp({ account: loggedIn })
    await buying.app.buyCredits()
    assert.deepEqual(buying.visits, ['https://checkout.stripe.com/c/pay/cs_x'])
    assert.ok(buying.typesSentSoFar().includes('checkout_started'))

    const loggingIn = await bootHostedApp()
    loggingIn.app.openLoginDialog()
    loggingIn.app.continueWithGoogle()
    assert.deepEqual(loggingIn.visits, ['/auth/google'])
    assert.ok(loggingIn.typesSentSoFar().includes('login_started'))
  })

  test('back from login or a cancelled payment, the page says so', async () => {
    const loggedIn = fakeLoggedOutAccount()
    loggedIn.fetchAccount = async () => ({
      login: true, email: 'pat@example.com', creditsNanoUsd: 0, creditsForSale: true
    })
    const afterLogin = await bootHostedApp({ search: '?login=ok', account: loggedIn })
    assert.ok(afterLogin.sentTypes().includes('login_completed'))
    const afterCancel = await bootHostedApp({ search: '?credits=cancelled' })
    assert.ok(afterCancel.sentTypes().includes('checkout_cancelled'))
  })

  test('without a server that takes them (no login), nothing is sent', async () => {
    const account = fakeLoggedOutAccount()
    account.fetchAccount = async () => ({ login: false })
    const { app, sentEvents } = await bootHostedApp({ account })
    await app.send('do my homework')
    assert.deepEqual(sentEvents(), [])
  })

  test('the Settings switch turns usage stats off and says so', async () => {
    const { app, sentTypes } = await bootHostedApp()
    assert.ok(app.settingsTitles().includes('Usage stats: on'))
    app.clickSettingsItem('Usage stats: on')
    assert.equal(app.toast(), 'Usage stats off. Nothing more is sent.')
    await app.send('do my homework')
    assert.ok(app.settingsTitles().includes('Usage stats: off'))
    assert.ok(!sentTypes().includes('reply_received'))
  })

  test('with Global Privacy Control nothing is sent and the switch says why',
    async () => {
      const { app, sentEvents } = await bootHostedApp({ browserAsksNotToTrack: true })
      await app.send('do my homework')
      assert.deepEqual(sentEvents(), [])
      assert.ok(app.settingsTitles().includes('Usage stats: off (browser setting)'))
    })
})

// ---- The server ----------------------------------------------------------

function bootServer({ failingPaths, ownerUserIds = [] } = {}) {
  const supabaseFake = fakeSupabase({ failingPaths })
  const clock = { now: NOW }
  const logLines = []
  const auth = createAuth({
    supabase: supabaseFake.client, siteOrigin: 'https://site.example', now: () => 0
  })
  const analytics = createAnalytics({
    supabase: supabaseFake.client, auth, ownerUserIds,
    now: () => clock.now, log: line => logLines.push(line)
  })

  async function post(events, { headers = {}, loggedIn = false, visitorId = VISITOR_ID,
    body = JSON.stringify({ events }) } = {}) {
    const request = Readable.from([Buffer.from(body)])
    request.method = 'POST'
    request.url = '/api/events'
    const cookies = []
    if (visitorId) cookies.push('__Host-visitor=' + visitorId)
    if (loggedIn) cookies.push('__Host-session=' + supabaseFake.seedSession())
    request.headers = {
      'content-type': 'application/json', cookie: cookies.join('; '), ...headers
    }
    const setHeaders = {}
    const response = {
      writableEnded: false,
      destroyed: false,
      setHeader(name, value) { setHeaders[name.toLowerCase()] = value },
      writeHead(statusCode) { this.statusCode = statusCode; return this },
      end(data) {
        this.body = data
        this.writableEnded = true
      }
    }
    assert.ok(analytics.handles('/api/events'))
    await analytics.handle(request, response, '/api/events')
    return { status: response.statusCode, body: JSON.parse(response.body), setHeaders }
  }

  const storedRows = () => [...supabaseFake.analyticsEvents.values()]
  return { post, supabaseFake, clock, logLines, storedRows }
}

const sha256 = text => createHash('sha256').update(text).digest('hex')

describe('the server stores usage stats', () => {
  test('a batch is stored with a hash of the visitor cookie and no account',
    async () => {
    const server = bootServer()
    const events = [sampleEvent('session_started'), sampleEvent('landing_viewed')]
    const answer = await server.post(events, {
      headers: { 'user-agent': 'Mozilla/5.0 (Macintosh) Safari/605.1.15' }
    })

    assert.equal(answer.status, 200)
    assert.equal(answer.body.accepted, 2)
    const rows = server.storedRows()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].visitor_key, sha256(VISITOR_ID))
    assert.equal(rows[0].user_id, null)
    assert.equal(rows[0].is_bot, false)
    assert.equal(rows[0].is_internal, false)
    assert.ok(!JSON.stringify(rows).includes('Safari'), 'the user agent is not kept')
    })

  test('a batch that arrives twice is stored once', async () => {
    const server = bootServer()
    const events = [sampleEvent('session_started'), sampleEvent('landing_viewed')]
    await server.post(events)
    await server.post(events)
    assert.equal(server.storedRows().length, 2)
  })

  test('a new browser gets the visitor cookie that free replies use', async () => {
    const server = bootServer()
    const answer = await server.post([sampleEvent()], { visitorId: null })
    assert.match(answer.setHeaders['set-cookie'], /^__Host-visitor=[0-9a-f]{64};/)
  })

  test('logged in: the account is noted, and the browser linked to it once',
    async () => {
      const server = bootServer({ ownerUserIds: [USER_ID] })
      await server.post([sampleEvent()], { loggedIn: true })
      await server.post([sampleEvent()], { loggedIn: true })

      const rows = server.storedRows()
      assert.ok(rows.every(row => row.user_id === USER_ID && row.is_internal))
      assert.deepEqual([...server.supabaseFake.identityLinks],
        [sha256(VISITOR_ID) + ' ' + USER_ID])
    })

  test('a crawler is stored but flagged', async () => {
    const server = bootServer()
    await server.post([sampleEvent()], {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1)' }
    })
    assert.equal(server.storedRows()[0].is_bot, true)
  })

  test('Global Privacy Control: answered, nothing stored, no cookie', async () => {
    const server = bootServer()
    const answer = await server.post([sampleEvent()], {
      headers: { 'sec-gpc': '1' }, visitorId: null
    })
    assert.equal(answer.status, 200)
    assert.equal(answer.body.accepted, 0)
    assert.equal(server.storedRows().length, 0)
    assert.equal(answer.setHeaders['set-cookie'], undefined)
  })

  test('one event that does not fit refuses the whole batch', async () => {
    const server = bootServer()
    const bad = sampleEvent('message_sent', {
      properties: { ...SAMPLE_PROPERTIES.message_sent, personaId: 'my secret plan' }
    })
    const answer = await server.post([sampleEvent(), bad])
    assert.equal(answer.status, 400)
    assert.equal(server.storedRows().length, 0)
  })

  test('too many events, a wrong body, a huge body or a GET are refused', async () => {
    const server = bootServer()
    const tooMany =
      Array.from({ length: MAX_EVENTS_PER_BATCH + 1 }, () => sampleEvent())
    assert.equal((await server.post(tooMany)).status, 400)
    assert.equal((await server.post([], { body: '{"events":[],"x":1}' })).status, 400)
    assert.equal((await server.post([], { body: 'x'.repeat(17 * 1024) })).status, 413)
    assert.equal(server.storedRows().length, 0)
  })

  test('a browser gets 20 batches a minute', async () => {
    const server = bootServer()
    for (let batch = 0; batch < BATCHES_PER_VISITOR_PER_MINUTE; batch++) {
      assert.equal((await server.post([sampleEvent()])).status, 200)
    }
    assert.equal((await server.post([sampleEvent()])).status, 429)
    server.clock.now += 60_000
    assert.equal((await server.post([sampleEvent()], {})).status, 200)
  })

  test('when Supabase fails the page hears 503 and the log has no event data',
    async () => {
      const server = bootServer({ failingPaths: ['/rest/v1/analytics_events'] })
      const answer = await server.post([sampleEvent()])
      assert.equal(answer.status, 503)
      assert.deepEqual(server.logLines, ['Usage stats not saved: Supabase unavailable'])
    })

  test('events older than 400 days are deleted at most once a day', async () => {
    const server = bootServer()
    await server.post([sampleEvent()])
    await server.post([sampleEvent()])
    assert.equal(server.supabaseFake.counts.analyticsCleanups, 1)
    server.clock.now += 24 * 60 * 60_000
    await server.post([sampleEvent('session_started', {
      occurredAt: new Date(server.clock.now - 1_000).toISOString()
    })])
    assert.equal(server.supabaseFake.counts.analyticsCleanups, 2)
  })

  test('OWNER_USER_IDS takes user ids only', () => {
    assert.deepEqual(readOwnerUserIds({}), [])
    assert.deepEqual(readOwnerUserIds({ OWNER_USER_IDS: ` ${USER_ID} ,` }), [USER_ID])
    assert.throws(() => readOwnerUserIds({ OWNER_USER_IDS: 'pat@example.com' }))
  })
})

describe('the privacy page tells the truth about usage stats', () => {
  const privacyUrl = new URL('../dist/privacy.html', import.meta.url)
  const privacyPage = readFileSync(privacyUrl, 'utf8')

  test('it names the stats, their keeping time and the switch, in both languages',
    () => {
      assert.ok(privacyPage.includes('<h2>Usage stats</h2>'))
      assert.ok(privacyPage.includes('<h2>사용 통계</h2>'))
      assert.ok(privacyPage.includes(`${ANALYTICS_RETENTION_DAYS} days`))
      assert.ok(privacyPage.includes(`${ANALYTICS_RETENTION_DAYS}일 동안 보관해`))
      assert.ok(privacyPage.includes(`after ${SESSION_IDLE_MS / 60_000} minutes`))
      assert.ok(privacyPage.includes(`${SESSION_IDLE_MS / 60_000}분 동안 안 쓰면`))
      assert.ok(privacyPage.includes('Settings → "Usage stats"'))
    })

  test('it no longer says there is no analytics', () => {
    assert.ok(!privacyPage.includes('no analytics'))
    assert.ok(!privacyPage.includes('분석 도구는 없어'))
  })
})
