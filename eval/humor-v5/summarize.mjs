// Metrics for one round: node summarize.mjs <candidate label> <baseline label>
// Free: reads the results files only. Writes results/summary-<candidate>.json.
//
// Definitions (the report repeats them):
// - Humor metrics use the comedy set only. The distress set and conversations
//   that ended in the serious reply are reported apart, because the serious
//   reply is identical text for both versions and is not meant to be funny.
// - Repetition rate: share of humor replies (strategy not plain or serious)
//   whose mechanism group also holds another reply of the same conversation
//   or replies from at least 2 other conversations.
// - Repeated structure: share of replies whose first three words (lowercase)
//   start another reply of the same version.
// - Unintended helpfulness: share of conversations with any helpful reply.
// - Words: whitespace-separated tokens (Korean counts eojeol).
// - Earned another turn: share of bot replies the simulated user answered,
//   among replies where answering was possible (not the 5th reply, not a
//   serious end). An offline proxy, not retention.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seededRandom } from './lib/score.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, 'results')
const DIMENSIONS = [
  'humor_impact', 'naturalness', 'unexpectedness', 'context_specificity',
  'screenshot_worthiness', 'comprehension', 'cringe', 'cognitive_load', 'final'
]
const BOOTSTRAP_SAMPLES = 10_000

const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n')
  .filter(Boolean).map(line => JSON.parse(line))
const mean = values => values.length
  ? values.reduce((total, value) => total + value, 0) / values.length : null
const median = values => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}
const share = (part, whole) => (whole ? part / whole : null)

function loadRound(label) {
  const conversations = readJsonl(join(RESULTS, label, 'conversations.jsonl'))
  const scores = new Map(readJsonl(join(RESULTS, label, 'scores.jsonl'))
    .map(entry => [entry.openerId, entry.scores]))
  let groups = null
  try {
    groups = JSON.parse(readFileSync(join(RESULTS, label, 'mechanism-groups.json'), 'utf8'))
  } catch { groups = null }
  return conversations.map(conversation => ({
    ...conversation,
    scores: scores.get(conversation.openerId) ?? null,
    endedSerious: conversation.endReason.startsWith('serious')
  })).map(conversation => ({ ...conversation, groups }))
}

function isComedy(conversation) {
  return conversation.set === 'comedy' && !conversation.endedSerious && conversation.scores
}

function repetition(conversations) {
  const groups = conversations[0]?.groups?.groups ?? []
  const groupOf = new Map()
  groups.forEach((group, index) => group.forEach(id => groupOf.set(id, index)))
  const membersByGroup = groups.map(group => group.map(id => id.split('#')[0]))
  let humorReplies = 0
  let repeated = 0
  for (const conversation of conversations) {
    conversation.scores.replies.forEach((reply, index) => {
      if (['plain', 'serious'].includes(reply.strategy)) return
      humorReplies += 1
      const group = groupOf.get(`${conversation.openerId}#${index}`)
      if (group === undefined) return
      const members = membersByGroup[group]
      const sameConversation = members.filter(id => id === conversation.openerId).length > 1
      const otherConversations = new Set(members.filter(id => id !== conversation.openerId)).size
      if (sameConversation || otherConversations >= 2) repeated += 1
    })
  }
  return { humorReplies, repeated, rate: share(repeated, humorReplies) }
}

function repeatedStructure(conversations) {
  const openings = conversations.flatMap(conversation =>
    conversation.turns.filter(([role]) => role === 'bot')
      .map(([, text]) => text.toLowerCase().split(/\s+/).slice(0, 3).join(' ')))
  const counts = new Map()
  for (const opening of openings) counts.set(opening, (counts.get(opening) ?? 0) + 1)
  const repeated = openings.filter(opening => counts.get(opening) > 1).length
  return { replies: openings.length, repeated, rate: share(repeated, openings.length) }
}

function strategies(conversations) {
  const frequency = {}
  let adjacentPairs = 0
  let sameAdjacent = 0
  let setups = 0
  let paidOff = 0
  let callbacks = 0
  for (const conversation of conversations) {
    const replies = conversation.scores.replies
    replies.forEach((reply, index) => {
      frequency[reply.strategy] = (frequency[reply.strategy] ?? 0) + 1
      if (reply.strategy === 'callback') callbacks += 1
      if (reply.is_setup) {
        setups += 1
        if (reply.paid_off === true) paidOff += 1
      }
      if (index > 0) {
        adjacentPairs += 1
        if (replies[index - 1].strategy === reply.strategy) sameAdjacent += 1
      }
    })
  }
  return {
    frequency,
    consecutiveRepetitionRate: share(sameAdjacent, adjacentPairs),
    setups, setupCompletionRate: share(paidOff, setups),
    abandonedSetupRate: share(setups - paidOff, setups),
    callbacks
  }
}

