// Builds human-eval/index.html, a standalone blind A/B page, from the existing
// v4 and v5 transcripts (dev and held-out). Free, no network.
//   node human-eval/build.mjs
// The page holds only opaque side codes. Which code is which version is in
// human-eval/key.json, never in the page; analysis joins exported votes to it.
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, '..', 'results')
const ROUNDS = [['dev-v4', 'dev-v5'], ['heldout-v4', 'heldout-v5']]

const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l))
const isComedy = c => c.set === 'comedy' && !c.endReason.startsWith('serious') &&
  c.turns.some(([role]) => role === 'bot')

// A conversation with leaked simulator text would show that text to raters,
// so its pair is offered in first-reply mode only (the first reply comes
// before any simulated turn). Listed in key.json, not dropped silently.
const audit = JSON.parse(readFileSync(join(RESULTS, 'audit-contamination.json'), 'utf8'))
const contaminated = label => new Set(audit.labels[label]?.contaminated ?? [])

const pairs = []
const key = { built: new Date().toISOString(), sides: {}, firstReplyOnly: [] }
for (const [labelV4, labelV5] of ROUNDS) {
  const v5ById = new Map(readJsonl(join(RESULTS, labelV5, 'conversations.jsonl'))
    .map(c => [c.openerId, c]))
  for (const v4 of readJsonl(join(RESULTS, labelV4, 'conversations.jsonl'))) {
    const v5 = v5ById.get(v4.openerId)
    if (!v5 || !isComedy(v4) || !isComedy(v5)) continue
    const pairId = `${labelV4.split('-')[0]}:${v4.openerId}`
    const codes = [randomBytes(4).toString('hex'), randomBytes(4).toString('hex')]
    key.sides[codes[0]] = { pairId, label: labelV4, version: 'v4' }
    key.sides[codes[1]] = { pairId, label: labelV5, version: 'v5' }
    const firstReplyOnly =
      contaminated(labelV4).has(v4.openerId) || contaminated(labelV5).has(v4.openerId)
    if (firstReplyOnly) key.firstReplyOnly.push(pairId)
    pairs.push({
      pairId, language: v4.language, opener: v4.turns[0][1], firstReplyOnly,
      // Stored in random order too, so even the page source does not put v4 first.
      sides: randomBytes(1)[0] % 2
        ? [{ code: codes[0], turns: v4.turns }, { code: codes[1], turns: v5.turns }]
        : [{ code: codes[1], turns: v5.turns }, { code: codes[0], turns: v4.turns }]
    })
  }
}

const page = readFileSync(join(HERE, 'template.html'), 'utf8')
  .replace('/*PAIRS*/[]', JSON.stringify(pairs).replace(/</g, '\\u003c'))
writeFileSync(join(HERE, 'index.html'), page)
writeFileSync(join(HERE, 'key.json'), JSON.stringify(key, null, 2) + '\n')
console.log('pairs', pairs.length)
