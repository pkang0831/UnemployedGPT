import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { createAuth } from '../server/auth.js'
import { createOwner, readRange } from '../server/owner.js'
import { readBudgets } from '../server/quota.js'
import {
  deriveGrowth, deriveMetrics, formatPercent, formatUsd, rate, renderDashboard,
  SMALL_SAMPLE
} from '../dist/owner.js'
import { fakeSupabase, USER_ID } from './supabase-fake.mjs'

// The owner dashboard: its API (server/owner.js) and the page's sums
// (dist/owner.js). The numbers behind it are checked in tests/sql.

const NOW = Date.parse('2027-01-15T12:00:00.000Z')
const BUDGETS = readBudgets({
  FREE_DAILY_BUDGET_USD: '5', DAILY_BUDGET_USD: '20', MONTHLY_BUDGET_USD: '300'
})

// The same week as tests/sql/dashboard.test.sql, as the server sends it.
function dashboardFixture() {
  return {
    range: { from: '2026-06-01', to: '2026-06-08' },
    acquisition: {
      uniqueVisitors: 4, newVisitors: 3, returningVisitors: 1, newAccounts: 1,
      sources: [{ source: 'reddit', newVisitors: 1 }]
    },
    engagement: {
      dauAverage: 0.428571, wau: 3, mau: 3, dauAverageLast30Days: 0.1,
      activeVisitors: 3, sessions: 5, messagesPerSessionMedian: 1,
      messagesPerSessionAverage: 1.2, sessionSecondsMedian: 44,
      sessionSecondsAverage: 80.8, conversations: 3, depthMedian: 1, depthP90: 2.6,
      reached3: 1, reached5: 0, reached10: 0, reached20: 0,
      newVisitors: 3, newVisitorsWhoSentAMessage: 2
    },
    retention: {
      day1: { eligible: 3, returned: 1 },
      day7: { eligible: 3, returned: 1 },
      day30: { eligible: 3, returned: 0 }
    },
    humor: {
      replies: 6, funnyReplies: 1, mehReplies: 0, votedReplies: 2, voteEvents: 3,
      copiedReplies: 1, continuedReplies: 2, regenerations: 1,
      shareDialogsOpened: 1, sharesCompleted: 1,
      breakdown: [{ dimension: 'persona', group: 'lazy', replies: 5, funny: 1,
        meh: 0, continued: 2 }]
    },
    monetization: {
      grossReceiptsNanoUsd: 10_000_000_000, purchases: 2, payers: 2,
      checkoutsStarted: 1, visitorsAtFreeLimit: 1,
      visitorsAtFreeLimitWhoStartedCheckout: 1, buyersEver: 2, repeatBuyersEver: 1,
      outstandingCreditsNanoUsd: 10_000_000_000,
      activeVisitorsAll: 3,
      revenueByCohort:
        [{ cohort: '2026-05', payers: 1, receiptsNanoUsd: 10_000_000_000 }]
    },
    costs: {
      requests: 4, shownReplies: 2, providerCostNanoUsd: 8_000_000,
      freeCostNanoUsd: 4_000_000, paidCostNanoUsd: 4_000_000,
      recognizedRevenueNanoUsd: 6_000_000, absorbedNanoUsd: 0, unpricedRequests: 1,
      todayCostNanoUsd: 3_000_000,
      month: {
        start: '2027-01-01', dayOfMonth: 2, daysInMonth: 31,
        providerCostNanoUsd: 3_000_000, freeCostNanoUsd: 2_000_000,
        paidCostNanoUsd: 1_000_000, recognizedRevenueNanoUsd: 1_500_000, payers: 0,
        activeVisitors: 0, operatingExpensesNanoUsd: 20_000_000_000
      },
      tokens: { requests: 3, inputP50: 600, inputP90: 760, inputP99: 796,
        outputP50: 40, outputP90: 88, outputP99: 98.8 },
      mostExpensive: [{
        created_at: '2026-06-03T12:01:00+00:00', model: 'claude-opus-5-6',
        prompt_version: 'v4', outcome: 'replied', funding: 'credits', input_tokens: 800,
        output_tokens: 40, provider_cost_nano_usd: 4_000_000 }],
      byModelAndPrompt: [{ model: 'claude-opus-5-6', promptVersion: 'v4', requests: 4,
        shownReplies: 2, providerCostNanoUsd: 8_000_000 }],
      discrepancies: { no_usage: 1 },
      alerts: [],
      claudeEnabled: true
    }
  }
}

