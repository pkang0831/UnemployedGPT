// Browser storage for settings, chat history and appearance. History uses
// schema v2 (string ids, see docs/phase4-design.md). Data saved as v1 under
// "lazy1" is converted once; v1 is removed only after the v2 copy is verified.
// Every access is wrapped because storage can be disabled or full, and loaded
// data is validated because it may be old, edited by hand or corrupted.

import { MOODS, PERSONAS } from './content.js'
import { identifyJokeId } from './humor.js'
import { containsHangul } from './text.js'

export const HISTORY_LIMIT = 60
export const HISTORY_KEY = 'unemployedgpt.v2'
export const LEGACY_HISTORY_KEY = 'lazy1'
export const ACCOUNT_SYNC_KEY = 'unemployedgpt.account-sync.v1'

const SCHEMA_VERSION = 2
const APPEARANCE_KEY = 'appearance'
const APPEARANCES = ['light', 'dark', 'system']
const DEFAULT_APPEARANCE = 'light'
const LANGUAGES = ['en', 'ko']
// An older version reads an unknown generator, such as claude, as scripted.
const SAVED_GENERATORS = ['scripted', 'model', 'claude']
const VOTES = ['funny', 'meh']
const DEFAULT_PERSONA_ID = PERSONAS[0].id
const DEFAULT_MOOD_ID = MOODS[0].id
const TURN_FIELDS = [
  'turnId', 'chatId', 'createdAt', 'language', 'personaId', 'moodId',
  'prompt', 'reply', 'generator', 'jokeId', 'retryOfTurnId', 'vote'
]

// Returns the saved state, how many saved turns were dropped while reading, and
// whether it came from v1 and still has to be written as v2.
export function loadSavedState(storage, createId) {
  const storedState = parseJson(readText(storage, HISTORY_KEY))
  const legacyText = readText(storage, LEGACY_HISTORY_KEY)
  const hasCurrentState =
    isPlainObject(storedState) && storedState.schemaVersion === SCHEMA_VERSION

  // v1 is still there only when it was never converted or the last try failed.
  if (!hasCurrentState && legacyText !== null) {
    const migrated = migrateLegacyState(parseJson(legacyText), createId)
    return { ...migrated, isFromLegacy: true }
  }
  const source = hasCurrentState ? storedState : {}
  return { ...validateState(source, createId), isFromLegacy: false }
}

export function saveState(storage, savedState) {
  return writeText(storage, HISTORY_KEY, JSON.stringify(toStoredState(savedState)))
}

// Writes converted v1 data as v2 and removes v1 only after the v2 copy reads back
// unchanged. On any failure v1 stays, so nothing is lost and the next start
// tries again.
export function completeLegacyMigration(storage, savedState) {
  const expectedText = JSON.stringify(toStoredState(savedState))
  const written = writeText(storage, HISTORY_KEY, expectedText)
  if (!written || readText(storage, HISTORY_KEY) !== expectedText) {
    removeKey(storage, HISTORY_KEY)
    return false
  }
  // v2 is now the saved copy. If v1 cannot be removed, clearing history does it.
  removeKey(storage, LEGACY_HISTORY_KEY)
  return true
}

// Joins the history saved in the user's account with this device's. The
// account's copy of a turn wins (a vote changed on another device), turns
// only here are kept and returned as localOnlyTurns to be uploaded, and the
// newest HISTORY_LIMIT remain, newest first (turns without a time last).
// syncedTurnIds are turns this device already saw in the account: one that is
// missing there now was deleted on another device, so it is dropped here too
// instead of being uploaded again.
export function mergeSavedTurns(localTurns, accountTurns, createId,
  syncedTurnIds = new Set()) {
  const validAccountTurns = accountTurns
    .map(turn => validateTurn(turn, createId))
    .filter(Boolean)
  const accountTurnIds = new Set(validAccountTurns.map(turn => turn.turnId))
  const localOnlyTurns = localTurns.filter(turn =>
    !accountTurnIds.has(turn.turnId) && !syncedTurnIds.has(turn.turnId))
  const turns = [...validAccountTurns, ...localOnlyTurns]
    .sort(newestFirst)
    .slice(0, HISTORY_LIMIT)
  return { turns, localOnlyTurns }
}

// ---- Which turns are in which account ------------------------------------

