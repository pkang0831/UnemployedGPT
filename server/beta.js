// Single trusted Node process behind a TLS proxy. No message content on disk.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync, statSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'

function positive(value, fallback) {
  const n = Number(value ?? fallback)
  if (!Number.isSafeInteger(n) || n < 1) throw Error('Invalid beta limit')
  return n
}

export function dailyBudget(directory, limit, now = Date.now) {
  if (!isAbsolute(directory) || !statSync(directory).isDirectory()) throw Error('Invalid beta data directory')
  const file = join(directory, 'usage.json')
  return () => {
    const today = new Date(now()).toISOString().slice(0, 10)
    let count = 0
    try {
      const row = JSON.parse(readFileSync(file, 'utf8'))
      if (!/^\d{4}-\d\d-\d\d$/.test(row.day) || row.day > today ||
          !Number.isSafeInteger(row.count) || row.count < 0) return false
      if (row.day === today) count = row.count
    } catch (err) {
      if (err.code !== 'ENOENT') return false
    }
    if (count >= limit) return false
    try {
      writeFileSync(file + '.new', JSON.stringify({ day: today, count: count + 1 }),
        { mode: 0o600, flush: true })
      renameSync(file + '.new', file)
      return true
    } catch {
      return false
    }
  }
}

const page = `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>UnemployedGPT · Private beta</title>
<style>body{color-scheme:light dark;background:Canvas;color:CanvasText;font:16px/1.55 system-ui;
max-width:32rem;margin:9vh auto;padding:1.3rem}input,button{font:inherit;padding:.7rem;
box-sizing:border-box;border:1px solid #888;border-radius:12px;width:100%;margin:.4rem 0}
button{background:#ff9463;color:#191915;font-weight:bold;cursor:pointer}
small{letter-spacing:.12em}p{word-break:keep-all}</style>
<small>UNEMPLOYEDGPT / PRIVATE BETA</small><h1>Who let you in?</h1>
<p>Claude chats send your message, up to six previous exchanges and character settings to
Anthropic. Temporary chats stay local. Regular history and votes stay in this
browser; usage stats without any text go to our server (turn them off in Settings).
Use a private window on shared devices. Comedy only. Avoid sensitive information.</p>
<p lang="ko">Claude 대화에서는 현재 메시지, 이전 문답 최대 6개와 캐릭터 설정을 Anthropic으로 보내요.
임시 채팅은 로컬에서만 처리해요. 일반 기록과 투표는 이 브라우저에 남고, 글 내용 없는 사용
통계는 서버로 가요(설정에서 끌 수 있어요).
공용 기기에선 비공개 창을 사용하고 민감한 내용은 입력하지 마세요. 코미디 전용 앱이에요.</p>
<form method="post" action="/join"><label>Invite code · 초대 코드
<input type="password" name="code" maxlength="128" required autocomplete="off"></label>
<button>Agree and enter · 동의하고 입장</button></form></html>`

export function createBeta(env, now = Date.now) {
  const origin = env.BETA_ORIGIN
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.origin !== origin) throw Error('Expected an HTTPS origin')
  const publicAccess = env.PUBLIC_ACCESS === 'true'
  if (!publicAccess && !/^[a-zA-Z0-9_-]{32,128}$/.test(env.BETA_INVITE || '')) throw Error('Invalid beta invite')
  const expected = publicAccess ? null : Buffer.from(env.BETA_INVITE)
  // Shared with the web proxy, which sends it on every request. With it set,
  // nothing reaches this server except through the proxy (and /healthz).
  const proxySecret = env.PROXY_SECRET ? Buffer.from(env.PROXY_SECRET) : null
  if (proxySecret && !/^[a-zA-Z0-9_-]{32,128}$/.test(env.PROXY_SECRET)) {
    throw Error('Invalid proxy secret')
  }
  const reserve = dailyBudget(env.BETA_DATA_DIR, positive(env.BETA_DAILY_CALLS, 100), now)
  const sessions = new Map()
  let attempts = []
  async function guard(req, res) {
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('X-Frame-Options','DENY')
    res.setHeader('Content-Security-Policy',"frame-ancestors 'none'; base-uri 'none'; form-action 'self'; connect-src 'self'; object-src 'none'")
    function stop(status, body = '') {
      res.writeHead(status)
      res.end(body)
      return false
    }
    if (req.url === '/healthz' && req.method === 'GET') return stop(200,'ok')
    if (proxySecret) {
      const sent = Buffer.from(req.headers['x-proxy-secret'] || '')
      const matches =
        sent.length === proxySecret.length && timingSafeEqual(sent, proxySecret)
      if (!matches) return stop(403)
    }
    if (req.headers.host !== url.host || req.headers['x-forwarded-proto'] !== 'https') return stop(403)
    if (req.method === 'POST' && req.headers.origin !== origin) return stop(403)
    if (publicAccess) {
      if (req.url.split('?')[0] === '/join') {
        res.setHeader('Location', '/')
        return stop(303)
      }
      return true
    }
    const time = now()
    for (const [id, expiry] of sessions) if (expiry <= time) sessions.delete(id)
    if (req.url === '/join' && req.method === 'POST') {
      attempts = attempts.filter(t => time - t < 60000)
      if (attempts.length >= 20 || sessions.size >= 500) return stop(429,'Try later')
      attempts.push(time)
      if (req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return stop(415)
      let data = ''
      for await (const chunk of req) {
        data += chunk
        if (data.length > 512) return stop(413)
      }
      const code = Buffer.from(new URLSearchParams(data).get('code') || '')
      if (code.length !== expected.length || !timingSafeEqual(code,expected)) return stop(403,'Invalid invite')
      const id = randomBytes(32).toString('hex')
      sessions.set(id, time + 8 * 3600000)
      res.setHeader('Set-Cookie','__Host-beta='+id+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=28800')
      res.setHeader('Location','/')
      return stop(303)
    }
    const id = /(?:^|;\s*)__Host-beta=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie || '')?.[1]
    if (sessions.has(id)) return true
    if (req.method === 'GET' && ['/', '/index.html'].includes(req.url)) {
      res.setHeader('Content-Type','text/html; charset=utf-8')
      return stop(200,page)
    }
    res.setHeader('Content-Type','application/json')
    return stop(401,JSON.stringify({status:'error',code:'invite_required'}))
  }
  return { guard, reserve, origin }
}
