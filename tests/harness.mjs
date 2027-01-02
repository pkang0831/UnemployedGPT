import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'
import { startApp, TIMING } from '../dist/app.js'
import { RAPID_WINDOW_MS } from '../dist/behavior.js'
import { MOODS, PERSONAS, TOPICS, TEMPLATES } from '../dist/content.js'
import { findTopic } from '../dist/humor.js'
import { HISTORY_KEY } from '../dist/storage.js'
import { EVENTS_KEY } from '../dist/events.js'

export const APP_TIMING = {
  idleMs: TIMING.idleMs,
  creditsRefreshMs: TIMING.creditsRefreshMs,
  rapidWindowMs: RAPID_WINDOW_MS,
  modelTimeoutMs: TIMING.modelTimeoutMs
}

// A 2D context that accepts any drawing call. measureText reports zero width.
function fakeCanvasContext() {
  return new Proxy({}, {
    get: (context, property) =>
      property in context ? context[property] : () => ({ width: 0 })
  })
}

function fakeElementFactory(onCreate = () => {}) {
  return function fakeElement() {
    const element = {
      value: '', style: {}, dataset: {}, scrollHeight: 0, open: false,
      isConnected: true,
      classList: { toggle() {}, remove() {}, add() {} },
      getContext: fakeCanvasContext,
      toDataURL: () => 'data:image/png;base64,',
      // Real canvases call back later, so this does too.
      toBlob(callback) { queueMicrotask(() => callback({ type: 'image/png' })) },
      querySelector: fakeElement,
      get lastChild() { return fakeElement() },
      // What was put inside, so a test can read what a dialog shows.
      children: [],
      append(...nodes) { this.children.push(...nodes) },
      replaceChildren(...nodes) { this.children = nodes },
      setAttribute() {}, focus() {}, click() {},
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
// writeFailsFor lists storage keys whose writes throw, like a full storage.
export function bootApp({
  storage = new Map(),
  browserWindow = {},
  startTime = 1_000_000,
  writeFailsFor = [],
  claude = null,
  account = null,
  analytics = null,
  sharing = null,
  referrer = '',
  // Apps that share storage in one test need ids that do not collide.
  idPrefix = 'id-'
} = {}) {
  const clock = { now: startTime }
  let createdIdCount = 0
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
    referrer,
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
  // As in dist/index.html.
  fakeDocument.querySelector('textarea').maxLength = 350
  const fakeWindow = {
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    innerWidth: 1200,
    confirm: () => true,
    navigator: {},
    File: class FakeFile {},
    ...browserWindow
  }

  const app = startApp({
    document: fakeDocument,
    window: fakeWindow,
    storage: {
      getItem: key => storage.get(key) ?? null,
      setItem(key, value) {
        if (writeFailsFor.includes(key)) throw new Error('QuotaExceededError')
        storage.set(key, value)
      },
      removeItem: key => storage.delete(key)
    },
    now: () => clock.now,
    createId: () => idPrefix + ++createdIdCount,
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
    clearTimeout(timerId) { pendingTimers.delete(timerId) },
    claude,
    account,
    analytics,
    sharing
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
      return app.submit(text, PERSONAS[personaIndex].id)
    },
    retryLatestReply() { return clickLatestButton('Try again') },
    upvoteLatestReply() { return clickLatestButton('Funny') },
    downvoteLatestReply() { return clickLatestButton('Meh') },
    copyLatestReply() { return clickLatestButton('Copy') },
    shareLatestReply() { return clickLatestButton('Share') },
    shareFromHeader() { return clickToolbarButton('#topshare') },
    saveSharedImage() { return clickLatestButton('Save PNG') },
    shareImageThroughSheet() { return clickLatestButton('Share image') },
    // Resolves once the app has asked the fake local server about Claude.
    waitForClaudeStatus() { return app.claudeStatusChecked },
    returnToLocal() { clickToolbarButton('#local') },
    isClaudeMode() { return !fakeDocument.querySelector('#mode').hidden },
    clearHistory() {
      clickToolbarButton('#settings')
      return clickLatestButton('Clear history and favorites')
    },
    openAbout() { clickToolbarButton('#about') },

    // Resolves once the app has asked the fake server who is logged in.
    waitForAccount() { return app.accountChecked },
    settingsTitles() {
      return driver.buttonTitlesCreatedBy(() => clickToolbarButton('#settings'))
    },
    openLoginDialog() {
      clickToolbarButton('#settings')
      return driver.buttonTitlesCreatedBy(() => clickLatestButton('Log in'))
    },
    continueWithGoogle() { clickLatestButton('Continue with Google') },
    requestLoginLink(email) {
      const emailField = createdElements.findLast(element => element.type === 'email')
      emailField.value = email
      return clickLatestButton('Email me a login link')
    },
    logOut() {
      clickToolbarButton('#settings')
      return clickLatestButton('Log out')
    },
    clickButton(title) { return clickLatestButton(title) },
    buttonTitles() {
      return createdElements.filter(element => element.onclick && element.title)
        .map(element => element.title)
    },
    clickSettingsItem(title) {
      clickToolbarButton('#settings')
      return clickLatestButton(title)
    },
    buyCredits() {
      clickToolbarButton('#settings')
      return clickLatestButton('Add $5 of credits')
    },
    // Texts of the paragraphs and other elements the open dialog holds.
    dialogTexts() {
      return fakeDocument.querySelector('#options').children
        .map(child => child.textContent)
        .filter(Boolean)
    },
    createdTexts() {
      return createdElements.map(element => element.textContent).filter(Boolean)
    },
    // The links inside the open dialog, at any depth, by text and target.
    dialogLinks() {
      const links = []
      const visit = node => {
        if (typeof node !== 'object') return
        if (node.href) links.push({ text: node.textContent, href: node.href })
        node.children.forEach(visit)
      }
      fakeDocument.querySelector('#options').children.forEach(visit)
      return links
    },
    footerTagline() {
      const description = fakeDocument.querySelector('#tagline span').textContent
      const linkText = fakeDocument.querySelector('#tagline a').textContent
      return description + ' · ' + linkText
    },
    planLabel() { return fakeDocument.querySelector('#plan').textContent },
    avatarLetter() {
      return fakeDocument.querySelector('#settings .avatar').textContent
    },
    isDialogOpen() { return fakeDocument.querySelector('dialog').open },

    lastTurn() {
      const turn = app.state.chat.at(-1)
      return turn && {
        prompt: turn.prompt,
        reply: turn.reply,
        name: moodName(turn.moodId),
        personaIndex: PERSONAS.findIndex(persona => persona.id === turn.personaId),
        safe: turn.generator === 'serious',
        generator: turn.generator === 'model' ? 'browser-model' : turn.generator,
        jokeId: turn.jokeId,
        turnId: turn.turnId
      }
    },
    turnNames() { return app.state.chat.map(turn => moodName(turn.moodId)) },
    chatTurns() {
      return app.state.chat.map(({ prompt, reply, generator }) =>
        ({ prompt, reply, generator }))
    },
    currentChatId() { return app.state.chatId },
    draft() { return fakeDocument.querySelector('textarea').value },
    toast() { return fakeDocument.querySelector('#toast').textContent },
    // Titles of the buttons a synchronous action draws, such as a re-render.
    buttonTitlesCreatedBy(action) {
      const createdBefore = createdElements.length
      action()
      return createdElements.slice(createdBefore)
        .filter(element => element.onclick)
        .map(element => element.title)
    },
    headerName() { return fakeDocument.title },
    themeOnRoot() { return fakeDocument.documentElement.dataset.theme },
    historyLength() { return app.state.history.length },
    savedTurns() {
      return JSON.parse(storage.get(HISTORY_KEY) ?? '{"turns":[]}').turns
    },
    events() { return JSON.parse(storage.get(EVENTS_KEY) ?? '{"events":[]}').events },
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

function moodName(moodId) {
  return MOODS.find(mood => mood.id === moodId).name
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