// The device remembers which of its saved turns are in which account, so that
// one person's turns are never uploaded into another person's account after a
// logout or an expired login, and a turn deleted on another device is not
// uploaded again. The account is kept as a SHA-256 of its email address.
const ACCOUNT_SYNC_SCHEMA_VERSION = 1
const ACCOUNT_KEY_PATTERN = /^[0-9a-f]{64}$/

export async function accountKeyFor(email) {
  const emailBytes = new TextEncoder().encode(email.trim().toLowerCase())
  const digest = await crypto.subtle.digest('SHA-256', emailBytes)
  const digestBytes = [...new Uint8Array(digest)]
  return digestBytes.map(byte => byte.toString(16).padStart(2, '0')).join('')
}

// { accountKey, turnIds } with turnIds a Set, or null when nothing readable is
// stored.
export function loadAccountSync(storage) {
  const stored = parseJson(readText(storage, ACCOUNT_SYNC_KEY))
  const isReadable = isPlainObject(stored) &&
    stored.schemaVersion === ACCOUNT_SYNC_SCHEMA_VERSION &&
    ACCOUNT_KEY_PATTERN.test(stored.accountKey) &&
    Array.isArray(stored.turnIds)
  if (!isReadable) return null
  const turnIds = stored.turnIds.filter(turnId => nonEmptyString(turnId) !== null)
  return { accountKey: stored.accountKey, turnIds: new Set(turnIds) }
}

export function saveAccountSync(storage, { accountKey, turnIds }) {
  const stored = {
    schemaVersion: ACCOUNT_SYNC_SCHEMA_VERSION,
    accountKey,
    turnIds: [...turnIds]
  }
  return writeText(storage, ACCOUNT_SYNC_KEY, JSON.stringify(stored))
}

export function removeAccountSync(storage) {
  return removeKey(storage, ACCOUNT_SYNC_KEY)
}

function newestFirst(turn, otherTurn) {
  const time = turn.createdAt === null ? -Infinity : Date.parse(turn.createdAt)
  const otherTime =
    otherTurn.createdAt === null ? -Infinity : Date.parse(otherTurn.createdAt)
  if (time === otherTime) return 0
  return otherTime > time ? 1 : -1
}

// Used when the user clears history, in case a failed conversion left v1 behind.
export function removeLegacyHistory(storage) {
  return removeKey(storage, LEGACY_HISTORY_KEY)
}

// ---- Schema v2 -------------------------------------------------------------

function toStoredState({ uiLanguage, personaId, turns }) {
  // Only listed fields are written, and serious-mode turns never are, whatever
  // the caller passes.
  const savableTurns = turns.filter(turn => turn.generator !== 'serious')
  return {
    schemaVersion: SCHEMA_VERSION,
    settings: { uiLanguage, personaId },
    turns: savableTurns.map(turn =>
      Object.fromEntries(TURN_FIELDS.map(field => [field, turn[field]]))
    )
  }
}

function validateState(source, createId) {
  const settings = isPlainObject(source.settings) ? source.settings : {}
  const savedTurns = Array.isArray(source.turns) ? source.turns : []
  const validTurns = savedTurns
    .map(turn => validateTurn(turn, createId))
    .filter(Boolean)
    .slice(0, HISTORY_LIMIT)
  const uiLanguage =
    LANGUAGES.includes(settings.uiLanguage) ? settings.uiLanguage : 'en'
  const personaId =
    isPersonaId(settings.personaId) ? settings.personaId : DEFAULT_PERSONA_ID
  return {
    savedState: { uiLanguage, personaId, turns: validTurns },
    removedTurnCount: savedTurns.length - validTurns.length
  }
}

// Returns a clean copy of a saved v2 turn, or null when it must not be kept.
function validateTurn(turn, createId) {
  if (!isPlainObject(turn)) return null
  if (typeof turn.prompt !== 'string' || typeof turn.reply !== 'string') return null
  if (turn.generator === 'serious') return null
  return {
    turnId: nonEmptyString(turn.turnId) ?? createId(),
    // A turn without a chat is shown as a chat of its own.
    chatId: nonEmptyString(turn.chatId) ?? createId(),
    createdAt: isDateText(turn.createdAt) ? turn.createdAt : null,
    language:
      LANGUAGES.includes(turn.language) ? turn.language : languageOf(turn.reply),
    personaId: isPersonaId(turn.personaId) ? turn.personaId : DEFAULT_PERSONA_ID,
    moodId: isMoodId(turn.moodId) ? turn.moodId : DEFAULT_MOOD_ID,
    prompt: turn.prompt,
    reply: turn.reply,
    generator: SAVED_GENERATORS.includes(turn.generator) ? turn.generator : 'scripted',
    jokeId: nonEmptyString(turn.jokeId),
    retryOfTurnId: nonEmptyString(turn.retryOfTurnId),
    vote: VOTES.includes(turn.vote) ? turn.vote : null
  }
}

