import { test } from 'node:test'
import assert from 'node:assert/strict'
import { bootApp, runInlineThemeScript } from './harness.mjs'
import { MOODS, PERSONAS } from '../dist/content.js'
import { decideMood } from '../dist/behavior.js'
import { pickScriptedReply } from '../dist/humor.js'

// The original seven tests, kept with the same names and checks. They now start
// the app through startApp and call the extracted modules instead of globals.

const moodName = moodId => MOODS.find(mood => mood.id === moodId).name

test('startup and all 16 automatic names', () => {
  const app = bootApp()
  assert.equal(app.headerName(), 'UnemployedGPT')
  assert.equal(new Set(MOODS.map(mood => mood.name)).size, 16)
})

test('retry, punctuation, repetition and rapid questions', () => {
  // As in the original, the rapid-send history carries across these calls and
  // every call happens at the same moment.
  const now = 1_000_000
  let recentSendTimes = []
  let earlierPrompts = []
  function decide(prompt, isRetry = false) {
    const decision = decideMood({
      prompt,
      isRetry,
      now,
      recentSendTimes,
      earlierPrompts,
      pendingTriggerMoodId: null
    })
    recentSendTimes = decision.recentSendTimes
    return moodName(decision.moodId)
  }

  assert.equal(decide('why???'), 'ChatWTF')
  assert.equal(decide('why', true), 'ChatPTSD')
  earlierPrompts = ['Same']
  assert.equal(decide('same'), 'ChatGTFO')
  assert.equal(decide('third'), 'ChatGTFO')
  assert.equal(decide('fourth'), 'ShutUpGPT')
})

test('manual pin takes precedence', () => {
  const app = bootApp()
  app.pinName('ChatBRB')
  // Switching persona would show ChatFML, but the pin wins.
  app.choosePersona('Corporate')
  assert.equal(app.headerName(), 'ChatBRB')
})

test('scripted coverage across 16 names, 4 personas and both languages', () => {
  for (const mood of MOODS) {
    for (const persona of PERSONAS) {
      for (const language of ['ko', 'en']) {
        const reply = pickScriptedReply({
          prompt: language === 'ko' ? '코드 고쳐줘' : 'Fix my code',
          moodId: mood.id,
          personaId: persona.id,
          language,
          earlierPrompts: [],
          recentChatJokeIds: [],
          recentPersonaJokeIds: []
        })
        assert.ok(reply?.text.trim())
        assert.equal(/[가-힣]/.test(reply.text), language === 'ko')
      }
    }
  }
})

test('theme persists across restart', () => {
  const storage = new Map()
  bootApp({ storage }).toggleTheme()
  assert.equal(bootApp({ storage }).themeOnRoot(), 'dark')
  assert.equal(runInlineThemeScript(storage), 'dark')
})

test('script fallback, history and temporary chat isolation', async () => {
  const storage = new Map()
  const app = bootApp({ storage })
  await app.send('코드 고쳐줘', { personaIndex: 2 })
  assert.equal(app.savedTurns()[0].generator, 'scripted')
  assert.match(app.savedTurns()[0].reply, /테스트/)

  app.toggleTemporaryChat()
  await app.send('temporary message')
  assert.equal(bootApp({ storage }).historyLength(), 1)
  assert.ok([...storage.values()].every(value => !value.includes('temporary message')))
})

test('a recognized urgent phrase bypasses jokes', async () => {
  const app = bootApp()
  await app.send('emergency')
  assert.equal(app.lastTurn().safe, true)
})