function bootOwner({ failingPaths } = {}) {
  const supabaseFake = fakeSupabase({ failingPaths })
  supabaseFake.owner.dashboardAnswer = dashboardFixture()
  const logLines = []
  const auth = createAuth({
    supabase: supabaseFake.client, siteOrigin: 'https://site.example', now: () => 0
  })
  const owner = createOwner({
    supabase: supabaseFake.client, auth, ownerUserIds: [USER_ID], budgets: BUDGETS,
    now: () => NOW, log: line => logLines.push(line)
  })

  async function call(method, path, { body, loggedIn = true } = {}) {
    const request = Readable.from(body === undefined ? [] : [Buffer.from(body)])
    request.method = method
    request.url = path
    request.headers = { 'content-type': 'application/json' }
    if (loggedIn) {
      request.headers.cookie = '__Host-session=' + supabaseFake.seedSession()
    }
    const response = {
      writableEnded: false,
      destroyed: false,
      setHeader() {},
      writeHead(statusCode) { this.statusCode = statusCode; return this },
      end(data) {
        this.body = data
        this.writableEnded = true
      }
    }
    const pathOnly = path.split('?')[0]
    assert.ok(owner.handles(pathOnly))
    await owner.handle(request, response, pathOnly)
    return { status: response.statusCode, body: JSON.parse(response.body) }
  }

  return { call, supabaseFake, logLines }
}

