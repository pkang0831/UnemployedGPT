// Browser entry point: starts the app with the real page, storage and timers.

import { startApp } from './app.js'
import { fetchClaudeStatus, requestClaudeReply } from './chat-client.js'
import {
  clearSavedHistory, fetchAccount, fetchHistory, logOut, saveHistory, sendLoginLink,
  startCheckout
} from './account-client.js'
import { sendEvents } from './analytics-client.js'
import { createShareLink, deleteShareLink } from './share-client.js'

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
  clearTimeout: timerId => window.clearTimeout(timerId),
  // The Claude chat talks to the local server that serves this page.
  claude: { fetchStatus: fetchClaudeStatus, requestReply: requestClaudeReply },
  // Login, when the app server has it (the hosted app).
  account: {
    fetchAccount, sendLoginLink, logOut, startCheckout,
    fetchHistory, saveHistory, clearSavedHistory
  },
  // Usage stats, sent only to a server with login (the hosted app) and never
  // when the browser sends Global Privacy Control.
  analytics: {
    sendEvents,
    browserAsksNotToTrack: window.navigator.globalPrivacyControl === true
  },
  // Share links, when the app server has them (the hosted app).
  sharing: { createShareLink, deleteShareLink }
})