// ---- Schema v1 conversion --------------------------------------------------

// v1: { ko, mode, list } where each turn is { q, m, v, g, n, safe, ai, a }.
function migrateLegacyState(legacySource, createId) {
  const source = isPlainObject(legacySource) ? legacySource : {}
  const legacyTurns = Array.isArray(source.list) ? source.list : []
  const turns = legacyTurns
    .map(validateLegacyTurn)
    .filter(Boolean)
    .slice(0, HISTORY_LIMIT)
    .map(turn => convertLegacyTurn(turn, createId))
  const personaIndex = isIndexOf(source.mode, PERSONAS) ? source.mode : 0
  return {
    savedState: {
      uiLanguage: source.ko === true ? 'ko' : 'en',
      personaId: PERSONAS[personaIndex].id,
      turns
    },
    removedTurnCount: legacyTurns.length - turns.length
  }
}

// Returns a clean copy of a saved v1 turn, or null when it must not be kept.
function validateLegacyTurn(turn) {
  if (!isPlainObject(turn)) return null
  if (typeof turn.q !== 'string' || typeof turn.a !== 'string') return null
  // Serious-mode exchanges are never kept, including ones an older version saved.
  if (turn.safe === true) return null
  return {
    q: turn.q,
    a: turn.a,
    m: isIndexOf(turn.m, PERSONAS) ? turn.m : 0,
    n: isIndexOf(turn.n, MOODS) ? turn.n : 0,
    g: Number.isFinite(turn.g) ? turn.g : undefined,
    v: [1, -1].includes(turn.v) ? turn.v : 0,
    ai: turn.ai === true
  }
}

// Unknown facts stay null rather than guessed: v1 had no times, and a repeated
// prompt may be a retry or the same question asked again.
function convertLegacyTurn(legacyTurn, createId) {
  const personaId = PERSONAS[legacyTurn.m].id
  const generator = legacyTurn.ai ? 'model' : 'scripted'
  return {
    turnId: createId(),
    // v1 showed a turn without a chat group as a chat of its own.
    chatId: legacyTurn.g === undefined ? createId() : `legacy-${legacyTurn.g}`,
    createdAt: null,
    language: languageOf(legacyTurn.a),
    personaId,
    moodId: MOODS[legacyTurn.n].id,
    prompt: legacyTurn.q,
    reply: legacyTurn.a,
    generator,
    jokeId: generator === 'scripted' ? identifyJokeId(legacyTurn.a, personaId) : null,
    retryOfTurnId: null,
    vote: legacyVoteOf(legacyTurn.v)
  }
}

function legacyVoteOf(legacyVote) {
  if (legacyVote === 1) return 'funny'
  if (legacyVote === -1) return 'meh'
  return null
}

// ---- Appearance ------------------------------------------------------------

export function loadAppearance(storage) {
  const savedAppearance = readText(storage, APPEARANCE_KEY)
  return APPEARANCES.includes(savedAppearance) ? savedAppearance : DEFAULT_APPEARANCE
}

export function saveAppearance(storage, appearance) {
  return writeText(storage, APPEARANCE_KEY, appearance)
}

// ---- Helpers ---------------------------------------------------------------

// Replies are in the language the user was answered in.
function languageOf(replyText) {
  return containsHangul(replyText) ? 'ko' : 'en'
}

function isPersonaId(value) {
  return PERSONAS.some(persona => persona.id === value)
}

function isMoodId(value) {
  return MOODS.some(mood => mood.id === value)
}

function nonEmptyString(value) {
  return typeof value === 'string' && value !== '' ? value : null
}

function isDateText(value) {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIndexOf(value, list) {
  return Number.isInteger(value) && value >= 0 && value < list.length
}

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// Returns null when the key is missing or storage cannot be read.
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
    return true
  } catch {
    return false
  }
}

function removeKey(storage, key) {
  try {
    storage.removeItem(key)
    return true
  } catch {
    return false
  }
}
