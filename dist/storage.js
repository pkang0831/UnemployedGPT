// Browser storage for chat history and appearance. The history format is v1:
// { ko, mode, list } where each turn is { q, m, v, g, n, safe, ai, a }.
// Every access is wrapped because storage can be disabled or full.

const HISTORY_KEY = 'lazy1'
const APPEARANCE_KEY = 'appearance'
const APPEARANCES = ['light', 'dark', 'system']
const DEFAULT_APPEARANCE = 'light'

export function loadSavedState(storage) {
  try {
    return JSON.parse(storage.getItem(HISTORY_KEY)) || {}
  } catch {
    return {}
  }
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
