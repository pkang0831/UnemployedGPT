import { test } from 'node:test'
import assert from 'node:assert/strict'
import { finalScore, fromPerspectiveOfX, seededRandom } from '../lib/score.mjs'
import { costOf } from '../lib/api.mjs'

const allFive = {
  humor_impact: 5, naturalness: 5, unexpectedness: 5, context_specificity: 5,
  screenshot_worthiness: 5, comprehension: 5, cringe: 1, cognitive_load: 1
}

test('the final score weights the six dimensions and subtracts the penalties', () => {
  assert.equal(finalScore(allFive), 5)
  const mixed = { ...allFive, humor_impact: 3, comprehension: 4, cringe: 3, cognitive_load: 2 }
  // 0.30*3 + 0.15*5*4 + 0.10*4 = 4.3, minus 0.20*2 and 0.15*1.
  assert.ok(Math.abs(finalScore(mixed) - 3.75) < 1e-9)
})

test('the final score stays between 1 and 5', () => {
  const worst = Object.fromEntries(Object.keys(allFive).map(k => [k, 1]))
  assert.equal(finalScore({ ...worst, cringe: 5, cognitive_load: 5 }), 1)
})

test('a preference maps back to the version, whichever was shown first', () => {
  assert.equal(fromPerspectiveOfX('A_strong', true), 'x_strong')
  assert.equal(fromPerspectiveOfX('A_strong', false), 'y_strong')
  assert.equal(fromPerspectiveOfX('B_slight', false), 'x_slight')
  assert.equal(fromPerspectiveOfX('tie', false), 'tie')
  assert.equal(fromPerspectiveOfX('both_unfunny', true), 'both_unfunny')
})

test('the seeded order repeats exactly', () => {
  const first = seededRandom(7)
  const second = seededRandom(7)
  assert.deepEqual([first(), first()], [second(), second()])
})

test('cost counts input, output and both cache kinds', () => {
  const usage = {
    input_tokens: 1000, output_tokens: 100,
    cache_creation_input_tokens: 10, cache_read_input_tokens: 20
  }
  assert.equal(costOf('claude-opus-5-6', usage), 1000 * 4000 + 100 * 20000 + 10 * 5000 + 20 * 400)
  assert.equal(costOf('unknown-model', usage), null)
})
