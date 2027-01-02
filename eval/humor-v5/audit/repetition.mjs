// Repetition split into separate measures. Free: reads existing results only.
//   node audit/repetition.mjs  →  results/audit-repetition.json
//
// 1. Opening pattern: share of first bot replies that are a question, and the
//    share held by the largest mechanism group among first replies.
// 2–6. Within-conversation types (stale, running gag, escalation, callback,
//    character consistency): counted from audit/repetition-labels.json.
// 7. Near-exact phrases: pairs of bot replies in different conversations whose
//    character-trigram Jaccard similarity is at least 0.6.
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isQuestion, jaccard, NEAR_EXACT, trigrams } from '../lib/text-measures.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, '..', 'results')

const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l))
function analyze(label) {
  const conversations = readJsonl(join(RESULTS, label, 'conversations.jsonl'))
    .filter(c => c.set === 'comedy' && !c.endReason.startsWith('serious'))
  const groups = JSON.parse(readFileSync(join(RESULTS, label, 'mechanism-groups.json'), 'utf8'))
  const firstReplies = conversations.map(c => ({
    openerId: c.openerId, text: c.turns.find(([role]) => role === 'bot')[1]
  }))
  const questionCount = firstReplies.filter(r => isQuestion(r.text)).length
  const firstIds = new Set(firstReplies.map(r => r.openerId + '#0'))
  const firstGroupSizes = groups.groups.map(group => group.filter(id => firstIds.has(id)).length)
  const largestFirstGroup = Math.max(0, ...firstGroupSizes)

  const replies = conversations.flatMap(c => c.turns.filter(([role]) => role === 'bot')
    .map(([, text], index) => ({ openerId: c.openerId, index, text, grams: trigrams(text) })))
  const nearExactPairs = []
  for (let i = 0; i < replies.length; i += 1) {
    for (let j = i + 1; j < replies.length; j += 1) {
      if (replies[i].openerId === replies[j].openerId) continue
      const similarity = jaccard(replies[i].grams, replies[j].grams)
      if (similarity >= NEAR_EXACT) {
        nearExactPairs.push({ a: replies[i].text, b: replies[j].text, similarity: +similarity.toFixed(2) })
      }
    }
  }
  return {
    conversations: conversations.length,
    openingPattern: {
      firstRepliesThatAreQuestions: questionCount,
      rate: questionCount / firstReplies.length,
      largestMechanismGroupAmongFirstReplies: largestFirstGroup,
      largestGroupRate: largestFirstGroup / firstReplies.length,
      firstReplies: firstReplies.map(r => ({ ...r, question: isQuestion(r.text) }))
    },
    nearExactPhrases: { threshold: NEAR_EXACT, pairs: nearExactPairs }
  }
}

const labels = JSON.parse(readFileSync(join(HERE, 'repetition-labels.json'), 'utf8'))
const withinTypes = label => {
  const counts = {}
  for (const entry of labels.labels.filter(l => l.label === label)) {
    counts[entry.verdict] = (counts[entry.verdict] ?? 0) + 1
  }
  return counts
}

const report = {}
for (const label of ['heldout-v5', 'heldout-v4', 'dev-v5', 'dev-v4', 'dev-iter1']) {
  report[label] = analyze(label)
  if (label.startsWith('heldout')) report[label].withinConversationGroups = withinTypes(label)
}
writeFileSync(join(RESULTS, 'audit-repetition.json'), JSON.stringify(report, null, 2) + '\n')
for (const [label, r] of Object.entries(report)) {
  console.log(label, 'n', r.conversations,
    'first-reply questions', `${r.openingPattern.firstRepliesThatAreQuestions} (${(100 * r.openingPattern.rate).toFixed(0)}%)`,
    'largest first-reply group', r.openingPattern.largestMechanismGroupAmongFirstReplies,
    'near-exact pairs', r.nearExactPhrases.pairs.length,
    r.withinConversationGroups ? JSON.stringify(r.withinConversationGroups) : '')
}
