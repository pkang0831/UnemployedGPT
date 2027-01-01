// What a Claude chat sends: the recent exchanges of the current chat and a hint
// for the reply language. Pure: the caller passes the chat's turns.
//
// Only the current chat counts, never the saved history of other chats. A
// serious-mode turn starts the context over, and a retry replaces the turn it
// retried, so the same question is never sent with two answers.

import { containsHangul, normalizeForMatching } from './text.js'

export const MAX_CONTEXT_EXCHANGES = 6

const LATIN_LETTER = /[a-z]/i

// chatTurns is the chat before the new turn joins it, oldest first.
// Returns { messages, contextTurns }, or { blockedReason } when the turn to
// retry is no longer part of the context.
export function buildClaudeMessages({ chatTurns, chatId, prompt, retryOfTurnId }) {
  const exchanges = usableExchanges(chatTurns, chatId)
  let earlierExchanges = exchanges
  if (retryOfTurnId !== null) {
    const retriedIndex = exchanges.findIndex(turn => turn.turnId === retryOfTurnId)
    if (retriedIndex === -1) return { blockedReason: 'retry_unavailable' }
    // A retry sees only what came before the retried turn, not its reply.
    earlierExchanges = exchanges.slice(0, retriedIndex)
  }

  // The oldest whole exchanges go first when there are too many.
  const contextTurns = earlierExchanges.slice(-MAX_CONTEXT_EXCHANGES)
  const earlierMessages = contextTurns.flatMap(turn => [
    { role: 'user', content: turn.prompt },
    { role: 'assistant', content: turn.reply }
  ])
  const messages = [...earlierMessages, { role: 'user', content: prompt }]
  return { messages, contextTurns }
}

// Claude's answered turns of this chat after the last serious-mode turn,
// without the turns a later retry replaced.
function usableExchanges(chatTurns, chatId) {
  const answeredTurns = chatTurns.filter(
    turn => turn.chatId === chatId && typeof turn.reply === 'string'
  )
  const lastSeriousIndex =
    answeredTurns.findLastIndex(turn => turn.generator === 'serious')
  const claudeTurns = answeredTurns
    .slice(lastSeriousIndex + 1)
    .filter(turn => turn.generator === 'claude')
  const replacedTurnIds = new Set(
    claudeTurns.map(turn => turn.retryOfTurnId).filter(Boolean)
  )
  return claudeTurns.filter(turn => !replacedTurnIds.has(turn.turnId))
}

// Hangul first, so "ㅎㅇ" or "ㅋㅋ" count as Korean; then any Latin letter as
// English. A bare "?" or an emoji follows the last exchange, and the UI
// language decides only when there is none. It is a hint: the model may still
// answer in the language the user asks for.
export function chooseLanguageHint({ prompt, contextTurns, uiLanguage }) {
  if (containsHangul(prompt)) return 'ko'
  if (LATIN_LETTER.test(normalizeForMatching(prompt))) return 'en'
  const lastExchange = contextTurns.at(-1)
  return lastExchange ? lastExchange.language : uiLanguage
}
