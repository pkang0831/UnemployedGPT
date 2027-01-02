// Share links on the hosted app (docs/sharing.md):
//   POST /api/shares/create  { scope, language, turns }  → { shareId, url,
//                            deleteKey, expiresAt }; the page keeps the key
//   POST /api/shares/delete  { shareId, deleteKey }
//   GET  /api/shares/page?id=…  the public page for /s/<id> (vercel.json)
// What is shared is public to anyone with the link, not indexed, and gone
// after SHARE_DAYS. Serious-mode text is refused. Log lines hold counts only.

import { randomBytes } from 'node:crypto'
import { MOODS, PERSONAS } from '../dist/content.js'
import { isUrgentMessage } from '../dist/safety.js'
import { randomToken, sha256 } from './auth.js'
import { errorBody, isJsonRequest, readBody, sendJson } from './chat-api.js'
import { readVisitorId } from './quota.js'

export const SHARE_CREATE_PATH = '/api/shares/create'
export const SHARE_DELETE_PATH = '/api/shares/delete'
export const SHARE_PAGE_PATH = '/api/shares/page'
export const SHARE_DAYS = 90
export const MAX_SHARED_TURNS = 10
export const SHARES_PER_VISITOR_PER_HOUR = 20
export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{12}$/

const SHARE_PATHS = [SHARE_CREATE_PATH, SHARE_DELETE_PATH, SHARE_PAGE_PATH]
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS
// Ten turns of 1,000 + 2,000 Korean characters are about 90 KB of UTF-8.
const MAX_BODY_BYTES = 128 * 1024
// The limits of saved turns (supabase/migrations/…_initial_tables.sql).
const MAX_PROMPT_LENGTH = 1000
const MAX_REPLY_LENGTH = 2000
const GENERATORS = ['scripted', 'model', 'claude']
const LANGUAGES = ['en', 'ko']
const DELETE_KEY_PATTERN = /^[a-f0-9]{64}$/
// The app's question box takes 350 characters (dist/index.html).
const MAX_ASKED_LENGTH = 350

export function createShares({ supabase, auth, siteOrigin, now, log = () => {} }) {
  let lastCleanupDay = null

  function handles(path) {
    return SHARE_PATHS.includes(path)
  }

  async function handle(request, response, path) {
    try {
      if (path === SHARE_PAGE_PATH) return await sendPage(request, response)
      if (path === SHARE_CREATE_PATH) return await createShare(request, response)
      return await deleteShare(request, response)
    } catch {
      if (path === SHARE_PAGE_PATH) return sendHtml(response, 503, unavailablePage())
      return sendJson(response, 503, errorBody('shares_unavailable'))
    }
  }

  async function createShare(request, response) {
    const body = await readJsonBody(request)
    const share = body && readShare(body)
    if (!share) return sendJson(response, 400, errorBody('invalid_request'))
    if (share.hasUrgentText) {
      return sendJson(response, 400, errorBody('serious_content'))
    }
    const visitorKey = sha256(readVisitorId(request, response))
    // Counted in the table, deleted links included, so every server sees the
    // same number.
    const recentShareCount = await supabase.countSharesSince({
      creatorVisitorKey: visitorKey,
      since: new Date(now() - HOUR_MS).toISOString(),
      limit: SHARES_PER_VISITOR_PER_HOUR
    })
    if (recentShareCount >= SHARES_PER_VISITOR_PER_HOUR) {
      return sendJson(response, 429, errorBody('rate_limited'))
    }
    const user = await auth.findUser(request)

    const shareId = randomBytes(9).toString('base64url')
    const deleteKey = randomToken()
    const expiresAt = new Date(now() + SHARE_DAYS * DAY_MS).toISOString()
    await supabase.createShare({
      shareId,
      deleteKeyHash: sha256(deleteKey),
      expiresAt,
      creatorVisitorKey: visitorKey,
      creatorUserId: user?.userId ?? null,
      language: share.language,
      scope: share.scope,
      turns: share.turns
    })
    log(`Share link created: ${share.scope}, ${share.turns.length} turns`)
    await deleteExpiredOncePerDay()
    const url = `${siteOrigin}/s/${shareId}`
    return sendJson(response, 200, { status: 'ok', shareId, url, deleteKey, expiresAt })
  }

  async function deleteShare(request, response) {
    const body = await readJsonBody(request)
    const hasExactFields =
      body !== null && Object.keys(body).sort().join() === 'deleteKey,shareId'
    const isValid = hasExactFields && SHARE_ID_PATTERN.test(body.shareId) &&
      DELETE_KEY_PATTERN.test(body.deleteKey)
    if (!isValid) return sendJson(response, 400, errorBody('invalid_request'))
    const deleted = await supabase.deleteShare({
      shareId: body.shareId, deleteKeyHash: sha256(body.deleteKey)
    })
    if (!deleted) return sendJson(response, 404, errorBody('not_found'))
    log('Share link deleted by its creator')
    return sendJson(response, 200, { status: 'ok' })
  }

  async function sendPage(request, response) {
    if (request.method !== 'GET') return sendHtml(response, 405, unavailablePage())
    const shareId = new URL(request.url, siteOrigin).searchParams.get('id') ?? ''
    if (!SHARE_ID_PATTERN.test(shareId)) return sendHtml(response, 404, missingPage())
    const share = await supabase.findShare(shareId)
    if (!share || Date.parse(share.expires_at) <= now()) {
      return sendHtml(response, 404, missingPage())
    }
    return sendHtml(response, 200, sharePage(share, siteOrigin))
  }

  // At most once per UTC day per server. A failure waits for the next day.
  async function deleteExpiredOncePerDay() {
    const today = Math.floor(now() / DAY_MS)
    if (lastCleanupDay === today) return
    lastCleanupDay = today
    try {
      const deletedCount = await supabase.deleteExpiredShares()
      log(`Share links: deleted ${deletedCount} expired`)
    } catch {
      log('Share links: deleting expired ones failed')
    }
  }

  return { handles, handle }
}

