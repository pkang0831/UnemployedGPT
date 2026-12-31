// Local event log for future preference learning (see docs/phase4-design.md).
// It stays in this browser: there is no network code here or anywhere else.
// Events hold ids and coarse features, never prompt or reply text. The caller
// decides which turns may be logged and never passes temporary or serious ones.

export const EVENTS_KEY = 'unemployedgpt.events.v1'
export const MAX_EVENTS = 1_000
export const RETENTION_MS = 30 * 24 * 60 * 60 * 1_000
export const REPEAT_CLICK_WINDOW_MS = 1_000

const LOG_SCHEMA_VERSION = 1
const EVENT_SCHEMA_VERSION = 1
const ENVELOPE_FIELDS = [
  'eventId', 'eventType', 'schemaVersion', 'timestamp',
  'sessionId', 'chatId', 'turnId', 'appVersion'
]
// Clicks a double click could send twice. Votes are not here: every vote event
// is a real change of value.
const CLICK_EVENT_TYPES = [
  'reply_copied', 'share_clicked', 'share_image_downloaded', 'share_completed'
]

export function createEventLog({ storage, now, createId, appVersion }) {
  // One id per page load. It is kept in memory only, so it cannot link visits.
  const sessionId = createId()

  // Returns whether the event was stored. A full or blocked storage drops the
  // event silently: logging must never break the chat.
  function record(eventType, { chatId, turnId, ...details }) {
    const event = {
      eventId: createId(),
      eventType,
      schemaVersion: EVENT_SCHEMA_VERSION,
      timestamp: new Date(now()).toISOString(),
      sessionId,
      chatId,
      turnId,
      appVersion,
      ...details
    }
    const isRecent = storedEvent =>
      now() - Date.parse(storedEvent.timestamp) < RETENTION_MS
    const recentEvents = readEvents(storage).filter(isRecent)
    if (recentEvents.some(storedEvent => isDuplicate(event, storedEvent))) return false

    const newestEvents = [...recentEvents, event].slice(-MAX_EVENTS)
    return writeEvents(storage, newestEvents)
  }

  function clear() {
    try {
      storage.removeItem(EVENTS_KEY)
      return true
    } catch {
      return false
    }
  }

  return { record, clear }
}

function isDuplicate(event, storedEvent) {
  if (storedEvent.eventId === event.eventId) return true
  const sameTarget =
    storedEvent.eventType === event.eventType && storedEvent.turnId === event.turnId
  if (!sameTarget) return false
  // A turn is shown once; drawing it again is not a new impression.
  if (event.eventType === 'reply_shown') return true
  if (!CLICK_EVENT_TYPES.includes(event.eventType)) return false

  const eventTime = Date.parse(event.timestamp)
  const storedEventTime = Date.parse(storedEvent.timestamp)
  const isRepeatClick = eventTime - storedEventTime < REPEAT_CLICK_WINDOW_MS
  return isRepeatClick && detailsText(event) === detailsText(storedEvent)
}

function detailsText(event) {
  const detailEntries = Object.entries(event)
    .filter(([field]) => !ENVELOPE_FIELDS.includes(field))
  return JSON.stringify(detailEntries)
}

// Unreadable or unexpected data counts as an empty log.
function readEvents(storage) {
  let storedLog = null
  try {
    storedLog = JSON.parse(storage.getItem(EVENTS_KEY))
  } catch {
    return []
  }
  const isCurrentLog = storedLog?.schemaVersion === LOG_SCHEMA_VERSION &&
    Array.isArray(storedLog.events)
  return isCurrentLog ? storedLog.events.filter(isReadableEvent) : []
}

function isReadableEvent(storedEvent) {
  return typeof storedEvent === 'object' && storedEvent !== null &&
    typeof storedEvent.eventId === 'string' &&
    typeof storedEvent.eventType === 'string' &&
    !Number.isNaN(Date.parse(storedEvent.timestamp))
}

// When storage is full, the older half is dropped and the write tried once more.
function writeEvents(storage, events) {
  if (writeLog(storage, events)) return true
  const newerHalf = events.slice(Math.floor(events.length / 2))
  return writeLog(storage, newerHalf)
}

function writeLog(storage, events) {
  try {
    const log = { schemaVersion: LOG_SCHEMA_VERSION, events }
    storage.setItem(EVENTS_KEY, JSON.stringify(log))
    return true
  } catch {
    return false
  }
}
