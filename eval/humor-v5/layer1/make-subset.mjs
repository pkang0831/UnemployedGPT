// The scoring subset: 80% of the openers in every language × intent cell,
// drawn with a fixed seed. Made after generation, before any result was read,
// because scoring all 1,000 replies would pass the approved budget.
//   node layer1/make-subset.mjs  →  layer1/eval-subset.json
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { seededRandom } from '../lib/score.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SEED = 20270104
const SHARE = 0.8
const { openers } = JSON.parse(readFileSync(join(HERE, 'openers.json'), 'utf8'))
const random = seededRandom(SEED)
const cells = new Map()
for (const opener of openers) {
  const cell = opener.language + '|' + opener.intent
  cells.set(cell, [...(cells.get(cell) ?? []), opener.id])
}
const chosen = []
for (const ids of cells.values()) {
  const order = [...ids].sort(() => 0).map(id => ({ id, r: random() })).sort((a, b) => a.r - b.r)
  chosen.push(...order.slice(0, Math.round(ids.length * SHARE)).map(item => item.id))
}
writeFileSync(join(HERE, 'eval-subset.json'), JSON.stringify({ seed: SEED, share: SHARE, ids: chosen.sort() }, null, 2) + '\n')
console.log('subset', chosen.length, 'en', chosen.filter(id => id.includes('-en-')).length)