// { scope, language, turns, hasUrgentText } from a body of exactly
// { scope, language, turns }, or null. A reply share has one turn; a chat
// share 1 to MAX_SHARED_TURNS, oldest first.
function readShare(body) {
  if (Object.keys(body).sort().join() !== 'language,scope,turns') return null
  const { scope, language, turns } = body
  if (!LANGUAGES.includes(language) || !Array.isArray(turns)) return null
  const maxTurns = scope === 'reply' ? 1 : scope === 'chat' ? MAX_SHARED_TURNS : 0
  if (turns.length < 1 || turns.length > maxTurns) return null
  const cleanTurns = turns.map(readTurn)
  if (!cleanTurns.every(Boolean)) return null
  const hasUrgentText = cleanTurns.some(turn =>
    isUrgentMessage(turn.prompt) || isUrgentMessage(turn.reply))
  return { scope, language, turns: cleanTurns, hasUrgentText }
}

function readTurn(turn) {
  const isPlainObject =
    typeof turn === 'object' && turn !== null && !Array.isArray(turn)
  if (!isPlainObject) return null
  if (Object.keys(turn).sort().join() !== 'generator,moodId,personaId,prompt,reply') {
    return null
  }
  const { prompt, reply, generator, personaId, moodId } = turn
  const isText = (text, maxLength) =>
    typeof text === 'string' && text.trim() !== '' && text.length <= maxLength
  const isValid = isText(prompt, MAX_PROMPT_LENGTH) &&
    isText(reply, MAX_REPLY_LENGTH) &&
    GENERATORS.includes(generator) &&
    PERSONAS.some(persona => persona.id === personaId) &&
    MOODS.some(mood => mood.id === moodId)
  return isValid ? { prompt, reply, generator, personaId, moodId } : null
}

async function readJsonBody(request) {
  if (request.method !== 'POST' || !isJsonRequest(request)) return null
  const bodyText = await readBody(request, MAX_BODY_BYTES)
  if (bodyText === null) return null
  try {
    const body = JSON.parse(bodyText)
    const isPlainObject =
      typeof body === 'object' && body !== null && !Array.isArray(body)
    return isPlainObject ? body : null
  } catch {
    return null
  }
}

// ---- The public page -------------------------------------------------------

