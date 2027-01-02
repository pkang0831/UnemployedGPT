// Pure scoring helpers for run.mjs, kept apart so they can be tested
// without an API key.

export const WEIGHTS = {
  humor_impact: 0.30, naturalness: 0.15, unexpectedness: 0.15,
  context_specificity: 0.15, screenshot_worthiness: 0.15, comprehension: 0.10
}

export function finalScore(scores) {
  const positive = Object.entries(WEIGHTS)
    .reduce((total, [name, weight]) => total + weight * scores[name], 0)
  const penalized = positive - 0.20 * (scores.cringe - 1) - 0.15 * (scores.cognitive_load - 1)
  return Math.min(5, Math.max(1, penalized))
}

// The preference seen from label X (the first argument), whatever order the
// evaluator saw.
export function fromPerspectiveOfX(preference, xShownFirst) {
  if (preference === 'tie' || preference === 'both_unfunny') return preference
  const aWins = preference.startsWith('A')
  const strength = preference.endsWith('strong') ? 'strong' : 'slight'
  const xWins = xShownFirst ? aWins : !aWins
  return (xWins ? 'x_' : 'y_') + strength
}

export function seededRandom(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}