describe('the owner API', () => {
  test('anyone but the owner, logged in or not, gets 404', async () => {
    const { call, supabaseFake } = bootOwner()
    const loggedOut = await call('GET', '/api/owner/dashboard', { loggedIn: false })
    assert.equal(loggedOut.status, 404)

    const someoneElse = bootOwner()
    const otherOwner = createOwner({
      supabase: someoneElse.supabaseFake.client,
      auth: createAuth({ supabase: someoneElse.supabaseFake.client,
        siteOrigin: 'https://site.example', now: () => 0 }),
      ownerUserIds: ['99999999-9999-9999-9999-999999999999'],
      budgets: BUDGETS, now: () => NOW
    })
    const request = Readable.from([])
    Object.assign(request, { method: 'GET', url: '/api/owner/dashboard', headers: {
      cookie: '__Host-session=' + someoneElse.supabaseFake.seedSession() } })
    const response = {
      setHeader() {},
      writeHead(code) { this.code = code; return this },
      end(data) { this.data = data }
    }
    await otherOwner.handle(request, response, '/api/owner/dashboard')
    assert.equal(response.code, 404)
    assert.deepEqual(supabaseFake.owner.dashboardRequests, [])
  })

  test('the dashboard passes the range, the filters and the owner ids', async () => {
    const { call, supabaseFake } = bootOwner()
    const answer = await call('GET',
      '/api/owner/dashboard?from=2026-06-01&to=2026-06-08&source=news.ycombinator.com' +
      '&model=claude-opus-5-6&language=en')

    assert.equal(answer.status, 200)
    assert.deepEqual(answer.body.dashboard, {
      ...dashboardFixture(),
      virality: { linksCreated: 0 },
      growth: { activatedVisitors: 0 }
    })
    const rangeAndOwners =
      { p_from: '2026-06-01', p_to: '2026-06-08', p_owner_ids: [USER_ID] }
    assert.deepEqual(supabaseFake.owner.viralityRequests, [rangeAndOwners])
    assert.deepEqual(supabaseFake.owner.growthRequests, [rangeAndOwners])
    assert.equal(answer.body.budgets.totalMonthNanoUsd, 300_000_000_000)
    assert.deepEqual(supabaseFake.owner.dashboardRequests, [{
      p_from: '2026-06-01', p_to: '2026-06-08', p_owner_ids: [USER_ID],
      p_language: 'en', p_source: 'news.ycombinator.com', p_persona: null,
      p_model: 'claude-opus-5-6', p_prompt: null
    }])
  })

  test('without dates it shows the last 30 days including today', () => {
    assert.deepEqual(readRange(new URLSearchParams(), NOW),
      { from: '2026-12-17', to: '2027-01-16' })
  })

  test('wrong dates, too long a range or an odd filter are refused', async () => {
    const { call, supabaseFake } = bootOwner()
    for (const query of [
      'from=2026-06-08&to=2026-06-01', 'from=2026-02-30&to=2026-03-02',
      'from=2025-01-01&to=2026-06-01', 'source=<script>', 'persona=a%20b'
    ]) {
      const answer = await call('GET', '/api/owner/dashboard?' + query)
      assert.equal(answer.status, 400, query)
    }
    assert.deepEqual(supabaseFake.owner.dashboardRequests, [])
  })

  test('the kill switch turns Claude off and on, and says so in the log', async () => {
    const { call, supabaseFake, logLines } = bootOwner()
    const off = await call('POST', '/api/owner/claude', { body: '{"enabled":false}' })
    assert.deepEqual(off.body, { status: 'ok', claudeEnabled: false })
    assert.equal(supabaseFake.costControls.claudeEnabled, false)
    const on = await call('POST', '/api/owner/claude', { body: '{"enabled":true}' })
    assert.equal(on.body.claudeEnabled, true)
    assert.deepEqual(logLines,
      ['Kill switch: Claude chat off', 'Kill switch: Claude chat on'])
    const wrong = await call('POST', '/api/owner/claude', { body: '{"enabled":"no"}' })
    assert.equal(wrong.status, 400)
  })

  test('an operating expense is stored in nano-dollars; a wrong one is refused',
    async () => {
      const { call, supabaseFake } = bootOwner()
      const added = await call('POST', '/api/owner/expenses', {
        body: JSON.stringify(
          { month: '2027-01', category: 'hosting', amountUsd: '5.25', note: 'Railway' })
      })
      assert.equal(added.status, 200)
      assert.deepEqual(supabaseFake.owner.expenses, [{
        month: '2027-01-01', category: 'hosting', amount_nano_usd: 5_250_000_000,
        note: 'Railway'
      }])
      for (const body of [
        '{"month":"2027-13","category":"hosting","amountUsd":"5"}',
        '{"month":"2027-01","category":"Hosting!","amountUsd":"5"}',
        '{"month":"2027-01","category":"hosting","amountUsd":"-5"}',
        '{"month":"2027-01","category":"hosting","amountUsd":"5","extra":1}'
      ]) {
        const answer = await call('POST', '/api/owner/expenses', { body })
        assert.equal(answer.status, 400, body)
      }
    })

  test('when Supabase fails the owner hears 503', async () => {
    const { call } = bootOwner({ failingPaths: ['/rest/v1/rpc/owner_dashboard'] })
    assert.equal((await call('GET', '/api/owner/dashboard')).status, 503)
  })
})

