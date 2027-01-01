// One isolated copy of the real app (dist/app.js) driven from Node. The page
// is replaced by stand-ins: an empty in-memory storage, random chat ids, a
// fake clock that the caller moves, and timers that fire when the clock
// reaches them, so time-based names (such as the idle one) follow the real
// rules. The stand-ins are the ones tests/harness.mjs uses.

import { randomUUID } from 'node:crypto'
import { startApp, TIMING } from '../../../dist/app.js'

// Time spent typing at the end of a pause. A key press resets the app's idle
// timer, so only the pause before typing can trigger the idle name.
export const TYPING_MS = 5_000

// A 2D context that accepts any drawing call. measureText reports zero width.
function fakeCanvasContext() {
  return new Proxy({}, {
    get: (context, property) =>
      property in context ? context[property] : () => ({ width: 0 })
  })
}

function fakeElement() {
  return {
    value: '', style: {}, dataset: {}, scrollHeight: 0, open: false,
    isConnected: true,
    classList: { toggle() {}, remove() {}, add() {} },
    getContext: fakeCanvasContext,
    toDataURL: () => 'data:image/png;base64,',
    toBlob(callback) { queueMicrotask(() => callback({ type: 'image/png' })) },
    querySelector: fakeElement,
    get lastChild() { return fakeElement() },
    setAttribute() {}, append() {}, replaceChildren() {}, focus() {}, click() {},
    showModal() { this.open = true },
    close() { this.open = false }
  }
}

// claude is the page's { fetchStatus, requestReply } client.
export function bootAppInstance({ claude, startTime }) {
  const clock = { now: startTime }
  const storage = new Map()
  const pendingTimers = new Map()
  let nextTimerId = 1
  const documentListeners = new Map()
  const elementsBySelector = new Map()

  const fakeDocument = {
    hidden: false,
    documentElement: fakeElement(),
    body: fakeElement(),
    createElement: fakeElement,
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
    File: class FakeFile {}
  }

  const app = startApp({
    document: fakeDocument,
    window: fakeWindow,
    storage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    },
    now: () => clock.now,
    createId: () => randomUUID(),
    setTimeout(callback, delay) {
      // The display delay runs alongside the request in the browser; here it
      // ends at once so a send resolves when its answer arrives.
      if (delay === TIMING.displayDelayMs) {
        queueMicrotask(callback)
        return 0
      }
      const timerId = nextTimerId++
      pendingTimers.set(timerId, { callback, dueAt: clock.now + delay })
      return timerId
    },
    clearTimeout(timerId) { pendingTimers.delete(timerId) },
    claude
  })

  function advanceClock(milliseconds) {
    clock.now += milliseconds
    const dueTimers = [...pendingTimers]
      .filter(([, timer]) => timer.dueAt <= clock.now)
      .sort(([, first], [, second]) => first.dueAt - second.dueAt)
    for (const [timerId, timer] of dueTimers) {
      pendingTimers.delete(timerId)
      timer.callback()
    }
  }

  function pressKey() {
    for (const listener of documentListeners.get('keydown') ?? []) listener()
  }

  // The user reads and waits, then types the next message.
  function pauseBeforeSending(pauseMs) {
    const typingMs = Math.min(TYPING_MS, pauseMs)
    advanceClock(pauseMs - typingMs)
    pressKey()
    advanceClock(typingMs)
  }

  return {
    app,
    pauseBeforeSending,
    toast: () => fakeDocument.querySelector('#toast').textContent
  }
}
