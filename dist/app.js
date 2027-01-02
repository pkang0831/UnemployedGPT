// Screen, state and event wiring. All mutable state lives inside startApp, and
// the browser is passed in, so tests can start isolated copies with fakes.

import { MOODS, PERSONAS, SERIOUS_REPLY, CONTENT_VERSION } from './content.js'
import { decideMood, describePromptLength } from './behavior.js'
import { isUrgentMessage } from './safety.js'
import {
  findTopic,
  rankScriptedReplies,
  SCRIPTED_GENERATOR_VERSION,
  RANKING_POLICY_VERSION
} from './humor.js'
import { askBrowserModel, PASS_SIGNAL, MODEL_GENERATOR_VERSION } from './model.js'
import {
  loadSavedState,
  saveState,
  completeLegacyMigration,
  removeLegacyHistory,
  loadAppearance,
  saveAppearance,
  HISTORY_LIMIT,
  mergeSavedTurns,
  accountKeyFor,
  loadAccountSync,
  saveAccountSync,
  removeAccountSync
} from './storage.js'
import { createEventLog } from './events.js'
import { createSilentTracker, createTracker } from './analytics.js'
import {
  CAMPAIGN_QUERY_NAMES, readCampaign, readCampaignDetails, readReferrerHost, readShareId
} from './analytics-schema.js'
import { findShareKey, forgetShareKey, rememberShareKey } from './share-keys.js'
import { APP_VERSION } from './version.js'
import { containsHangul } from './text.js'
import { buildClaudeMessages, chooseLanguageHint } from './context.js'
import { icon } from './icons.js'
import { drawMascot } from './art.js'
import { drawShareCard } from './share-card.js'

export const TIMING = {
  displayDelayMs: 470,
  modelTimeoutMs: 4_200,
  idleMs: 30_000,
  toastMs: 2_200,
  errorToastMs: 6_000,
  // After paying, the page asks again for the balance, as Stripe's webhook
  // that adds the credits can arrive after the page is back.
  creditsRefreshMs: 5_000
}

const CHAT_LIMIT = 60
const LONG_DRAFT_LENGTH = 35
const MOBILE_MAX_WIDTH = 780 // keep in sync with the CSS media query
// A page visit, not a request: the server sends the browser on to Google.
const GOOGLE_LOGIN_PATH = '/auth/google'
const PRIVACY_PATH = '/privacy'
// Usage stats count lengths and times up to these (analytics-schema.js).
const MAX_COUNTED_PROMPT_LENGTH = 2000
// Share links (server/shares.js SHARE_DAYS and MAX_SHARED_TURNS).
const SHARE_LINK_DAYS = 90
const MAX_SHARED_TURNS = 10
// Server answers after which the page answers locally, and the reason the
// usage stats give for it.
const LOCAL_FALLBACK_REASONS = {
  free_limit: 'free_limit',
  free_budget: 'free_budget',
  budget_exhausted: 'budget',
  claude_paused: 'paused'
}
const MAX_COUNTED_LATENCY_MS = 600_000
const MAX_EMAIL_LENGTH = 254
const RECENT_CHAT_REPLY_COUNT = 6
const RECENT_PERSONA_REPLY_COUNT = 12
const RECENT_MODEL_REPLY_COUNT = 8
const IDEA_ICONS = ['book', 'cash', 'dev', 'heart']
// Serious mode overrides every personality setting: this name, a neutral icon.
const SERIOUS_MOOD_ID = 'unemployed'
const SERIOUS_ICON = 'face'
// Logged with every event. Keep in sync with package.json (a test checks).
export { APP_VERSION }
// A model's output is not a choice among known candidates, so it is logged
// as one candidate with this id.
const MODEL_CANDIDATE_ID = 'model'
const CLAUDE_CANDIDATE_ID = 'claude'

const moodById = moodId => MOODS.find(mood => mood.id === moodId)
const personaById = personaId => PERSONAS.find(persona => persona.id === personaId)

