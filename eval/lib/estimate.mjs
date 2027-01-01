// Cost estimate before any paid request. Input tokens are estimated from
// text length (about 4 ASCII characters per token, 1 token per other
// character such as Hangul), so the figure is approximate. Output is shown at
// two assumptions: a typical short reply with some thinking, and the
// max_tokens cap on every request, which bounds the worst case.

import { MODELS, RETRY_POLICY } from './config.mjs'
import { buildScenarioRequest } from './dataset.mjs'
import { captureProductionRequest } from './adapter.mjs'

const TYPICAL_OUTPUT_TOKENS = 200
const MESSAGE_OVERHEAD_TOKENS = 8

export function estimateTokens(text) {
  let asciiCharacters = 0
  let otherCharacters = 0
  for (const character of text) {
    if (character.charCodeAt(0) < 128) asciiCharacters += 1
    else otherCharacters += 1
  }
  return Math.ceil(asciiCharacters / 4) + otherCharacters
}

export async function estimatePlan(dataset, models = MODELS) {
  let inputTokensPerModel = 0
  let maxOutputTokens = 0
  for (const scenario of dataset.scenarios) {
    const request = buildScenarioRequest(scenario)
    const { body } = await captureProductionRequest(request)
    maxOutputTokens = body.max_tokens
    const messageTokens = request.messages.reduce(
      (total, message) =>
        total + estimateTokens(message.content) + MESSAGE_OVERHEAD_TOKENS,
      0
    )
    inputTokensPerModel += estimateTokens(request.system) + messageTokens
  }
  const requestsPerModel = dataset.scenarios.length
  const perModel = models.map(model => {
    const costFor = outputTokensPerRequest =>
      (inputTokensPerModel * model.pricing.input +
        requestsPerModel * outputTokensPerRequest * model.pricing.output) / 1_000_000
    return {
      model_id: model.model_id,
      requests: requestsPerModel,
      estimated_input_tokens: inputTokensPerModel,
      typical_cost_usd: costFor(TYPICAL_OUTPUT_TOKENS),
      worst_case_cost_usd: costFor(maxOutputTokens)
    }
  })
  const sum = field => perModel.reduce((total, entry) => total + entry[field], 0)
  return {
    scenarios: dataset.scenarios.length,
    requests: requestsPerModel * models.length,
    max_requests_with_retries:
      requestsPerModel * models.length * (RETRY_POLICY.max_retries + 1),
    typical_output_tokens_assumed: TYPICAL_OUTPUT_TOKENS,
    max_output_tokens: maxOutputTokens,
    per_model: perModel,
    typical_total_usd: sum('typical_cost_usd'),
    worst_case_total_usd: sum('worst_case_cost_usd')
  }
}
