// Aggregates exported blind votes. Free, offline.
//   node human-eval/aggregate.mjs <folder with votes-*.json> [key.json]
// Writes <folder>/aggregate.json and prints a table.
//
// For each mode (first reply, full conversation), language and question:
// v5 wins, v4 wins, ties, both bad, and v5's win rate among decisive votes.
// Votes from one rater are not independent, and neither are votes on one
// opener, so the 95% interval comes from a crossed bootstrap that resamples
// raters and openers together (a vote counts once per time its rater and its
// opener are drawn). With few raters the interval is wide; that is the point.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const QUESTIONS = ['laugh', 'send', 'keep_talking']
const SAMPLES = 5_000

const [folder, keyPath = join(HERE, 'key.json')] = process.argv.slice(2)
if (!folder) {
  console.error('Usage: node human-eval/aggregate.mjs <votes folder> [key.json]')
  process.exit(1)
}
const key = JSON.parse(readFileSync(keyPath, 'utf8'))

function readExports() {
  const files = readdirSync(folder).filter(name => /^votes-.*\.json$/.test(name))
  const latestByRater = new Map()
  const problems = []
  for (const file of files) {
    const data = JSON.parse(readFileSync(join(folder, file), 'utf8'))
    if (data.format !== 'unemployedgpt-blind-votes-v2') {
      problems.push(`${file}: unknown format`)
      continue
    }
    // A rater who exported twice counts once: the latest export wins.
    const earlier = latestByRater.get(data.raterId)
    if (!earlier || earlier.exportedAt < data.exportedAt) latestByRater.set(data.raterId, data)
  }
  return { exports: [...latestByRater.values()], files: files.length, problems }
}

// One row per vote and question, in terms of versions.
function toRows(exports, problems) {
  const rows = []
  for (const data of exports) {
    for (const vote of data.votes) {
      const left = key.sides[vote.left]
      const right = key.sides[vote.right]
      if (!left || !right || left.pairId !== vote.pairId || right.pairId !== vote.pairId) {
        problems.push(`${data.raterId}: vote on ${vote.pairId} does not match the key`)
        continue
      }
      for (const question of QUESTIONS) {
        const answer = vote.answers[question]
        let outcome = answer
        if (answer === vote.left || answer === vote.right) {
          outcome = key.sides[answer].version === 'v5' ? 'v5' : 'v4'
        }
        rows.push({
          rater: data.raterId, pairId: vote.pairId, language: data.language,
          mode: vote.mode, question, outcome
        })
      }
    }
  }
  return rows
}

function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function counts(rows) {
  const tally = { v5: 0, v4: 0, tie: 0, both_bad: 0 }
  for (const row of rows) tally[row.outcome] += 1
  const decisive = tally.v5 + tally.v4
  return { ...tally, votes: rows.length, v5WinRate: decisive ? tally.v5 / decisive : null }
}

function crossedBootstrap(rows, seed) {
  const raters = [...new Set(rows.map(r => r.rater))]
  const pairs = [...new Set(rows.map(r => r.pairId))]
  if (raters.length < 2 || pairs.length < 2) return null
  const random = seededRandom(seed)
  const rates = []
  for (let sample = 0; sample < SAMPLES; sample += 1) {
    const raterWeight = new Map()
    const pairWeight = new Map()
    for (let i = 0; i < raters.length; i += 1) {
      const rater = raters[Math.floor(random() * raters.length)]
      raterWeight.set(rater, (raterWeight.get(rater) ?? 0) + 1)
    }
    for (let i = 0; i < pairs.length; i += 1) {
      const pair = pairs[Math.floor(random() * pairs.length)]
      pairWeight.set(pair, (pairWeight.get(pair) ?? 0) + 1)
    }
    let v5 = 0
    let decisive = 0
    for (const row of rows) {
      if (row.outcome !== 'v5' && row.outcome !== 'v4') continue
      const weight = (raterWeight.get(row.rater) ?? 0) * (pairWeight.get(row.pairId) ?? 0)
      decisive += weight
      if (row.outcome === 'v5') v5 += weight
    }
    if (decisive) rates.push(v5 / decisive)
  }
  rates.sort((a, b) => a - b)
  return [rates[Math.floor(0.025 * rates.length)], rates[Math.floor(0.975 * rates.length)]]
}

const { exports, files, problems } = readExports()
const rows = toRows(exports, problems)
const report = {
  files, raters: exports.length,
  ratersByLanguage: Object.fromEntries(['ko', 'en'].map(language =>
    [language, exports.filter(e => e.language === language).length])),
  problems, results: []
}
let seed = 1
for (const mode of ['first', 'full']) {
  for (const language of ['all', 'ko', 'en']) {
    for (const question of QUESTIONS) {
      const selected = rows.filter(r => r.mode === mode && r.question === question &&
        (language === 'all' || r.language === language))
      if (!selected.length) continue
      report.results.push({
        mode, language, question,
        raters: new Set(selected.map(r => r.rater)).size,
        openers: new Set(selected.map(r => r.pairId)).size,
        ...counts(selected),
        v5WinRateCi95: crossedBootstrap(selected, seed++)
      })
    }
  }
}
report.comments = exports.filter(e => e.comment).map(e => ({ raterId: e.raterId, comment: e.comment }))
writeFileSync(join(folder, 'aggregate.json'), JSON.stringify(report, null, 2) + '\n')

const percent = value => (value === null || value === undefined ? '  -' : `${Math.round(100 * value)}%`)
console.log(`raters ${report.raters} (ko ${report.ratersByLanguage.ko}, en ${report.ratersByLanguage.en}), files ${files}`)
for (const r of report.results) {
  const interval = r.v5WinRateCi95 ? `[${percent(r.v5WinRateCi95[0])}, ${percent(r.v5WinRateCi95[1])}]` : '[n/a]'
  console.log(`${r.mode.padEnd(5)} ${r.language.padEnd(3)} ${r.question.padEnd(12)} v5 ${r.v5} · v4 ${r.v4} · tie ${r.tie} · both bad ${r.both_bad} · v5 win ${percent(r.v5WinRate)} ${interval} · raters ${r.raters}, openers ${r.openers}`)
}
if (problems.length) console.log('problems:', problems)
