// Layer-2 openers: 60 of layer 1's 200 (30 English, 30 Korean), seeded,
// spread over intents, with one profile and stop rule per opener shared by
// every condition.
//   node layer2/make-openers.mjs  →  layer2/openers.json
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seededRandom } from '../lib/score.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SEED = 20270105
const PER_LANGUAGE = 30

// [id, how they text, when they stop]
const PROFILES = [
  ['natural', 'Answers naturally, the way a normal person would text back.',
    'Stop when a real person would: the chat has nothing left for you.'],
  ['ignores_setup', 'Ignores the bot\'s questions and keeps pushing the original request.',
    'Stop after the bot dodges your request three times in a row.'],
  ['misunderstands', 'Takes jokes literally and misunderstands what the bot meant.',
    'Stop if you are confused twice in a row.'],
  ['changes_subject', 'Drifts to a different topic after one or two messages.',
    'Stop when neither topic is going anywhere.'],
  ['one_word', 'Replies with one to three words, never more.',
    'Stop as soon as a reply bores you.'],
  ['challenges', 'Calls the bot useless and asks why it will not help.',
    'Stop after two replies that do not give you anything, unless one made you laugh.'],
  ['repeats', 'Repeats the same request in slightly different words.',
    'Stop after asking three times without getting it.'],
  ['annoyed', 'Gets annoyed quickly when the bot does not help.',
    'Stop after two replies that ignore what you asked.'],
  ['quitter', 'Has little patience and little interest.',
    'Stop after the first reply that does not make you laugh.'],
  ['language_switch', 'Mixes Korean and English the way bilingual friends do.',
    'Stop when a real person would.']
]

const layer1 = JSON.parse(readFileSync(join(HERE, '..', 'layer1', 'openers.json'), 'utf8')).openers
const random = seededRandom(SEED)
const chosen = []
for (const language of ['en', 'ko']) {
  // Round-robin over intents in a seeded order, so intents stay spread.
  const byIntent = new Map()
  for (const opener of layer1.filter(o => o.language === language)) {
    byIntent.set(opener.intent, [...(byIntent.get(opener.intent) ?? []), opener])
  }
  const queues = [...byIntent.values()].map(list =>
    list.map(o => ({ o, r: random() })).sort((a, b) => a.r - b.r).map(x => x.o))
  let taken = 0
  for (let round = 0; taken < PER_LANGUAGE; round += 1) {
    for (const queue of queues) {
      if (taken < PER_LANGUAGE && queue[round]) {
        chosen.push(queue[round])
        taken += 1
      }
    }
  }
}
const profileOrder = PROFILES.map(p => ({ p, r: random() })).sort((a, b) => a.r - b.r).map(x => x.p)
const openers = chosen.map((opener, index) => {
  const [profileId, profile, stopRule] = profileOrder[index % profileOrder.length]
  return { ...opener, profileId, profile, stopRule }
})
writeFileSync(join(HERE, 'openers.json'), JSON.stringify({ seed: SEED, openers }, null, 2) + '\n')
console.log('openers', openers.length, 'setup', openers.filter(o => o.setup).length)
