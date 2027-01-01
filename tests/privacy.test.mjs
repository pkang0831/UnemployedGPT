import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { HISTORY_LIMIT } from '../dist/storage.js'
import { SESSION_DAYS } from '../server/auth.js'
import { bootApp } from './harness.mjs'

const privacyPage =
  readFileSync(new URL('../dist/privacy.html', import.meta.url), 'utf8')
const indexHtml =
  readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
const vercelConfig =
  JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'))

// A port nothing listens on right now.
function findFreePort() {
  return new Promise(resolve => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

// Starts the local server and resolves with its address once it listens.
async function startDevServer() {
  const port = await findFreePort()
  const server = spawn(process.execPath, ['dev.mjs'], {
    cwd: new URL('..', import.meta.url),
    env: { PATH: process.env.PATH, PORT: String(port) }
  })
  return new Promise((resolve, reject) => {
    server.stdout.on('data', chunk => {
      const address = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (address) resolve({ server, address })
    })
    server.on('exit', code => reject(Error('dev server exited with ' + code)))
  })
}

describe('privacy policy page', () => {
  test('Vercel serves it at /privacy', () => {
    const rewrite = vercelConfig.rewrites.find(rule => rule.source === '/privacy')
    assert.equal(rewrite?.destination, '/privacy.html')
  })

  test('the local server serves it at /privacy', async () => {
    const { server, address } = await startDevServer()
    try {
      const response = await fetch(address + '/privacy')
      assert.equal(response.status, 200)
      assert.match(response.headers.get('content-type'), /^text\/html/)
      assert.equal(await response.text(), privacyPage)
    } finally {
      server.kill()
    }
  })

  // The page states these limits in words, so a change to them must change it.
  test('its numbers match the code', () => {
    assert.ok(privacyPage.includes(`last ${HISTORY_LIMIT} chats`))
    assert.ok(privacyPage.includes(`최근 대화 ${HISTORY_LIMIT}개를 계정에`))
    assert.ok(privacyPage.includes(`login cookie (${SESSION_DAYS} days)`))
    assert.ok(privacyPage.includes(`로그인 쿠키(${SESSION_DAYS}일)`))
  })

  // Google's brand review wants the home page to say what the app does and link
  // the policy, readable without running the page's script.
  test('the home page footer describes the app and links it', () => {
    const footer = indexHtml.match(/<footer>.*<\/footer>/)[0]
    const description = 'UnemployedGPT: a chatbot that answers with jokes, not help.'
    assert.ok(footer.includes(`<span>${description}</span>`))
    assert.ok(footer.includes('<a href="/privacy">Privacy</a>'))

    const app = bootApp()
    assert.equal(app.footerTagline(), description + ' · Privacy')
    app.toggleLanguage()
    assert.equal(app.footerTagline(),
      'UnemployedGPT: 도움 대신 농담으로 답하는 챗봇. · 개인정보 처리방침')
  })
})
