// The usage-stats events the page may send to the hosted app, schema version
// 1 (docs/analytics-events.md). Every event type lists its properties and the
// kind of value each one takes. Only ids, fixed words and numbers fit, so
// nothing the user typed and nothing a model wrote can be sent. The page
// builds events with this list and the server checks every event against it.

import { MOODS, PERSONAS } from './content.js'

export const ANALYTICS_SCHEMA_VERSION = 1
export const MAX_EVENTS_PER_BATCH = 25
// Older events are dropped: the page sends within seconds, so an old one is
// either a wrong clock or a replay.
export const MAX_EVENT_AGE_MS = 24 * 60 * 60 * 1000
const MAX_CLOCK_AHEAD_MS = 5 * 60 * 1000

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/
// A version may name a model and a prompt: "claude-opus-5-6/unemployed-chat-v4".
const VERSION_PATTERN = /^[A-Za-z0-9_./:-]{1,80}$/
const CODE_PATTERN = /^[a-z_]{1,32}$/
const HOST_PATTERN = /^(?=.{1,100}$)[a-z0-9-]+(?:\.[a-z0-9-]+)*$/
const CAMPAIGN_PATTERN = /^[a-z0-9._-]{1,64}$/
const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{12}$/
const ISO_TIME_PATTERN = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/

const LANGUAGES = ['en', 'ko']
export const RESPONSE_SOURCES = ['scripted', 'model', 'claude']
const MOOD_SOURCES = ['pinned', 'retry', 'trigger', 'default', 'rule']
const VOTES = ['funny', 'meh']

// ---- Kinds of value ------------------------------------------------------

const oneOf = values => value => values.includes(value)
const orNull = isValid => value => value === null || isValid(value)
const matches = pattern => value => typeof value === 'string' && pattern.test(value)
const wholeNumber = (min, max) => value =>
  Number.isSafeInteger(value) && value >= min && value <= max
const isProbability = value =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1
const isBoolean = value => typeof value === 'boolean'

const isId = matches(ID_PATTERN)
const isVersion = matches(VERSION_PATTERN)
const isLanguage = oneOf(LANGUAGES)
const isPersonaId = oneOf(PERSONAS.map(persona => persona.id))
const isMoodId = oneOf(MOODS.map(mood => mood.id))
const isResponseSource = oneOf(RESPONSE_SOURCES)
const isTurnNumber = wholeNumber(1, 1000)
const isLatencyMs = wholeNumber(0, 600_000)
const isCampaignWord = orNull(matches(CAMPAIGN_PATTERN))

// ---- Events --------------------------------------------------------------

const replyActionProperties = { jokeId: orNull(isId), responseSource: isResponseSource }
const voteProperties = { ...replyActionProperties, previousVote: orNull(oneOf(VOTES)) }

// Every property listed here must be present; null means "not known".
export const EVENT_PROPERTIES = {
  // Acquisition, once per page load.
  landing_viewed: {
    referrerHost: orNull(matches(HOST_PATTERN)),
    utmSource: isCampaignWord,
    utmMedium: isCampaignWord,
    utmCampaign: isCampaignWord
  },
  // A new session: the first event after 30 minutes without any.
  session_started: {},
  // Engagement. Turn events are sent only for turns that are saved, so never
  // for temporary chats or serious-mode exchanges.
  conversation_started: { chatMode: oneOf(['claude', 'local']) },
  message_sent: {
    turnNumber: isTurnNumber,
    promptLength: wholeNumber(1, 2000),
    language: isLanguage,
    personaId: isPersonaId,
    isRetry: isBoolean
  },
  reply_received: {
    turnNumber: isTurnNumber,
    responseSource: isResponseSource,
    generatorVersion: orNull(isVersion),
    modelId: orNull(isId),
    promptVersion: orNull(isId),
    jokeId: orNull(isId),
    personaId: isPersonaId,
    moodId: isMoodId,
    moodSource: orNull(oneOf(MOOD_SOURCES)),
    responseLatencyMs: isLatencyMs,
    // Why a local reply stands in for Claude, when it does.
    fallbackReason: orNull(oneOf(['free_limit', 'free_budget', 'budget', 'paused'])),
    retryOfTurnId: orNull(isId),
    candidateCount: wholeNumber(1, 1000),
    selectionProbability: orNull(isProbability),
    rankingVersion: orNull(isVersion),
    contentVersion: orNull(isVersion)
  },
  reply_failed: {
    turnNumber: isTurnNumber,
    errorCode: matches(CODE_PATTERN),
    responseLatencyMs: isLatencyMs
  },
  // "Try again" was used. It is not a negative vote.
  reply_regenerated: { retryOfTurnId: isId, responseSource: isResponseSource },
  persona_changed: { fromPersonaId: isPersonaId, toPersonaId: isPersonaId },
  language_changed: { fromLanguage: isLanguage, toLanguage: isLanguage },
  // Humor.
  funny_vote: voteProperties,
  meh_vote: voteProperties,
  vote_removed: voteProperties,
  reply_copied: {
    ...replyActionProperties,
    method: oneOf(['clipboard', 'fallback_dialog'])
  },
  // Opening the share dialog. It says nothing about whether anything was shared.
  share_clicked: {
    ...replyActionProperties,
    trigger: oneOf(['reply_button', 'header_button'])
  },
  share_image_downloaded: replyActionProperties,
  // Only when the share sheet reported success: the image, or a share link.
  share_completed: {
    ...replyActionProperties,
    method: oneOf(['web_share', 'link_share'])
  },
  // A share link was made (docs/sharing.md); copying it is not sharing.
  share_link_created: {
    ...replyActionProperties,
    scope: oneOf(['reply', 'chat']),
    turnCount: wholeNumber(1, 10)
  },
  share_link_copied: replyActionProperties,
  // Monetization as the page sees it. Payments and spent credits are counted
  // from the server's credit ledger instead, never from these.
  free_limit_reached: {},
  login_started: { method: oneOf(['google', 'email']) },
  login_completed: {},
  checkout_started: {},
  checkout_cancelled: {}
}

