// The owner dashboard page (docs/dashboard-metrics.md). The app server sends
// counts and sums (owner_dashboard in Supabase); this page turns them into
// rates and shows every rate with its numerator and denominator. Only an
// account listed in OWNER_USER_IDS gets data; anyone else sees "not found".

import { PERSONAS } from './content.js'

const DASHBOARD_URL = '/api/owner/dashboard'
const CLAUDE_SWITCH_URL = '/api/owner/claude'
const EXPENSES_URL = '/api/owner/expenses'
// Fewer cases than this: the rate is shown but marked as too few to compare.
export const SMALL_SAMPLE = 30
const NANO_USD_PER_USD = 1e9
const DEFAULT_RANGE_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

// ---- Numbers ---------------------------------------------------------------

// { value, numerator, denominator }; value is null without a denominator.
export function rate(numerator, denominator) {
  const value = denominator > 0 ? numerator / denominator : null
  return { value, numerator, denominator }
}

function divide(amount, count) {
  return count > 0 ? amount / count : null
}

// Everything the page shows that is worked out from the server's numbers.
// Money stays in nano-US-dollars until it is formatted.
// The viral coefficient K = i × c for the range (docs/dashboard-metrics.md):
// i, new browsers brought by share links per active browser; c, the share of
// them that wrote within 24 hours. K is also activated ÷ active.
export function deriveVirality(virality) {
  const reach = rate(virality.attributedNewVisitors, virality.activeVisitors)
  const activation = rate(virality.activatedNewVisitors, virality.attributedNewVisitors)
  const k = rate(virality.activatedNewVisitors, virality.activeVisitors)
  return { reach, activation, k }
}

// The launch numbers (docs/dashboard-metrics.md), all without the page's
// filters. activated: browsers whose first message ever falls in the range.
// The referral conversion is c from the share links (deriveVirality).
export function deriveGrowth(growth, virality) {
  const rangeCostNanoUsd = growth.dailyCosts
    .reduce((total, day) => total + day.providerCostNanoUsd, 0)
  return {
    retention: [1, 7].map(day => {
      const { returned, eligible } = growth.retention['day' + day]
      return { day, ...rate(returned, eligible) }
    }),
    messagesPerActiveVisitor: divide(growth.messages, growth.activeVisitors),
    shareRate: rate(growth.sharers, growth.activeVisitors),
    referralConversion: virality ? deriveVirality(virality).activation : null,
    rangeCostNanoUsd,
    costPerActivatedNanoUsd: divide(rangeCostNanoUsd, growth.activatedVisitors)
  }
}

