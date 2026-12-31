// Browser storage for chat history and appearance. The history format is v1:
// { ko, mode, list } where each turn is { q, m, v, g, n, safe, ai, a }.
// Every access is wrapped because storage can be disabled or full, and loaded
// data is validated because it may be old, edited by hand or corrupted.

import { MOODS, PERSONAS } from './content.js'

export const HISTORY_LIMIT = 60

const HISTORY_KEY = 'lazy1'
const APPEARANCE_KEY = 'appearance'
const APPEARANCES = ['light', 'dark', 'system']
const DEFAULT_APPEARANCE = 'light'
const VOTES = [1, 0, -1]

// Returns a valid state plus how many saved turns were dropped while reading.
export function loadSavedState(storage) {
  let parsed = null
  try {
    parsed = JSON.parse(storage.getItem(HISTORY_KEY))
  } catch {
    // Unreadable storage counts as empty.
  }
  const source = isPlainObject(parsed) ? parsed : {}
  const savedTurns = Array.isArray(source.list) ? source.list : []
  const validTurns = savedTurns
    .map(validateTurn)
    .filter(Boolean)
    .slice(0, HISTORY_LIMIT)
  return {
    savedState: {
      ko: source.ko === true,
      mode: isIndexOf(source.mode, PERSONAS) ? source.mode : 0,
      list: validTurns
    },
    removedTurnCount: savedTurns.length - validTurns.length
  }
}

// Returns a clean copy of a saved turn, or null when it must not be kept.
function validateTurn(turn) {
  if (!isPlainObject(turn)) return null
  if (typeof turn.q !== 'string' || typeof turn.a !== 'string') return null
  // Serious-mode exchanges are never kept, including ones an older version saved.
  if (turn.safe === true) return null
  return {
    q: turn.q,
    m: isIndexOf(turn.m, PERSONAS) ? turn.m : 0,
    v: VOTES.includes(turn.v) ? turn.v : 0,
    // Turns saved before chat groups existed have no g; the app assigns one.
    g: Number.isFinite(turn.g) ? turn.g : undefined,
    n: isIndexOf(turn.n, MOODS) ? turn.n : 0,
    safe: false,
    ai: turn.ai === true,
    a: turn.a
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isIndexOf(value, list) {
  return Number.isInteger(value) && value >= 0 && value < list.length
}

export function saveState(storage, { ko, mode, list }) {
  try {
    storage.setItem(HISTORY_KEY, JSON.stringify({ ko, mode, list }))
    return true
  } catch {
    return false
  }
}

export function loadAppearance(storage) {
  try {
    const savedAppearance = storage.getItem(APPEARANCE_KEY)
    if (APPEARANCES.includes(savedAppearance)) return savedAppearance
  } catch {
    // Fall through to the default.
  }
  return DEFAULT_APPEARANCE
}

export function saveAppearance(storage, appearance) {
  try {
    storage.setItem(APPEARANCE_KEY, appearance)
    return true
  } catch {
    return false
  }
}