describe('the dashboard page sums', () => {
  test('rates keep their numerator and denominator; none without a denominator', () => {
    assert.deepEqual(rate(1, 4), { value: 0.25, numerator: 1, denominator: 4 })
    assert.deepEqual(rate(0, 0), { value: null, numerator: 0, denominator: 0 })
    assert.equal(formatPercent(rate(2, 3).value), '66.7%')
    assert.equal(formatUsd(8_000_000), '$0.0080')
    assert.equal(formatUsd(10_000_000_000), '$10.00')
    assert.equal(formatUsd(-20_001_500_000), '−$20.00')
    assert.equal(formatUsd(null), '—')
  })

  test('derived numbers, worked out by hand from the fixture', () => {
    const metrics = deriveMetrics(dashboardFixture(), BUDGETS)
    assert.equal(metrics.firstMessageConversion.value, 2 / 3)
    assert.equal(metrics.dauOverMau, 0.1 / 3)
    assert.deepEqual(metrics.retention.map(day => day.value), [1 / 3, 1 / 3, 0])
    assert.equal(metrics.funnyRate.value, 1 / 6)
    assert.equal(metrics.votesPerReply, 0.5)
    assert.equal(metrics.shareCompletion.value, 1)
    assert.equal(metrics.checkoutCompletion.value, 2)
    assert.equal(metrics.payingConversion.value, 2 / 3)
    assert.equal(metrics.arppuNanoUsd, 5_000_000_000)
    assert.equal(metrics.repeatPurchase.value, 0.5)
    // 3,000,000 over 2 of 31 days → 46,500,000 for the month.
    assert.equal(metrics.projectedMonthNanoUsd, 46_500_000)
    assert.equal(metrics.remainingMonthBudgetNanoUsd, 300_000_000_000 - 3_000_000)
    assert.equal(metrics.costPer1000RepliesNanoUsd, 4_000_000_000)
    assert.equal(metrics.grossMarginNanoUsd, 2_000_000)
    assert.equal(metrics.monthNetContributionNanoUsd,
      1_500_000 - 3_000_000 - 20_000_000_000)
    assert.equal(metrics.breakEvenPaidConversion, null, 'unknown until someone paid')
  })

  test('break-even conversion: free cost and costs over contribution per payer', () => {
    const dashboard = dashboardFixture()
    Object.assign(dashboard.costs.month,
      { payers: 1, activeVisitors: 10, operatingExpensesNanoUsd: 0 })
    // Contribution per payer 1,500,000 − 1,000,000 = 500,000; free cost
    // 2,000,000 ÷ (10 × 500,000) = 0.4.
    assert.equal(deriveMetrics(dashboard, BUDGETS).breakEvenPaidConversion, 0.4)
  })

  test('growth: messages per user, share rate, referral conversion, cost per user',
    () => {
      const derived = deriveGrowth(growthFixture(), { attributedNewVisitors: 4,
        activatedNewVisitors: 1, activeVisitors: 8 })
      assert.equal(derived.messagesPerActiveVisitor, 25 / 4)
      assert.deepEqual(derived.shareRate, { value: 0.5, numerator: 2, denominator: 4 })
      assert.deepEqual(derived.referralConversion,
        { value: 0.25, numerator: 1, denominator: 4 })
      assert.equal(derived.rangeCostNanoUsd, 180)
      assert.equal(derived.costPerActivatedNanoUsd, 60)
      assert.deepEqual(derived.retention.map(entry => entry.value), [0.2, 0.75])
      assert.equal(deriveGrowth(growthFixture(), undefined).referralConversion, null)
      const nobody = { ...growthFixture(), activatedVisitors: 0, activeVisitors: 0 }
      assert.equal(deriveGrowth(nobody).costPerActivatedNanoUsd, null)
      assert.equal(deriveGrowth(nobody).messagesPerActiveVisitor, null)
    })

  test('the page shows the launch funnel, campaigns and daily cost', () => {
    const root = fakeNode()
    const dashboard = { ...dashboardFixture(), growth: growthFixture(),
      virality: { linksCreated: 1, chatLinksCreated: 0, sharers: 1, linkOpens: 2,
        linkOpenVisitors: 2, attributedNewVisitors: 4, activatedNewVisitors: 1,
        imageShareNewVisitors: 0, activeVisitors: 8, topShares: [] } }
    renderDashboard(fakeDocument(), root, { dashboard, budgets: BUDGETS },
      { switchClaude() {}, addExpense() {} })
    const text = allText(root)
    for (const name of ['landing_view', 'first_message_sent',
      'first_response_received', 'conversation_started', 'conversation_5_messages',
      'conversation_10_messages', 'share_clicked', 'share_created',
      'shared_link_opened', 'referred_user_activated', 'returning_user']) {
      assert.ok(text.includes(name), name)
    }
    assert.ok(text.includes('성장 (런치, 필터 무관)'))
    // The growth section's own unfiltered numbers, not the filtered ones.
    assert.ok(text.includes('3 / 4 · 표본 적음') && text.includes('75.0%'), 'D7')
    assert.ok(text.includes('0.6'), 'unfiltered DAU')
    assert.ok(text.includes('reddit / social / launch / post1'), 'campaign row')
    assert.ok(text.includes('friend42'), 'referral id')
    assert.ok(text.includes('2026-06-02'), 'daily cost row')
    assert.ok(text.includes('2 / 4 · 표본 적음'), 'share rate with its sample')
  })

  test('the page shows each rate with its sample and flags small samples', () => {
    const root = fakeNode()
    const switches = []
    renderDashboard(fakeDocument(), root,
      { dashboard: dashboardFixture(), budgets: BUDGETS },
      { switchClaude: enabled => switches.push(enabled), addExpense() {} })
    const text = allText(root)
    assert.ok(text.includes('16.7%'), 'funny rate')
    assert.ok(text.includes('1 / 6 · 표본 적음'), 'its sample, under ' + SMALL_SAMPLE)
    assert.ok(text.includes('$0.0080'), 'range cost')
    assert.ok(text.includes('Claude 답변: '))
    findButton(root, '끄기').onclick()
    assert.deepEqual(switches, [false])
  })
})