export function deriveMetrics(dashboard, budgets) {
  const { acquisition, engagement, retention, humor, monetization, costs } = dashboard
  const month = costs.month
  const contributionPerPayer =
    divide(month.recognizedRevenueNanoUsd - month.paidCostNanoUsd, month.payers)
  const canBreakEven = contributionPerPayer !== null && contributionPerPayer > 0 &&
    month.activeVisitors > 0
  return {
    firstMessageConversion:
      rate(engagement.newVisitorsWhoSentAMessage, engagement.newVisitors),
    dauOverMau: divide(engagement.dauAverageLast30Days, engagement.mau),
    reached: [3, 5, 10, 20].map(turns =>
      ({ turns, ...rate(engagement['reached' + turns], engagement.conversations) })),
    retention: [1, 7, 30].map(day => {
      const { returned, eligible } = retention['day' + day]
      return { day, ...rate(returned, eligible) }
    }),
    funnyRate: rate(humor.funnyReplies, humor.replies),
    mehRate: rate(humor.mehReplies, humor.replies),
    feedbackParticipation: rate(humor.votedReplies, humor.replies),
    votesPerReply: divide(humor.voteEvents, humor.replies),
    shareCompletion: rate(humor.sharesCompleted, humor.shareDialogsOpened),
    copyRate: rate(humor.copiedReplies, humor.replies),
    regenerationRate: rate(humor.regenerations, humor.replies),
    continuationRate: rate(humor.continuedReplies, humor.replies),
    visitorToAccount: rate(acquisition.newAccounts, acquisition.newVisitors),
    freeLimitToCheckout: rate(monetization.visitorsAtFreeLimitWhoStartedCheckout,
      monetization.visitorsAtFreeLimit),
    checkoutCompletion: rate(monetization.purchases, monetization.checkoutsStarted),
    // Payments and costs are not filtered, so these divide by every active
    // browser, not only those matching the filters.
    payingConversion: rate(monetization.payers, monetization.activeVisitorsAll),
    arpuNanoUsd:
      divide(monetization.grossReceiptsNanoUsd, monetization.activeVisitorsAll),
    arppuNanoUsd: divide(monetization.grossReceiptsNanoUsd, monetization.payers),
    repeatPurchase: rate(monetization.repeatBuyersEver, monetization.buyersEver),
    projectedMonthNanoUsd:
      month.providerCostNanoUsd / month.dayOfMonth * month.daysInMonth,
    remainingMonthBudgetNanoUsd: budgets.totalMonthNanoUsd === null
      ? null
      : budgets.totalMonthNanoUsd - month.providerCostNanoUsd,
    costPerActiveVisitorNanoUsd:
      divide(costs.providerCostNanoUsd, monetization.activeVisitorsAll),
    costPer1000RepliesNanoUsd: costs.shownReplies > 0
      ? costs.providerCostNanoUsd / costs.shownReplies * 1000
      : null,
    grossMarginNanoUsd: costs.recognizedRevenueNanoUsd - costs.paidCostNanoUsd,
    monthNetContributionNanoUsd: month.recognizedRevenueNanoUsd -
      month.providerCostNanoUsd - month.operatingExpensesNanoUsd,
    // The share of this month's active browsers that would have to pay, at
    // this month's contribution per payer, to cover free replies and
    // operating costs. Unknown until someone has paid.
    breakEvenPaidConversion: canBreakEven
      ? (month.freeCostNanoUsd + month.operatingExpensesNanoUsd) /
        (month.activeVisitors * contributionPerPayer)
      : null
  }
}

export function formatUsd(nanoUsd) {
  if (nanoUsd === null || nanoUsd === undefined) return '—'
  const usd = nanoUsd / NANO_USD_PER_USD
  const decimals = Math.abs(usd) < 1 && usd !== 0 ? 4 : 2
  return (usd < 0 ? '−$' : '$') + Math.abs(usd).toFixed(decimals)
}

export function formatPercent(value) {
  return value === null ? '—' : (value * 100).toFixed(1) + '%'
}

function formatNumber(value, decimals = 0) {
  if (value === null || value === undefined) return '—'
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: decimals })
}

function rateText(rateValue) {
  return formatPercent(rateValue.value)
}

function rateDetail(rateValue) {
  const sampleNote = rateValue.denominator < SMALL_SAMPLE ? ' · 표본 적음' : ''
  return `${rateValue.numerator} / ${rateValue.denominator}${sampleNote}`
}

// ---- Page ------------------------------------------------------------------

function start(document, window) {
  const form = document.querySelector('#filters')
  const statusLine = document.querySelector('#status')
  const root = document.querySelector('#dashboard')
  fillPersonas(document, form.persona)
  const today = new Date()
  const firstDay = new Date(today.getTime() - (DEFAULT_RANGE_DAYS - 1) * DAY_MS)
  form.from.value = isoDay(firstDay)
  form.to.value = isoDay(new Date(today.getTime() + DAY_MS))

  async function load() {
    statusLine.textContent = '불러오는 중…'
    const query = new URLSearchParams()
    const fields = ['from', 'to', 'language', 'source', 'persona', 'model', 'prompt']
    for (const field of fields) {
      if (form[field].value) query.set(field, form[field].value.trim())
    }
    const answer = await requestJson(`${DASHBOARD_URL}?${query}`)
    if (answer.httpStatus === 404) {
      statusLine.textContent = '이 페이지는 없어.'
      root.replaceChildren()
      return
    }
    if (answer.body?.status !== 'ok') {
      statusLine.textContent = '불러오지 못했어. 잠시 뒤에 다시 해 봐.'
      return
    }
    statusLine.textContent = `${form.from.value} ~ ${form.to.value} (종료일 제외)`
    renderDashboard(document, root, answer.body, { switchClaude, addExpense })
  }

  async function switchClaude(enabled) {
    const question = enabled
      ? 'Claude 답변을 다시 켤까?'
      : 'Claude 답변을 끌까? 다음 요청부터 모두 미리 쓴 농담으로 답해.'
    if (!window.confirm(question)) return
    const answer = await requestJson(CLAUDE_SWITCH_URL, { enabled })
    statusLine.textContent = answer.body?.status === 'ok'
      ? `Claude 답변: ${answer.body.claudeEnabled ? '켜짐' : '꺼짐'}`
      : '스위치를 바꾸지 못했어.'
    await load()
  }

  async function addExpense(expense) {
    const answer = await requestJson(EXPENSES_URL, expense)
    statusLine.textContent =
      answer.body?.status === 'ok' ? '운영비를 추가했어.' : '운영비를 추가하지 못했어.'
    if (answer.body?.status === 'ok') await load()
  }

  form.onsubmit = event => {
    event.preventDefault()
    load()
  }
  load()
}