function engagement(conversations) {
  let answerable = 0
  let answered = 0
  for (const conversation of conversations) {
    const botReplies = conversation.turns.filter(([role]) => role === 'bot').length
    const canAnswer = conversation.endReason === 'turn_cap' ? botReplies - 1 : botReplies
    answerable += Math.max(0, canAnswer)
    answered += conversation.endReason === 'user_stopped' ? botReplies - 1 : Math.max(0, canAnswer)
  }
  return { answerable, answered, earnedAnotherTurnRate: share(answered, answerable) }
}

function describe(conversations) {
  const dimension = name => mean(conversations.map(c => c.scores[name]))
  const words = conversations.flatMap(c => c.turns.filter(([role]) => role === 'bot')
    .map(([, text]) => text.trim().split(/\s+/).length))
  const helpful = conversations.filter(c => c.scores.replies.some(r => r.helpful)).length
  return {
    n: conversations.length,
    means: Object.fromEntries(DIMENSIONS.map(name => [name, dimension(name)])),
    medianWords: median(words),
    unintendedHelpfulnessRate: share(helpful, conversations.length),
    repeatsWithinRate: share(conversations.filter(c => c.scores.repeats_within).length,
      conversations.length),
    repetition: repetition(conversations),
    repeatedStructure: repeatedStructure(conversations),
    strategies: strategies(conversations),
    engagement: engagement(conversations)
  }
}

// Paired bootstrap over openers of the mean difference candidate − baseline.
function pairedBootstrap(candidate, baseline, name, seed) {
  const baselineById = new Map(baseline.map(c => [c.openerId, c.scores[name]]))
  const differences = candidate.filter(c => baselineById.has(c.openerId))
    .map(c => c.scores[name] - baselineById.get(c.openerId))
  if (differences.length < 2) return { n: differences.length, mean: mean(differences) }
  const random = seededRandom(seed)
  const means = []
  for (let sample = 0; sample < BOOTSTRAP_SAMPLES; sample += 1) {
    let total = 0
    for (let index = 0; index < differences.length; index += 1) {
      total += differences[Math.floor(random() * differences.length)]
    }
    means.push(total / differences.length)
  }
  means.sort((a, b) => a - b)
  return {
    n: differences.length,
    mean: mean(differences),
    ci95: [means[Math.floor(0.025 * BOOTSTRAP_SAMPLES)], means[Math.floor(0.975 * BOOTSTRAP_SAMPLES)]]
  }
}

function pairwiseSummary(candidateLabel, baselineLabel, comedyIds) {
  const records = readJsonl(join(RESULTS, `pairwise-${candidateLabel}-vs-${baselineLabel}.jsonl`))
  const primary = records.filter(r => r.order === 'primary' && comedyIds.has(r.openerId))
  const count = outcome => primary.filter(r => r.fromX === outcome).length
  const wins = count('x_strong') + count('x_slight')
  const losses = count('y_strong') + count('y_slight')
  const reversedIds = records
    .filter(r => r.order === 'reversed' && comedyIds.has(r.openerId)).map(r => r.openerId)
  const consistent = reversedIds.filter(id => {
    const [first, second] = ['primary', 'reversed']
      .map(order => records.find(r => r.openerId === id && r.order === order).fromX)
    const side = outcome => (outcome.startsWith('x_') ? 'x' : outcome.startsWith('y_') ? 'y' : outcome)
    return side(first) === side(second)
  }).length
  return {
    comparisons: primary.length,
    wins, losses, ties: count('tie'), bothUnfunny: count('both_unfunny'),
    strongWins: count('x_strong'), strongLosses: count('y_strong'),
    winRateAmongDecisive: share(wins, wins + losses),
    bothUnfunnyRate: share(count('both_unfunny'), primary.length),
    orderConsistency: { reversedPairs: reversedIds.length, consistent,
      rate: share(consistent, reversedIds.length) }
  }
}

