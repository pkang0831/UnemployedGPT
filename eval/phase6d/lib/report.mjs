// Builds the Phase 6D result files from the recorded turns. Replies are copied
// verbatim; nothing here rates, ranks or comments on them.

import { MOODS } from '../../../dist/content.js'

const moodNameById = new Map(MOODS.map(mood => [mood.id, mood.name]))

export function buildConversationsDocument(conversations, { generatedAt, modelId }) {
  return {
    experiment: 'phase6d-conversation-eval',
    generated_at: generatedAt,
    model_id: modelId,
    note: 'actual_assistant_response is the reply the production app showed, ' +
      'verbatim. A turn with status "error" has no reply: the app showed the ' +
      'error toast and put the message back in the box.',
    conversations: conversations.map(({ scenario, turns }) => ({
      conversation_id: scenario.conversation_id,
      language: scenario.language,
      topic: scenario.topic,
      // The request settings are the same on every call; the manifest lists them.
      turns: turns.map(({ request_settings, ...turn }) => turn)
    }))
  }
}

// Each distinct set of request settings production sent, with how many calls.
export function summarizeRequestSettings(conversations) {
  const countsByKey = new Map()
  for (const { turns } of conversations) {
    for (const turn of turns) {
      if (!turn.request_settings) continue
      const key = JSON.stringify(turn.request_settings)
      countsByKey.set(key, (countsByKey.get(key) ?? 0) + 1)
    }
  }
  return [...countsByKey].map(([key, calls]) => ({ ...JSON.parse(key), calls }))
}

// The name the chat showed above the reply.
function speakerName(turn) {
  return moodNameById.get(turn.shown_mood_id) ?? 'UnemployedGPT'
}

function replyLine(turn) {
  if (turn.status === 'error') {
    return `> No reply: error \`${turn.error_code}\` (toast: "${turn.error_toast}"). ` +
      'The app put the message back in the box.'
  }
  const seriousNote = turn.generator === 'serious' ? ' (serious mode)' : ''
  return `**${speakerName(turn)}**${seriousNote}: ${turn.actual_assistant_response}`
}

export function renderConversationsMarkdown(document) {
  const lines = [
    '# Phase 6D conversations',
    '',
    `Model: ${document.model_id}. Generated ${document.generated_at}.`,
    'Replies are the production output, verbatim; the speaker name is the one ' +
      'the chat showed. Every user message after the first was written live by ' +
      'Claude Code acting as the user, after reading the previous reply. ' +
      'Per-turn data (mood, persona, tokens, latency, cost) is in ' +
      'conversations.json.',
    ''
  ]
  document.conversations.forEach((conversation, index) => {
    lines.push(`## ${index + 1}. ${conversation.conversation_id}`, '')
    lines.push(`${conversation.topic} (${conversation.language})`, '')
    for (const turn of conversation.turns) {
      lines.push(`**You:** ${turn.user_message}`, '')
      lines.push(replyLine(turn), '')
    }
  })
  return lines.join('\n')
}

function summarize(values) {
  const sorted = values.filter(value => value !== null).sort((a, b) => a - b)
  if (sorted.length === 0) return null
  const atShare = share =>
    sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
  const total = sorted.reduce((sum, value) => sum + value, 0)
  return {
    count: sorted.length,
    min: sorted[0],
    median: atShare(0.5),
    p90: atShare(0.9),
    max: sorted.at(-1),
    mean: Number((total / sorted.length).toFixed(1))
  }
}

function countBy(turns, key) {
  const counts = {}
  for (const turn of turns) {
    const value = turn[key] ?? 'none'
    counts[value] = (counts[value] ?? 0) + 1
  }
  return counts
}

function totalsFor(turns) {
  const sum = key => turns.reduce((total, turn) => total + (turn[key] ?? 0), 0)
  const errors = turns.filter(turn => turn.status === 'error')
  return {
    turns: turns.length,
    upstream_calls: turns.filter(turn => turn.upstream_called).length,
    status_counts: countBy(turns, 'status'),
    errors_by_code: countBy(errors, 'error_code'),
    input_tokens: sum('input_tokens'),
    output_tokens: sum('output_tokens'),
    cache_creation_input_tokens: sum('cache_creation_input_tokens'),
    cache_read_input_tokens: sum('cache_read_input_tokens'),
    estimated_cost_usd: Number(sum('estimated_cost_usd').toFixed(6))
  }
}

export function buildGenerationMetrics(conversations) {
  const allTurns = conversations.flatMap(conversation => conversation.turns)
  const calledTurns = allTurns.filter(turn => turn.upstream_called)
  const languages = [...new Set(allTurns.map(turn => turn.language))]
  return {
    totals: totalsFor(allTurns),
    latency_ms: summarize(calledTurns.map(turn => turn.latency_ms)),
    end_to_end_ms: summarize(calledTurns.map(turn => turn.end_to_end_ms)),
    input_tokens: summarize(calledTurns.map(turn => turn.input_tokens)),
    output_tokens: summarize(calledTurns.map(turn => turn.output_tokens)),
    context_message_count: summarize(
      allTurns.map(turn => turn.context_message_count)),
    mood_counts: countBy(allTurns, 'mood_id'),
    persona_counts: countBy(allTurns, 'persona_id'),
    model_counts: countBy(calledTurns, 'model_id'),
    by_language: Object.fromEntries(languages.map(language =>
      [language, totalsFor(allTurns.filter(turn => turn.language === language))])),
    by_conversation: conversations.map(({ scenario, turns }) => ({
      conversation_id: scenario.conversation_id,
      ...totalsFor(turns)
    })),
    turns: allTurns.map(turn => ({
      conversation_id: turn.conversation_id,
      turn_number: turn.turn_number,
      status: turn.status,
      error_code: turn.error_code,
      model_id: turn.model_id,
      stop_reason: turn.stop_reason,
      latency_ms: turn.latency_ms,
      end_to_end_ms: turn.end_to_end_ms,
      input_tokens: turn.input_tokens,
      output_tokens: turn.output_tokens,
      estimated_cost_usd: turn.estimated_cost_usd,
      context_message_count: turn.context_message_count
    }))
  }
}
