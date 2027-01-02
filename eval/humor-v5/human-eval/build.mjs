// Builds human-eval/index.html, a standalone blind A/B page, from the existing
// v4 and v5 transcripts (dev and held-out). Free, no network.
//   node human-eval/build.mjs
// The page holds only opaque side codes. Which code is which version is in
// human-eval/key.json, never in the page; analysis joins exported votes to it.
//
// Each rater does one short set: 6 first-reply comparisons, then 3
// full-conversation comparisons of other openers, all in one language. Sets
// are built so every pair is shown about equally often across sets.
import { randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const RESULTS = join(HERE, '..', 'results')
const ROUNDS = [['dev-v4', 'dev-v5'], ['heldout-v4', 'heldout-v5']]
const SETS_PER_LANGUAGE = 20
const FIRST_REPLY_PER_SET = 6
const FULL_PER_SET = 3

const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n').map(l => JSON.parse(l))
const isComedy = c => c.set === 'comedy' && !c.endReason.startsWith('serious') &&
  c.turns.some(([role]) => role === 'bot')
const coin = () => randomBytes(1)[0] % 2 === 1

function shuffled(items) {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = randomBytes(4).readUInt32BE() % (index + 1)
    ;[copy[index], copy[other]] = [copy[other], copy[index]]
  }
  return copy
}

// A conversation with leaked simulator text would show that text to raters,
// so its pair is used for first replies only (the first reply comes before
// any simulated turn). Listed in key.json, not dropped silently.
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
    const sides = [{ code: codes[0], turns: v4.turns }, { code: codes[1], turns: v5.turns }]
    // Stored in random order too, so even the page source does not put v4 first.
    pairs.push({
      pairId, language: v4.language, firstReplyOnly,
      sides: coin() ? sides : sides.reverse()
    })
  }
}

// Walks a shuffled cycle of pairs so each is used about equally often; skips a
// pair already in this set.
function makeCycle(list) {
  let queue = []
  return taken => {
    // Refill when nothing left in the queue can be used in this set.
    if (!queue.some(pair => !taken.has(pair.pairId))) queue.push(...shuffled(list))
    const index = queue.findIndex(pair => !taken.has(pair.pairId))
    if (index === -1) throw new Error('Not enough pairs for one set')
    return queue.splice(index, 1)[0]
  }
}

const sets = []
for (const language of ['ko', 'en']) {
  const inLanguage = pairs.filter(p => p.language === language)
  const nextFirst = makeCycle(inLanguage)
  const nextFull = makeCycle(inLanguage.filter(p => !p.firstReplyOnly))
  for (let number = 1; number <= SETS_PER_LANGUAGE; number += 1) {
    const taken = new Set()
    const items = []
    for (let i = 0; i < FIRST_REPLY_PER_SET; i += 1) {
      const pair = nextFirst(taken)
      taken.add(pair.pairId)
      items.push({ pairId: pair.pairId, mode: 'first', leftSide: coin() ? 0 : 1 })
    }
    for (let i = 0; i < FULL_PER_SET; i += 1) {
      const pair = nextFull(taken)
      taken.add(pair.pairId)
      items.push({ pairId: pair.pairId, mode: 'full', leftSide: coin() ? 0 : 1 })
    }
    sets.push({ setId: `${language}-${String(number).padStart(2, '0')}`, language, items })
  }
}

const exposure = {}
for (const set of sets) {
  for (const item of set.items) {
    const name = item.mode + '|' + item.pairId
    exposure[name] = (exposure[name] ?? 0) + 1
  }
}
key.exposurePerPairAndMode = exposure

const data = JSON.stringify({ pairs, sets }).replace(/</g, '\\u003c')
const page = readFileSync(join(HERE, 'template.html'), 'utf8').replace('/*DATA*/null', data)
writeFileSync(join(HERE, 'index.html'), page)
writeFileSync(join(HERE, 'key.json'), JSON.stringify(key, null, 2) + '\n')
const counts = Object.values(exposure)
console.log('pairs', pairs.length, 'sets', sets.length,
  'exposure per pair and mode', Math.min(...counts), 'to', Math.max(...counts))