// Fields a future reply generator may add to reply_received, only when it has
// a real value for them. They are never filled with a guess.
export const OPTIONAL_REPLY_PROPERTIES = {
  experimentId: isId,
  experimentAssignment: isId,
  generationStrategy: isId,
  humorStrategy: isId,
  selectedCandidateId: isId
}

// Fields an event may leave out. A landing through a share link names the
// share and whether it was the share page or the app; a landing with
// utm_content or a referral id (?ref= or ?referral_id=) names those.
const OPTIONAL_PROPERTIES = {
  reply_received: OPTIONAL_REPLY_PROPERTIES,
  landing_viewed: {
    shareId: matches(SHARE_ID_PATTERN),
    page: oneOf(['app', 'share']),
    utmContent: matches(CAMPAIGN_PATTERN),
    referralId: matches(CAMPAIGN_PATTERN)
  }
}

const ENVELOPE_FIELDS = [
  'eventId', 'eventType', 'schemaVersion', 'occurredAt', 'sessionId',
  'chatId', 'turnId', 'appVersion', 'uiLanguage', 'properties'
]

// The event with only its known fields, or null when anything does not fit.
export function validateAnalyticsEvent(event, nowMs) {
  if (!isPlainObject(event) || !hasExactKeys(event, ENVELOPE_FIELDS)) return null
  // hasOwn, so that a name such as "constructor" is not taken for an event.
  if (!Object.hasOwn(EVENT_PROPERTIES, event.eventType)) return null
  const envelopeFits = isId(event.eventId) &&
    event.schemaVersion === ANALYTICS_SCHEMA_VERSION &&
    isRecentTime(event.occurredAt, nowMs) &&
    isId(event.sessionId) &&
    orNull(isId)(event.chatId) &&
    orNull(isId)(event.turnId) &&
    isVersion(event.appVersion) &&
    isLanguage(event.uiLanguage)
  if (!envelopeFits) return null
  if (!propertiesFit(event.eventType, event.properties)) return null
  return Object.fromEntries(ENVELOPE_FIELDS.map(field => [field, event[field]]))
}

function propertiesFit(eventType, properties) {
  if (!isPlainObject(properties)) return false
  const requiredProperties = EVENT_PROPERTIES[eventType]
  const optionalProperties = OPTIONAL_PROPERTIES[eventType] ?? {}
  for (const [name, value] of Object.entries(properties)) {
    let isValid = null
    if (Object.hasOwn(requiredProperties, name)) isValid = requiredProperties[name]
    else if (Object.hasOwn(optionalProperties, name)) isValid = optionalProperties[name]
    if (!isValid || !isValid(value)) return false
  }
  const requiredNames = Object.keys(requiredProperties)
  return requiredNames.every(name => Object.hasOwn(properties, name))
}

function isRecentTime(text, nowMs) {
  if (typeof text !== 'string' || !ISO_TIME_PATTERN.test(text)) return false
  const time = Date.parse(text)
  return time > nowMs - MAX_EVENT_AGE_MS && time < nowMs + MAX_CLOCK_AHEAD_MS
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasExactKeys(value, fields) {
  const keys = Object.keys(value)
  const hasEveryField = fields.every(field => Object.hasOwn(value, field))
  return keys.length === fields.length && hasEveryField
}

// ---- Acquisition ---------------------------------------------------------

// The share id of a visit through a share link's "Ask it yourself" (?s=…),
// or null.
export function readShareId(searchText) {
  const shareId = new URLSearchParams(searchText).get('s')
  return shareId !== null && SHARE_ID_PATTERN.test(shareId) ? shareId : null
}

// Lowercased UTM words, or null when absent or not a plain word.
export function readCampaign(searchText) {
  const query = new URLSearchParams(searchText)
  return {
    utmSource: readCampaignWord(query, 'utm_source'),
    utmMedium: readCampaignWord(query, 'utm_medium'),
    utmCampaign: readCampaignWord(query, 'utm_campaign')
  }
}

// utm_content and a referral id (?ref=, else ?referral_id=), lowercased
// plain words, each only when present, as landing_viewed leaves them out.
export function readCampaignDetails(searchText) {
  const query = new URLSearchParams(searchText)
  const details = {}
  const utmContent = readCampaignWord(query, 'utm_content')
  const referralId =
    readCampaignWord(query, 'ref') ?? readCampaignWord(query, 'referral_id')
  if (utmContent) details.utmContent = utmContent
  if (referralId) details.referralId = referralId
  return details
}

// The address words that carry a campaign, taken out once read.
export const CAMPAIGN_QUERY_NAMES = ['s', 'ref', 'referral_id']

function readCampaignWord(query, name) {
  const value = query.get(name)?.trim().toLowerCase().slice(0, 64) ?? null
  return value !== null && CAMPAIGN_PATTERN.test(value) ? value : null
}

// The referring site's host, never its path or query; null for this site.
export function readReferrerHost(referrer, ownHost) {
  let host
  try {
    host = new URL(referrer).hostname.toLowerCase()
  } catch {
    return null
  }
  if (host === ownHost || !HOST_PATTERN.test(host)) return null
  return host
}
