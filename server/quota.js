// Who pays for one Claude reply on the hosted app, and the record of what it
// cost (docs/cost-accounting.md). Everyone gets free replies each UTC day: a
// logged-in user per account; anyone else per browser (an HttpOnly visitor
// cookie) and per network address; a total cap counts everyone. Past their
// own free replies, a logged-in user with credits pays the reply's cost times
// 1.5 (meter.js). Before each request reserve_reply checks the kill switch and
// the USD budgets and reserves the request's worst-case cost; settle_reply
// records the real cost and charges credits, never below zero. Anything else
// gets a refusal and the page answers locally.
// Supabase keeps only hashes of visitor ids and keyed hashes of addresses.

import { createHmac } from 'node:crypto'
import { cookie, randomToken, readCookie, sha256 } from './auth.js'

export const FREE_REPLIES_PER_PERSON = 20
// Several people can share one address (an office, a mobile network), so an
// address gets three people's worth.
export const FREE_REPLIES_PER_ADDRESS = 3 * FREE_REPLIES_PER_PERSON
export const DEFAULT_FREE_REPLIES_TOTAL = 500
export const VISITOR_COOKIE = '__Host-visitor'
export const CLIENT_ADDRESS_HEADER = 'x-client-ip'
export const BUDGET_ENV = {
  freeDay: 'FREE_DAILY_BUDGET_USD',
  totalDay: 'DAILY_BUDGET_USD',
  totalMonth: 'MONTHLY_BUDGET_USD',
  mode: 'BUDGET_MODE'
}

const VISITOR_COOKIE_DAYS = 365
const ADDRESS_PATTERN = /^[0-9A-Fa-f:.]{2,45}$/
const NANO_USD_PER_USD = 1_000_000_000
const USD_AMOUNT_PATTERN = /^(\d{1,7})(?:\.(\d{1,9}))?$/
// What reserve_reply answers when a request may not go to Claude, and what
// the page is told. The page answers all four locally.
const REFUSALS = {
  free_limit: { statusCode: 402, code: 'free_limit' },
  free_budget: { statusCode: 402, code: 'free_budget' },
  budget: { statusCode: 503, code: 'budget_exhausted' },
  paused: { statusCode: 503, code: 'claude_paused' }
}

// FREE_DAILY_TOTAL: free replies for everyone together per UTC day.
export function readFreeRepliesTotal(env) {
  const total = Number(env.FREE_DAILY_TOTAL ?? DEFAULT_FREE_REPLIES_TOTAL)
  if (!Number.isSafeInteger(total) || total < 1) {
    throw new Error('FREE_DAILY_TOTAL must be a positive whole number.')
  }
  return total
}

// The USD budgets in nano-US-dollars, null when not set. BUDGET_MODE is
// 'alert' (the default: budgets are measured and reported, never block) or
// 'enforce' (a used-up budget sends chats to local replies). Amounts are
// plain decimals such as 5 or 20.50; anything else stops the server at start.
export function readBudgets(env) {
  const mode = env[BUDGET_ENV.mode] || 'alert'
  if (!['alert', 'enforce'].includes(mode)) {
    throw new Error(`${BUDGET_ENV.mode} must be alert or enforce.`)
  }
  return {
    freeDayNanoUsd: readUsdAmount(env, BUDGET_ENV.freeDay),
    totalDayNanoUsd: readUsdAmount(env, BUDGET_ENV.totalDay),
    totalMonthNanoUsd: readUsdAmount(env, BUDGET_ENV.totalMonth),
    enforce: mode === 'enforce'
  }
}

function readUsdAmount(env, name) {
  const text = env[name]
  if (text === undefined || text === '') return null
  const nanoUsd = usdToNanoUsd(text)
  if (nanoUsd === null) {
    throw new Error(`${name} must be an amount in US dollars, like 20.`)
  }
  return nanoUsd
}

