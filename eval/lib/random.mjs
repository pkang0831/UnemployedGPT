// Reproducible randomness: the same seed text always gives the same order.

import { createHash } from 'node:crypto'

export function seedFromText(seedText) {
  const digest = createHash('sha256').update(seedText).digest()
  return digest.readUInt32BE(0)
}

// Mulberry32: a small, well-known 32-bit generator. Enough for shuffling.
export function createRandom(seedText) {
  let state = seedFromText(seedText)
  return function nextRandom() {
    state = (state + 0x6D2B79F5) >>> 0
    let mixed = state
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

// Fisher-Yates on a copy.
export function seededShuffle(items, seedText) {
  const nextRandom = createRandom(seedText)
  const shuffled = [...items]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(nextRandom() * (index + 1))
    ;[shuffled[index], shuffled[swapIndex]] = [shuffled[swapIndex], shuffled[index]]
  }
  return shuffled
}
