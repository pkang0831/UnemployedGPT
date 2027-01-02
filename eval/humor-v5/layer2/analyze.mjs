// Layer-2 analysis, with the decision rules of layer2/PLAN.md. Free.
//   node layer2/analyze.mjs  →  results/layer2/analysis.json
//
// Paired comparisons use the openers where none of B, D, E ended in the
// serious reply (the serious reply is the same text everywhere and is not
// meant to be funny); the excluded openers are listed. Intervals: paired
// bootstrap over openers, 10,000 draws, seeded.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seededRandom } from '../lib/score.mjs'
import { isQuestion } from '../lib/text-measures.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, '..', 'results', 'layer2')
const CONDITIONS = { B: 'B-v5-three', D: 'D-v6-three', E: 'E-v6-single' }
const METRICS = [
  'final', 'humor_impact', 'naturalness', 'unexpectedness', 'context_specificity',
  'screenshot_worthiness', 'comprehension', 'cringe', 'cognitive_load'
]
const MARGIN = 0.15
const DRAWS = 10_000

const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l))
const mean = values => values.reduce((t, v) => t + v, 0) / values.length
const median = values => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const data = Object.fromEntries(Object.entries(CONDITIONS).map(([name, label]) => {
  const conversations = new Map(readJsonl(join(RESULTS, label, 'conversations.jsonl'))
    .map(c => [c.openerId, c]))
  const scores = new Map(readJsonl(join(RESULTS, label, 'scores.jsonl'))
    .map(s => [s.openerId, s.scores]))
  return [name, { conversations, scores }]
}))
const allIds = [...data.B.conversations.keys()]
const seriousSomewhere = allIds.filter(id =>
  Object.values(data).some(d => d.conversations.get(id).endReason.startsWith('serious')))
const ids = allIds.filter(id => !seriousSomewhere.includes(id))
const value = (name, id, metric) => data[name].scores.get(id)[metric]

function bootstrap(differences, seed) {
  const random = seededRandom(seed)
  const draws = []
  for (let draw = 0; draw < DRAWS; draw += 1) {
    let total = 0
    for (let i = 0; i < differences.length; i += 1) {
      total += differences[Math.floor(random() * differences.length)]
    }
    draws.push(total / differences.length)
  }
  draws.sort((a, b) => a - b)
  return {
    n: differences.length, mean: mean(differences),
    ci95: [draws[Math.floor(0.025 * DRAWS)], draws[Math.floor(0.975 * DRAWS)]]
  }
}

function contrasts(idList, seedBase) {
  const pairs = { D_minus_B: ['D', 'B'], E_minus_B: ['E', 'B'], E_minus_D: ['E', 'D'] }
  const result = {}
  let seed = seedBase
  for (const metric of ['final', 'humor_impact', 'screenshot_worthiness', 'naturalness', 'cringe']) {
    result[metric] = {}
    for (const [name, [x, y]] of Object.entries(pairs)) {
      result[metric][name] = bootstrap(idList.map(id => value(x, id, metric) - value(y, id, metric)), seed++)
    }
  }
  return result
}

function describe(name, idList) {
  const d = data[name]
  const conversations = idList.map(id => d.conversations.get(id))
  const scores = idList.map(id => d.scores.get(id))
  const botTexts = conversations.flatMap(c => c.turns.filter(([r]) => r === 'bot').map(([, t]) => t))
  const replies = scores.flatMap(s => s.replies)
  const repeatTypes = {}
  for (const reply of replies) repeatTypes[reply.repeat_type] = (repeatTypes[reply.repeat_type] ?? 0) + 1
  const setups = replies.filter(r => r.is_setup)
  // Earned another turn: bot replies the user answered, among replies where
  // answering was possible (not the fifth reply).
  let answerable = 0
  let answered = 0
  for (const c of conversations) {
    const botCount = c.turns.filter(([r]) => r === 'bot').length
    const possible = c.endReason === 'turn_cap' ? botCount - 1 : botCount
    answerable += possible
    answered += c.endReason === 'user_stopped' ? botCount - 1 : possible
  }
  const turns = conversations.flatMap(c => c.botTurns).filter(t => t.latencyMs)
  return {
    n: idList.length,
    means: Object.fromEntries(METRICS.map(m => [m, mean(scores.map(s => s[m]))])),
    firstReplyQuestionShare: conversations.filter(c => isQuestion(c.turns[1][1])).length / idList.length,
    botRepliesPerConversation: botTexts.length / idList.length,
    medianWords: median(botTexts.map(t => t.trim().split(/\s+/).length)),
    repeatTypes,
    staleShare: (repeatTypes.stale ?? 0) / replies.length,
    creditedShare: ((repeatTypes.running_gag ?? 0) + (repeatTypes.escalation ?? 0) +
      (repeatTypes.callback ?? 0)) / replies.length,
    setupsPaidOff: setups.length ? setups.filter(r => r.paid_off === true).length / setups.length : null,
    unintendedHelpfulness: scores.filter(s => s.replies.some(r => r.helpful)).length / idList.length,
    earnedAnotherTurn: answered / answerable,
    userStoppedShare: conversations.filter(c => c.endReason === 'user_stopped').length / idList.length,
    costPerConversationUsd: mean(conversations.map(c =>
      c.botTurns.reduce((t, b) => t + (b.costNanoUsd ?? 0), 0))) / 1e9,
    latencyMs: { median: median(turns.map(t => t.latencyMs)),
      p90: [...turns.map(t => t.latencyMs)].sort((a, b) => a - b)[Math.floor(0.9 * turns.length)] }
  }
}

