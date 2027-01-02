// Layer-1 analysis. Free: reads results/layer1 only.
//   node layer1/analyze.mjs  →  results/layer1/analysis.json
//
// Scored set: the 160 openers of layer1/eval-subset.json, the same in all five
// conditions. Effects are means of per-opener differences with a paired
// bootstrap over openers (10,000 draws, seeded):
//   prompt      = mean(D, E) − mean(B, C)
//   candidates  = mean(B, D) − mean(C, E)
//   interaction = (D − E) − (B − C)
// One evaluator (claude-opus-5-6) scored every reply, so openers are the only
// random factor here.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seededRandom } from '../lib/score.mjs'
import { isQuestion, jaccard, NEAR_EXACT, trigrams } from '../lib/text-measures.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, '..', 'results', 'layer1')
const CONDITIONS = {
  A: 'A-v4', B: 'B-v5-three', C: 'C-v5-single', D: 'D-v6-three', E: 'E-v6-single'
}
const METRICS = [
  'final', 'humor_impact', 'naturalness', 'unexpectedness', 'context_specificity',
  'screenshot_worthiness', 'comprehension', 'cringe', 'cognitive_load'
]
const DRAWS = 10_000

const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l))
const mean = values => values.reduce((t, v) => t + v, 0) / values.length
const subset = new Set(JSON.parse(readFileSync(join(HERE, 'eval-subset.json'), 'utf8')).ids)
const openers = new Map(JSON.parse(readFileSync(join(HERE, 'openers.json'), 'utf8'))
  .openers.map(o => [o.id, o]))

function loadCondition(label) {
  const conversations = new Map(readJsonl(join(RESULTS, label, 'conversations.jsonl'))
    .map(c => [c.openerId, c]))
  const scores = new Map(readJsonl(join(RESULTS, label, 'scores.jsonl'))
    .map(s => [s.openerId, s.scores]))
  const groups = JSON.parse(readFileSync(join(RESULTS, label, 'mechanism-groups.json'), 'utf8'))
  return { conversations, scores, groups }
}
const data = Object.fromEntries(Object.entries(CONDITIONS)
  .map(([name, label]) => [name, loadCondition(label)]))
const ids = [...subset].filter(id => Object.values(data).every(d => d.scores.get(id)))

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

const CONTRASTS = {
  prompt_v6_minus_v5: (id, m) => (value('D', id, m) + value('E', id, m) - value('B', id, m) - value('C', id, m)) / 2,
  candidates_three_minus_one: (id, m) => (value('B', id, m) + value('D', id, m) - value('C', id, m) - value('E', id, m)) / 2,
  interaction: (id, m) => (value('D', id, m) - value('E', id, m)) - (value('B', id, m) - value('C', id, m)),
  E_minus_A: (id, m) => value('E', id, m) - value('A', id, m),
  E_minus_B: (id, m) => value('E', id, m) - value('B', id, m),
  B_minus_A: (id, m) => value('B', id, m) - value('A', id, m),
  D_minus_E: (id, m) => value('D', id, m) - value('E', id, m),
  D_minus_A: (id, m) => value('D', id, m) - value('A', id, m)
}

function contrastsFor(idList, seedBase) {
  const result = {}
  let seed = seedBase
  for (const metric of ['final', 'humor_impact', 'screenshot_worthiness', 'naturalness', 'cringe']) {
    result[metric] = {}
    for (const [name, contrast] of Object.entries(CONTRASTS)) {
      result[metric][name] = bootstrap(idList.map(id => contrast(id, metric)), seed++)
    }
  }
  return result
}

function describe(name, idList) {
  const d = data[name]
  const means = Object.fromEntries(METRICS.map(m => [m, mean(idList.map(id => value(name, id, m)))]))
  const replies = idList.map(id => d.conversations.get(id).turns[1]?.[1] ?? '')
  const words = replies.map(text => text.trim().split(/\s+/).length).sort((a, b) => a - b)
  const helpful = idList.filter(id => d.scores.get(id).replies.some(r => r.helpful)).length
  const moves = {}
  for (const id of idList) {
    const plan = d.conversations.get(id).botTurns[0].plan
    const move = plan?.move ?? plan?.role ?? 'none'
    moves[move] = (moves[move] ?? 0) + 1
  }
  const strategies = {}
  for (const id of idList) {
    const strategy = d.scores.get(id).replies[0].strategy
    strategies[strategy] = (strategies[strategy] ?? 0) + 1
  }
  // Opening pattern: the largest mechanism group among scored first replies.
  const idSet = new Set(idList.map(id => id + '#0'))
  const largestGroup = Math.max(...d.groups.groups.map(g => g.filter(x => idSet.has(x)).length))
  let nearExact = 0
  const grams = replies.map(trigrams)
  for (let i = 0; i < grams.length; i += 1) {
    for (let j = i + 1; j < grams.length; j += 1) {
      if (jaccard(grams[i], grams[j]) >= NEAR_EXACT) nearExact += 1
    }
  }
  return {
    n: idList.length, means,
    questionShare: replies.filter(isQuestion).length / replies.length,
    largestOpeningGroupShare: largestGroup / idList.length,
    nearExactPairs: nearExact,
    unintendedHelpfulness: helpful / idList.length,
    medianWords: words[Math.floor(words.length / 2)],
    generatorMoves: moves,
    evaluatorStrategies: strategies
  }
}

