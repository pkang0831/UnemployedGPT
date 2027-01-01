// Chat history for logged-in users on the hosted app: the same turns the
// browser keeps (storage v2), the newest HISTORY_LIMIT per user, so another
// device can show them. The page never sends temporary chats or serious-mode
// exchanges; a turn with urgent text is dropped here as well. Log lines hold
// counts only, never a turn's text.

import { MOODS, PERSONAS } from '../dist/content.js'
import { isUrgentMessage } from '../dist/safety.js'
import { HISTORY_LIMIT } from '../dist/storage.js'
import { errorBody, isJsonRequest, readBody, sendJson } from './chat-api.js'

export const HISTORY_PATH = '/api/history'
export const HISTORY_CLEAR_PATH = '/api/history/clear'

const MAX_HISTORY_BODY_BYTES = 128 * 1024
// The table's limits (supabase/migrations/…_initial_tables.sql).
const MAX_ID_LENGTH = 64
const MAX_PROMPT_LENGTH = 1000
const MAX_REPLY_LENGTH = 2000
const LANGUAGES = ['en', 'ko']
const GENERATORS = ['scripted', 'model', 'claude']
const VOTES = ['funny', 'meh']

export function createHistory({ supabase, auth, log = () => {} }) {
  function handles(path) {
    return path === HISTORY_PATH || path === HISTORY_CLEAR_PATH
  }

  async function handle(request, response, path) {
    const readsHistory = path === HISTORY_PATH && request.method === 'GET'
    if (!readsHistory && request.method !== 'POST') {
      return sendJson(response, 405, errorBody('method_not_allowed'))
    }
    let user
    try {
      user = await auth.findUser(request)
    } catch {
      return sendJson(response, 503, errorBody('login_unavailable'))
    }
    if (!user) return sendJson(response, 401, errorBody('login_required'))
    try {
      if (readsHistory) await sendHistory(user, response)
      else if (path === HISTORY_PATH) await saveTurns(user, request, response)
      else await clearHistory(user, response)
    } catch {
      sendJson(response, 503, errorBody('history_unavailable'))
    }
  }

  async function sendHistory(user, response) {
    const rows =
      await supabase.loadChatTurns({ userId: user.userId, limit: HISTORY_LIMIT })
    sendJson(response, 200, { status: 'ok', turns: rows.map(pageTurnFrom) })
  }

  async function saveTurns(user, request, response) {
    if (!isJsonRequest(request)) {
      return sendJson(response, 415, errorBody('unsupported_media_type'))
    }
    const bodyText = await readBody(request, MAX_HISTORY_BODY_BYTES)
    if (bodyText === null) return sendJson(response, 413, errorBody('too_large'))
    const turns = parseTurns(bodyText)
    if (!turns) return sendJson(response, 400, errorBody('invalid_request'))
    const rows = turns.map(rowFromTurn).filter(Boolean)
    if (rows.length > 0) {
      await supabase.saveChatTurns({ userId: user.userId, rows, keep: HISTORY_LIMIT })
    }
    log(`History saved ${rows.length} of ${turns.length}`)
    sendJson(response, 200, { status: 'ok', saved: rows.length })
  }

  async function clearHistory(user, response) {
    await supabase.deleteChatTurns(user.userId)
    log('History cleared')
    sendJson(response, 200, { status: 'ok' })
  }

  return { handles, handle }
}

// The turns of a body of exactly { turns: [...] } with at most HISTORY_LIMIT
// entries, or null.
function parseTurns(bodyText) {
  let body
  try {
    body = JSON.parse(bodyText)
  } catch {
    return null
  }
  const isPlainObject =
    typeof body === 'object' && body !== null && !Array.isArray(body)
  if (!isPlainObject || Object.keys(body).join() !== 'turns') return null
  const { turns } = body
  if (!Array.isArray(turns) || turns.length > HISTORY_LIMIT) return null
  return turns
}

// A table row for a turn the browser saved, or null when any field is not
// what storage v2 keeps, or the prompt is urgent (it should never have been
// saved).
function rowFromTurn(turn) {
  if (typeof turn !== 'object' || turn === null) return null
  const isValid = isId(turn.turnId) &&
    isId(turn.chatId) &&
    (turn.createdAt === null || isDateText(turn.createdAt)) &&
    LANGUAGES.includes(turn.language) &&
    PERSONAS.some(persona => persona.id === turn.personaId) &&
    MOODS.some(mood => mood.id === turn.moodId) &&
    isText(turn.prompt, MAX_PROMPT_LENGTH) &&
    isText(turn.reply, MAX_REPLY_LENGTH) &&
    GENERATORS.includes(turn.generator) &&
    (turn.jokeId === null || isId(turn.jokeId)) &&
    (turn.retryOfTurnId === null || isId(turn.retryOfTurnId)) &&
    (turn.vote === null || VOTES.includes(turn.vote))
  if (!isValid || isUrgentMessage(turn.prompt)) return null
  return {
    turn_id: turn.turnId,
    chat_id: turn.chatId,
    created_at: turn.createdAt,
    language: turn.language,
    persona_id: turn.personaId,
    mood_id: turn.moodId,
    prompt: turn.prompt,
    reply: turn.reply,
    generator: turn.generator,
    joke_id: turn.jokeId,
    retry_of_turn_id: turn.retryOfTurnId,
    vote: turn.vote
  }
}

// Back to the browser's field names; times as ISO text like the browser's.
function pageTurnFrom(row) {
  return {
    turnId: row.turn_id,
    chatId: row.chat_id,
    createdAt: row.created_at === null ? null : new Date(row.created_at).toISOString(),
    language: row.language,
    personaId: row.persona_id,
    moodId: row.mood_id,
    prompt: row.prompt,
    reply: row.reply,
    generator: row.generator,
    jokeId: row.joke_id,
    retryOfTurnId: row.retry_of_turn_id,
    vote: row.vote
  }
}

function isId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_LENGTH
}

function isText(value, maxLength) {
  return typeof value === 'string' && value.length <= maxLength
}

function isDateText(value) {
  return typeof value === 'string' && value.length <= 40 &&
    Number.isFinite(Date.parse(value))
}
