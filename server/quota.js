// Who pays for one Claude reply on the hosted app. Everyone gets free replies
// each UTC day: a logged-in user per account; anyone else per browser (an
// HttpOnly visitor cookie) and per network address. A total cap limits what
// the free replies can cost in a day. Past the free replies, a logged-in user
// with credits pays the reply's cost times 1.5 (meter.js); everyone else gets
// free_limit and the page answers locally.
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

const VISITOR_COOKIE_DAYS = 365
const ADDRESS_PATTERN = /^[0-9A-Fa-f:.]{2,45}$/

// FREE_DAILY_TOTAL: free replies for everyone together per UTC day.
export function readFreeRepliesTotal(env) {
  const total = Number(env.FREE_DAILY_TOTAL ?? DEFAULT_FREE_REPLIES_TOTAL)
  if (!Number.isSafeInteger(total) || total < 1) {
    throw new Error('FREE_DAILY_TOTAL must be a positive whole number.')
  }
  return total
}

// addressKey is PROXY_SECRET. Only with it does beta.guard accept just the
// web proxy, whose client address header can then be trusted; without it,
// addresses are not counted.
export function createQuota({ supabase, auth, freeRepliesTotal, addressKey }) {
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
    const personKey = 'browser:' + sha256(readVisitorId(request, response))
    const subjects = ['total', personKey]
    const limits = [freeRepliesTotal, FREE_REPLIES_PER_PERSON]
    const address = trustedClientAddress(request)
    if (address) {
      subjects.push('ip:' + keyedHash(address))
      limits.push(FREE_REPLIES_PER_ADDRESS)
    }
    return { user: null, personKey, subjects, limits }
  }

  // For a person from identify: { source: 'free' }, { source: 'credits',
  // userId } or { refusal: 'free_limit' }. Rejects when Supabase cannot be
  // asked.
  async function reserve(person) {
    const { user, subjects, limits } = person
    if (await supabase.takeFreeCall({ subjects, limits })) return { source: 'free' }
    if (user && await supabase.findCreditBalance(user.userId) > 0) {
      return { source: 'credits', userId: user.userId }
    }
    return { refusal: 'free_limit' }
  }

  // After a shown reply paid with credits. Resolves with { outcome } for the
  // log and, once charged, the new balance. A reply without a trusted meter
  // is not charged: the price is never guessed.
  async function charge(payment, model, meter) {
    if (!meter) return { outcome: 'unmetered' }
    try {
      const creditsNanoUsd = await supabase.spendCredits({
        userId: payment.userId,
        amountNanoUsd: meter.quote,
        model,
        inputTokens: meter.input,
        outputTokens: meter.output
      })
      return { outcome: 'charged', creditsNanoUsd }
    } catch {
      return { outcome: 'charge_failed' }
    }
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

  return { identify, reserve, charge }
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
