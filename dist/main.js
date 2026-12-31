// Browser entry point: starts the app with the real page, storage and timers.

import { startApp } from './app.js'

startApp({
  document,
  window,
  // Reading window.localStorage can itself throw when storage is blocked, so it
  // is touched only inside these calls, which storage.js and events.js wrap in
  // try/catch.
  storage: {
    getItem: key => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
    removeItem: key => window.localStorage.removeItem(key)
  },
  now: () => Date.now(),
  // Available on https and localhost, where the app is served.
  createId: () => window.crypto.randomUUID(),
  setTimeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: timerId => window.clearTimeout(timerId)
})
