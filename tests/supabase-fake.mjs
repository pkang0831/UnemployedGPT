import { createHash } from 'node:crypto'
import { createSupabaseClient } from '../server/supabase.js'

// A stand-in for Supabase, used through the real client in server/supabase.js.
// It records every request and keeps sessions, free reply counts and credit
// balances in memory, with the same rules as the SQL functions.

export const SUPABASE_URL = 'https://abcdefghijklmnopqrst.supabase.co'
export const PUBLISHABLE_KEY = 'sb_publishable_test_publishable_key'
export const SECRET_KEY = 'sb_secret_test_secret_key_value'
export const USER_ID = '11111111-2222-3333-4444-555555555555'
export const USER_EMAIL = 'pat@example.com'

// failingPaths answer with an error. counts.errorBodyReads counts reads of an
// error answer's body, which the server must never do.
export function fakeSupabase({ failingPaths = [] } = {}) {
  const requests = []
  const sessions = new Map()
  const freeCounts = new Map()
  const balances = new Map()
  const ledger = []
  const grantedSessions = new Set()
  // Saved chat turns as table rows, by user id.
  const chatTurns = new Map()
  // Usage-stats rows by event_id, and "visitor_key user_id" pairs.
  const analyticsEvents = new Map()
  const identityLinks = new Set()
  const counts = { errorBodyReads: 0, analyticsCleanups: 0 }

  function unreadableErrorResponse() {
    const readBody = async () => {
      counts.errorBodyReads++
      return {}
    }
    return { ok: false, status: 500, json: readBody, text: readBody }
  }

  function takeFreeCall({ p_subjects: subjects, p_limits: limits }) {
    const isFull = subjects.some((subject, index) =>
      (freeCounts.get(subject) ?? 0) >= limits[index])
    if (isFull) return false
    for (const subject of subjects) {
      freeCounts.set(subject, (freeCounts.get(subject) ?? 0) + 1)
    }
    return true
  }

  function spendCredits(body) {
    const newBalance = (balances.get(body.p_user_id) ?? 0) - body.p_amount_nano_usd
    balances.set(body.p_user_id, newBalance)
    ledger.push(body)
    return newBalance
  }

  function grantPurchaseCredits(body) {
    if (grantedSessions.has(body.p_checkout_session_id)) return false
    grantedSessions.add(body.p_checkout_session_id)
    const newBalance = (balances.get(body.p_user_id) ?? 0) + body.p_amount_nano_usd
    balances.set(body.p_user_id, newBalance)
    ledger.push(body)
    return true
  }

  function saveChatTurns({ p_user_id: userId, p_turns: rows, p_keep: keep }) {
    const existingRows = chatTurns.get(userId) ?? []
    const byTurnId = new Map(existingRows.map(row => [row.turn_id, row]))
    // Postgres answers a timestamptz as "2027-01-01T10:00:00+00:00".
    for (const row of rows) {
      const createdAt = row.created_at === null
        ? null
        : new Date(row.created_at).toISOString().replace('.000Z', '+00:00')
      byTurnId.set(row.turn_id, { ...row, created_at: createdAt })
    }
    const newestFirst = [...byTurnId.values()].sort((row, other) =>
      String(other.created_at ?? '').localeCompare(String(row.created_at ?? '')))
    chatTurns.set(userId, newestFirst.slice(0, keep))
  }

  async function fetchImpl(url, options) {
    const { pathname, searchParams } = new URL(url)
    const body = options.body === undefined ? undefined : JSON.parse(options.body)
    requests.push({ url, pathname, searchParams, method: options.method,
      headers: options.headers, body })
    if (failingPaths.includes(pathname)) return unreadableErrorResponse()
    if (pathname === '/auth/v1/otp') return Response.json({})
    if (pathname === '/auth/v1/token') {
      if (body.auth_code !== 'good-code') return unreadableErrorResponse()
      return Response.json({ access_token: 'unused', user: { id: USER_ID } })
    }
    if (pathname === '/rest/v1/sessions' && options.method === 'POST') {
      sessions.set(body.token_hash, body)
      return new Response(null, { status: 201 })
    }
    if (pathname === '/rest/v1/sessions' && options.method === 'DELETE') {
      const tokenHash = searchParams.get('token_hash')
      if (tokenHash) sessions.delete(tokenHash.replace(/^eq\./, ''))
      return new Response(null, { status: 204 })
    }
    if (pathname === '/rest/v1/rpc/find_session_user') {
      const row = sessions.get(body.p_token_hash)
      return Response.json(row ? [{ user_id: row.user_id, email: USER_EMAIL }] : [])
    }
    if (pathname === '/rest/v1/credit_balances') {
      const userId = searchParams.get('user_id').replace(/^eq\./, '')
      const rows = balances.has(userId)
        ? [{ balance_nano_usd: balances.get(userId) }]
        : []
      return Response.json(rows)
    }
    if (pathname === '/rest/v1/rpc/take_free_call') {
      return Response.json(takeFreeCall(body))
    }
    if (pathname === '/rest/v1/rpc/spend_credits') {
      return Response.json(spendCredits(body))
    }
    if (pathname === '/rest/v1/rpc/grant_purchase_credits') {
      return Response.json(grantPurchaseCredits(body))
    }
    if (pathname === '/rest/v1/rpc/save_chat_turns') {
      saveChatTurns(body)
      return new Response(null, { status: 204 })
    }
    if (pathname === '/rest/v1/chat_turns') {
      const userId = searchParams.get('user_id').replace(/^eq\./, '')
      if (options.method === 'DELETE') {
        chatTurns.delete(userId)
        return new Response(null, { status: 204 })
      }
      const limit = Number(searchParams.get('limit'))
      return Response.json((chatTurns.get(userId) ?? []).slice(0, limit))
    }
    if (pathname === '/rest/v1/analytics_events' && options.method === 'POST') {
      // on_conflict=event_id with ignore-duplicates: a stored id is skipped.
      for (const row of body) {
        if (!analyticsEvents.has(row.event_id)) analyticsEvents.set(row.event_id, row)
      }
      return new Response(null, { status: 201 })
    }
    if (pathname === '/rest/v1/identity_links' && options.method === 'POST') {
      for (const row of body) identityLinks.add(row.visitor_key + ' ' + row.user_id)
      return new Response(null, { status: 201 })
    }
    if (pathname === '/rest/v1/rpc/delete_old_analytics_events') {
      counts.analyticsCleanups++
      return Response.json(0)
    }
    throw new Error('Unexpected request to ' + pathname)
  }

  // Starts a session for USER_ID directly and returns its cookie value.
  function seedSession(token = 'e'.repeat(64)) {
    const tokenHash = createHash('sha256').update(token).digest('hex')
    sessions.set(tokenHash, { token_hash: tokenHash, user_id: USER_ID })
    return token
  }

  const client = createSupabaseClient({
    supabaseUrl: SUPABASE_URL,
    publishableKey: PUBLISHABLE_KEY,
    secretKey: SECRET_KEY,
    fetchImpl
  })

  return {
    client, requests, sessions, freeCounts, balances, ledger, chatTurns, counts,
    analyticsEvents, identityLinks, seedSession
  }
}
