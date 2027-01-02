// The page's only usage-stats request: a batch of events to its own server
// (docs/analytics-events.md). Resolves with whether the server took them. It
// never rejects.

const EVENTS_URL = '/api/events'

export async function sendEvents(events, { keepalive = false } = {}) {
  try {
    const response = await fetch(EVENTS_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
      // Lets a batch sent while the page is being left still arrive.
      keepalive,
      cache: 'no-store'
    })
    return response.ok
  } catch {
    return false
  }
}
