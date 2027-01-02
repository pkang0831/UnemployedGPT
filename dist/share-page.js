// The script of a shared conversation's page, /s/<id> (docs/sharing.md). It
// counts the visit as a landing through the share (usage stats, with the same
// opt-out and Global Privacy Control rules as the app) and shows the delete
// button only to the browser that made the share.

import { createTracker } from './analytics.js'
import { sendEvents } from './analytics-client.js'
import { readReferrerHost } from './analytics-schema.js'
import { deleteShareLink } from './share-client.js'
import { findShareKey, forgetShareKey } from './share-keys.js'
import { APP_VERSION } from './version.js'

const main = document.querySelector('main[data-share-id]')
const shareId = main.dataset.shareId
const korean = document.documentElement.lang === 'ko'
const t = (english, koreanText) => (korean ? koreanText : english)
// Reading window.localStorage can throw when storage is blocked.
const storage = {
  getItem: key => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
  removeItem: key => window.localStorage.removeItem(key)
}

const tracker = createTracker({
  storage,
  now: () => Date.now(),
  createId: () => window.crypto.randomUUID(),
  setTimeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: timerId => window.clearTimeout(timerId),
  sendEvents,
  appVersion: APP_VERSION,
  browserAsksNotToTrack: window.navigator.globalPrivacyControl === true
})
tracker.track('landing_viewed', {
  uiLanguage: korean ? 'ko' : 'en',
  properties: {
    referrerHost: readReferrerHost(document.referrer, window.location.hostname),
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    shareId,
    page: 'share'
  }
})
// The visitor may leave for the app or close the tab next.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) tracker.flush({ keepalive: true })
})
document.querySelector('a.cta').addEventListener('click', () => {
  tracker.flush({ keepalive: true })
})

const deleteButton = document.querySelector('#delete')
const shareKey = findShareKey(storage, shareId, Date.now())
if (shareKey) {
  deleteButton.hidden = false
  deleteButton.onclick = async () => {
    const question = t('Delete this share? The link stops working for everyone.',
      '이 공유를 지울까? 누구도 이 링크로 볼 수 없게 돼.')
    if (!window.confirm(question)) return
    const deleted = await deleteShareLink(shareId, shareKey.deleteKey)
    if (!deleted) {
      deleteButton.textContent = t("Couldn't delete it. Try again.", '못 지웠어. 다시 해 봐.')
      return
    }
    forgetShareKey(storage, shareId, Date.now())
    const gone = document.createElement('p')
    gone.textContent = t('Deleted. The link no longer works.', '지웠어. 이제 이 링크는 안 열려.')
    main.replaceChildren(gone)
  }
}