export function startApp({
  document,
  window,
  storage,
  now,
  createId,
  setTimeout,
  clearTimeout,
  // { fetchStatus, requestReply } from chat-client.js, or null (tests, or no
  // app server), which leaves out the Claude chat.
  claude = null,
  // { fetchAccount, sendLoginLink, logOut, startCheckout, fetchHistory,
  // saveHistory, clearSavedHistory } from account-client.js, or null, which
  // leaves out login.
  account = null,
  // { sendEvents, browserAsksNotToTrack } for usage stats (analytics.js), or
  // null, which sends none.
  analytics = null,
  // { createShareLink } from share-client.js, or null, which leaves out share
  // links (the image can still be shared).
  sharing = null
}) {
  const $ = selector => document.querySelector(selector)
  const input = $('textarea')
  const dialog = $('dialog')
  const dialogOptions = $('#options')
  const mascotCanvas = $('#art')
  const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)')
  const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

  const { savedState, removedTurnCount, isFromLegacy } =
    loadSavedState(storage, createId)
  const eventLog = createEventLog({ storage, now, createId, appVersion: APP_VERSION })
  const tracker = analytics
    ? createTracker({
      storage,
      now,
      createId,
      setTimeout,
      clearTimeout,
      sendEvents: analytics.sendEvents,
      appVersion: APP_VERSION,
      browserAsksNotToTrack: analytics.browserAsksNotToTrack
    })
    : createSilentTracker()
  const state = {
    koreanUi: savedState.uiLanguage === 'ko',
    personaId: savedState.personaId,
    history: savedState.turns,
    chat: [],
    busy: false,
    currentMoodId: 'unemployed',
    pinnedMoodId: null,
    pendingTriggerMoodId: null,
    recentSendTimes: [],
    temporary: false,
    chatId: createId(),
    // What the app server said about Claude: 'checking' until it answers,
    // then 'ready', 'not_configured' or 'unavailable'; 'free_limit' once the
    // free replies ran out. Memory only.
    claudeStatus: claude ? 'checking' : 'unavailable',
    // The chat "Back to local" opened; it stays local. Memory only.
    localChatId: null,
    // Login as the app server reports it: 'checking' until it answers, then
    // 'signed_in' (with email and the credit balance in nano-US-dollars),
    // 'signed_out', or 'unavailable' when the server has no login or does not
    // answer. creditsForSale: the server can sell credits. Memory only.
    account: {
      status: account ? 'checking' : 'unavailable',
      email: null,
      creditsNanoUsd: null,
      creditsForSale: false
    },
    // The logged-in account's key and the ids of saved turns known to be in
    // it (storage.js), once the history was joined. Also kept in storage.
    accountSync: null,
    longDraft: false,
    appearance: loadAppearance(storage)
  }
  let toastTimer
  let idleTimer
  let loginLinkPending = false
  let checkoutPending = false
  let shareLinkPending = false
  let legacyMigrationPending = isFromLegacy

  // ---- Small helpers -------------------------------------------------------

  const t = (english, korean) => (state.koreanUi ? korean : english)
  const uiLanguage = () => (state.koreanUi ? 'ko' : 'en')
  const personaLabel = personaId => {
    const persona = personaById(personaId)
    return t(persona.label.en, persona.label.ko)
  }

  // History loaded from storage v1 is written as v2 by the first save, which
  // removes v1 only once the v2 copy is verified.
  function save() {
    const saved = legacyMigrationPending
      ? completeLegacyMigration(storage, currentSavedState())
      : saveState(storage, currentSavedState())
    if (saved) legacyMigrationPending = false
    else notify(t('History unavailable', '기록 저장 불가'))
  }

  function currentSavedState() {
    return {
      uiLanguage: state.koreanUi ? 'ko' : 'en',
      personaId: state.personaId,
      turns: state.history
    }
  }

  function notify(message, durationMs = TIMING.toastMs) {
    clearTimeout(toastTimer)
    $('#toast').textContent = message
    $('#toast').hidden = false
    toastTimer = setTimeout(() => { $('#toast').hidden = true }, durationMs)
  }

  function createButton(parent, iconName, label, onClick, showLabel = true) {
    const button = document.createElement('button')
    button.innerHTML = iconName ? icon(iconName) : ''
    button.title = label
    button.setAttribute('aria-label', label)
    if (showLabel) button.append(label)
    button.onclick = onClick
    parent.append(button)
    return button
  }

  function setLabel(selector, iconName, english, korean, showLabel = false) {
    const element = $(selector)
    const label = t(english, korean)
    element.innerHTML = icon(iconName)
    if (showLabel) element.append(label)
    element.title = label
    element.ariaLabel = label
  }

  function openDialog(title) {
    dialogOptions.replaceChildren()
    $('h2').textContent = title
    dialog.showModal()
  }

  function closeMobileSidebar() {
    document.body.classList.remove('mobile')
  }

  function scrollThreadToBottom() {
    const thread = $('#thread')
    thread.scrollTop = thread.scrollHeight
  }

  // ---- Automatic names -----------------------------------------------------

  // Shows a name unless the user pinned one.
  function changeMood(moodId) {
    showMood(state.pinnedMoodId ?? moodId)
  }

  function showMood(moodId) {
    state.currentMoodId = moodId
    const mood = moodById(moodId)
    document.title = mood.name
    $('#model').innerHTML = mood.name + icon('down')
    $('#model').title = t(mood.trigger.en, mood.trigger.ko)
    $('h1').textContent = state.temporary
      ? t('I’ll forget this one.', '이번엔 기억 안 할게.')
      : t(mood.greeting.en, mood.greeting.ko)
  }

  // Idle time, a tab switch, a downvote, an erased draft or a persona switch:
  // shown at once, and used for the next reply only.
  function registerTrigger(moodId) {
    state.pendingTriggerMoodId = moodId
    changeMood(moodId)
  }

  function resetIdleTimer() {
    clearTimeout(idleTimer)
    idleTimer = setTimeout(() => {
      if (!state.busy && !dialog.open) registerTrigger('brb')
    }, TIMING.idleMs)
  }

  function decideNextMood(prompt, isRetry) {
    const decision = decideMood({
      prompt,
      isRetry,
      now: now(),
      recentSendTimes: state.recentSendTimes,
      earlierPrompts: state.chat.map(turn => turn.prompt),
      pendingTriggerMoodId: state.pendingTriggerMoodId
    })
    state.recentSendTimes = decision.recentSendTimes
    return decision.moodId
  }

  function openNameMenu() {
    closeMobileSidebar()
    openDialog(t('Personality shifts', '이름이 바뀌는 순간'))
    addNameOption(null, t('Auto', '자동'), t(
      'Changes with your behavior. Pick a name below to lock it.',
      '행동에 맞춰 바뀌어. 아래에서 이름을 고르면 고정돼.'
    ))
    for (const mood of MOODS) {
      addNameOption(mood.id, mood.name, t(mood.trigger.en, mood.trigger.ko))
    }
  }

  function addNameOption(moodId, title, description) {
    const iconName = moodId === null ? 'again' : 'face'
    const button = createButton(dialogOptions, iconName, title, () => {
      state.pinnedMoodId = moodId
      changeMood(moodId ?? 'unemployed')
      dialog.close()
    }, false)
    button.innerHTML += '<div>' + title + '<small>' + description + '</small></div>'
    if (moodId === state.pinnedMoodId) button.className = 'chosen'
  }

  // ---- Appearance ----------------------------------------------------------

  function isDark() {
    if (state.appearance === 'dark') return true
    return state.appearance === 'system' && systemDarkQuery.matches
  }

  function applyAppearance() {
    const dark = isDark()
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    if (dark) setLabel('#theme', 'sun', 'Switch to light mode', '라이트 모드로 전환')
    else setLabel('#theme', 'moon', 'Switch to dark mode', '다크 모드로 전환')
  }

  function chooseAppearance(appearance) {
    state.appearance = appearance
    applyAppearance()
    if (!saveAppearance(storage, appearance)) {
      notify(t('Theme changed for this visit only', '이번에만 테마가 변경돼요'))
    }
  }

  function openAppearanceMenu() {
    openDialog(t('Appearance', '테마'))
    const choices = [
      { appearance: 'light', iconName: 'sun', label: t('Light', '라이트') },
      { appearance: 'dark', iconName: 'moon', label: t('Dark', '다크') },
      { appearance: 'system', iconName: 'system', label: t('System', '시스템 설정에 맞추기') }
    ]
    for (const choice of choices) {
      const button = createButton(dialogOptions, choice.iconName, choice.label, () => {
        chooseAppearance(choice.appearance)
        dialog.close()
      })
      const isCurrent = state.appearance === choice.appearance
      button.ariaPressed = String(isCurrent)
      if (isCurrent) button.classList.add('chosen')
    }
  }

  // ---- Rendering -----------------------------------------------------------

  function render() {
    applyAppearance()
    document.documentElement.lang = state.koreanUi ? 'ko' : 'en'
    $('#lang').textContent = t('한글', 'EN')
    setLabel('#brand', 'face', 'Artificial Incompetence', 'Artificial Incompetence')
    setLabel('#open', 'panel', 'Open sidebar', '메뉴 열기')
    setLabel('#collapse', 'panel', 'Close sidebar', '메뉴 닫기')
    setLabel('#reset', 'pen', 'New chat', '새 채팅', true)
    setLabel('#search', 'search', 'Search chats', '채팅 검색', true)
    setLabel('#gallery', 'grid', 'Explore GPTs', 'GPT 둘러보기', true)
    setLabel('#likes', 'heart', 'Favorites', '즐겨찾기', true)
    setLabel('#temporary', 'temp', 'Temporary chat', '임시 채팅')
    $('#temporary').classList.toggle('active', state.temporary)
    $('#temporary').ariaPressed = String(state.temporary)
    setLabel('#topshare', 'share', 'Share', '공유')
    renderChatMode()
    setLabel('#plus', 'plus', 'More options', '추가 옵션')
    setLabel('#shuffle', 'dice', 'Surprise me', '랜덤 질문')
    setLabel('#send', 'up', 'Send', '보내기')
    const chosenPersonaLabel = personaLabel(state.personaId)
    setLabel('#persona', 'tune', chosenPersonaLabel, chosenPersonaLabel, true)
    renderAccount()
    $('#rec').textContent = t('Your chats', '내 채팅')
    input.placeholder = t('Ask anything', '무엇이든 물어보세요')
    input.ariaLabel = input.placeholder
    $('#about').textContent = t(
      'AI parody. Can make mistakes. Mostly on purpose.',
      'AI 패러디입니다. 실수할 수 있습니다. 대부분 고의입니다.'
    )
    // index.html holds the English text too, for readers that run no script.
    $('#tagline span').textContent = t(
      'UnemployedGPT: a chatbot that answers with jokes, not help.',
      'UnemployedGPT: 도움 대신 농담으로 답하는 챗봇.'
    )
    $('#tagline a').textContent = t('Privacy', '개인정보 처리방침')
    renderIdeas()
    changeMood(state.currentMoodId)
    refresh()
  }

  // A Claude chat shows it at the top, with the way back to a local chat.
  function renderChatMode() {
    const inClaudeChat = isClaudeChat()
    $('#mode').hidden = !inClaudeChat
    $('#mode').textContent = 'Claude'
    $('#mode').title = t('Sent to Anthropic', 'Anthropic으로 전송됨')
    const localButton = $('#local')
    const localLabel = t('Back to local', '로컬로 돌아가기')
    localButton.hidden = !inClaudeChat
    // Narrow phones show the short label (style.css).
    localButton.innerHTML = '<span class="long">' + localLabel + '</span>' +
      '<span class="short">' + t('Local', '로컬') + '</span>'
    localButton.title = localLabel
    localButton.ariaLabel = localLabel
  }

  function renderIdeas() {
    const ideas = t(
      ['Do my homework', 'Make me rich', 'Fix my code', 'Text my ex'],
      ['숙제 좀 해줘', '부자 되게 해줘', '코드 고쳐줘', '전 애인한테 연락해줘']
    )
    $('#ideas').replaceChildren()
    ideas.forEach((idea, index) => {
      const sendIdea = () => submit(idea, state.personaId)
      createButton($('#ideas'), IDEA_ICONS[index], idea, sendIdea)
    })
  }

  function resizeInput() {
    input.style.height = '38px'
    input.style.height = Math.max(38, input.scrollHeight) + 'px'
    $('#send').disabled = state.busy || !input.value.trim()
  }

  function renderHistoryRows(target, turns) {
    target.replaceChildren()
    if (!turns.length) {
      const emptyNote = document.createElement('p')
      emptyNote.textContent = t('Nothing here. Keep it up.', '아무것도 없네. 계속 그렇게 해.')
      target.append(emptyNote)
    }
    for (const turn of turns) {
      const openChat = () => openSavedChat(turn)
      const button = createButton(target, '', turn.prompt, openChat, false)
      const promptText = document.createElement('span')
      promptText.textContent = turn.prompt
      button.append(promptText)
      if (turn.chatId === state.chatId) button.className = 'chosen'
    }
  }

  function renderRecentChats() {
    // History is newest first, so the last turn kept per chat is its first question.
    const firstTurnByChat = new Map()
    for (const turn of state.history) firstTurnByChat.set(turn.chatId, turn)
    renderHistoryRows($('#recent'), [...firstTurnByChat.values()])
  }

  function refresh() {
    document.body.classList.toggle('talking', !!state.chat.length)
    $('#topshare').hidden = !state.chat.some(isShareable)
    resizeInput()
    renderRecentChats()
    const thread = $('#thread')
    thread.replaceChildren()
    for (const turn of state.chat) renderTurn(thread, turn)
  }

  function isShareable(turn) {
    return !!turn.reply && turn.generator !== 'serious'
  }

  function renderTurn(thread, turn) {
    const isSerious = turn.generator === 'serious'
    const turnIcon = isSerious ? SERIOUS_ICON : personaById(turn.personaId).icon
    const moodName = moodById(turn.moodId).name
    const article = document.createElement('article')
    article.innerHTML = '<p></p><strong>' + icon(turnIcon) + moodName +
      '<small></small></strong><h3></h3><div class="actions"></div>'
    thread.append(article)
    article.querySelector('p').textContent = turn.prompt
    article.querySelector('h3').textContent =
      turn.reply || t('Looking busy…', '바쁜 척하는 중…')
    if (!turn.reply) return

    article.querySelector('small').textContent = generatorLabel(turn.generator)
    const actions = article.lastChild
    if (!isSerious) {
      for (const vote of ['funny', 'meh']) addVoteButton(actions, turn, vote)
      if (canRetry(turn)) {
        createButton(actions, 'again', t('Try again', '다시 답변'),
          () => submit(turn.prompt, turn.personaId, turn.turnId), false)
      }
    }
    createButton(actions, 'copy', t('Copy', '복사'), () => copyReply(turn), false)
    if (!isSerious) {
      createButton(actions, 'share', t('Share', '공유'),
        () => openShareDialog(turn, 'reply_button'))
    }
  }

  // In a Claude chat only the last reply can be retried, and the new reply
  // replaces it, so the conversation sent to Claude never branches.
  function canRetry(turn) {
    return !isClaudeChat() || turn === state.chat.at(-1)
  }

  function generatorLabel(generator) {
    if (generator === 'serious') return t('Serious mode', '진지 모드')
    if (generator === 'model') return t('On-device AI', '기기 내 AI')
    if (generator === 'claude') return 'Claude'
    return t('Scripted', '각본 모드')
  }

  function addVoteButton(actions, turn, vote) {
    const iconName = vote === 'funny' ? 'yes' : 'no'
    const label = vote === 'funny' ? t('Funny', '웃김') : t('Meh', '별로')
    const button = createButton(actions, iconName, label, () => {
      const previousVote = turn.vote
      turn.vote = turn.vote === vote ? null : vote
      if (turn.vote === 'meh') registerTrigger('chat404')
      recordEvent('vote_changed', turn, {
        jokeId: turn.jokeId,
        previousVote,
        vote: turn.vote
      })
      trackTurn(voteEventType(turn.vote), turn, {
        jokeId: turn.jokeId,
        responseSource: turn.generator,
        previousVote
      })
      save()
      if (state.history.includes(turn)) uploadTurns([turn])
      refresh()
    }, false)
    button.classList.toggle('active', vote === turn.vote)
    button.ariaPressed = String(vote === turn.vote)
  }

  async function copyReply(turn) {
    let method = 'clipboard'
    try {
      await window.navigator.clipboard.writeText(turn.reply)
      notify(t('Copied', '복사했어'))
    } catch {
      method = 'fallback_dialog'
      openDialog(t('Copy', '복사'))
      dialogOptions.textContent = turn.reply
    }
    recordEvent('reply_copied', turn, { jokeId: turn.jokeId, method })
    trackTurn('reply_copied', turn, {
      jokeId: turn.jokeId,
      responseSource: turn.generator,
      method
    })
  }

  // ---- Menus and chats -----------------------------------------------------

  function toggleLanguage() {
    const fromLanguage = uiLanguage()
    state.koreanUi = !state.koreanUi
    trackUsage('language_changed', { fromLanguage, toLanguage: uiLanguage() })
    save()
    render()
  }

  function openPersonaMenu() {
    openDialog(t('Choose your disappointment', '어떤 실망을 원해?'))
    for (const persona of PERSONAS) {
      const label = personaLabel(persona.id)
      const button = createButton(dialogOptions, persona.icon, label, () => {
        const fromPersonaId = state.personaId
        state.personaId = persona.id
        if (fromPersonaId !== persona.id) {
          trackUsage('persona_changed', { fromPersonaId, toPersonaId: persona.id })
        }
        registerTrigger('fml')
        save()
        render()
        dialog.close()
      }, false)
      const tagline = t(persona.tagline.en, persona.tagline.ko)
      button.innerHTML += '<div>' + label + '<small>' + tagline + '</small></div>'
      if (state.personaId === persona.id) button.className = 'chosen'
    }
  }

  function openAbout() {
    openDialog(t('Behind the nap', '낮잠의 원리'))
    dialogOptions.textContent = t(
      'When the app server has a Claude key, every chat except a temporary one is a Claude chat: your message, up to the last 6 Claude exchanges of that chat and your personality and name settings go to Anthropic through the app server, which may cost money. "Back to local" starts a local chat. In a local chat each question stands alone: English prompts can use an already available browser AI model, otherwise we pick a written joke by topic and character, and Korean replies use written jokes. No downloads. The last 60 exchanges, your ratings and a usage log (which joke was shown, never your words) stay in this browser. Clear them in Settings. This comedy toy is not an advice service.',
      '앱 서버에 Claude 키가 있으면 임시 채팅을 뺀 모든 대화가 Claude 대화야: 지금 입력, 그 대화의 최근 Claude 문답 최대 6개, 말투와 이름 설정이 앱 서버를 거쳐 Anthropic으로 가고 비용이 생길 수 있어. ‘로컬로 돌아가기’를 누르면 로컬 대화가 열려. 로컬 대화는 질문 하나씩 독립적으로 답해: 영어는 브라우저에 준비된 AI가 있으면 사용하고, 나머지는 주제와 성격에 맞게 미리 쓴 농담을 골라. 한국어는 각본 모드야. 모델 다운로드는 없어. 최근 대화 60개, 평가, 사용 기록(어떤 농담이 나왔는지만, 네가 쓴 말은 빼고)은 이 브라우저에만 저장돼. 설정에서 지울 수 있어. 상담용이 아닌 코미디 앱이야.'
    )
    // The hosted app: free replies, the account's history and credits.
    if (state.account.status === 'unavailable') return
    const hostedNote = document.createElement('p')
    hostedNote.textContent = t(
      'On this site everyone gets 20 free Claude replies a day, counted per ' +
        'account when logged in, otherwise per browser (a cookie) and per ' +
        'network address (kept only as a keyed hash). Logged in, your last 60 ' +
        'chats are also saved to your account (Supabase) until you clear them. ' +
        'Past the free replies, credits bought through Stripe pay for each reply ' +
        'at 1.5 times what it costs us. Credits are never refunded. Card ' +
        'details go to Stripe only. Usage stats (what you press and which kind of ' +
        'reply came back, never your words) go to our server too; turn them off ' +
        'in Settings. ' +
        'Temporary chats and crisis messages are never saved or counted anywhere.',
      '이 사이트에서는 누구나 하루 20개의 무료 Claude 답변을 받아. 로그인하면 ' +
        '계정 기준, 아니면 브라우저(쿠키)와 네트워크 주소(복원할 수 없는 값으로만 ' +
        '보관) 기준으로 세. 로그인하면 최근 대화 60개가 지울 때까지 계정(Supabase)에도 ' +
        '저장돼. 무료를 다 쓰면 Stripe로 산 크레딧에서 답변마다 우리 비용의 1.5배를 ' +
        '빼. 크레딧은 환불되지 않아. 카드 정보는 Stripe에만 가. 사용 통계(누른 버튼과 ' +
        '어떤 종류의 답이 왔는지, 네가 쓴 말은 빼고)도 우리 서버로 가. 설정에서 끌 수 ' +
        '있어. 임시 채팅과 위기 메시지는 어디에도 저장하거나 세지 않아.'
    )
    const privacyLink = document.createElement('a')
    privacyLink.href = PRIVACY_PATH
    privacyLink.textContent = t('Privacy policy', '개인정보 처리방침')
    hostedNote.append(' ', privacyLink)
    dialogOptions.append(hostedNote)
  }

  function openSearch() {
    closeMobileSidebar()
    openDialog(t('Search chats', '채팅 검색'))
    const searchField = document.createElement('input')
    const resultRows = document.createElement('div')
    searchField.placeholder = t('Search questions and replies', '질문과 답변 검색')
    dialogOptions.append(searchField, resultRows)
    searchField.oninput = () => {
      const query = searchField.value.toLowerCase()
      const matches = state.history.filter(turn =>
        (turn.prompt + ' ' + turn.reply).toLowerCase().includes(query)
      )
      renderHistoryRows(resultRows, matches)
    }
    searchField.oninput()
    searchField.focus()
  }

  function openFavorites() {
    closeMobileSidebar()
    openDialog(t('Favorites · liked replies', '즐겨찾기 · 좋아요 표시한 답변'))
    const likedTurns = state.history.filter(turn => turn.vote === 'funny')
    renderHistoryRows(dialogOptions, likedTurns)
  }

  function startFreshChat(temporary = false) {
    if (state.busy) return
    state.temporary = temporary
    state.chatId = createId()
    state.recentSendTimes = []
    state.pendingTriggerMoodId = null
    state.chat = []
    input.value = ''
    state.longDraft = false
    closeMobileSidebar()
    changeMood('unemployed')
    render()
    input.focus()
  }

  function openSavedChat(turn) {
    if (state.busy) return
    // A saved chat continues like a new one: with Claude when the server is
    // ready, sending its own earlier Claude exchanges as context.
    state.temporary = false
    state.chatId = turn.chatId
    state.chat = state.history.filter(saved => saved.chatId === turn.chatId).reverse()
    state.recentSendTimes = []
    state.pendingTriggerMoodId = null
    state.personaId = turn.personaId
    input.value = ''
    changeMood(turn.moodId)
    render()
    dialog.close()
    closeMobileSidebar()
    scrollThreadToBottom()
  }

  function openSettings() {
    closeMobileSidebar()
    openDialog(t('Settings', '설정'))
    addAccountOptions()
    createButton(dialogOptions, 'system', t('Appearance', '테마'), openAppearanceMenu)
    createButton(dialogOptions, 'tune', t('Change language', '언어 변경'), () => {
      dialog.close()
      toggleLanguage()
    })
    createButton(dialogOptions, 'face', t('How it works', '작동 원리'), () => {
      dialog.close()
      openAbout()
    })
    if (serverTakesUsageStats()) {
      createButton(dialogOptions, 'grid', usageStatsLabel(), switchUsageStats)
    }
    const clearLabel = t('Clear history and favorites', '기록 및 즐겨찾기 삭제')
    createButton(dialogOptions, 'clock', clearLabel, clearHistory)
  }

  function usageStatsLabel() {
    if (tracker.browserAsksNotToTrack) {
      return t('Usage stats: off (browser setting)', '사용 통계: 꺼짐(브라우저 설정)')
    }
    return tracker.isTurnedOff()
      ? t('Usage stats: off', '사용 통계: 꺼짐')
      : t('Usage stats: on', '사용 통계: 켜짐')
  }

  function switchUsageStats() {
    dialog.close()
    if (tracker.browserAsksNotToTrack) {
      notify(t('Your browser asks sites not to track, so usage stats stay off.',
        '브라우저가 추적하지 말라고 요청해서 사용 통계는 계속 꺼져 있어.'))
      return
    }
    const turnOn = tracker.isTurnedOff()
    tracker.setTurnedOn(turnOn)
    const turnedOnMessage = t('Usage stats on. Still never your words.',
      '사용 통계를 켰어. 네가 쓴 말은 여전히 안 보내.')
    const turnedOffMessage = t('Usage stats off. Nothing more is sent.',
      '사용 통계를 껐어. 이제 아무것도 안 보내.')
    notify(turnOn ? turnedOnMessage : turnedOffMessage)
  }

  // ---- Login ---------------------------------------------------------------

  // Asks the app server, at start, who is logged in. A return from the login
  // pages carries ?login=ok or ?login=failed, and one from Stripe's payment
  // page ?credits=success or ?credits=cancelled; each is shown once and then
  // taken out of the address.
  async function checkAccount() {
    if (!account) return
    const query = new URLSearchParams(window.location.search)
    const loginResult = query.get('login')
    const purchaseResult = query.get('credits')
    if (loginResult || purchaseResult) {
      window.history.replaceState(null, '', window.location.pathname)
    }
    await loadAccount()
    // Before trackLanding, which rewrites the address and so drops the #ask.
    prefillSharedQuestion()
    trackLanding({ isReturnFromLoginOrPayment: Boolean(loginResult || purchaseResult) })

    if (loginResult === 'ok' && state.account.status === 'signed_in') {
      trackUsage('login_completed', {})
      notify(t('Logged in. Still unemployed.', '로그인 완료. 여전히 백수야.'))
    } else if (loginResult === 'ok' || loginResult === 'failed') {
      notify(t(
        "Login didn't work. Open the link in the browser you asked from, or try again.",
        '로그인이 안 됐어. 링크를 요청한 브라우저에서 열거나 다시 해 봐.'
      ), TIMING.errorToastMs)
    }
    if (purchaseResult === 'success') {
      notify(t('Payment received. Your credits show up in a few seconds.',
        '결제 완료. 크레딧은 몇 초 안에 들어와.'), TIMING.errorToastMs)
      setTimeout(refreshAccount, TIMING.creditsRefreshMs)
    } else if (purchaseResult === 'cancelled') {
      trackUsage('checkout_cancelled', {})
      notify(t('Payment cancelled. Nothing was charged.', '결제를 취소했어. 청구된 건 없어.'))
    }
    render()
    if (state.account.status === 'signed_in') await syncHistory()
  }

  // Once per page load: joins the account's saved turns with this device's,
  // then uploads the turns only this device had. Turns this device saved in
  // another account are removed first, so they are neither shown nor uploaded.
  async function syncHistory() {
    const accountKey = await accountKeyFor(state.account.email)
    const storedSync = loadAccountSync(storage)
    const isSameAccount = storedSync?.accountKey === accountKey
    if (storedSync && !isSameAccount) {
      state.history = state.history
        .filter(turn => !storedSync.turnIds.has(turn.turnId))
      save()
      refresh()
    }
    const syncedTurnIds = isSameAccount ? storedSync.turnIds : new Set()
    state.accountSync = { accountKey, turnIds: syncedTurnIds }
    // Taken now: a turn uploaded while the history is on its way is missing
    // from that older answer, and must not count as deleted elsewhere.
    const syncedBeforeFetch = new Set(syncedTurnIds)

    const accountTurns = await account.fetchHistory()
    if (!accountTurns) return
    const { turns, localOnlyTurns } =
      mergeSavedTurns(state.history, accountTurns, createId, syncedBeforeFetch)
    state.history = turns
    const localOnlyTurnIds = new Set(localOnlyTurns.map(turn => turn.turnId))
    const accountTurnIds = turns
      .map(turn => turn.turnId)
      .filter(turnId => !localOnlyTurnIds.has(turnId))
    const uploadedMeanwhile = state.accountSync.turnIds
    state.accountSync.turnIds = new Set([...accountTurnIds, ...uploadedMeanwhile])
    save()
    saveSyncedTurns()
    refresh()
    if (localOnlyTurns.length > 0) uploadTurns(localOnlyTurns)
  }

  // A logged-in user's saved turns go to the account too. A new turn whose
  // upload failed goes up at the next page load; a failed vote change does
  // not. The chat does not wait for the result.
  function uploadTurns(turns) {
    if (state.account.status !== 'signed_in') return
    const accountKey = state.accountSync?.accountKey
    account.saveHistory(turns).then(saved => {
      if (saved && accountKey) rememberSyncedTurns(accountKey, turns)
    })
  }

  function rememberSyncedTurns(accountKey, turns) {
    // The user may have logged out while the upload was on its way.
    if (state.accountSync?.accountKey !== accountKey) return
    for (const turn of turns) state.accountSync.turnIds.add(turn.turnId)
    saveSyncedTurns()
  }

  // Keeps only ids of turns this device still has, so the list stays short.
  function saveSyncedTurns() {
    const savedTurnIds = new Set(state.history.map(turn => turn.turnId))
    const syncedTurnIds = [...state.accountSync.turnIds]
      .filter(turnId => savedTurnIds.has(turnId))
    state.accountSync.turnIds = new Set(syncedTurnIds)
    saveAccountSync(storage, state.accountSync)
  }

  async function loadAccount() {
    const answer = await account.fetchAccount()
    if (!answer?.login) {
      state.account = loggedOutAccount('unavailable')
    } else if (answer.email) {
      const { email, creditsNanoUsd, creditsForSale } = answer
      state.account = { status: 'signed_in', email, creditsNanoUsd, creditsForSale }
    } else {
      state.account = loggedOutAccount('signed_out', answer.creditsForSale)
    }
  }

  async function refreshAccount() {
    await loadAccount()
    renderAccount()
  }

  // The sidebar's account row: avatar letter and plan or credit balance.
  function renderAccount() {
    $('#plan').textContent = planLabel()
    $('#settings .avatar').textContent = accountInitial()
  }

  function loggedOutAccount(status, creditsForSale = false) {
    return { status, email: null, creditsNanoUsd: null, creditsForSale }
  }

  // A logged-in user sees the credit balance, in whole cents rounded down.
  function planLabel() {
    if (state.account.status !== 'signed_in') return t('Free plan', '무료 플랜')
    const cents = Math.max(0, Math.floor((state.account.creditsNanoUsd ?? 0) / 1e7))
    const dollars = (cents / 100).toFixed(2)
    return t('Credits $' + dollars, '크레딧 $' + dollars)
  }

  function accountInitial() {
    const { status, email } = state.account
    return status === 'signed_in' ? email[0].toUpperCase() : 'U'
  }

  function addAccountOptions() {
    const { status, email } = state.account
    if (status === 'signed_out') {
      createButton(dialogOptions, 'face', t('Log in', '로그인'), openLoginDialog)
    }
    if (status === 'signed_in') {
      const loggedInAs = document.createElement('p')
      loggedInAs.textContent = t('Logged in as ', '로그인 계정: ') + email
      dialogOptions.append(loggedInAs)
      if (state.account.creditsForSale) {
        createButton(dialogOptions, 'cash', t('Add $5 of credits', '크레딧 $5 충전하기'),
          buyCredits)
        // Shown before paying, and again on Stripe's page (billing.js).
        const noRefunds = document.createElement('p')
        noRefunds.textContent = t("No refunds. Ever. We're unemployed, not a bank.",
          '환불? 그런 거 없어. 우린 백수야. 결제하면 환불 안 돼.')
        dialogOptions.append(noRefunds)
      }
      createButton(dialogOptions, 'face', t('Log out', '로그아웃'), logOutOfAccount)
    }
  }

  // Opens Stripe's payment page. The credits are added by Stripe's webhook,
  // not by this page.
  async function buyCredits() {
    if (checkoutPending) return
    checkoutPending = true
    const result = await account.startCheckout()
    checkoutPending = false
    if (result.url) {
      trackUsage('checkout_started', {})
      tracker.flush({ keepalive: true })
      window.location.assign(result.url)
      return
    }
    dialog.close()
    notify(checkoutErrorMessage(result.code), TIMING.errorToastMs)
  }

  function checkoutErrorMessage(code) {
    if (code === 'login_required') {
      return t('Log in again to buy credits.', '크레딧을 사려면 다시 로그인해 줘.')
    }
    if (code === 'rate_limited') {
      return t('Too many payment pages right now. Try again in a minute.',
        '지금 결제 요청이 너무 많아. 1분 뒤에 다시 해 봐.')
    }
    return t("Couldn't open the payment page. Try again later.",
      '결제 페이지를 못 열었어. 나중에 다시 해 봐.')
  }

  function openLoginDialog() {
    openDialog(t('Log in', '로그인'))
    const note = document.createElement('p')
    note.textContent = t(
      "Logging in won't make me work harder. Logged in, your last 60 chats " +
        '(never temporary ones) are also saved to your account, including the ' +
        "ones on this device, so your other devices show them. We keep your " +
        'email address to log you in. Clearing history deletes your chats ' +
        'everywhere.',
      '로그인한다고 내가 더 열심히 일하진 않아. 로그인하면 최근 대화 60개(임시 ' +
        '채팅은 빼고)를 이 기기 것까지 계정에도 저장해서 다른 기기에서도 보여. ' +
        '이메일 주소는 로그인용으로 보관해. 기록을 지우면 모든 곳에서 지워져.'
    )
    dialogOptions.append(note)
    const googleButton = createButton(
      dialogOptions, null, t('Continue with Google', 'Google로 계속하기'),
      () => {
        trackUsage('login_started', { method: 'google' })
        tracker.flush({ keepalive: true })
        window.location.assign(GOOGLE_LOGIN_PATH)
      }
    )
    googleButton.className = 'orange'
    const emailField = document.createElement('input')
    emailField.type = 'email'
    emailField.maxLength = MAX_EMAIL_LENGTH
    emailField.autocomplete = 'email'
    emailField.placeholder = t('Email address', '이메일 주소')
    emailField.ariaLabel = emailField.placeholder
    emailField.onkeydown = event => {
      if (event.key === 'Enter') requestLoginLink(emailField.value)
    }
    dialogOptions.append(emailField)
    createButton(dialogOptions, 'up', t('Email me a login link', '로그인 링크 받기'),
      () => requestLoginLink(emailField.value))
  }

  async function requestLoginLink(email) {
    if (loginLinkPending) return
    loginLinkPending = true
    const result = await account.sendLoginLink(email.trim())
    loginLinkPending = false
    if (result === 'sent') trackUsage('login_started', { method: 'email' })
    notify(loginLinkMessage(result), TIMING.errorToastMs)
    if (result === 'sent') dialog.close()
  }

  function loginLinkMessage(result) {
    if (result === 'sent') {
      return t('Check your inbox. Open the link in this browser within an hour.',
        '메일함 확인해 봐. 링크는 1시간 안에 이 브라우저에서 열어.')
    }
    if (result === 'invalid_email') {
      return t("That doesn't look like an email address.", '이메일 주소 같지가 않은데.')
    }
    if (result === 'rate_limited') {
      return t('Too many login emails right now. Try again in a minute.',
        '지금 로그인 메일 요청이 너무 많아. 1분 뒤에 다시 해 봐.')
    }
    return t("Couldn't send the email. Try again later.", '메일을 못 보냈어. 나중에 다시 해 봐.')
  }

  // The account's turns leave this device on logout; they stay in the
  // account. Whoever logs in here next can neither see nor upload them.
  async function logOutOfAccount() {
    dialog.close()
    // Turns whose upload failed get one more try before they leave. If that
    // fails too, the user stays logged in rather than lose them.
    const syncedTurnIds = state.accountSync?.turnIds ?? new Set()
    const unsyncedTurns = state.history.filter(turn => !syncedTurnIds.has(turn.turnId))
    if (unsyncedTurns.length > 0 && !await account.saveHistory(unsyncedTurns)) {
      notify(t(
        "Some chats aren't in your account yet, so you're still logged in. Try again.",
        '아직 계정에 안 올라간 대화가 있어서 로그아웃 안 했어. 다시 해 봐.'
      ), TIMING.errorToastMs)
      return
    }
    const loggedOut = await account.logOut()
    if (!loggedOut) {
      notify(t("Couldn't log out. Try again.", '로그아웃이 안 됐어. 다시 해 봐.'),
        TIMING.errorToastMs)
      return
    }
    state.account = loggedOutAccount('signed_out', state.account.creditsForSale)
    state.history = []
    state.accountSync = null
    save()
    removeAccountSync(storage)
    startFreshChat()
    notify(t('Logged out. Your chats stay in your account.',
      '로그아웃했어. 대화는 계정에 남아 있어.'))
    render()
  }

  // ---- Claude chat ---------------------------------------------------------

  // Once the app server says it is ready, every chat uses Claude except a
  // temporary chat and the chat "Back to local" opened.
  function isClaudeChat() {
    return state.claudeStatus === 'ready' && !state.temporary &&
      state.localChatId !== state.chatId
  }

  // Asks the app server once, at start, whether it has a key; this check
  // does not call Anthropic. Until it answers, and when it is not ready, chats
  // stay local.
  async function checkClaudeStatus() {
    if (!claude) return
    state.claudeStatus = await claude.fetchStatus()
    if (state.claudeStatus !== 'ready') {
      notify(claudeOffMessage(state.claudeStatus), TIMING.errorToastMs)
    }
    render()
  }

  function claudeOffMessage(claudeStatus) {
    if (claudeStatus === 'not_configured') {
      return t('The app server has no Claude key, so replies stay local.',
        '앱 서버에 Claude 키가 없어서 로컬 답변을 써.')
    }
    return t('Claude is unavailable. Replies stay local.',
      'Claude 연결이 안 돼서 로컬 답변을 써.')
  }

  // "Back to local": a new chat that stays local even when Claude is ready.
  function startLocalChat() {
    if (state.busy) return
    startFreshChat()
    state.localChatId = state.chatId
    renderChatMode()
  }

  async function clearHistory() {
    if (state.busy) return
    const signedIn = state.account.status === 'signed_in'
    const question = signedIn
      ? t('Delete your chats and ratings on this device and in your account?',
        '이 기기와 계정에 있는 대화와 평가를 지울까?')
      : t('Delete your local chats and ratings?', '기기의 대화와 평가를 지울까?')
    if (!window.confirm(question)) return
    state.history = []
    save()
    if (state.accountSync) saveSyncedTurns()
    removeLegacyHistory(storage)
    eventLog.clear()
    startFreshChat()
    dialog.close()
    if (signedIn && !await account.clearSavedHistory()) {
      notify(t("Your account's chats could not be deleted. Try again.",
        '계정에 있는 대화는 못 지웠어. 다시 해 봐.'), TIMING.errorToastMs)
    }
  }

  function surpriseMe() {
    const prompts = t(
      [
        'What is the meaning of life?', 'Can you make me rich?', 'Do my homework',
        'How do I fix this bug?', 'Please write my resume',
        'What should I eat tonight?', 'Is my ex thinking about me?',
        'Why is my code broken???'
      ],
      [
        '인생의 의미가 뭐야?', '부자 되게 해줘', '숙제 좀 해줘', '버그 고쳐줘',
        '이력서 써주세요', '저녁 뭐 먹지?', '전 애인한테 연락할까?', '코드 왜 이래???'
      ]
    ).filter(prompt => prompt !== input.value)
    input.value = prompts[Math.floor(Math.random() * prompts.length)]
    resizeInput()
    input.focus()
  }

  function openChatOptions() {
    openDialog(t('Chat options', '채팅 옵션'))
    const temporaryLabel = state.temporary
      ? t('Exit temporary chat', '임시 채팅 종료')
      : t('Start temporary chat', '임시 채팅 시작')
    const options = [
      { iconName: 'dice', label: t('Surprise me', '랜덤 질문'), action: surpriseMe },
      {
        iconName: 'tune',
        label: t('Change personality', '캐릭터 변경'),
        action: openPersonaMenu
      },
      { iconName: 'face', label: t('Switch GPT', 'GPT 바꾸기'), action: openNameMenu },
      {
        iconName: 'temp',
        label: temporaryLabel,
        action: () => startFreshChat(!state.temporary)
      }
    ]
    for (const option of options) {
      createButton(dialogOptions, option.iconName, option.label, () => {
        dialog.close()
        option.action()
      })
    }
  }

  function openSidebar() {
    if (window.innerWidth <= MOBILE_MAX_WIDTH) document.body.classList.add('mobile')
    else document.body.classList.remove('closed')
  }

  function closeSidebar() {
    if (window.innerWidth <= MOBILE_MAX_WIDTH) closeMobileSidebar()
    else document.body.classList.add('closed')
  }

  // ---- Sending -------------------------------------------------------------

  // retryOfTurnId is the turn whose "Try again" button was pressed, if any.
  async function submit(prompt, personaId, retryOfTurnId = null) {
    if (state.busy || !prompt) return
    // Serious mode comes first: an urgent message never goes to any model.
    const urgent = isUrgentMessage(prompt)
    const useClaude = !urgent && isClaudeChat()
    // Taken before this turn joins the chat, so it is not its own context.
    const claudeContext = useClaude ? prepareClaudeContext(prompt, retryOfTurnId) : null
    if (claudeContext?.blockedReason) {
      notify(t('That reply can no longer be retried.', '그 답변은 이제 다시 받을 수 없어.'))
      return
    }
    const stateBeforeSend = snapshotSendState()
    state.busy = true
    state.longDraft = false
    const isRetry = retryOfTurnId !== null
    if (!isRetry) input.value = ''
    const submittedAt = now()

    const localLanguage = containsHangul(prompt) || state.koreanUi ? 'ko' : 'en'
    const language = claudeContext ? claudeContext.languageHint : localLanguage
    const turn = createTurn({ prompt, personaId, language, retryOfTurnId })
    let moodSource = null
    if (urgent) {
      turn.generator = 'serious'
      showMood(SERIOUS_MOOD_ID)
    } else {
      moodSource = showMoodForSend(prompt, isRetry)
    }
    // Any send uses up a pending trigger, even when another rule won.
    state.pendingTriggerMoodId = null
    turn.moodId = state.currentMoodId
    state.chat.push(turn)
    state.chat = state.chat.slice(-CHAT_LIMIT)
    refresh()
    scrollThreadToBottom()

    const generation = { moodSource, submittedAt }
    try {
      if (claudeContext) {
        const { messages } = claudeContext
        await answerWithClaude(turn, messages, generation, stateBeforeSend)
      } else {
        await answerLocally(turn, urgent, generation)
      }
    } finally {
      state.busy = false
      refresh()
      scrollThreadToBottom()
      resetIdleTimer()
    }
  }

  // The on-device model for English, otherwise a scripted line.
  async function answerLocally(turn, urgent, generation) {
    // The model is tried only for English, alongside the display delay.
    const modelAttempt =
      !urgent && turn.language === 'en' ? askModelWithTimeout(turn) : null
    const [modelResult] = await Promise.all([modelAttempt, wait(TIMING.displayDelayMs)])
    const modelReply = modelResult?.modelReply
    const modelOutcome = modelResult?.modelOutcome ?? 'not_tried'

    let rankedCandidates = []
    if (urgent || modelReply === PASS_SIGNAL) {
      showSeriousReply(turn)
    } else if (modelReply) {
      turn.generator = 'model'
      turn.reply = modelReply
    } else {
      rankedCandidates = rankScriptedRepliesFor(turn)
      turn.generator = 'scripted'
      turn.reply = rankedCandidates[0].text
      turn.jokeId = rankedCandidates[0].jokeId
    }
    finishTurn(turn, { ...generation, modelOutcome, rankedCandidates })
  }

  // One request and no automatic retry. A failure shows no made-up reply: the
  // chat, the draft and the name state go back to how they were before.
  async function answerWithClaude(turn, messages, generation, stateBeforeSend) {
    const chatRequest = {
      personaId: turn.personaId,
      moodId: turn.moodId,
      languageHint: turn.language,
      messages,
      // Ties the request's cost to this chat on the server. Never any text.
      chatId: turn.chatId,
      turnId: turn.turnId
    }
    const claudeAnswer = askClaude(chatRequest)
    const [answer] = await Promise.all([claudeAnswer, wait(TIMING.displayDelayMs)])
    // Leaving the chat is blocked while a send runs. If it changed anyway, a
    // late answer is dropped rather than shown in another chat.
    if (!isClaudeChat() || state.chatId !== turn.chatId) return

    if (answer.status === 'replied') {
      turn.generator = 'claude'
      turn.reply = answer.reply
      // Present when the reply was paid with credits.
      if (answer.creditsNanoUsd !== undefined) {
        state.account.creditsNanoUsd = answer.creditsNanoUsd
        renderAccount()
      }
      finishTurn(turn, {
        ...generation,
        modelOutcome: 'replied',
        generatorVersion: answer.generatorVersion
      })
    } else if (answer.status === 'serious') {
      // PASS, an urgent reply, or urgent input caught by the server.
      showSeriousReply(turn)
      finishTurn(turn, { ...generation, modelOutcome: 'replied' })
    } else if (Object.hasOwn(LOCAL_FALLBACK_REASONS, answer.code)) {
      // No free reply and nothing to pay with, or Claude is off for the site:
      // this and every later reply until a reload is local, like a chat
      // without Claude, and the reply is marked as scripted.
      const fallbackReason = LOCAL_FALLBACK_REASONS[answer.code]
      state.claudeStatus = 'free_limit'
      renderChatMode()
      if (answer.code === 'free_limit') {
        trackUsage('free_limit_reached', {}, { chatId: turn.chatId })
      }
      await answerLocally(turn, false, { ...generation, fallbackReason })
      notify(localFallbackMessage(answer.code), TIMING.errorToastMs)
    } else {
      trackUsage('reply_failed', {
        turnNumber: questionNumber(turn, state.history),
        errorCode: answer.code,
        responseLatencyMs: latencySince(generation.submittedAt)
      }, { chatId: turn.chatId })
      restoreSendState(stateBeforeSend)
      notify(claudeErrorMessage(answer.code), TIMING.errorToastMs)
    }
  }

  async function askClaude(chatRequest) {
    try {
      return await claude.requestReply(chatRequest)
    } catch {
      return { status: 'error', code: 'network' }
    }
  }

  function prepareClaudeContext(prompt, retryOfTurnId) {
    const context = buildClaudeMessages({
      chatTurns: state.chat,
      chatId: state.chatId,
      prompt,
      retryOfTurnId
    })
    if (context.blockedReason) return context
    const languageHint = chooseLanguageHint({
      prompt,
      contextTurns: context.contextTurns,
      uiLanguage: state.koreanUi ? 'ko' : 'en'
    })
    return { messages: context.messages, languageHint }
  }

  function showSeriousReply(turn) {
    turn.generator = 'serious'
    turn.moodId = SERIOUS_MOOD_ID
    turn.reply = SERIOUS_REPLY[turn.language]
    showMood(SERIOUS_MOOD_ID)
  }

  // Saves a finished turn, unless it is temporary or serious, and logs it.
  function finishTurn(turn, generation) {
    turn.createdAt = new Date(now()).toISOString()
    // A serious exchange is shown but never saved. Earlier turns stay saved.
    if (!state.temporary && turn.generator !== 'serious') {
      state.history.unshift(turn)
      state.history.length = Math.min(state.history.length, HISTORY_LIMIT)
      save()
      uploadTurns([turn])
    }
    const shownGeneration = {
      ...generation,
      responseLatencyMs: now() - generation.submittedAt
    }
    recordReplyShown(turn, shownGeneration)
    trackReply(turn, shownGeneration)
  }

  // What a send changes before its reply arrives, so a failed Claude request
  // can undo it: the chat (the new turn, and an old turn the chat limit
  // dropped), the draft, and the name state (a used-up trigger, the
  // rapid-send count and the name shown).
  function snapshotSendState() {
    return {
      chat: [...state.chat],
      draft: input.value,
      longDraft: state.longDraft,
      pendingTriggerMoodId: state.pendingTriggerMoodId,
      recentSendTimes: state.recentSendTimes,
      currentMoodId: state.currentMoodId
    }
  }

  function restoreSendState(snapshot) {
    state.chat = snapshot.chat
    state.pendingTriggerMoodId = snapshot.pendingTriggerMoodId
    state.recentSendTimes = snapshot.recentSendTimes
    showMood(snapshot.currentMoodId)
    // Text typed while waiting is kept; an empty box gets the sent text back.
    if (input.value === '') {
      input.value = snapshot.draft
      state.longDraft = snapshot.longDraft
    }
  }

  function localFallbackMessage(code) {
    if (code === 'free_budget') {
      return t(
        "Today's free Claude replies for everyone are used up, so replies are " +
          'written jokes until midnight UTC. Your credits were not used.',
        '오늘 모두에게 주는 무료 Claude 답변이 다 떨어져서 UTC 자정까지는 미리 쓴 ' +
          '농담으로 답해. 크레딧은 안 썼어.'
      )
    }
    if (code === 'budget_exhausted' || code === 'claude_paused') {
      return t('Claude is off for now, so replies are written jokes.',
        'Claude가 지금 쉬는 중이라 미리 쓴 농담으로 답해.')
    }
    return freeLimitMessage()
  }

  function freeLimitMessage() {
    const { status, creditsForSale } = state.account
    const usedUp = t(
      'Free Claude replies are used up for today, so replies are local. ',
      '오늘 무료 Claude 답변을 다 써서 로컬 답변으로 바꿨어. '
    )
    if (creditsForSale && status === 'signed_in') {
      return usedUp + t('Add credits in Settings to keep Claude.',
        '설정에서 크레딧을 충전하면 Claude를 계속 쓸 수 있어.')
    }
    if (creditsForSale && status === 'signed_out') {
      return usedUp + t('Log in and add credits in Settings to keep Claude.',
        '설정에서 로그인하고 크레딧을 충전하면 Claude를 계속 쓸 수 있어.')
    }
    return usedUp + t('They come back at midnight UTC.',
      '매일 UTC 자정(한국 시간 오전 9시)에 다시 채워져.')
  }

  function claudeErrorMessage(code) {
    if (code === 'not_configured') {
      return t('The app server has no Claude key.', '앱 서버에 Claude 키가 없어.')
    }
    if (code === 'auth') {
      return t('Claude rejected the server’s key.', 'Claude가 서버 키를 거부했어.')
    }
    if (code === 'daily_limit') return t('Beta quota unavailable. Try later.', '베타 한도를 사용할 수 없어. 나중에 다시 시도해 줘.')
    if (code === 'quota_unavailable') {
      return t('Could not check your free replies. Try again.',
        '무료 답변 횟수를 확인하지 못했어. 다시 보내 봐.')
    }
    if (code === 'invite_required') return t('Session ended. Reload to sign in.', '세션이 끝났어. 새로고침 후 다시 입장해 줘.')
    if (code === 'rate_limited' || code === 'busy') {
      return t('Too many requests. Try again in a minute.', '요청이 너무 많아. 잠시 후 다시 보내.')
    }
    if (code === 'timeout') {
      return t('Claude took too long, so it was cancelled.', 'Claude가 너무 늦어서 취소했어.')
    }
    if (code === 'refused') {
      return t('Claude would not answer this one.', 'Claude가 이 요청에는 답하지 않았어.')
    }
    if (code === 'truncated') {
      return t('The reply was cut off, so it was dropped.', '답이 중간에 잘려서 버렸어.')
    }
    const unavailableCodes = ['overloaded', 'upstream_unavailable', 'network']
    if (unavailableCodes.includes(code)) {
      return t('Claude is not answering right now.', 'Claude가 지금 응답하지 않아.')
    }
    return t('Claude’s reply could not be used.', 'Claude 답을 쓸 수 없었어.')
  }

  // Fields match storage v2. The reply fields are filled in when it is ready.
  function createTurn({ prompt, personaId, language, retryOfTurnId }) {
    return {
      turnId: createId(),
      chatId: state.chatId,
      createdAt: null,
      language,
      personaId,
      moodId: state.currentMoodId,
      prompt,
      reply: null,
      generator: null,
      jokeId: null,
      retryOfTurnId,
      vote: null
    }
  }

  // Shows the name for this send and returns where it came from, for the log.
  function showMoodForSend(prompt, isRetry) {
    const pendingTriggerMoodId = state.pendingTriggerMoodId
    const decidedMoodId = decideNextMood(prompt, isRetry)
    changeMood(decidedMoodId)
    if (state.pinnedMoodId) return 'pinned'
    if (isRetry) return 'retry'
    if (pendingTriggerMoodId && decidedMoodId === pendingTriggerMoodId) return 'trigger'
    return decidedMoodId === 'unemployed' ? 'default' : 'rule'
  }

  // Resolves with the model's reply and what happened. The timeout also aborts
  // generation so a late model never keeps running.
  function askModelWithTimeout(turn) {
    const abortController = new AbortController()
    let timeoutId
    const timeout = new Promise(resolve => {
      timeoutId = setTimeout(() => {
        abortController.abort()
        resolve({ modelReply: undefined, modelOutcome: 'timeout' })
      }, TIMING.modelTimeoutMs)
    })
    const modelAnswer = askModel(turn, abortController.signal)
      .then(modelReply => ({
        modelReply,
        modelOutcome: modelReply ? 'replied' : 'no_reply'
      }))
      .finally(() => clearTimeout(timeoutId))
    return Promise.race([modelAnswer, timeout])
  }

  function askModel(turn, signal) {
    const recentSavedTurns = state.history.slice(0, RECENT_MODEL_REPLY_COUNT)
    return askBrowserModel({
      languageModelApi: window.LanguageModel,
      prompt: turn.prompt,
      personaRole: personaById(turn.personaId).modelRole,
      moodName: moodById(turn.moodId).name,
      recentReplies: recentSavedTurns.map(saved => saved.reply),
      signal
    })
  }

  function rankScriptedRepliesFor(turn) {
    // In a temporary chat nothing is saved, so the chat itself is the history.
    const replySource = state.temporary ? state.chat.slice().reverse() : state.history
    const recentPersonaJokeIds = replySource
      .filter(saved => saved.personaId === turn.personaId)
      .slice(0, RECENT_PERSONA_REPLY_COUNT)
      .map(saved => saved.jokeId)
    // The chat already ends with this turn, which has no reply yet.
    const earlierTurns = state.chat.slice(0, -1)
    const recentChatTurns = state.chat.slice(-RECENT_CHAT_REPLY_COUNT)
    return rankScriptedReplies({
      prompt: turn.prompt,
      moodId: turn.moodId,
      personaId: turn.personaId,
      language: turn.language,
      earlierPrompts: earlierTurns.map(saved => saved.prompt),
      recentChatJokeIds: recentChatTurns.map(saved => saved.jokeId),
      recentPersonaJokeIds
    })
  }

  // ---- Usage stats ---------------------------------------------------------

  // Only the hosted app, whose server has login, takes usage stats, and
  // nothing is counted in a temporary chat.
  function serverTakesUsageStats() {
    return isHostedApp()
  }

  // The hosted app's server has login; a local server does not.
  function isHostedApp() {
    return ['signed_in', 'signed_out'].includes(state.account.status)
  }

  function trackUsage(eventType, properties, { chatId = null, turnId = null } = {}) {
    if (!serverTakesUsageStats() || state.temporary) return
    tracker.track(eventType, { chatId, turnId, uiLanguage: uiLanguage(), properties })
  }

  // Like the local event log, only saved turns are counted, so never a
  // serious-mode exchange.
  function trackTurn(eventType, turn, properties) {
    if (!state.history.includes(turn)) return
    trackUsage(eventType, properties, { chatId: turn.chatId, turnId: turn.turnId })
  }

  // A return from the login or payment page is not a new arrival, so its
  // referrer (Google, Supabase or Stripe) is not counted as a source. UTM
  // words are taken out of the address once read.
  function trackLanding({ isReturnFromLoginOrPayment }) {
    if (!serverTakesUsageStats()) return
    const campaign = readCampaign(window.location.search)
    const campaignDetails = readCampaignDetails(window.location.search)
    const referrerHost = isReturnFromLoginOrPayment
      ? null
      : readReferrerHost(document.referrer, window.location.hostname)
    // "Ask it yourself" on a share page: the visit came through that share.
    const shareId = readShareId(window.location.search)
    const shareProperties = shareId ? { shareId, page: 'app' } : {}
    trackUsage('landing_viewed',
      { referrerHost, ...campaign, ...campaignDetails, ...shareProperties })
    removeCampaignFromAddress()
  }

  // "Ask the same thing" on a share page links to /?s=<id>#ask=<question>.
  // The question goes into the box, unsent, and out of the address. The part
  // after # never reaches a server.
  function prefillSharedQuestion() {
    const hash = window.location.hash ?? ''
    if (!hash.startsWith('#ask=')) return
    let question = ''
    try {
      question = decodeURIComponent(hash.slice('#ask='.length))
    } catch {
      // A malformed address: nothing to fill in.
    }
    const query = window.location.search ?? ''
    window.history.replaceState(null, '', window.location.pathname + query)
    if (!question.trim() || input.value) return
    input.value = clipToLength(question, input.maxLength)
    resizeInput()
  }

  // At most maxLength UTF-16 units, as the textarea counts them, without
  // splitting a character in two.
  function clipToLength(text, maxLength) {
    let clipped = ''
    for (const character of text) {
      if (clipped.length + character.length > maxLength) break
      clipped += character
    }
    return clipped
  }

  function removeCampaignFromAddress() {
    const query = new URLSearchParams(window.location.search)
    const campaignNames = [...query.keys()].filter(name =>
      name.startsWith('utm_') || CAMPAIGN_QUERY_NAMES.includes(name))
    if (campaignNames.length === 0) return
    campaignNames.forEach(name => query.delete(name))
    const remainingQuery = query.toString()
    const queryText = remainingQuery ? '?' + remainingQuery : ''
    window.history.replaceState(null, '', window.location.pathname + queryText)
  }

  // A shown, saved reply: the question, the reply and, for the first saved
  // turn of a chat or a "Try again", one more event.
  function trackReply(turn, generation) {
    if (!state.history.includes(turn)) return
    const savedTurnsBefore = state.history.slice(state.history.indexOf(turn) + 1)
    const isRetry = turn.retryOfTurnId !== null
    const turnNumber = questionNumber(turn, savedTurnsBefore)
    const isFirstTurnOfChat =
      !savedTurnsBefore.some(saved => saved.chatId === turn.chatId)
    if (isFirstTurnOfChat) {
      const chatMode = turn.generator === 'claude' ? 'claude' : 'local'
      trackTurn('conversation_started', turn, { chatMode })
    }
    trackTurn('message_sent', turn, {
      turnNumber,
      promptLength: Math.min(turn.prompt.length, MAX_COUNTED_PROMPT_LENGTH),
      language: turn.language,
      personaId: turn.personaId,
      isRetry
    })
    const isScripted = turn.generator === 'scripted'
    const { candidateIds, generatorVersion } = describeGeneration(turn, generation)
    const claudeVersion = turn.generator === 'claude' ? generatorVersion ?? '' : ''
    const [modelId = null, promptVersion = null] =
      claudeVersion ? claudeVersion.split('/') : []
    trackTurn('reply_received', turn, {
      turnNumber,
      responseSource: turn.generator,
      generatorVersion: generatorVersion ?? null,
      modelId,
      promptVersion,
      jokeId: turn.jokeId,
      personaId: turn.personaId,
      moodId: turn.moodId,
      moodSource: generation.moodSource ?? null,
      responseLatencyMs: latencySince(generation.submittedAt),
      fallbackReason: generation.fallbackReason ?? null,
      retryOfTurnId: turn.retryOfTurnId,
      candidateCount: candidateIds.length,
      // Same rule as the local log: only the scripted pick has a known chance.
      selectionProbability: isScripted ? 1 : null,
      rankingVersion: isScripted ? RANKING_POLICY_VERSION : null,
      contentVersion: isScripted ? CONTENT_VERSION : null
    })
    if (isRetry) {
      trackTurn('reply_regenerated', turn, {
        retryOfTurnId: turn.retryOfTurnId,
        responseSource: turn.generator
      })
    }
  }

  // Which question of its chat this is, counting each question once: a retry
  // gets the number of the question it asked again. Only saved turns count,
  // so in a chat longer than the saved history the numbers start later.
  function questionNumber(turn, savedTurnsBefore) {
    const earlierQuestions = savedTurnsBefore.filter(saved =>
      saved.chatId === turn.chatId && saved.retryOfTurnId === null)
    const isRetry = turn.retryOfTurnId !== null
    return Math.max(1, earlierQuestions.length + (isRetry ? 0 : 1))
  }

  function latencySince(submittedAt) {
    return Math.min(Math.max(0, now() - submittedAt), MAX_COUNTED_LATENCY_MS)
  }

  function voteEventType(vote) {
    if (vote === 'funny') return 'funny_vote'
    if (vote === 'meh') return 'meh_vote'
    return 'vote_removed'
  }

  // ---- Event log -----------------------------------------------------------

  // Only saved turns are logged. Temporary chats and serious-mode turns are
  // never saved, so they never produce events. Events carry ids, not text.
  function recordEvent(eventType, turn, details) {
    if (!state.history.includes(turn)) return
    eventLog.record(eventType, { chatId: turn.chatId, turnId: turn.turnId, ...details })
  }

  function recordReplyShown(turn, generation) {
    const { moodSource, modelOutcome, responseLatencyMs } = generation
    const isScripted = turn.generator === 'scripted'
    const { candidateIds, generatorVersion } = describeGeneration(turn, generation)
    recordEvent('reply_shown', turn, {
      context: {
        language: turn.language,
        personaId: turn.personaId,
        moodId: turn.moodId,
        moodSource,
        topicId: findTopic(turn.prompt)?.id ?? null,
        promptLengthBucket: describePromptLength(turn.prompt),
        retryOfTurnId: turn.retryOfTurnId
      },
      generator: turn.generator,
      generatorVersion,
      rankingPolicyVersion: isScripted ? RANKING_POLICY_VERSION : null,
      contentVersion: isScripted ? CONTENT_VERSION : null,
      candidateIds,
      selectedCandidateId: candidateIds[0],
      // The scripted ranking has no randomness, so its pick has probability 1.
      // The chance that a model (on-device or Claude) writes this exact reply
      // is unknown, so none is made up.
      selectionProbability: isScripted ? 1 : null,
      modelOutcome,
      responseLatencyMs
    })
  }

  // Scripted replies log every ranked candidate. A model reply is one
  // candidate; Claude's version names the model that answered and the prompt.
  function describeGeneration(turn, { rankedCandidates = [], generatorVersion }) {
    if (turn.generator === 'scripted') {
      return {
        candidateIds: rankedCandidates.map(candidate => candidate.jokeId),
        generatorVersion: SCRIPTED_GENERATOR_VERSION
      }
    }
    if (turn.generator === 'claude') {
      return { candidateIds: [CLAUDE_CANDIDATE_ID], generatorVersion }
    }
    return {
      candidateIds: [MODEL_CANDIDATE_ID],
      generatorVersion: MODEL_GENERATOR_VERSION
    }
  }

  // ---- Sharing -------------------------------------------------------------

  // Opening the dialog is only a click. Saving the PNG starts a download (the page
  // cannot see whether the file was kept), and a share counts as completed only
  // when the share sheet reports success.
  function openShareDialog(turn, trigger) {
    openDialog(t('Share this exchange', '이 대화 공유'))
    recordEvent('share_clicked', turn, { jokeId: turn.jokeId, trigger })
    trackTurn('share_clicked', turn, {
      jokeId: turn.jokeId,
      responseSource: turn.generator,
      trigger
    })
    const cardCanvas = drawShareCard({
      document,
      mascotCanvas,
      prompt: turn.prompt,
      reply: turn.reply,
      moodName: moodById(turn.moodId).name,
      personaName: personaLabel(turn.personaId),
      footerText: $('#about').textContent,
      dark: isDark()
    })
    const cardImage = document.createElement('img')
    cardImage.src = cardCanvas.toDataURL()
    cardImage.alt = turn.prompt + ' ' + turn.reply
    dialogOptions.append(cardImage)

    const downloadCard = () => {
      const downloadLink = document.createElement('a')
      downloadLink.href = cardImage.src
      downloadLink.download = 'artificial-incompetence.png'
      downloadLink.click()
      recordEvent('share_image_downloaded', turn, { jokeId: turn.jokeId })
      trackTurn('share_image_downloaded', turn, {
        jokeId: turn.jokeId,
        responseSource: turn.generator
      })
    }
    const saveLabel = t('Save PNG', 'PNG 저장')
    const saveButton = createButton(dialogOptions, 'share', saveLabel, downloadCard)
    saveButton.className = 'orange'

    cardCanvas.toBlob(blob => {
      if (!blob || !dialog.open || !cardImage.isConnected) return
      const files = [new window.File([blob], 'incompetence.png', { type: 'image/png' })]
      // The site's address goes along, marked so the visits it brings count.
      const siteOrigin = window.location?.origin
      const imageShare = siteOrigin
        ? { files, url: siteOrigin + '/?utm_source=share_image' }
        : { files }
      if (!window.navigator.canShare?.(imageShare)) return
      const shareImage = () => window.navigator.share(imageShare)
        .then(() => {
          recordEvent('share_completed', turn, {
            jokeId: turn.jokeId,
            method: 'web_share'
          })
          trackTurn('share_completed', turn, {
            jokeId: turn.jokeId,
            responseSource: turn.generator,
            method: 'web_share'
          })
        })
        // Cancelling the share sheet rejects; nothing was shared.
        .catch(() => {})
      createButton(dialogOptions, 'share', t('Share image', '이미지 공유'), shareImage)
    })
    // A link is public and stored on the server, so never for a temporary chat.
    if (sharing && isHostedApp() && state.history.includes(turn)) {
      createButton(dialogOptions, 'up', t('Share a link', '링크로 공유'),
        () => chooseShareScope(turn))
    }
  }

  // ---- Share links (docs/sharing.md) ---------------------------------------

  function chooseShareScope(turn) {
    openDialog(t('Share as a link', '링크로 공유'))
    createButton(dialogOptions, 'share', t('This reply', '이 답변만'),
      () => previewShareLink(turn, 'reply'))
    if (sharedChatTurns(turn).length > 1) {
      createButton(dialogOptions, 'share',
        t(`The whole chat (up to ${MAX_SHARED_TURNS})`,
          `대화 전체 (최대 ${MAX_SHARED_TURNS}개)`),
        () => previewShareLink(turn, 'chat'))
    }
  }

  // Exactly what the public page will show, before anything is sent.
  function previewShareLink(turn, scope) {
    const turns = scope === 'reply' ? [turn] : sharedChatTurns(turn)
    openDialog(t('Check before you share', '공유 전에 확인해 줘'))
    const preview = document.createElement('div')
    preview.className = 'share-preview'
    for (const sharedTurn of turns) {
      const question = document.createElement('p')
      question.className = 'question'
      question.textContent = sharedTurn.prompt
      const reply = document.createElement('p')
      reply.textContent = sharedTurn.reply
      preview.append(question, reply)
    }
    const note = document.createElement('p')
    note.textContent = t(
      `Anyone with the link can read this. It is not listed by search engines ` +
        `and is deleted after ${SHARE_LINK_DAYS} days; you can delete it sooner ` +
        'in this browser.',
      `링크를 가진 사람은 누구나 볼 수 있어. 검색에는 안 나오고 ${SHARE_LINK_DAYS}일 ` +
        '뒤 지워져. 그 전에 지우려면 이 브라우저에서 지우면 돼.'
    )
    dialogOptions.append(preview, note)
    const publishButton = createButton(dialogOptions, 'up',
      t('Create public link', '공개 링크 만들기'),
      () => createShareLinkFor(turn, scope, turns))
    publishButton.className = 'orange'
    createButton(dialogOptions, null, t('Back', '뒤로'), () => chooseShareScope(turn))
  }

  // The chat's saved turns up to this one, oldest first, at most
  // MAX_SHARED_TURNS. Serious-mode turns are never saved, so never shared.
  function sharedChatTurns(turn) {
    const savedTurns = state.history
      .filter(saved => saved.chatId === turn.chatId)
      .reverse()
    const upToTurn = savedTurns.slice(0, savedTurns.indexOf(turn) + 1)
    return upToTurn.slice(-MAX_SHARED_TURNS)
  }

  async function createShareLinkFor(turn, scope, turns) {
    if (shareLinkPending) return
    shareLinkPending = true
    const result = await sharing.createShareLink({
      scope,
      language: turn.language,
      turns: turns.map(({ prompt, reply, generator, personaId, moodId }) =>
        ({ prompt, reply, generator, personaId, moodId }))
    })
    shareLinkPending = false
    if (!result.url) {
      notify(shareLinkErrorMessage(result.code), TIMING.errorToastMs)
      return
    }
    rememberShareKey(storage, result, now())
    const turnFacts = { jokeId: turn.jokeId, responseSource: turn.generator }
    trackTurn('share_link_created', turn,
      { ...turnFacts, scope, turnCount: turns.length })
    showShareLink(turn, result, turnFacts)
  }

  // The new link with its own buttons. The share sheet opens from a click
  // here, not after the request: browsers allow it only right after a click.
  function showShareLink(turn, { shareId, url }, turnFacts) {
    openDialog(t('Your link', '공유 링크'))
    const link = document.createElement('a')
    link.href = url
    link.textContent = url
    dialogOptions.append(link)
    if (window.navigator.share) {
      const shareButton = createButton(dialogOptions, 'share', t('Share link', '링크 공유'),
        () => window.navigator.share({ url })
          .then(() => trackTurn('share_completed', turn,
            { ...turnFacts, method: 'link_share' }))
          // Cancelling the share sheet rejects; nothing was shared.
          .catch(() => {}))
      shareButton.className = 'orange'
    }
    createButton(dialogOptions, 'copy', t('Copy link', '링크 복사'), async () => {
      try {
        await window.navigator.clipboard.writeText(url)
        notify(t('Link copied.', '링크를 복사했어.'))
        trackTurn('share_link_copied', turn, turnFacts)
      } catch {
        notify(t('Copy the link above by hand.', '위 링크를 직접 복사해 줘.'))
      }
    })
    createButton(dialogOptions, null, t('Delete link', '링크 지우기'),
      () => deleteShareLinkFor(shareId))
  }

  async function deleteShareLinkFor(shareId) {
    const savedKey = findShareKey(storage, shareId, now())
    const deleted = savedKey
      ? await sharing.deleteShareLink(shareId, savedKey.deleteKey)
      : false
    if (!deleted) {
      notify(t("Couldn't delete the link. Try again.", '링크를 못 지웠어. 다시 해 봐.'),
        TIMING.errorToastMs)
      return
    }
    forgetShareKey(storage, shareId, now())
    dialog.close()
    notify(t('Link deleted.', '링크를 지웠어.'))
  }

  function shareLinkErrorMessage(code) {
    if (code === 'serious_content') {
      return t("This conversation can't be shared.", '이 대화는 공유할 수 없어.')
    }
    if (code === 'rate_limited') {
      return t('Too many links right now. Try again later.',
        '지금 링크를 너무 많이 만들었어. 나중에 다시 해 봐.')
    }
    return t("Couldn't make the link. Try again later.", '링크를 못 만들었어. 나중에 다시 해 봐.')
  }

  // ---- Wiring --------------------------------------------------------------

  drawMascot(mascotCanvas)

  // Write storage at once when loading converted v1 history or dropped turns
  // (unreadable ones, or serious exchanges saved by an older version), so they
  // do not stay on the device.
  if (isFromLegacy || removedTurnCount > 0) save()

  $('#close').onclick = () => dialog.close()
  dialog.onclick = event => {
    const bounds = dialog.getBoundingClientRect()
    const clickedBackdrop = event.target === dialog && (
      event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom
    )
    if (clickedBackdrop) dialog.close()
  }

  document.addEventListener('keydown', resetIdleTimer)
  document.addEventListener('pointerdown', resetIdleTimer)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && !state.busy) registerTrigger('afk')
    else resetIdleTimer()
    // The page may be closed next, so waiting usage stats go now.
    if (document.hidden) tracker.flush({ keepalive: true })
  })

  $('#theme').onclick = () => chooseAppearance(isDark() ? 'light' : 'dark')
  systemDarkQuery.addEventListener('change', applyAppearance)

  input.oninput = () => {
    if (input.value.length >= LONG_DRAFT_LENGTH) state.longDraft = true
    if (!input.value && state.longDraft) {
      state.longDraft = false
      registerTrigger('ghost')
    }
    resizeInput()
  }
  input.onkeydown = event => {
    const isComposing = event.isComposing || event.keyCode === 229
    if (event.key === 'Enter' && !event.shiftKey && !isComposing) {
      event.preventDefault()
      $('form').requestSubmit()
    }
  }
  $('form').onsubmit = event => {
    event.preventDefault()
    submit(input.value.trim(), state.personaId)
  }

  $('#lang').onclick = toggleLanguage
  $('#persona').onclick = openPersonaMenu
  $('#about').onclick = openAbout
  $('#model').onclick = openNameMenu
  $('#gallery').onclick = openNameMenu
  $('#open').onclick = openSidebar
  $('#collapse').onclick = closeSidebar
  $('#veil').onclick = closeMobileSidebar
  $('#search').onclick = openSearch
  $('#likes').onclick = openFavorites
  $('#brand').onclick = () => startFreshChat()
  $('#reset').onclick = () => startFreshChat()
  $('#temporary').onclick = () => startFreshChat(!state.temporary)
  $('#local').onclick = startLocalChat
  $('#settings').onclick = openSettings
  $('#topshare').onclick = () => {
    const latestShareableTurn = state.chat.findLast(isShareable)
    openShareDialog(latestShareableTurn, 'header_button')
  }
  $('#shuffle').onclick = surpriseMe
  $('#plus').onclick = openChatOptions

  render()
  resetIdleTimer()
  const claudeStatusChecked = checkClaudeStatus()
  const accountChecked = checkAccount()

  return { state, submit, claudeStatusChecked, accountChecked }
}
