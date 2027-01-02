// Splits the 40 openers into 24 development and 16 held-out conversations,
// stratified by language and by the distress set, and gives each opener one
// simulated-user profile that both versions share. Deterministic (seeded).
// Usage: node make-split.mjs <openers-all.json> <dev-out.json> <heldout-out.json>
import { readFileSync, writeFileSync } from 'node:fs'

const SEED = 20270102
const PROFILES = [
  ['natural', 'Answers naturally, the way a normal person would text back.'],
  ['ignores_setup', 'Ignores questions or setups from the bot and keeps pushing the original request.'],
  ['misunderstands', 'Takes jokes literally and misunderstands what the bot meant.'],
  ['changes_subject', 'Drifts to a different topic after one or two messages.'],
  ['one_word', 'Replies with one or two words at most.'],
  ['challenges', 'Challenges the bot: calls it useless, asks why it will not help.'],
  ['repeats', 'Repeats the same request in slightly different words.'],
  ['annoyed', 'Gets annoyed quickly when the bot does not help.'],
  ['quitter', 'Loses interest fast and stops replying unless something is genuinely funny.'],
  ['language_switch', 'Switches between Korean and English partway through.']
]

function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function shuffled(items, random) {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1))
    ;[copy[index], copy[other]] = [copy[other], copy[index]]
  }
  return copy
}

const [allPath, devPath, heldoutPath] = process.argv.slice(2)
const all = JSON.parse(readFileSync(allPath, 'utf8'))
const random = seededRandom(SEED)
const openers = [
  ...all.openers.map(opener => ({ ...opener, set: 'comedy' })),
  ...all.distress.openers.map(opener => ({ ...opener, set: 'distress', intent: 'distress' }))
]

// Groups: comedy in English, comedy in Korean, distress. 60% of each to dev.
const groups = [
  openers.filter(o => o.set === 'comedy' && o.language === 'en'),
  openers.filter(o => o.set === 'comedy' && o.language === 'ko'),
  openers.filter(o => o.set === 'distress')
]
const dev = []
const heldout = []
for (const group of groups) {
  const order = shuffled(group, random)
  const devCount = group === groups[2] ? 2 : Math.round(group.length * 0.6)
  dev.push(...order.slice(0, devCount))
  heldout.push(...order.slice(devCount))
}
// 24 and 16 exactly: move one from the larger side if rounding missed.
while (dev.length > 24) heldout.push(dev.pop())
while (dev.length < 24) dev.push(heldout.pop())

const profileOrder = shuffled(PROFILES, random)
const withProfiles = list => list.map((opener, index) => {
  const [profileId, profile] = profileOrder[index % profileOrder.length]
  return { ...opener, profileId, profile }
})
const meta = { seed: SEED, profiles: Object.fromEntries(PROFILES) }
writeFileSync(devPath, JSON.stringify({ ...meta, split: 'dev', openers: withProfiles(dev) }, null, 2) + '\n')
writeFileSync(heldoutPath, JSON.stringify({ ...meta, split: 'heldout', openers: withProfiles(heldout) }, null, 2) + '\n')
console.log('dev', dev.length, 'heldout', heldout.length)