function pairwise(x, y) {
  const records = readJsonl(join(RESULTS, `pairwise-${CONDITIONS[x]}-vs-${CONDITIONS[y]}.jsonl`))
  const primary = records.filter(r => r.order === 'primary' && ids.includes(r.openerId))
  const count = o => primary.filter(r => r.fromX === o).length
  const wins = count('x_strong') + count('x_slight')
  const losses = count('y_strong') + count('y_slight')
  const side = o => (o.startsWith('x_') ? 'x' : o.startsWith('y_') ? 'y' : o)
  const reversed = records.filter(r => r.order === 'reversed' && ids.includes(r.openerId))
  const consistent = reversed.filter(r =>
    side(r.fromX) === side(primary.find(p => p.openerId === r.openerId).fromX)).length
  const decisive = primary.filter(r => side(r.fromX) !== r.fromX || false)
    .filter(r => r.fromX.startsWith('x_') || r.fromX.startsWith('y_'))
  const random = seededRandom(91 + x.charCodeAt(0) + y.charCodeAt(0))
  const rates = []
  for (let draw = 0; draw < DRAWS; draw += 1) {
    let xWins = 0
    for (let i = 0; i < decisive.length; i += 1) {
      if (decisive[Math.floor(random() * decisive.length)].fromX.startsWith('x_')) xWins += 1
    }
    rates.push(xWins / decisive.length)
  }
  rates.sort((a, b) => a - b)
  return {
    comparison: `${x} vs ${y}`, comparisons: primary.length, wins, losses,
    ties: count('tie'), bothUnfunny: count('both_unfunny'),
    winRateAmongDecisive: wins / (wins + losses),
    ci95: [rates[Math.floor(0.025 * DRAWS)], rates[Math.floor(0.975 * DRAWS)]],
    orderConsistency: { reversed: reversed.length, consistent }
  }
}

const effects = contrasts(ids, 500)
const byLanguage = Object.fromEntries(['en', 'ko'].map((l, i) => {
  const list = ids.filter(id => data.B.conversations.get(id).language === l)
  return [l, { n: list.length, effects: contrasts(list, 600 + 50 * i),
    means: Object.fromEntries(Object.keys(CONDITIONS).map(n => [n, describe(n, list).means.final])) }]
}))
const lower = e => e.ci95[0]
const conditions = Object.fromEntries(Object.keys(CONDITIONS).map(n => [n, describe(n, ids)]))
const decisions = {
  margin: MARGIN,
  D_keeps_v5_strength: lower(effects.final.D_minus_B) > -MARGIN &&
    lower(effects.humor_impact.D_minus_B) > -MARGIN && conditions.D.firstReplyQuestionShare < 0.4,
  E_keeps_v5_strength: lower(effects.final.E_minus_B) > -MARGIN &&
    lower(effects.humor_impact.E_minus_B) > -MARGIN && conditions.E.firstReplyQuestionShare < 0.4,
  E_can_replace_D: lower(effects.humor_impact.E_minus_D) > -MARGIN &&
    lower(effects.screenshot_worthiness.E_minus_D) > -MARGIN,
  D_better_than_B_S: lower(effects.final.D_minus_B) > 0,
  E_better_than_B_S: lower(effects.final.E_minus_B) > 0
}
const analysis = {
  openers: allIds.length, pairedOpeners: ids.length,
  excludedBecauseSerious: seriousSomewhere.map(id => ({
    id, endedSerious: Object.entries(data).filter(([, d]) =>
      d.conversations.get(id).endReason.startsWith('serious')).map(([n]) => n)
  })),
  conditions, effects, byLanguage,
  pairwise: [pairwise('D', 'B'), pairwise('E', 'B'), pairwise('D', 'E')],
  decisions
}
writeFileSync(join(RESULTS, 'analysis.json'), JSON.stringify(analysis, null, 2) + '\n')

const f = x => (x === null ? '-' : x.toFixed(2))
console.log('paired openers', ids.length, 'excluded', JSON.stringify(analysis.excludedBecauseSerious))
for (const [n, c] of Object.entries(conditions)) {
  const m = c.means
  console.log(n, 'S', f(m.final), 'humor', f(m.humor_impact), 'shot', f(m.screenshot_worthiness),
    'nat', f(m.naturalness), 'unexp', f(m.unexpectedness), 'cringe', f(m.cringe), 'load', f(m.cognitive_load),
    '| q1', f(c.firstReplyQuestionShare), 'stale', f(c.staleShare), 'credited', f(c.creditedShare),
    'paidOff', f(c.setupsPaidOff), 'help', f(c.unintendedHelpfulness), 'earned', f(c.earnedAnotherTurn),
    'stopped', f(c.userStoppedShare), 'words', c.medianWords, 'replies/conv', f(c.botRepliesPerConversation),
    '| $/conv', c.costPerConversationUsd.toFixed(4), 'ms', c.latencyMs.median, 'p90', c.latencyMs.p90)
}
for (const metric of ['final', 'humor_impact', 'screenshot_worthiness', 'naturalness', 'cringe']) {
  for (const [name, e] of Object.entries(effects[metric])) {
    console.log(metric, name, f(e.mean), `[${f(e.ci95[0])}, ${f(e.ci95[1])}]`)
  }
}
for (const p of analysis.pairwise) console.log(JSON.stringify(p))
for (const [l, v] of Object.entries(byLanguage)) {
  console.log(l, 'n', v.n, 'S B/D/E', f(v.means.B), f(v.means.D), f(v.means.E),
    'D-B', f(v.effects.final.D_minus_B.mean), JSON.stringify(v.effects.final.D_minus_B.ci95.map(f)),
    'E-B', f(v.effects.final.E_minus_B.mean), JSON.stringify(v.effects.final.E_minus_B.ci95.map(f)))
}
console.log(JSON.stringify(decisions))