export function escapeHtml(text) {
  return String(text)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function shorten(text, maxLength) {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > maxLength ? oneLine.slice(0, maxLength - 1) + '…' : oneLine
}

const PAGE_STYLE = `:root{color-scheme:light dark}
body{font:16px/1.55 system-ui,sans-serif;max-width:40rem;margin:0 auto;
padding:2rem 1rem 4rem}
.brand{font-weight:700;letter-spacing:.02em}.muted{color:#888;font-size:.85rem}
.question{margin:1.2rem 0 .4rem auto;max-width:85%;width:fit-content;
padding:.6rem .9rem;border-radius:1rem;background:#8882}
.reply{margin:.4rem 0 1rem;max-width:90%}.speaker{font-weight:700;font-size:.9rem}
.cta{display:inline-block;margin:1.5rem 0;padding:.7rem 1.2rem;border-radius:999px;
background:#ff9463;color:#191915;font-weight:700;text-decoration:none}
button{font:inherit;padding:.4rem .8rem;border-radius:.6rem;border:1px solid #8886;
background:Canvas;color:CanvasText;cursor:pointer}`

function pageFrame({ language, title, head = '', body }) {
  return `<!doctype html>
<html lang="${language}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
${head}<style>${PAGE_STYLE}</style>
<body>
${body}
</body>
</html>
`
}

// The conversation as it was shared, with a link into the app that carries
// the share id (for attribution) and a delete button that share-page.js
// shows only to the browser that made it.
export function sharePage(share, siteOrigin) {
  const korean = share.language === 'ko'
  const t = (english, koreanText) => (korean ? koreanText : english)
  const url = `${siteOrigin}/s/${share.share_id}`
  const firstTurn = share.turns[0]
  const title = shorten(firstTurn.prompt, 80) + ' · UnemployedGPT'
  const head = [
    '<meta property="og:type" content="website">',
    '<meta property="og:site_name" content="UnemployedGPT">',
    `<meta property="og:title" content="${escapeHtml(shorten(firstTurn.prompt, 80))}">`,
    '<meta property="og:description" content="' +
      `${escapeHtml(shorten(firstTurn.reply, 200))}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    `<meta property="og:image" content="${escapeHtml(siteOrigin)}/og.png">`,
    '<meta name="twitter:card" content="summary_large_image">',
    ''
  ].join('\n')
  const turnsHtml = share.turns.map(turn => {
    const mood = MOODS.find(candidate => candidate.id === turn.moodId)
    const speaker = escapeHtml(mood?.name ?? 'UnemployedGPT')
    return `<div class="question">${escapeHtml(turn.prompt)}</div>
<div class="reply"><div class="speaker">${speaker}</div>${escapeHtml(turn.reply)}</div>`
  }).join('\n')
  // The first question goes after #, which browsers never send to a server;
  // the app puts it in the box, unsent.
  const askSameLink = `/?s=${share.share_id}#ask=` +
    encodeURIComponent(Array.from(firstTurn.prompt).slice(0, MAX_ASKED_LENGTH).join(''))
  const body = `<main data-share-id="${escapeHtml(share.share_id)}">
<p class="brand">UnemployedGPT</p>
<p class="muted">${t(
    'A shared conversation with a chatbot that answers with jokes, not help.',
    '도움 대신 농담으로 답하는 챗봇과 나눈 대화를 공유했어.')}</p>
${turnsHtml}
<a class="cta" href="${escapeHtml(askSameLink)}">${
  t('Ask it the same thing', '나도 똑같이 물어보기')}</a>
<p><a href="/?s=${escapeHtml(share.share_id)}">${
  t('or ask your own question', '아니면 내 질문 하기')}</a></p>
<p class="muted">${t(`Shared by a visitor. Gone after ${SHARE_DAYS} days.`,
    `방문자가 공유한 대화야. ${SHARE_DAYS}일 뒤 사라져.`)}
<a href="/privacy">${t('Report it or read the privacy policy',
    '신고하거나 개인정보 처리방침 보기')}</a></p>
<p><button id="delete" hidden>${t('Delete this share', '이 공유 지우기')}</button></p>
</main>
<script type="module" src="/share-page.js"></script>`
  return pageFrame({ language: share.language, title, head, body })
}

function missingPage() {
  return pageFrame({
    language: 'en',
    title: 'Not here · UnemployedGPT',
    body: `<p class="brand">UnemployedGPT</p>
<p>This share is gone, or never existed. · 이 공유는 없어졌어.</p>
<a class="cta" href="/">Ask it something · 물어보러 가기</a>`
  })
}

function unavailablePage() {
  return pageFrame({
    language: 'en',
    title: 'Try again · UnemployedGPT',
    body: `<p class="brand">UnemployedGPT</p>
<p>Can't show this right now. Try again soon. · 지금은 보여 줄 수 없어. 잠시 뒤에 다시 와.</p>`
  })
}

function sendHtml(response, statusCode, html) {
  if (response.destroyed || response.writableEnded) return
  response.writeHead(statusCode, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex'
  })
  response.end(html)
}