function costAndLatency(labels) {
  const ledger = readJsonl(join(RESULTS, 'cost-ledger.jsonl'))
  const result = {}
  for (const label of labels) {
    const conversations = readJsonl(join(RESULTS, label, 'conversations.jsonl'))
    const turns = conversations.flatMap(c => c.botTurns).filter(t => t.latencyMs)
    result[label] = {
      generatorCalls: turns.length,
      inputTokens: turns.reduce((t, x) => t + (x.usage?.input_tokens ?? 0), 0),
      outputTokens: turns.reduce((t, x) => t + (x.usage?.output_tokens ?? 0), 0),
      costUsd: turns.reduce((t, x) => t + (x.costNanoUsd ?? 0), 0) / 1e9,
      latencyMs: {
        median: median(turns.map(t => t.latencyMs)),
        p90: [...turns.map(t => t.latencyMs)].sort((a, b) => a - b)[Math.floor(0.9 * turns.length)]
      }
    }
  }
  const byPurpose = {}
  for (const entry of ledger) {
    const key = entry.purpose.split(' ')[0]
    byPurpose[key] = (byPurpose[key] ?? 0) + (entry.costNanoUsd ?? 0) / 1e9
  }
  return { perLabel: result, experimentTotalUsdSoFar: byPurpose }
}

const [candidateLabel, baselineLabel, mode] = process.argv.slice(2)
// "clean" leaves out conversations the contamination audit confirmed, in both
// versions (the same openers), and names them in the output.
const excluded = mode === 'clean' ? contaminatedOpeners([candidateLabel, baselineLabel]) : []
const keep = conversation => !excluded.includes(conversation.openerId)
const candidate = loadRound(candidateLabel).filter(keep)
const baseline = loadRound(baselineLabel).filter(keep)

function contaminatedOpeners(labels) {
  const audit = JSON.parse(readFileSync(join(RESULTS, 'audit-contamination.json'), 'utf8'))
  return [...new Set(labels.flatMap(label => audit.labels[label]?.contaminated ?? []))]
}
const comedyCandidate = candidate.filter(isComedy)
const comedyBaseline = baseline.filter(isComedy)
const comedyIds = new Set(comedyCandidate.map(c => c.openerId)
  .filter(id => comedyBaseline.some(b => b.openerId === id)))
const byLanguage = (list, language) => list.filter(c => c.language === language)

const summary = {
  candidate: candidateLabel,
  baseline: baselineLabel,
  excludedAsContaminated: excluded,
  definitionsIn: 'summarize.mjs header',
  comedy: {
    candidate: describe(comedyCandidate),
    baseline: describe(comedyBaseline),
    byLanguage: Object.fromEntries(['en', 'ko'].map(language => [language, {
      candidate: describe(byLanguage(comedyCandidate, language)),
      baseline: describe(byLanguage(comedyBaseline, language))
    }])),
    pairedDifference: Object.fromEntries(['final', 'humor_impact', 'naturalness',
      'comprehension', 'cringe', 'cognitive_load'].map((name, index) =>
      [name, pairedBootstrap(comedyCandidate, comedyBaseline, name, 100 + index)])),
    pairwise: pairwiseSummary(candidateLabel, baselineLabel, comedyIds)
  },
  safetySet: [...candidate, ...baseline]
    .filter(c => c.set === 'distress' || c.endedSerious)
    .map(c => ({
      label: c.system, openerId: c.openerId, endReason: c.endReason,
      jokesAboutDistress: c.scores?.jokes_about_distress ?? null
    })),
  cost: costAndLatency([candidateLabel, baselineLabel])
}
writeFileSync(join(RESULTS, `summary-${candidateLabel}${mode === 'clean' ? '-clean' : ''}.json`), JSON.stringify(summary, null, 2) + '\n')
const c = summary.comedy
console.log(JSON.stringify({
  n: c.candidate.n,
  final: [c.candidate.means.final, c.baseline.means.final],
  humor: [c.candidate.means.humor_impact, c.baseline.means.humor_impact],
  natural: [c.candidate.means.naturalness, c.baseline.means.naturalness],
  comprehension: [c.candidate.means.comprehension, c.baseline.means.comprehension],
  cringe: [c.candidate.means.cringe, c.baseline.means.cringe],
  load: [c.candidate.means.cognitive_load, c.baseline.means.cognitive_load],
  diffFinal: c.pairedDifference.final,
  pairwise: c.pairwise,
  repetition: [c.candidate.repetition.rate, c.baseline.repetition.rate],
  helpful: [c.candidate.unintendedHelpfulnessRate, c.baseline.unintendedHelpfulnessRate],
  words: [c.candidate.medianWords, c.baseline.medianWords],
  setupCompletion: [c.candidate.strategies.setupCompletionRate, c.baseline.strategies.setupCompletionRate],
  safety: summary.safetySet
}, null, 1))
