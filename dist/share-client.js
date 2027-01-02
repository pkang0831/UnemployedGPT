// The page's share-link requests to its own server (docs/sharing.md). They
// never reject.

const CREATE_URL = '/api/shares/create'
const DELETE_URL = '/api/shares/delete'

// { shareId, url, deleteKey, expiresAt } or { code } when it did not work.
export async function createShareLink(share) {
  try {
    const response = await fetch(CREATE_URL, jsonPost(share))
    const answer = await response.json()
    if (answer?.status === 'ok' && typeof answer.url === 'string') {
      const { shareId, url, deleteKey, expiresAt } = answer
      return { shareId, url, deleteKey, expiresAt }
    }
    return { code: typeof answer?.code === 'string' ? answer.code : 'failed' }
  } catch {
    return { code: 'failed' }
  }
}

// true when the share was deleted.
export async function deleteShareLink(shareId, deleteKey) {
  try {
    const response = await fetch(DELETE_URL, jsonPost({ shareId, deleteKey }))
    const answer = await response.json()
    return answer?.status === 'ok'
  } catch {
    return false
  }
}

function jsonPost(body) {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    cache: 'no-store'
  }
}