function generationStats(name) {
  const turns = [...data[name].conversations.values()].map(c => c.botTurns[0]).filter(t => t.latencyMs)
  const latencies = turns.map(t => t.latencyMs).sort((a, b) => a - b)
  return {
    replies: turns.length,
    costPerReplyUsd: mean(turns.map(t => t.costNanoUsd)) / 1e9,
    outputTokensPerReply: mean(turns.map(t => t.usage.output_tokens)),
    latencyMs: { median: latencies[latencies.length >> 1], p90: latencies[Math.floor(0.9 * latencies.length)] }
  }
}

function pairwise() {
  const records = readJsonl(join(RESULTS, 'pairwise-E-v6-single-vs-A-v4.jsonl'))
  const primary = records.filter(r => r.order === 'primary')
  const count = outcome => primary.filter(r => r.fromX === outcome).length
  const wins = count('x_strong') + count('x_slight')
  const losses = count('y_strong') + count('y_slight')
  const reversed = records.filter(r => r.order === 'reversed')
  const side = o => (o.startsWith('x_') ? 'x' : o.startsWith('y_') ? 'y' : o)
  const consistent = reversed.filter(r => side(r.fromX) ===
    side(primary.find(p => p.openerId === r.openerId).fromX)).length
  const decisive = primary.filter(r => r.fromX.startsWith('x_') || r.fromX.startsWith('y_'))
  const draws = []
  const random = seededRandom(77)
  for (let draw = 0; draw < DRAWS; draw += 1) {
    let x = 0
    for (let i = 0; i < decisive.length; i += 1) {
      if (decisive[Math.floor(random() * decisive.length)].fromX.startsWith('x_')) x += 1
    }
    draws.push(x / decisive.length)
  }
  draws.sort((a, b) => a - b)
  return {
    comparison: 'E (v6, one reply) vs A (v4)', comparisons: primary.length,
    eWins: wins, aWins: losses, ties: count('tie'), bothUnfunny: count('both_unfunny'),
    eStrongWins: count('x_strong'), aStrongWins: count('y_strong'),
    eWinRateAmongDecisive: wins / (wins + losses),
    ci95: [draws[Math.floor(0.025 * DRAWS)], draws[Math.floor(0.975 * DRAWS)]],
    orderConsistency: { reversed: reversed.length, consistent }
  }
}

const byGroup = predicate => ids.filter(id => predicate(openers.get(id)))
const analysis = {
  scoredOpeners: ids.length,
  conditions: Object.fromEntries(Object.keys(CONDITIONS).map(name => [name, {
    label: CONDITIONS[name], ...describe(name, ids),
    byLanguage: Object.fromEntries(['en', 'ko'].map(l =>
      [l, describe(name, byGroup(o => o.language === l)).means])),
    bySetup: Object.fromEntries([['setup', true], ['not_setup', false]].map(([k, v]) =>
      [k, describe(name, byGroup(o => o.setup === v)).means])),
    generation: generationStats(name)
  }])),
  effects: contrastsFor(ids, 1000),
  effectsByLanguage: Object.fromEntries(['en', 'ko'].map((l, i) =>
    [l, contrastsFor(byGroup(o => o.language === l), 2000 + 100 * i)])),
  effectsBySetup: Object.fromEntries([['setup', true], ['not_setup', false]].map(([k, v], i) =>
    [k, contrastsFor(byGroup(o => o.setup === v), 3000 + 100 * i)])),
  pairwise: pairwise()
}
writeFileSync(join(RESULTS, 'analysis.json'), JSON.stringify(analysis, null, 2) + '\n')

const f = x => x.toFixed(2)
console.log('scored openers', ids.length)
for (const [name, c] of Object.entries(analysis.conditions)) {
  const m = c.means
  console.log(name, 'S', f(m.final), 'humor', f(m.humor_impact), 'shot', f(m.screenshot_worthiness),
    'nat', f(m.naturalness), 'unexp', f(m.unexpectedness), 'cringe', f(m.cringe), 'load', f(m.cognitive_load),
    '| q', f(c.questionShare), 'topGroup', f(c.largestOpeningGroupShare), 'help', f(c.unintendedHelpfulness),
    'words', c.medianWords, '| $', c.generation.costPerReplyUsd.toFixed(4), 'ms', c.generation.latencyMs.median,
    '| en S', f(c.byLanguage.en.final), 'ko S', f(c.byLanguage.ko.final),
    '| setup S', f(c.bySetup.setup.final), 'not', f(c.bySetup.not_setup.final))
}
for (const metric of ['final', 'humor_impact', 'screenshot_worthiness']) {
  for (const [name, e] of Object.entries(analysis.effects[metric])) {
    console.log(metric, name, f(e.mean), `[${f(e.ci95[0])}, ${f(e.ci95[1])}]`)
  }
}
console.log(JSON.stringify(analysis.pairwise))
