// Usage stats for the hosted app (docs/analytics-events.md). Events are built
// from analytics-schema.js, queued and sent in small batches by sendEvents
// (analytics-client.js), the only network code. Nothing is sent when the user
// turned usage stats off in Settings or the browser sends Global Privacy
// Control. The caller decides which turns may be counted and never passes
// temporary chats or serious-mode exchanges.

import { ANALYTICS_SCHEMA_VERSION, MAX_EVENTS_PER_BATCH } from './analytics-schema.js'

export const USAGE_STATS_KEY = 'unemployedgpt.usage-stats'
export const ANALYTICS_SESSION_KEY = 'unemployedgpt.analytics-session.v1'
// A session ends after this long without any event, in every tab together.
export const SESSION_IDLE_MS = 30 * 60 * 1000
export const FLUSH_DELAY_MS = 5_000
// Events wait at most this many; beyond it the oldest are dropped.
const MAX_QUEUED_EVENTS = 100

export function createTracker({
  storage,
  now,
  createId,
  setTimeout,
  clearTimeout,
  sendEvents,
  appVersion,
  // navigator.globalPrivacyControl: the browser asks sites not to track.
  browserAsksNotToTrack = false
}) {
  let queue = []
  let flushTimerId = null

  function isTurnedOff() {
    return readText(storage, USAGE_STATS_KEY) === 'off'
  }

  function isSending() {
    return !browserAsksNotToTrack && !isTurnedOff()
  }

  // Settings' switch. Turning it off also drops what is still waiting.
  function setTurnedOn(turnedOn) {
    if (turnedOn) {
      removeKey(storage, USAGE_STATS_KEY)
      return
    }
    writeText(storage, USAGE_STATS_KEY, 'off')
    removeKey(storage, ANALYTICS_SESSION_KEY)
    queue = []
    clearTimeout(flushTimerId)
    flushTimerId = null
  }

  // eventType and properties as EVENT_PROPERTIES lists them.
  function track(eventType, { chatId = null, turnId = null, uiLanguage, properties }) {
    if (!isSending()) return
    const sessionId = currentSessionId(uiLanguage)
    const context = { sessionId, chatId, turnId, uiLanguage, properties }
    enqueue(buildEvent(eventType, context))
  }

  function buildEvent(eventType, context) {
    const { sessionId, chatId, turnId, uiLanguage, properties } = context
    return {
      eventId: createId(),
      eventType,
      schemaVersion: ANALYTICS_SCHEMA_VERSION,
      occurredAt: new Date(now()).toISOString(),
      sessionId,
      chatId,
      turnId,
      appVersion,
      uiLanguage,
      properties
    }
  }

  // The stored session, or a new one (and its session_started event) after
  // SESSION_IDLE_MS without events. Stored, so tabs share it.
  function currentSessionId(uiLanguage) {
    const currentTime = now()
    const stored = parseJson(readText(storage, ANALYTICS_SESSION_KEY))
    const isLive = typeof stored?.sessionId === 'string' &&
      Number.isFinite(stored.lastEventAt) &&
      currentTime - stored.lastEventAt < SESSION_IDLE_MS
    const sessionId = isLive ? stored.sessionId : createId()
    const session = { sessionId, lastEventAt: currentTime }
    writeText(storage, ANALYTICS_SESSION_KEY, JSON.stringify(session))
    if (!isLive) {
      const context = {
        sessionId, chatId: null, turnId: null, uiLanguage, properties: {}
      }
      enqueue(buildEvent('session_started', context))
    }
    return sessionId
  }

  function enqueue(event) {
    queue.push(event)
    queue = queue.slice(-MAX_QUEUED_EVENTS)
    if (queue.length >= MAX_EVENTS_PER_BATCH) {
      flush()
    } else if (flushTimerId === null) {
      flushTimerId = setTimeout(() => flush(), FLUSH_DELAY_MS)
    }
  }

  // Sends everything queued, in batches. keepalive lets the last batch finish
  // while the page is being left. A failed batch is not sent again: losing a
  // few events is better than a retry loop, and the server ignores repeats.
  function flush({ keepalive = false } = {}) {
    clearTimeout(flushTimerId)
    flushTimerId = null
    // Another tab may have turned usage stats off since these were queued.
    if (!isSending()) {
      queue = []
      return
    }
    while (queue.length > 0) {
      const batch = queue.slice(0, MAX_EVENTS_PER_BATCH)
      queue = queue.slice(MAX_EVENTS_PER_BATCH)
      sendEvents(batch, { keepalive })
    }
  }

  return { track, flush, isSending, isTurnedOff, setTurnedOn, browserAsksNotToTrack }
}

// A tracker for pages without usage stats (tests, the local server).
export function createSilentTracker() {
  return {
    track() {},
    flush() {},
    isSending: () => false,
    isTurnedOff: () => false,
    setTurnedOn() {},
    browserAsksNotToTrack: false
  }
}

// Storage can be blocked or full; usage stats never break the chat.
function readText(storage, key) {
  try {
    return storage.getItem(key)
  } catch {
    return null
  }
}

function writeText(storage, key, text) {
  try {
    storage.setItem(key, text)
  } catch {
    // Without storage every page load is a new session.
  }
}

function removeKey(storage, key) {
  try {
    storage.removeItem(key)
  } catch {
    // Nothing to remove.
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
