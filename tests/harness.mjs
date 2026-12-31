import { readFileSync } from 'node:fs'
import { createContext, runInContext } from 'node:vm'

function readAsset(name) {
  const assetUrl = new URL('../dist/' + name, import.meta.url)
  return readFileSync(assetUrl, 'utf8')
}

const indexHtml = readAsset('index.html')
const inlineThemeScript = indexHtml.match(/<script>([\s\S]*?)<\/script>/)[1]
const appScripts = [inlineThemeScript, readAsset('jokes.js'), readAsset('app.js')]

// The app shows a reply only after this delay. Tests run it right away.
const DISPLAY_DELAY_MS = 470

export const APP_TIMING = {
  idleMs: 30_000,
  rapidWindowMs: 15_000,
  modelTimeoutMs: 4_200
}

// Topic rows in jokes.js have no names yet, so the driver names them by position.
const TOPIC_NAMES = [
  'code', 'money', 'homework', 'dating', 'career', 'meaning',
  'food', 'summary', 'weather', 'math', 'greeting', 'ai'
]

// Boots the real app scripts in a VM with minimal browser stand-ins.
// Tests talk to the returned driver, not to app globals, so the driver is the
// only file to update when the app's internals are restructured.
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

  function fakeElement() {
    return {
      value: '', style: {}, dataset: {}, scrollHeight: 0, open: false,
      classList: { toggle() {}, remove() {}, add() {} },
      getContext: () => ({ fillRect() {}, clearRect() {} }),
      querySelector: fakeElement,
      get lastChild() { return fakeElement() },
      setAttribute() {}, append() {}, replaceChildren() {}, focus() {},
      showModal() { this.open = true },
      close() { this.open = false }
    }
  }

  const elementsBySelector = new Map()
  const fakeDocument = {
    hidden: false,
    documentElement: fakeElement(),
    body: fakeElement(),
    createElement() {
      const element = fakeElement()
      createdElements.push(element)
      return element
    },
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

  const context = createContext({
    document: fakeDocument,
    window: browserWindow,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value)
    },
    setTimeout(callback, delay) {
      if (delay === DISPLAY_DELAY_MS) {
        queueMicrotask(callback)
        return 0
      }
      const timerId = nextTimerId++
      pendingTimers.set(timerId, { callback, delay })
      return timerId
    },
    clearTimeout(timerId) { pendingTimers.delete(timerId) },
    testClock: clock
  })

  const evaluate = code => runInContext(code, context)
  // Arrays and objects built inside the VM fail deepStrictEqual against test
  // literals because they have the VM's prototypes. Copy them out as plain data.
  function readFromApp(expression) {
    const json = evaluate(`JSON.stringify(${expression})`)
    return JSON.parse(json)
  }
  evaluate('Date.now = () => testClock.now')
  appScripts.forEach(evaluate)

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
    evaluate,

    send(text, { personaIndex = 0 } = {}) {
      return evaluate(`submit(${JSON.stringify(text)}, ${personaIndex})`)
    },
    retryLatestReply() { return clickLatestButton('Try again') },
    downvoteLatestReply() { return clickLatestButton('Meh') },

    lastTurn() {
      return readFromApp(`(() => {
        const turn = chat.at(-1)
        return turn && {
          prompt: turn.q,
          reply: turn.a,
          name: moods[turn.n][0],
          personaIndex: turn.m,
          safe: turn.safe,
          generator: turn.safe ? 'serious' : turn.ai ? 'browser-model' : 'scripted'
        }
      })()`)
    },
    turnNames() { return readFromApp('chat.map(turn => moods[turn.n][0])') },
    headerName() { return evaluate('document.title') },
    savedTurns() { return JSON.parse(storage.get('lazy1') ?? '{"list":[]}').list },
    openSavedChat(prompt) { clickLatestButton(prompt) },
    contentInventory() {
      return readFromApp(`({
        automaticNames: moods.length,
        personas: keys.length,
        topics: jokes.length,
        englishTopicLines: jokes.flatMap(row => row[1].split('|')).length,
        koreanTopicLines: jokes.flatMap(row => row[2].split('|')).length,
        englishTemplateLines: general.flat().length,
        koreanTemplateLines: korean.flat().length,
        moodLines: quips.flat().length
      })`)
    },
    topicOf(prompt) {
      const promptLiteral = JSON.stringify(prompt)
      const findTopic = `jokes.findIndex(row => row[0].test(${promptLiteral}))`
      const topicIndex = evaluate(findTopic)
      return topicIndex === -1 ? null : TOPIC_NAMES[topicIndex]
    },

    toggleLanguage() { clickToolbarButton('#lang') },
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
