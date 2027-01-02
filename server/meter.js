// What one Claude request cost us and its price for a user paying with
// credits (cost × 1.5), in integer nano-US-dollars (1 USD = 1,000,000,000).
// Standard Claude API prices, checked 2027-01-02:
// https://platform.claude.com/docs/en/about-claude/pricing
// A usage that cannot be priced gets no cost and a reason, never a guess.

export const PRICING_VERSION = 'anthropic-2027-01-02'
// cost × 3 / 2 in whole numbers, rounded up to the next nano-dollar.
const PRICE_NUMERATOR = 3
const PRICE_DENOMINATOR = 2

// Nano-US-dollars per token: 1 USD per million tokens is 1,000 per token.
// A model may have prompt-length tiers; a request's prompt counts its input,
// cache-write and cache-read tokens together.
const PRICES_BY_MODEL = new Map([
  ['claude-opus-5-6', [
    tier(Infinity, { input: 4_000, output: 20_000, cacheWrite5m: 5_000,
      cacheWrite1h: 8_000, cacheRead: 200 })
  ]],
  ['claude-sonnet-5-6', [
    tier(Infinity, { input: 2_000, output: 10_000, cacheWrite5m: 2_500,
      cacheWrite1h: 4_000, cacheRead: 100 })
  ]],
  ['claude-haiku-5-5', [
    tier(100_000, { input: 100, output: 500, cacheWrite5m: 125,
      cacheWrite1h: 200, cacheRead: 10 }),
    tier(Infinity, { input: 500, output: 2_500, cacheWrite5m: 625,
      cacheWrite1h: 1_000, cacheRead: 50 })
  ]]
])

function tier(maxPromptTokens, pricesPerToken) {
  return { maxPromptTokens, ...pricesPerToken }
}

// Token counts from a Messages API usage object, or null when it has none
// that can be trusted. Unknown fields are ignored.
export function readUsage(usage) {
  if (typeof usage !== 'object' || usage === null) return null
  const isCount = value => Number.isSafeInteger(value) && value >= 0
  const cacheWriteTotal = usage.cache_creation_input_tokens ?? 0
  const cacheWriteSplit = usage.cache_creation ?? {}
  const counts = {
    input: usage.input_tokens,
    output: usage.output_tokens,
    cacheWrite5m: cacheWriteSplit.ephemeral_5m_input_tokens ?? 0,
    cacheWrite1h: cacheWriteSplit.ephemeral_1h_input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0
  }
  if (!Object.values(counts).every(isCount) || !isCount(cacheWriteTotal)) return null
  return {
    ...counts,
    // Cache writes whose duration the API did not say; they cannot be priced.
    cacheWriteUnsplit:
      Math.max(0, cacheWriteTotal - counts.cacheWrite5m - counts.cacheWrite1h),
    serviceTier: typeof usage.service_tier === 'string' ? usage.service_tier : null
  }
}

// { costNanoUsd, priceNanoUsd, discrepancy } for counts from readUsage. Both
// amounts are null, with the reason in discrepancy, when they cannot be known.
export function priceUsage(model, counts) {
  const unpriced =
    discrepancy => ({ costNanoUsd: null, priceNanoUsd: null, discrepancy })
  if (!counts) return unpriced('no_usage')
  const tiers = PRICES_BY_MODEL.get(model)
  if (!tiers) return unpriced('unknown_model')
  if (counts.serviceTier !== null && counts.serviceTier !== 'standard') {
    return unpriced('unknown_service_tier')
  }
  if (counts.cacheWriteUnsplit > 0) return unpriced('unknown_cache_duration')

  const promptTokens =
    counts.input + counts.cacheWrite5m + counts.cacheWrite1h + counts.cacheRead
  const prices = tiers.find(tier => promptTokens <= tier.maxPromptTokens)
  const costNanoUsd =
    counts.input * prices.input +
    counts.output * prices.output +
    counts.cacheWrite5m * prices.cacheWrite5m +
    counts.cacheWrite1h * prices.cacheWrite1h +
    counts.cacheRead * prices.cacheRead
  if (!Number.isSafeInteger(costNanoUsd * PRICE_NUMERATOR)) return unpriced('too_large')
  return { costNanoUsd, priceNanoUsd: priceFor(costNanoUsd), discrepancy: null }
}

// The most a request is expected to cost, reserved before it is sent: every
// prompt token at the input price of the tier promptTokenBound falls in, and
// every allowed output token. If the real usage turns out larger, the charge
// still follows the real usage and settle_reply records exceeded_reservation.
export function worstCaseCost(model, promptTokenBound, maxOutputTokens) {
  const tiers = PRICES_BY_MODEL.get(model)
  if (!tiers) throw new Error(`No price for ${model}`)
  const prices = tiers.find(tier => promptTokenBound <= tier.maxPromptTokens)
  const costNanoUsd = promptTokenBound * prices.input + maxOutputTokens * prices.output
  return { costNanoUsd, priceNanoUsd: priceFor(costNanoUsd) }
}

export function hasPrice(model) {
  return PRICES_BY_MODEL.has(model)
}

function priceFor(costNanoUsd) {
  return Math.ceil(costNanoUsd * PRICE_NUMERATOR / PRICE_DENOMINATOR)
}
