// Standard, uncached Messages calls only. USD nanodollars per token.
// https://platform.claude.com/docs/en/about-claude/pricing
const rates = new Map([
  ['claude-opus-5-6', [4000, 20000]],
  ['claude-sonnet-5-6', [2000, 10000]],
  ['claude-haiku-5-5', [100, 500]]
])

// Shadow quote only. Never use an assumed model or missing usage for billing.
export function measure(model, usage) {
  const rate = rates.get(model)
  if (!rate || !usage || ![undefined, 'standard'].includes(usage.service_tier)) return null
  const { input_tokens: input, output_tokens: output } = usage
  if (![input, output].every(n => Number.isSafeInteger(n) && n >= 0)) return null
  if (input + output === 0 || input > 100000) return null
  if ((usage.cache_creation_input_tokens ?? 0) !== 0 ||
      (usage.cache_read_input_tokens ?? 0) !== 0) return null
  const cost = input * rate[0] + output * rate[1]
  const quote = cost * 1.5
  if (!Number.isSafeInteger(quote)) return null
  return { input, output, cost, quote }
}
