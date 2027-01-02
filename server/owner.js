// The owner dashboard's API (docs/dashboard-metrics.md), only for accounts
// listed in OWNER_USER_IDS. Anyone else gets 404, as if it did not exist.
//   GET  /api/owner/dashboard?from=2027-01-01&to=2027-01-31[&language=&source=
//        &persona=&model=&prompt=]   counts and sums for [from, to), UTC days
//   POST /api/owner/claude    { "enabled": false }   the kill switch
//   POST /api/owner/expenses  { "month": "2027-01", "category": "hosting",
//                               "amountUsd": "5", "note": "Railway" }
// Log lines say what changed, never an account.

import { errorBody, isJsonRequest, readBody, sendJson } from './chat-api.js'
import { usdToNanoUsd } from './quota.js'

export const OWNER_DASHBOARD_PATH = '/api/owner/dashboard'
export const OWNER_CLAUDE_PATH = '/api/owner/claude'
export const OWNER_EXPENSES_PATH = '/api/owner/expenses'
export const DEFAULT_RANGE_DAYS = 30
export const MAX_RANGE_DAYS = 400

const OWNER_PATHS = [OWNER_DASHBOARD_PATH, OWNER_CLAUDE_PATH, OWNER_EXPENSES_PATH]
const DAY_MS = 24 * 60 * 60 * 1000
const DATE_PATTERN = /^\d{4}-\d\d-\d\d$/
const MONTH_PATTERN = /^(\d{4})-(0[1-9]|1[0-2])$/
const CATEGORY_PATTERN = /^[a-z_]{1,40}$/
// Filters are ids, hosts and versions: "reddit", "news.ycombinator.com",
// "claude-opus-5-6", "unemployed-chat-v4".
const FILTER_PATTERN = /^[A-Za-z0-9_.:\/-]{1,80}$/
const FILTER_NAMES = ['language', 'source', 'persona', 'model', 'prompt']
const MAX_BODY_BYTES = 512
const MAX_NOTE_LENGTH = 200

export function createOwner({
  supabase, auth, ownerUserIds, budgets, now, log = () => {}
}) {
  function handles(path) {
    return OWNER_PATHS.includes(path)
  }

  async function handle(request, response, path) {
    let user
    try {
      user = await auth.findUser(request)
    } catch {
      return sendJson(response, 503, errorBody('login_unavailable'))
    }
    if (!user || !ownerUserIds.includes(user.userId)) {
      return sendJson(response, 404, errorBody('not_found'))
    }
    try {
      if (path === OWNER_DASHBOARD_PATH) return await sendDashboard(request, response)
      if (path === OWNER_CLAUDE_PATH) return await switchClaude(request, response)
      return await addExpense(request, response)
    } catch {
      return sendJson(response, 503, errorBody('dashboard_unavailable'))
    }
  }

  async function sendDashboard(request, response) {
    if (request.method !== 'GET') {
      return sendJson(response, 405, errorBody('method_not_allowed'))
    }
    const query = new URL(request.url, 'https://owner.invalid').searchParams
    const range = readRange(query, now())
    const filters = readFilters(query)
    if (!range || !filters) return sendJson(response, 400, errorBody('invalid_request'))
    const [dashboard, virality, growth] = await Promise.all([
      supabase.ownerDashboard({ ...range, ownerUserIds, filters }),
      supabase.ownerVirality({ ...range, ownerUserIds }),
      supabase.ownerGrowth({ ...range, ownerUserIds })
    ])
    const answer =
      { status: 'ok', dashboard: { ...dashboard, virality, growth }, budgets }
    return sendJson(response, 200, answer)
  }

  async function switchClaude(request, response) {
    const body = await readJsonBody(request)
    const isValid = body !== null && Object.keys(body).join() === 'enabled' &&
      typeof body.enabled === 'boolean'
    if (!isValid) return sendJson(response, 400, errorBody('invalid_request'))
    const claudeEnabled = await supabase.setClaudeEnabled(body.enabled)
    log(`Kill switch: Claude chat ${claudeEnabled ? 'on' : 'off'}`)
    return sendJson(response, 200, { status: 'ok', claudeEnabled })
  }

  async function addExpense(request, response) {
    const body = await readJsonBody(request)
    const expense = body && readExpense(body)
    if (!expense) return sendJson(response, 400, errorBody('invalid_request'))
    await supabase.addOperatingExpense(expense)
    log(`Operating expense added: ${expense.category} ${expense.month}`)
    return sendJson(response, 200, { status: 'ok' })
  }

  return { handles, handle }
}

// { from, to } as YYYY-MM-DD with to after from and at most MAX_RANGE_DAYS
// apart. Without them, the last DEFAULT_RANGE_DAYS days including today.
export function readRange(query, nowMs) {
  const tomorrow = new Date(nowMs + DAY_MS).toISOString().slice(0, 10)
  const defaultFrom =
    new Date(nowMs - (DEFAULT_RANGE_DAYS - 1) * DAY_MS).toISOString().slice(0, 10)
  const from = query.get('from') ?? defaultFrom
  const to = query.get('to') ?? tomorrow
  if (!isDate(from) || !isDate(to)) return null
  const days = (Date.parse(to) - Date.parse(from)) / DAY_MS
  if (days < 1 || days > MAX_RANGE_DAYS) return null
  return { from, to }
}

function isDate(text) {
  return DATE_PATTERN.test(text) &&
    new Date(text + 'T00:00:00Z').toISOString().slice(0, 10) === text
}

// Each filter, null when absent or empty; null overall when one has a wrong form.
function readFilters(query) {
  const filters = {}
  for (const name of FILTER_NAMES) {
    const value = query.get(name) || null
    if (value !== null && !FILTER_PATTERN.test(value)) return null
    filters[name] = value
  }
  return filters
}

// { month: 'YYYY-MM-01', category, amountNanoUsd, note } or null.
function readExpense(body) {
  const allowedFields = ['amountUsd', 'category', 'month', 'note']
  const fields = Object.keys(body)
  const hasOnlyAllowed = fields.every(field => allowedFields.includes(field))
  const requiredFields = ['amountUsd', 'category', 'month']
  const hasRequired = requiredFields.every(field => fields.includes(field))
  if (!hasOnlyAllowed || !hasRequired) return null
  const monthMatch = MONTH_PATTERN.exec(body.month)
  const amountNanoUsd = usdToNanoUsd(body.amountUsd)
  const note = body.note ?? null
  const isNoteValid = note === null ||
    (typeof note === 'string' && note.length <= MAX_NOTE_LENGTH)
  if (!monthMatch || !CATEGORY_PATTERN.test(body.category ?? '') ||
      amountNanoUsd === null || !isNoteValid) return null
  return { month: body.month + '-01', category: body.category, amountNanoUsd, note }
}

async function readJsonBody(request) {
  if (request.method !== 'POST' || !isJsonRequest(request)) return null
  const bodyText = await readBody(request, MAX_BODY_BYTES)
  if (bodyText === null) return null
  try {
    const body = JSON.parse(bodyText)
    const isPlainObject =
      typeof body === 'object' && body !== null && !Array.isArray(body)
    return isPlainObject ? body : null
  } catch {
    return null
  }
}