function growthFixture() {
  return {
    funnel: {
      landingViews: 5, firstMessagesSent: 3, firstResponsesReceived: 1,
      conversationsStarted: 2, conversationsReached5: 3, conversationsReached10: 1,
      shareClicks: 1, shareLinksCreated: 1, sharedLinkOpens: 1, returningVisitors: 2
    },
    activatedVisitors: 3,
    activeVisitors: 4,
    messages: 25,
    sharers: 2,
    dauAverage: 0.571428,
    retention: { day1: { eligible: 5, returned: 1 }, day7: { eligible: 4, returned: 3 } },
    campaigns: [
      { source: 'reddit', medium: 'social', campaign: 'launch', content: 'post1',
        referralId: null, newVisitors: 2, activated: 2 },
      { source: null, medium: null, campaign: null, content: null,
        referralId: 'friend42', newVisitors: 1, activated: 0 }
    ],
    dailyCosts: [
      { day: '2026-06-01', requests: 0, providerCostNanoUsd: 0 },
      { day: '2026-06-02', requests: 2, providerCostNanoUsd: 150 },
      { day: '2026-06-03', requests: 1, providerCostNanoUsd: 30 }
    ]
  }
}

// A document just big enough for renderDashboard.
function fakeNode(tag = 'div') {
  return {
    tag, children: [], textContent: '', className: '', innerHTML: '',
    append(...nodes) { this.children.push(...nodes) },
    replaceChildren() { this.children = [] }
  }
}

function fakeDocument() {
  return { createElement: tag => fakeNode(tag) }
}

function allText(node) {
  if (typeof node === 'string') return node
  return node.textContent + ' ' + node.children.map(allText).join(' ')
}

function findButton(node, label) {
  if (typeof node === 'string') return null
  if (node.tag === 'button' && node.textContent === label) return node
  for (const child of node.children) {
    const found = findButton(child, label)
    if (found) return found
  }
  return null
}
