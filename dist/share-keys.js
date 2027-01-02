// The delete keys of the share links this browser made (docs/sharing.md), so
// the share page can offer "Delete this share" to its creator only. Kept in
// localStorage, at most MAX_SHARE_KEYS, expired ones dropped.

export const SHARE_KEYS_KEY = 'unemployedgpt.shares.v1'
const MAX_SHARE_KEYS = 50

export function rememberShareKey(storage, { shareId, deleteKey, expiresAt }, nowMs) {
  const keptKeys = readShareKeys(storage, nowMs)
    .filter(saved => saved.shareId !== shareId)
  const newKey = { shareId, deleteKey, expiresAt }
  const newestKeys = [...keptKeys, newKey].slice(-MAX_SHARE_KEYS)
  writeShareKeys(storage, newestKeys)
}

export function findShareKey(storage, shareId, nowMs) {
  return readShareKeys(storage, nowMs).find(saved => saved.shareId === shareId) ?? null
}

export function forgetShareKey(storage, shareId, nowMs) {
  const keptKeys = readShareKeys(storage, nowMs)
    .filter(saved => saved.shareId !== shareId)
  writeShareKeys(storage, keptKeys)
}

// Unreadable, malformed or expired entries are dropped.
function readShareKeys(storage, nowMs) {
  let stored = null
  try {
    stored = JSON.parse(storage.getItem(SHARE_KEYS_KEY))
  } catch {
    return []
  }
  if (!Array.isArray(stored)) return []
  return stored.filter(saved =>
    typeof saved?.shareId === 'string' && typeof saved.deleteKey === 'string' &&
    Date.parse(saved.expiresAt) > nowMs)
}

function writeShareKeys(storage, shareKeys) {
  try {
    storage.setItem(SHARE_KEYS_KEY, JSON.stringify(shareKeys))
  } catch {
    // Without storage the creator cannot delete from the page; the link
    // still expires.
  }
}