// GET without a body, POST with one. { httpStatus, body }; body is null when
// the answer could not be read. It never rejects.
async function requestJson(url, body) {
  const options = body === undefined
    ? { cache: 'no-store' }
    : {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store'
      }
  try {
    const response = await fetch(url, options)
    const answerBody = await response.json().catch(() => null)
    return { httpStatus: response.status, body: answerBody }
  } catch {
    return { httpStatus: 0, body: null }
  }
}

function fillPersonas(document, select) {
  for (const persona of PERSONAS) {
    const option = document.createElement('option')
    option.value = persona.id
    option.textContent = persona.label.ko
    select.append(option)
  }
}

function isoDay(date) {
  return date.toISOString().slice(0, 10)
}

// Draws every section into root. actions: { switchClaude, addExpense }.
export function renderDashboard(document, root, { dashboard, budgets }, actions) {
  const metrics = deriveMetrics(dashboard, budgets)
  const { acquisition, engagement, humor, monetization, costs } = dashboard
  const element = (tag, text, className) => {
    const node = document.createElement(tag)
    if (text !== undefined) node.textContent = text
    if (className) node.className = className
    return node
  }
  const section = title => {
    const heading = element('h2', title)
    root.append(heading)
    return heading
  }
  // rows: [label, value, detail, definition]
  const table = (rows, headings = ['지표', '값', '표본', '정의']) => {
    const tableNode = element('table')
    const head = element('tr')
    for (const heading of headings) head.append(element('th', heading))
    tableNode.append(head)
    for (const cells of rows) {
      const row = element('tr')
      cells.forEach((cell, index) => {
        row.append(element('td', cell ?? '—', index === 1 ? 'value' : undefined))
      })
      tableNode.append(row)
    }
    root.append(tableNode)
  }
  const rateRow = (label, rateValue, definition) =>
    [label, rateText(rateValue), rateDetail(rateValue), definition]
  root.replaceChildren()

  // Kill switch and the headline costs.
  const switchCard = element('div', undefined, 'card')
  const claudeState = costs.claudeEnabled ? '켜짐' : '꺼짐 (모두 미리 쓴 농담)'
  switchCard.append(element('strong', 'Claude 답변: '),
    element('span', claudeState, costs.claudeEnabled ? 'on' : 'off'), ' ')
  const switchButton = element('button', costs.claudeEnabled ? '끄기' : '켜기',
    costs.claudeEnabled ? 'danger' : undefined)
  switchButton.onclick = () => actions.switchClaude(!costs.claudeEnabled)
  switchCard.append(switchButton)
  const budgetMode = budgets.enforce ? '예산 초과 시 막음' : '예산은 알림만'
  switchCard.append(element('p',
    `월 예산 ${formatUsd(budgets.totalMonthNanoUsd)}` +
    ` · 하루 ${formatUsd(budgets.totalDayNanoUsd)}` +
    ` · 무료 하루 ${formatUsd(budgets.freeDayNanoUsd)} · ${budgetMode}`, 'muted'))
  root.append(switchCard)

  section('비용 요약')
  table([
    ['오늘 API 비용', formatUsd(costs.todayCostNanoUsd), '', 'UTC 오늘, 모든 요청'],
    ['이번 달 API 비용', formatUsd(costs.month.providerCostNanoUsd),
      `${costs.month.dayOfMonth}/${costs.month.daysInMonth}일`, 'UTC 이번 달 1일부터'],
    ['이번 달 예상', formatUsd(metrics.projectedMonthNanoUsd), '',
      '이번 달 비용 ÷ 지난 날 수 × 이번 달 날 수'],
    ['남은 월 예산', formatUsd(metrics.remainingMonthBudgetNanoUsd), '', '월 예산 − 이번 달 비용'],
    ['기간 API 비용', formatUsd(costs.providerCostNanoUsd), `${costs.requests}건`,
      '보이지 않은 답변과 실패한 요청 포함'],
    ['무료 / 유료 비용',
      `${formatUsd(costs.freeCostNanoUsd)} / ${formatUsd(costs.paidCostNanoUsd)}`,
      '', '누가 냈는지 기준'],
    ['활성 방문자당 비용', formatUsd(metrics.costPerActiveVisitorNanoUsd),
      `${monetization.activeVisitorsAll}명`,
      '기간 비용 ÷ 메시지를 보낸 브라우저 (필터 무관)'],
    ['답변 1,000개당 비용', formatUsd(metrics.costPer1000RepliesNanoUsd),
      `${costs.shownReplies}개`, '기간 비용 ÷ 보인 답변 × 1,000'],
    ['매출(차감된 크레딧)', formatUsd(costs.recognizedRevenueNanoUsd), '',
      '기간에 사용자 크레딧에서 뺀 금액'],
    ['총이익', formatUsd(metrics.grossMarginNanoUsd), '', '매출 − 유료 답변 비용'],
    ['이번 달 순공헌이익', formatUsd(metrics.monthNetContributionNanoUsd), '',
      '이번 달 매출 − 전체 API 비용 − 운영비. Stripe 수수료는 아직 빠져 있어'],
    ['손익분기 유료 전환율', formatPercent(metrics.breakEvenPaidConversion),
      `결제자 ${costs.month.payers}명`,
      '무료 비용과 운영비를 메우려면 활성 방문자 중 몇 %가 결제해야 하나 (이번 달)'],
    ['가격 없는 요청', formatNumber(costs.unpricedRequests), '', '사용량이 없거나 가격을 모르는 요청']
  ])

  if (dashboard.growth) renderGrowth(dashboard.growth, dashboard.virality)
  if (dashboard.virality) renderVirality(dashboard.virality)

  section('유입')
  table([
    ['순 방문자', formatNumber(acquisition.uniqueVisitors), '', '기간에 이벤트가 있는 브라우저'],
    ['새 방문자', formatNumber(acquisition.newVisitors), '', '첫 이벤트가 기간 안'],
    ['재방문자', formatNumber(acquisition.returningVisitors), '', '첫 이벤트가 기간 전'],
    ['새 계정', formatNumber(acquisition.newAccounts), '', '기간에 만든 계정 (필터 무관)'],
    rateRow('방문 → 계정', metrics.visitorToAccount, '새 계정 ÷ 새 방문자')
  ])
  table(acquisition.sources.map(source =>
    [source.source, formatNumber(source.newVisitors), '', '첫 방문의 UTM 출처, 없으면 리퍼러']),
  ['유입 경로', '새 방문자', '', '정의'])

  section('참여')
  table([
    ['DAU (평균)', formatNumber(engagement.dauAverage, 2), '', '기간 하루 평균, 메시지를 보낸 브라우저'],
    ['WAU', formatNumber(engagement.wau), '', '종료일 전 7일'],
    ['MAU', formatNumber(engagement.mau), '', '종료일 전 30일'],
    ['DAU/MAU', formatPercent(metrics.dauOverMau), '', '최근 30일 DAU 평균 ÷ MAU'],
    ['세션당 메시지 (중앙값 / 평균)',
      `${formatNumber(engagement.messagesPerSessionMedian, 1)} / ` +
        formatNumber(engagement.messagesPerSessionAverage, 2),
      `${engagement.sessions}세션`, '메시지 없는 세션도 포함'],
    ['세션 활동 시간 (중앙값 / 평균)',
      `${formatNumber(engagement.sessionSecondsMedian)}초 / ` +
        `${formatNumber(engagement.sessionSecondsAverage)}초`, '', '이벤트 사이 5분 이하 간격의 합'],
    ['대화 깊이 P50 / P90',
      `${formatNumber(engagement.depthMedian, 1)} / ` +
        formatNumber(engagement.depthP90, 1),
      `${engagement.conversations}개 대화`, '기간에 시작한 대화의 질문 수'],
    ...metrics.reached.map(reached => rateRow(`${reached.turns}턴 이상 도달`, reached,
      '기간에 시작한 대화 중')),
    rateRow('첫 메시지 전환', metrics.firstMessageConversion, '새 방문자 중 메시지를 보낸 비율')
  ])

  section('재방문 (코호트)')
  table(metrics.retention.map(retained => rateRow(`D${retained.day}`, retained,
    `첫날 ${retained.day}일 뒤에 다시 온 새 방문자 (그날이 지난 사람만)`)))

  section('유머')
  table([
    rateRow('웃김 비율', metrics.funnyRate, '마지막 투표가 웃김인 답변 ÷ 보인 답변'),
    rateRow('별로 비율', metrics.mehRate, '마지막 투표가 별로인 답변 ÷ 보인 답변'),
    rateRow('피드백 참여율', metrics.feedbackParticipation, '투표가 한 번이라도 있는 답변'),
    ['답변당 투표', formatNumber(metrics.votesPerReply, 2), `${humor.voteEvents}번`, '취소 포함'],
    rateRow('공유 완료율', metrics.shareCompletion, '공유 시트 성공 ÷ 공유 창 열기'),
    rateRow('복사율', metrics.copyRate, '복사된 답변 ÷ 보인 답변'),
    rateRow('다시 받기 비율', metrics.regenerationRate, '다시 받기는 부정 피드백으로 세지 않아'),
    rateRow('이어서 질문한 비율', metrics.continuationRate, '같은 대화에서 다음 질문이 온 답변')
  ])
  const dimensionNames = { persona: '캐릭터', language: '언어', model: '모델/프롬프트' }
  table(humor.breakdown.map(group => [
    `${dimensionNames[group.dimension]}: ${group.group ?? '—'}`,
    `${formatPercent(rate(group.funny, group.replies).value)} 웃김`,
    `${group.replies}개${group.replies < SMALL_SAMPLE ? ' · 표본 적음' : ''}`,
    `별로 ${formatPercent(rate(group.meh, group.replies).value)} · ` +
      `이어서 ${formatPercent(rate(group.continued, group.replies).value)}`
  ]), ['그룹', '웃김', '답변 수', '별로 · 이어서'])

  section('수익 (Stripe 장부 기준)')
  table([
    ['결제 금액', formatUsd(monetization.grossReceiptsNanoUsd),
      `${monetization.purchases}건`, '기간 실결제. 테스트 결제와 주인 계정 제외'],
    rateRow('무료 한도 → 결제 시작', metrics.freeLimitToCheckout, '한도에 닿은 브라우저 중 결제 창을 연 비율'),
    rateRow('결제 완료율', metrics.checkoutCompletion, '결제 건수 ÷ 결제 창 열기'),
    rateRow('유료 전환율', metrics.payingConversion,
      '결제자 ÷ 메시지를 보낸 브라우저 (필터 무관)'),
    ['ARPU', formatUsd(metrics.arpuNanoUsd), '',
      '결제 금액 ÷ 메시지를 보낸 브라우저 (필터 무관)'],
    ['ARPPU', formatUsd(metrics.arppuNanoUsd), `${monetization.payers}명`,
      '결제 금액 ÷ 결제자'],
    rateRow('재구매율', metrics.repeatPurchase, '종료일까지 2번 이상 산 사람 ÷ 산 사람'),
    ['미사용 선불 크레딧', formatUsd(monetization.outstandingCreditsNanoUsd), '',
      '지금 남은 잔액 합계 (부채)']
  ])
  table(monetization.revenueByCohort.map(cohort =>
    [cohort.cohort, formatUsd(cohort.receiptsNanoUsd), `${cohort.payers}명`,
      '계정을 만든 달 기준']),
  ['코호트', '결제 금액', '결제자', '정의'])

  section('비용 상세')
  const tokens = costs.tokens
  const threeNumbers = values => values.map(value => formatNumber(value)).join(' / ')
  table([
    ['입력 토큰 P50 / P90 / P99',
      threeNumbers([tokens.inputP50, tokens.inputP90, tokens.inputP99]),
      `${tokens.requests}건`, ''],
    ['출력 토큰 P50 / P90 / P99',
      threeNumbers([tokens.outputP50, tokens.outputP90, tokens.outputP99]),
      '', '생각(thinking) 토큰 포함']
  ])
  table(costs.byModelAndPrompt.map(row => [`${row.model} / ${row.promptVersion}`,
    formatUsd(row.providerCostNanoUsd),
    `${row.requests}건 (보인 답변 ${row.shownReplies})`, '']),
  ['모델 / 프롬프트', '비용', '요청', ''])
  table(costs.mostExpensive.map(row => [row.created_at?.slice(0, 16).replace('T', ' '),
    formatUsd(row.provider_cost_nano_usd),
    `${row.input_tokens} → ${row.output_tokens} 토큰`,
    `${row.model} · ${row.outcome} · ${row.funding}`]),
  ['가장 비싼 요청 (UTC)', '비용', '토큰', '모델 · 결과 · 지불'])
  const discrepancyRows = Object.entries(costs.discrepancies)
    .map(([reason, count]) => [reason, formatNumber(count), '', ''])
  if (discrepancyRows.length) table(discrepancyRows, ['기록 차이', '건수', '', ''])
  const alertRows = costs.alerts.map(alert => [alert.budget, `${alert.percent}%`,
    `${formatUsd(alert.spentNanoUsd)} / ${formatUsd(alert.limitNanoUsd)}`,
    alert.periodStart])
  if (alertRows.length) table(alertRows, ['예산 알림', '단계', '사용 / 한도', '기간 시작'])

  function renderGrowth(growth, virality) {
    const derived = deriveGrowth(growth, virality)
    const referral = derived.referralConversion
    section('성장 (런치, 필터 무관)')
    table([
      ['하루 활성 사용자 (평균)', formatNumber(growth.dauAverage, 1), '',
        '그날 메시지를 보낸 브라우저, 기간 평균'],
      ['새 활성 사용자', formatNumber(growth.activatedVisitors), '',
        '첫 메시지를 기간 안에 보낸 브라우저'],
      ['사용자당 평균 메시지', formatNumber(derived.messagesPerActiveVisitor, 1),
        `${growth.messages}개 / ${growth.activeVisitors}명`,
        '기간 메시지 ÷ 메시지를 보낸 브라우저'],
      rateRow('공유 생성률', derived.shareRate,
        '링크를 만들거나 이미지를 저장·공유한 브라우저 ÷ 메시지를 보낸 브라우저'),
      referral ? rateRow('추천 전환율', referral,
        '공유 링크로 온 새 방문자 중 24시간 안에 메시지를 보낸 비율')
        : ['추천 전환율', '—', '', '공유 링크 데이터 없음'],
      ...derived.retention.map(entry =>
        rateRow(`D${entry.day} 재방문`, entry,
          `기간 새 방문자 중 ${entry.day}일 뒤 다시 온 비율`)),
      ['새 활성 사용자당 API 비용', formatUsd(derived.costPerActivatedNanoUsd),
        `${formatUsd(derived.rangeCostNanoUsd)} / ${growth.activatedVisitors}명`,
        '기간 API 비용(주인 포함) ÷ 새 활성 사용자'],
      ['오늘 API 비용', formatUsd(costs.todayCostNanoUsd), '', 'UTC 오늘, 모든 요청']
    ])
    const funnel = growth.funnel
    table([
      ['landing_view', formatNumber(funnel.landingViews), '페이지 열람, 재방문 포함'],
      ['first_message_sent', formatNumber(funnel.firstMessagesSent), '브라우저의 첫 메시지'],
      ['first_response_received', formatNumber(funnel.firstResponsesReceived),
        '브라우저가 처음 받은 답변'],
      ['conversation_started', formatNumber(funnel.conversationsStarted), '새 대화'],
      ['conversation_5_messages', formatNumber(funnel.conversationsReached5),
        '5번째 메시지가 기간 안에 온 대화'],
      ['conversation_10_messages', formatNumber(funnel.conversationsReached10),
        '10번째 메시지가 기간 안에 온 대화'],
      ['share_clicked', formatNumber(funnel.shareClicks), '공유 창 열기'],
      ['share_created', formatNumber(funnel.shareLinksCreated), '만든 공유 링크'],
      ['shared_link_opened', formatNumber(funnel.sharedLinkOpens), '공유 페이지 열람'],
      ['referred_user_activated',
        virality ? formatNumber(virality.activatedNewVisitors) : '—',
        '공유 링크로 와서 24시간 안에 메시지를 보낸 새 방문자'],
      ['returning_user', formatNumber(funnel.returningVisitors),
        '첫날보다 뒤의 날에 다시 온 브라우저']
    ], ['이벤트', '수', '정의'])
    if (growth.campaigns.length) {
      table(growth.campaigns.map(campaign => [
        [campaign.source, campaign.medium, campaign.campaign, campaign.content]
          .map(word => word ?? '—').join(' / '),
        campaign.referralId ?? '—',
        formatNumber(campaign.newVisitors),
        formatNumber(campaign.activated)
      ]), ['캠페인 (source / medium / campaign / content)', '추천 id', '새 방문자',
        '메시지 보냄'])
    }
    table(growth.dailyCosts.map(day => [day.day, formatUsd(day.providerCostNanoUsd),
      formatNumber(day.requests), '']), ['날짜 (UTC)', 'API 비용', '요청', ''])
  }

  function renderVirality(virality) {
    const { reach, activation, k } = deriveVirality(virality)
    section('바이럴 (공유 링크)')
    table([
      ['K = i × c', k.value === null ? '—' : k.value.toFixed(2), rateDetail(k),
        '공유로 와서 24시간 안에 채팅한 새 방문자 ÷ 기간 활성 방문자'],
      ['i (도달)', reach.value === null ? '—' : reach.value.toFixed(2), rateDetail(reach),
        '공유 링크로 온 새 방문자 ÷ 기간 활성 방문자'],
      rateRow('c (전환)', activation, '그중 24시간 안에 메시지를 보낸 비율'),
      ['만든 링크', formatNumber(virality.linksCreated),
        `대화 전체 ${virality.chatLinksCreated}개`, `공유한 사람 ${virality.sharers}명`],
      ['링크 열람', formatNumber(virality.linkOpens),
        `${virality.linkOpenVisitors}개 브라우저`, '공유 페이지 방문, 재방문 포함'],
      ['이미지 공유로 온 새 방문자', formatNumber(virality.imageShareNewVisitors), '',
        'utm_source=share_image, K에는 안 넣음']
    ])
    if (virality.topShares.length) {
      table(virality.topShares.map(share => [share.shareId,
        formatNumber(share.newVisitors), formatNumber(share.activated), '']),
      ['공유 링크', '새 방문자', '24시간 안 채팅', ''])
    }
  }

  section('운영비 입력')
  const expenseForm = element('form')
  expenseForm.innerHTML =
    '<label>월<input name="month" type="month" required></label>' +
    '<label>항목<input name="category" placeholder="hosting" ' +
    'pattern="[a-z_]{1,40}" required></label>' +
    '<label>금액 (USD)<input name="amountUsd" placeholder="5" ' +
    'pattern="\\d{1,7}(\\.\\d{1,9})?" required></label>' +
    '<label>메모<input name="note" maxlength="200"></label><button>추가</button>'
  expenseForm.onsubmit = event => {
    event.preventDefault()
    const note = expenseForm.note.value.trim()
    actions.addExpense({
      month: expenseForm.month.value,
      category: expenseForm.category.value.trim(),
      amountUsd: expenseForm.amountUsd.value.trim(),
      ...(note ? { note } : {})
    })
  }
  root.append(expenseForm)
  root.append(element('p', '이번 달 운영비: ' +
    formatUsd(costs.month.operatingExpensesNanoUsd), 'muted'))
}

if (globalThis.document?.querySelector('#dashboard')) {
  start(globalThis.document, globalThis)
}
