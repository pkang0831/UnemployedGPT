// Usage stats from the page on the hosted app (docs/analytics-events.md):
// POST /api/events with up to MAX_EVENTS_PER_BATCH events. Every event must
// fit dist/analytics-schema.js or the whole batch is refused, so no text can
// get in. Each row gets the SHA-256 of the browser's visitor cookie, the
// account when logged in, is_bot (from the user agent, which is not kept) and
// is_internal (the owner's accounts). A browser that sends Global Privacy
// Control is answered but nothing is kept. Log lines hold counts only.

import {
  MAX_EVENTS_PER_BATCH, validateAnalyticsEvent
} from '../dist/analytics-schema.js'
import { sha256 } from './auth.js'
import { errorBody, isJsonRequest, readBody, sendJson } from './chat-api.js'
import { readVisitorId } from './quota.js'

export const EVENTS_PATH = '/api/events'
// Long enough for a year of D30 retention, then rows are deleted.
export const ANALYTICS_RETENTION_DAYS = 400
export const BATCHES_PER_VISITOR_PER_MINUTE = 20
export const OWNER_USER_IDS_ENV = 'OWNER_USER_IDS'

const MAX_EVENTS_BODY_BYTES = 16 * 1024
const MINUTE_MS = 60_000
const DAY_MS = 24 * 60 * MINUTE_MS
// Old per-visitor windows are swept once there are this many.
const MAX_TRACKED_VISITORS = 5_000
const USER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
// Crawlers, link previews and scripted browsers name themselves like this.
// Real browsers that hide behind such a name are rare enough to accept.
const BOT_USER_AGENT_PATTERN = new RegExp([
  'bot', 'crawl', 'spider', 'slurp', 'preview', 'headless', 'lighthouse',
  'puppeteer', 'playwright', 'selenium', 'phantomjs', 'python-requests',
  'curl/', 'wget/', 'httpclient', 'node-fetch', 'undici'
].join('|'), 'i')

// OWNER_USER_IDS: the owner's Supabase user ids, separated by commas. Their
// events are marked internal. Anything else in it stops the server at start.
export function readOwnerUserIds(env) {
  const text = env[OWNER_USER_IDS_ENV] ?? ''
  const userIds = text.split(',').map(userId => userId.trim()).filter(Boolean)
  if (!userIds.every(userId => USER_ID_PATTERN.test(userId))) {
    throw new Error(`${OWNER_USER_IDS_ENV} must be user ids separated by commas.`)
  }
  return userIds
}

export function createAnalytics({
  supabase, auth, ownerUserIds = [], now, log = () => {}
}) {
  // Memory only, so with several servers each one counts its own.
  const recentBatchTimes = new Map()
  let lastCleanupDay = null

  function handles(path) {
    return path === EVENTS_PATH
  }

  async function handle(request, response) {
    if (request.method !== 'POST') {
      return sendJson(response, 405, errorBody('method_not_allowed'))
    }
    if (!isJsonRequest(request)) {
      return sendJson(response, 415, errorBody('unsupported_media_type'))
    }
    const bodyText = await readBody(request, MAX_EVENTS_BODY_BYTES)
    if (bodyText === null) return sendJson(response, 413, errorBody('too_large'))
    if (request.headers['sec-gpc'] === '1') {
      return sendJson(response, 200, { status: 'ok', accepted: 0 })
    }
    const events = parseBatch(bodyText, now())
    if (!events) return sendJson(response, 400, errorBody('invalid_request'))

    const visitorKey = sha256(readVisitorId(request, response))
    if (!takeBatchSlot(visitorKey)) {
      return sendJson(response, 429, errorBody('rate_limited'))
    }
    let user
    try {
      user = await auth.findUser(request)
    } catch {
      return sendJson(response, 503, errorBody('analytics_unavailable'))
    }
    const rowContext = {
      visitorKey,
      userId: user?.userId ?? null,
      isInternal: Boolean(user && ownerUserIds.includes(user.userId)),
      isBot: BOT_USER_AGENT_PATTERN.test(request.headers['user-agent'] ?? '')
    }
    try {
      await supabase.insertAnalyticsEvents(events.map(event => toRow(event, rowContext)))
      if (user) await supabase.linkVisitorToUser({ visitorKey, userId: user.userId })
    } catch {
      log('Usage stats not saved: Supabase unavailable')
      return sendJson(response, 503, errorBody('analytics_unavailable'))
    }
    await deleteOldEventsOncePerDay()
    sendJson(response, 200, { status: 'ok', accepted: events.length })
  }

  function takeBatchSlot(visitorKey) {
    const currentTime = now()
    const isRecent = time => currentTime - time < MINUTE_MS
    if (recentBatchTimes.size > MAX_TRACKED_VISITORS) {
      for (const [key, times] of recentBatchTimes) {
        if (!times.some(isRecent)) recentBatchTimes.delete(key)
      }
    }
    const recentTimes = (recentBatchTimes.get(visitorKey) ?? []).filter(isRecent)
    if (recentTimes.length >= BATCHES_PER_VISITOR_PER_MINUTE) return false
    recentTimes.push(currentTime)
    recentBatchTimes.set(visitorKey, recentTimes)
    return true
  }

  // At most once per UTC day per server. A failure waits for the next day.
  async function deleteOldEventsOncePerDay() {
    const today = Math.floor(now() / DAY_MS)
    if (lastCleanupDay === today) return
    lastCleanupDay = today
    try {
      const deletedCount =
        await supabase.deleteOldAnalyticsEvents(ANALYTICS_RETENTION_DAYS)
      log(`Usage stats: deleted ${deletedCount} events older than ` +
        `${ANALYTICS_RETENTION_DAYS} days`)
    } catch {
      log('Usage stats: deleting old events failed')
    }
  }

  return { handles, handle }
}

// The events of a body of exactly { events }, or null when any does not fit.
function parseBatch(bodyText, nowMs) {
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  const isBatch = typeof body === 'object' && body !== null &&
    Object.keys(body).join() === 'events' && Array.isArray(body.events) &&
    body.events.length >= 1 && body.events.length <= MAX_EVENTS_PER_BATCH
  if (!isBatch) return null
  const events = body.events.map(event => validateAnalyticsEvent(event, nowMs))
  return events.every(Boolean) ? events : null
}

function toRow(event, { visitorKey, userId, isInternal, isBot }) {
  return {
    event_id: event.eventId,
    schema_version: event.schemaVersion,
    event_type: event.eventType,
    occurred_at: event.occurredAt,
    visitor_key: visitorKey,
    user_id: userId,
    session_id: event.sessionId,
    chat_id: event.chatId,
    turn_id: event.turnId,
    app_version: event.appVersion,
    ui_language: event.uiLanguage,
    is_internal: isInternal,
    is_bot: isBot,
    properties: event.properties
  }
}
