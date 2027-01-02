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
// error answer's body, which the server must never do. now is the clock for
// reserve_reply's per-minute counts.
export function fakeSupabase({ failingPaths = [], now = () => 0 } = {}) {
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
  // Cost accounting, as reserve_reply and settle_reply keep it. The fake has
  // one day and one month: everything counts toward every budget.
  const reservations = new Map()
  // Requests that went to Claude, per "rate key minute", as reply_rate.
  const replyRate = new Map()
  const usageRecords = new Map()
  const budgetAlerts = new Set()
  const costControls = { claudeEnabled: true }
  // The owner dashboard: what it was asked and what it answers.
  // Share links by share_id, as table rows.
  const shares = new Map()
  const owner = {
    dashboardRequests: [], dashboardAnswer: { acquisition: {} }, expenses: [],
    viralityRequests: [], viralityAnswer: { linksCreated: 0 },
    growthRequests: [], growthAnswer: { activatedVisitors: 0 }
  }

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

  function budgetUsed(freeOnly) {
    const counted = row => !freeOnly || row.funding === 'free'
    const settled = [...usageRecords.values()].filter(counted)
      .reduce((total, row) => total + (row.provider_cost_nano_usd ?? 0), 0)
    const reserved = [...reservations.values()].filter(counted)
      .reduce((total, row) => total + row.reserved_cost_nano_usd, 0)
    return settled + reserved
  }

  // The 12-argument reserve_reply: busy and per-minute limits, then the rest.
  function reserveReply(body) {
    if (!body.p_rate_keys) return reserveFunding(body)
    const minute = Math.floor(now() / 60_000)
    const personKey = body.p_rate_keys[0]
    const personBusy = [...reservations.values()]
      .some(row => row.person_key === personKey)
    if (personBusy) return 'busy'
    const minuteKey = rateKey => rateKey + ' ' + minute
    const isOverLimit = body.p_rate_keys.some((rateKey, index) =>
      (replyRate.get(minuteKey(rateKey)) ?? 0) >= body.p_rate_limits[index])
    if (isOverLimit) return 'rate_limited'
    const funding = reserveFunding(body)
    if (funding === 'free' || funding === 'credits') {
      reservations.get(body.p_request_id).person_key = personKey
      for (const rateKey of body.p_rate_keys) {
        replyRate.set(minuteKey(rateKey), (replyRate.get(minuteKey(rateKey)) ?? 0) + 1)
      }
    }
    return funding
  }

  function reserveFunding(body) {
    if (!costControls.claudeEnabled) return 'paused'
    const enforce = body.p_enforce_budgets
    const reserve = body.p_reserved_cost_nano_usd
    const exceeds = budget => budget !== null && budgetUsed(false) + reserve > budget
    if (enforce && (exceeds(body.p_total_day_budget_nano_usd) ||
        exceeds(body.p_total_month_budget_nano_usd))) return 'budget'
    let hasPersonalRoom = true
    let hasSiteRoom = true
    body.p_subjects.forEach((subject, index) => {
      if ((freeCounts.get(subject) ?? 0) < body.p_limits[index]) return
      if (subject === 'total') hasSiteRoom = false
      else hasPersonalRoom = false
    })
    const freeBudget = body.p_free_day_budget_nano_usd
    const freeBudgetAllows =
      !enforce || freeBudget === null || budgetUsed(true) + reserve <= freeBudget
    if (hasPersonalRoom && hasSiteRoom && freeBudgetAllows) {
      for (const subject of body.p_subjects) {
        freeCounts.set(subject, (freeCounts.get(subject) ?? 0) + 1)
      }
      reservations.set(body.p_request_id, {
        user_id: body.p_user_id, funding: 'free',
        reserved_cost_nano_usd: reserve, held_credit_nano_usd: 0
      })
      return 'free'
    }
    if (hasPersonalRoom) return 'free_budget'
    if (body.p_user_id !== null) {
      const alreadyHeld = [...reservations.values()]
        .filter(row => row.user_id === body.p_user_id)
        .reduce((total, row) => total + row.held_credit_nano_usd, 0)
      const available = (balances.get(body.p_user_id) ?? 0) - alreadyHeld
      if (available > 0) {
        reservations.set(body.p_request_id, {
          user_id: body.p_user_id, funding: 'credits', reserved_cost_nano_usd: reserve,
          held_credit_nano_usd: Math.min(body.p_held_credit_nano_usd, available)
        })
        return 'credits'
      }
    }
    return 'free_limit'
  }

  function settleReply(body) {
    const requestId = body.p_request_id
    if (usageRecords.has(requestId)) return { creditsNanoUsd: null, alerts: [] }
    const reservation = reservations.get(requestId)
    const reservedCost = reservation?.reserved_cost_nano_usd ?? 0
    let discrepancy = body.p_discrepancy ?? (reservation ? null : 'reservation_missing')
    if (body.p_provider_cost_nano_usd > reservedCost && reservedCost > 0) {
      discrepancy ??= 'exceeded_reservation'
    }
    let charge = 0
    let absorbed = 0
    let creditsNanoUsd = null
    if (body.p_funding === 'credits' && body.p_user_id !== null) {
      const balance = balances.get(body.p_user_id) ?? 0
      if (body.p_reply_shown && body.p_price_nano_usd !== null) {
        charge = Math.min(body.p_price_nano_usd, Math.max(balance, 0))
        absorbed = body.p_price_nano_usd - charge
        if (absorbed > 0) discrepancy ??= 'charge_capped'
        if (charge > 0) {
          ledger.push({ kind: 'usage', user_id: body.p_user_id,
            amount_nano_usd: -charge, request_id: requestId })
          balances.set(body.p_user_id, balance - charge)
        }
      } else if (body.p_reply_shown) {
        discrepancy ??= 'unpriced'
      }
      creditsNanoUsd = balance - charge
    }
    usageRecords.set(requestId, {
      ...Object.fromEntries(Object.entries(body).map(([name, value]) =>
        [name.replace(/^p_/, ''), value])),
      customer_charge_nano_usd: charge,
      absorbed_nano_usd: absorbed,
      reserved_cost_nano_usd: reservedCost,
      discrepancy
    })
    reservations.delete(requestId)
    return { creditsNanoUsd, alerts: newBudgetAlerts(body) }
  }

  function newBudgetAlerts(body) {
    const budgets = [
      ['free_day', body.p_free_day_budget_nano_usd],
      ['total_day', body.p_total_day_budget_nano_usd],
      ['total_month', body.p_total_month_budget_nano_usd]
    ]
    const alerts = []
    for (const [budget, limit] of budgets) {
      if (!limit) continue
      const spent = [...usageRecords.values()]
        .filter(row => budget !== 'free_day' || row.funding === 'free')
        .reduce((total, row) => total + (row.provider_cost_nano_usd ?? 0), 0)
      for (const percent of [50, 75, 90, 100]) {
        const key = budget + ' ' + percent
        if (spent * 100 < limit * percent || budgetAlerts.has(key)) continue
        budgetAlerts.add(key)
        alerts.push({ budget, percent, spentNanoUsd: spent, limitNanoUsd: limit })
      }
    }
    return alerts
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
    if (pathname === '/rest/v1/shared_conversations') {
      const shareId = searchParams.get('share_id')?.replace(/^eq\./, '')
      if (options.method === 'POST') {
        const createdAt = new Date(now()).toISOString()
        shares.set(body.share_id, { ...body, created_at: createdAt })
        return new Response(null, { status: 201 })
      }
      const creatorKey = searchParams.get('creator_visitor_key')
      if (creatorKey) {
        // countSharesSince: this browser's links after a time, deleted ones too.
        const since = Date.parse(searchParams.get('created_at').replace(/^gt\./, ''))
        const limit = Number(searchParams.get('limit'))
        const made = [...shares.values()].filter(row =>
          row.creator_visitor_key === creatorKey.replace(/^eq\./, '') &&
          Date.parse(row.created_at) > since)
        const counted = made.slice(0, limit)
        return Response.json(counted.map(row => ({ share_id: row.share_id })))
      }
      const row = shares.get(shareId)
      const isLive = row !== undefined && row.deleted_at == null
      if (options.method === 'PATCH') {
        // Deleting a share: its turns go, the row stays (deleted_at is.null).
        const keyHash = searchParams.get('delete_key_hash').replace(/^eq\./, '')
        if (!isLive || row.delete_key_hash !== keyHash) return Response.json([])
        Object.assign(row, body)
        return Response.json([row])
      }
      return Response.json(isLive ? [row] : [])
    }
    if (pathname === '/rest/v1/rpc/delete_expired_shares') {
      counts.shareCleanups = (counts.shareCleanups ?? 0) + 1
      return Response.json(0)
    }
    if (pathname === '/rest/v1/rpc/owner_growth') {
      owner.growthRequests.push(body)
      return Response.json(owner.growthAnswer)
    }
    if (pathname === '/rest/v1/rpc/owner_virality') {
      owner.viralityRequests.push(body)
      return Response.json(owner.viralityAnswer)
    }
    if (pathname === '/rest/v1/rpc/owner_dashboard') {
      owner.dashboardRequests.push(body)
      return Response.json(owner.dashboardAnswer)
    }
    if (pathname === '/rest/v1/rpc/set_claude_enabled') {
      costControls.claudeEnabled = body.p_enabled
      return Response.json(costControls.claudeEnabled)
    }
    if (pathname === '/rest/v1/operating_expenses' && options.method === 'POST') {
      owner.expenses.push(body)
      return new Response(null, { status: 201 })
    }
    if (pathname === '/rest/v1/rpc/reserve_reply') {
      return Response.json(reserveReply(body))
    }
    if (pathname === '/rest/v1/rpc/settle_reply') {
      return Response.json(settleReply(body))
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
    analyticsEvents, identityLinks, reservations, usageRecords, costControls, owner,
    shares, seedSession
  }
}
