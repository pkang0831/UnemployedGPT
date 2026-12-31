import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { startApp, TIMING } from '../dist/app.js'
import { RAPID_WINDOW_MS } from '../dist/behavior.js'
import { MOODS, PERSONAS, TOPICS, TEMPLATES } from '../dist/content.js'
import { findTopic } from '../dist/humor.js'

export const APP_TIMING = {
  idleMs: TIMING.idleMs,
  rapidWindowMs: RAPID_WINDOW_MS,
  modelTimeoutMs: TIMING.modelTimeoutMs
}

function fakeElementFactory(onCreate = () => {}) {
  return function fakeElement() {
    const element = {
      value: '', style: {}, dataset: {}, scrollHeight: 0, open: false,
      classList: { toggle() {}, remove() {}, add() {} },
      getContext: () => ({ fillRect() {}, clearRect() {} }),
      querySelector: fakeElement,
      get lastChild() { return fakeElement() },
      setAttribute() {}, append() {}, replaceChildren() {}, focus() {},
      showModal() { this.open = true },
      close() { this.open = false }
    }
    onCreate(element)
    return element
  }
}

// Starts the real app with minimal browser stand-ins, a fake clock and fake
// timers. Tests talk to the returned driver, not to app internals, so the driver
// is the only file to update when the app's internals are restructured.
export function bootApp({
  storage = new Map(),
  browserWindow = {},
  startTime = 1_000_000
} = {}) {
  const clock = { now: startTime }
  const pendingTimers = new Map()
  let nextTimerId = 1
  const documentListeners = new Map()
  const createdElements = []

  const fakeElement = fakeElementFactory()
  const rememberElement = element => createdElements.push(element)
  const fakeCreatedElement = fakeElementFactory(rememberElement)
  const elementsBySelector = new Map()
  const fakeDocument = {
    hidden: false,
    documentElement: fakeElement(),
    body: fakeElement(),
    createElement: () => fakeCreatedElement(),
    querySelector(selector) {
      if (!elementsBySelector.has(selector)) {
        elementsBySelector.set(selector, fakeElement())
      }
      return elementsBySelector.get(selector)
    },
    addEventListener(type, listener) {
      if (!documentListeners.has(type)) documentListeners.set(type, [])
      documentListeners.get(type).push(listener)
    }
  }
  const fakeWindow = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    innerWidth: 1200,
    confirm: () => true,
    navigator: {},
    ...browserWindow
  }

  const app = startApp({
    document: fakeDocument,
    window: fakeWindow,
    storage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value)
    },
    now: () => clock.now,
    setTimeout(callback, delay) {
      // The display delay runs right away so a send resolves within the test.
      if (delay === TIMING.displayDelayMs) {
        queueMicrotask(callback)
        return 0
      }
      const timerId = nextTimerId++
      pendingTimers.set(timerId, { callback, delay })
      return timerId
    },
    clearTimeout(timerId) { pendingTimers.delete(timerId) }
  })

  function clickLatestButton(title) {
    const button = createdElements.findLast(
      element => element.title === title && element.onclick
    )
    if (!button) throw new Error('No button titled ' + JSON.stringify(title))
    return button.onclick()
  }

  function clickToolbarButton(selector) {
    return fakeDocument.querySelector(selector).onclick()
  }

  const driver = {
    storage,

    send(text, { personaIndex = 0 } = {}) {
      return app.submit(text, personaIndex)
    },
    retryLatestReply() { return clickLatestButton('Try again') },
    downvoteLatestReply() { return clickLatestButton('Meh') },

    lastTurn() {
      const turn = app.state.chat.at(-1)
      return turn && {
        prompt: turn.q,
        reply: turn.a,
        name: MOODS[turn.n].name,
        personaIndex: turn.m,
        safe: turn.safe,
        generator: turn.safe ? 'serious' : turn.ai ? 'browser-model' : 'scripted'
      }
    },
    turnNames() { return app.state.chat.map(turn => MOODS[turn.n].name) },
    headerName() { return fakeDocument.title },
    themeOnRoot() { return fakeDocument.documentElement.dataset.theme },
    historyLength() { return app.state.history.length },
    savedTurns() { return JSON.parse(storage.get('lazy1') ?? '{"list":[]}').list },
    openSavedChat(prompt) { clickLatestButton(prompt) },
    contentInventory() {
      const languagesPerLine = 2
      const moodLineCount = MOODS.reduce((total, mood) => total + mood.lines.length, 0)
      return {
        automaticNames: MOODS.length,
        personas: PERSONAS.length,
        topics: TOPICS.length,
        englishTopicLines: TOPICS.length * PERSONAS.length,
        koreanTopicLines: TOPICS.length * PERSONAS.length,
        englishTemplateLines: TEMPLATES.length * PERSONAS.length,
        koreanTemplateLines: TEMPLATES.length * PERSONAS.length,
        moodLines: moodLineCount * languagesPerLine
      }
    },
    topicOf(prompt) { return findTopic(prompt)?.id ?? null },

    toggleLanguage() { clickToolbarButton('#lang') },
    toggleTheme() { clickToolbarButton('#theme') },
    startNewChat() { clickToolbarButton('#reset') },
    toggleTemporaryChat() { clickToolbarButton('#temporary') },
    pinName(name) {
      clickToolbarButton('#model')
      clickLatestButton(name)
    },
    choosePersona(personaName) {
      clickToolbarButton('#persona')
      clickLatestButton(personaName)
    },
    typeDraft(text) {
      const textarea = fakeDocument.querySelector('textarea')
      textarea.value = text
      textarea.oninput()
    },

    advanceClock(milliseconds) { clock.now += milliseconds },
    fireTimers(delay) {
      for (const [timerId, timer] of [...pendingTimers]) {
        if (timer.delay !== delay) continue
        pendingTimers.delete(timerId)
        timer.callback()
      }
    },
    setTabHidden(hidden) {
      fakeDocument.hidden = hidden
      for (const listener of documentListeners.get('visibilitychange') ?? []) listener()
    },

    // Performs the user action behind each behavior-triggered name.
    async causeTrigger(moodName) {
      if (moodName === 'ChatBRB') {
        driver.fireTimers(APP_TIMING.idleMs)
      } else if (moodName === 'ChatAFK') {
        driver.setTabHidden(true)
        driver.setTabHidden(false)
      } else if (moodName === 'GhostGPT') {
        driver.typeDraft('x'.repeat(35))
        driver.typeDraft('')
      } else if (moodName === 'Chat404') {
        // A reply must exist before it can be downvoted. The clock moves past the
        // rapid-send window so the warm-up does not count toward ChatGTFO.
        await driver.send('warm-up question')
        driver.advanceClock(APP_TIMING.rapidWindowMs + 1_000)
        driver.downvoteLatestReply()
      } else {
        throw new Error('No trigger defined for ' + moodName)
      }
    }
  }
  return driver
}

// Runs the inline pre-paint theme script from index.html against the given
// storage and returns the theme it puts on the page root.
export function runInlineThemeScript(storage) {
  const indexHtml = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8')
  const inlineThemeScript = indexHtml.match(/<script>([\s\S]*?)<\/script>/)[1]
  const documentElement = { dataset: {} }
  const context = createContext({
    document: { documentElement },
    matchMedia: () => ({ matches: false }),
    localStorage: { getItem: key => storage.get(key) ?? null }
  })
  runInContext(inlineThemeScript, context)
  return documentElement.dataset.theme
}
