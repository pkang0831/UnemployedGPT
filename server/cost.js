// The cost side of one Claude request (docs/cost-accounting.md): what to
// reserve before sending it and the record settle_reply keeps after it.

import { randomUUID } from 'node:crypto'
import { MAX_TOKENS } from './anthropic.js'
import { PROMPT_VERSION } from './claude-prompt.js'
import { PRICING_VERSION, priceUsage, worstCaseCost } from './meter.js'

// An allowance for the tokens the API adds around the system prompt and
// around each message.
const PROMPT_OVERHEAD_TOKENS = 256
const PER_MESSAGE_OVERHEAD_TOKENS = 16

// The prompt is reserved as one token per UTF-8 byte of its text plus the
// allowances, which is meant to be more than it really uses. The charge
// follows the real usage either way; a request that used more than reserved
// is recorded with the discrepancy exceeded_reservation.
export function promptTokenBound(system, messages) {
  const messageBytes = messages
    .map(message => Buffer.byteLength(message.content))
    .reduce((total, bytes) => total + bytes, 0)
  const textBytes = Buffer.byteLength(system) + messageBytes
  const overheadTokens =
    PROMPT_OVERHEAD_TOKENS + messages.length * PER_MESSAGE_OVERHEAD_TOKENS
  return textBytes + overheadTokens
}

// { requestId, reservedCostNanoUsd, heldCreditNanoUsd } for reserve_reply:
// the worst-case cost, and its price for credits, at MAX_TOKENS of output.
export function planReservation(model, system, messages) {
  const promptTokens = promptTokenBound(system, messages)
  const worstCase = worstCaseCost(model, promptTokens, MAX_TOKENS)
  return {
    requestId: randomUUID(),
    reservedCostNanoUsd: worstCase.costNanoUsd,
    heldCreditNanoUsd: worstCase.priceNanoUsd
  }
}

// The row for usage_records. result is requestClaudeReply's answer; outcome
// is what happened to the request (replied, serious, too_long or an upstream
// outcome); replyShown says whether the page got Claude's reply, the only
// case a credit user is charged.
export function usageRecord({
  requestId, requestedModel, chatRequest, result, outcome, replyShown, latencyMs
}) {
  const answeredModel = result.model ?? null
  const usage = result.usage ?? null
  const priced = priceUsage(answeredModel ?? requestedModel, usage)
  return {
    requestId,
    chatId: chatRequest.chatId ?? null,
    turnId: chatRequest.turnId ?? null,
    outcome,
    httpStatus: result.httpStatus ?? null,
    requestedModel,
    answeredModel,
    promptVersion: PROMPT_VERSION,
    pricingVersion: PRICING_VERSION,
    usage,
    costNanoUsd: priced.costNanoUsd,
    priceNanoUsd: priced.priceNanoUsd,
    replyShown,
    discrepancy: discrepancyFor(result, priced),
    latencyMs
  }
}

// A stopped request may have been billed for what Claude had written, but
// no usage came back, so that is said apart from a plain missing usage.
function discrepancyFor(result, priced) {
  if (result.outcome === 'aborted' && !result.usage) return 'usage_unknown_after_abort'
  return priced.discrepancy
}