// A plain decimal amount of US dollars in nano-US-dollars, or null. Read as
// text so no float is involved: "20.50" is 20 × 10⁹ + 500,000,000.
export function usdToNanoUsd(text) {
  const match = USD_AMOUNT_PATTERN.exec(typeof text === 'string' ? text : '')
  if (!match) return null
  const [, dollars, fraction = ''] = match
  const fractionNanoUsd = Number(fraction.padEnd(9, '0'))
  return Number(dollars) * NANO_USD_PER_USD + fractionNanoUsd
}

// addressKey is PROXY_SECRET. Only with it does beta.guard accept just the
// web proxy, whose client address header can then be trusted; without it,
// addresses are not counted.
export function createQuota({
  supabase, auth, freeRepliesTotal, addressKey, budgets = readBudgets({})
}) {
  // Who is asking: the logged-in user, or else this browser. personKey names
  // the person for the chat API's memory-only limits; subjects and limits are
  // what one free reply is counted against. Rejects when Supabase cannot be
  // asked.
  async function identify(request, response) {
    const user = await auth.findUser(request)
    if (user) {
      const personKey = 'user:' + user.userId
      return {
        user,
        personKey,
        subjects: ['total', personKey],
        limits: [freeRepliesTotal, FREE_REPLIES_PER_PERSON]
      }
    }
    const visitorKey = sha256(readVisitorId(request, response))
    const personKey = 'browser:' + visitorKey
    const subjects = ['total', personKey]
    const limits = [freeRepliesTotal, FREE_REPLIES_PER_PERSON]
    const address = trustedClientAddress(request)
    if (address) {
      subjects.push('ip:' + keyedHash(address))
      limits.push(FREE_REPLIES_PER_ADDRESS)
    }
    return { user: null, visitorKey, personKey, subjects, limits }
  }

  // For a person from identify and the request's worst case (cost.js):
  // { source: 'free' | 'credits' } or { refusal: { statusCode, code } }.
  // Rejects when Supabase cannot be asked.
  async function reserve(person, reservation) {
    const funding = await supabase.reserveReply({
      requestId: reservation.requestId,
      userId: person.user?.userId ?? null,
      subjects: person.subjects,
      limits: person.limits,
      reservedCostNanoUsd: reservation.reservedCostNanoUsd,
      heldCreditNanoUsd: reservation.heldCreditNanoUsd,
      budgets
    })
    if (funding === 'free' || funding === 'credits') return { source: funding }
    if (!Object.hasOwn(REFUSALS, funding)) throw new Error('Unknown reservation answer')
    return { refusal: REFUSALS[funding] }
  }

  // Records a reserved request; cost.js builds the record. Resolves with
  // { creditsNanoUsd, alerts }; rejects when Supabase cannot be asked.
  function settle(person, payment, record) {
    return supabase.settleReply({
      ...record,
      userId: person.user?.userId ?? null,
      visitorKey: person.visitorKey ?? null,
      funding: payment.source,
      budgets
    })
  }

  function trustedClientAddress(request) {
    if (!addressKey) return null
    const address = request.headers[CLIENT_ADDRESS_HEADER]
    return ADDRESS_PATTERN.test(address ?? '') ? address : null
  }

  // Keyed, so the stored value cannot be turned back into an address by
  // trying every possible one.
  function keyedHash(address) {
    return createHmac('sha256', addressKey).update(address).digest('hex')
  }

  return { identify, reserve, settle }
}

// The browser's visitor id; a browser without one gets a new cookie. Usage
// stats (analytics.js) count browsers by the same id.
export function readVisitorId(request, response) {
  const knownId = readCookie(request, VISITOR_COOKIE)
  if (knownId) return knownId
  const newId = randomToken()
  const maxAgeSeconds = VISITOR_COOKIE_DAYS * 24 * 60 * 60
  const visitorCookie = cookie(VISITOR_COOKIE, newId, maxAgeSeconds, 'Strict')
  response.setHeader('Set-Cookie', visitorCookie)
  return newId
}
