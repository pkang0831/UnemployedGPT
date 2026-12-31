// Screen, state and event wiring. All mutable state lives inside startApp, and
// the browser is passed in, so tests can start isolated copies with fakes.

import { MOODS, PERSONAS, SERIOUS_REPLY } from './content.js'
import { decideMood } from './behavior.js'
import { isUrgentMessage } from './safety.js'
import { pickScriptedReply } from './humor.js'
import { askBrowserModel, PASS_SIGNAL } from './model.js'
import {
  loadSavedState,
  saveState,
  loadAppearance,
  saveAppearance,
  HISTORY_LIMIT
} from './storage.js'
import { normalizeForMatching } from './text.js'
import { icon } from './icons.js'
import { drawMascot } from './art.js'
import { drawShareCard } from './share-card.js'

export const TIMING = {
  displayDelayMs: 470,
  modelTimeoutMs: 4_200,
  idleMs: 30_000,
  toastMs: 2_200
}

const CHAT_LIMIT = 60
const LONG_DRAFT_LENGTH = 35
const MOBILE_MAX_WIDTH = 780 // keep in sync with the CSS media query
const RECENT_CHAT_REPLY_COUNT = 6
const RECENT_PERSONA_REPLY_COUNT = 12
const RECENT_MODEL_REPLY_COUNT = 8
// Syllables plus standalone consonants and vowels, so "ㅋㅋ" or "ㅠㅠ" count.
const HANGUL_PATTERN = /[가-힣ㄱ-ㅎㅏ-ㅣ]/
const IDEA_ICONS = ['book', 'cash', 'dev', 'heart']
// Serious mode overrides every personality setting: this name, a neutral icon.
const SERIOUS_MOOD_ID = 'unemployed'
const SERIOUS_ICON = 'face'

const moodIndexOf = moodId => MOODS.findIndex(mood => mood.id === moodId)

export function startApp({ document, window, storage, now, setTimeout, clearTimeout }) {
  const $ = selector => document.querySelector(selector)
  const input = $('textarea')
  const dialog = $('dialog')
  const dialogOptions = $('#options')
  const mascotCanvas = $('#art')
  const systemDarkQuery = window.matchMedia('(prefers-color-scheme: dark)')
  const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

  const { savedState, removedTurnCount } = loadSavedState(storage)
  const state = {
    koreanUi: savedState.ko,
    personaIndex: savedState.mode,
    history: savedState.list,
    chat: [],
    busy: false,
    currentMoodId: 'unemployed',
    pinnedMoodId: null,
    pendingTriggerMoodId: null,
    recentSendTimes: [],
    temporary: false,
    chatGroup: now(),
    longDraft: false,
    appearance: loadAppearance(storage)
  }
  let toastTimer
  let idleTimer

  // ---- Small helpers -------------------------------------------------------

  const t = (english, korean) => (state.koreanUi ? korean : english)
  const personaLabels = () =>
    PERSONAS.map(persona => t(persona.label.en, persona.label.ko))

  function save() {
    const saved = saveState(storage, {
      ko: state.koreanUi,
      mode: state.personaIndex,
      list: state.history
    })
    if (!saved) notify(t('History unavailable', '기록 저장 불가'))
  }

  function notify(message) {
    clearTimeout(toastTimer)
    $('#toast').textContent = message
    $('#toast').hidden = false
    toastTimer = setTimeout(() => { $('#toast').hidden = true }, TIMING.toastMs)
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
    const mood = MOODS[moodIndexOf(moodId)]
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
      earlierPrompts: state.chat.map(turn => turn.q),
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
    setLabel('#plus', 'plus', 'More options', '추가 옵션')
    setLabel('#shuffle', 'dice', 'Surprise me', '랜덤 질문')
    setLabel('#send', 'up', 'Send', '보내기')
    const personaLabel = personaLabels()[state.personaIndex]
    setLabel('#persona', 'tune', personaLabel, personaLabel, true)
    $('#plan').textContent = t('Free plan', '무료 플랜')
    $('#rec').textContent = t('Your chats', '내 채팅')
    input.placeholder = t('Ask anything', '무엇이든 물어보세요')
    input.ariaLabel = input.placeholder
    $('#about').textContent = t(
      'AI parody. Can make mistakes. Mostly on purpose.',
      'AI 패러디입니다. 실수할 수 있습니다. 대부분 고의입니다.'
    )
    renderIdeas()
    changeMood(state.currentMoodId)
    refresh()
  }

  function renderIdeas() {
    const ideas = t(
      ['Do my homework', 'Make me rich', 'Fix my code', 'Text my ex'],
      ['숙제 좀 해줘', '부자 되게 해줘', '코드 고쳐줘', '전 애인한테 연락해줘']
    )
    $('#ideas').replaceChildren()
    ideas.forEach((idea, index) => {
      const sendIdea = () => submit(idea, state.personaIndex)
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
      const button = createButton(target, '', turn.q, () => openSavedChat(turn), false)
      const promptText = document.createElement('span')
      promptText.textContent = turn.q
      button.append(promptText)
      if (turn.g === state.chatGroup && state.chatGroup) button.className = 'chosen'
    }
  }

  function renderRecentChats() {
    // History is newest first, so the last turn kept per chat is its first question.
    const firstTurnByChat = new Map()
    for (const turn of state.history) firstTurnByChat.set(turn.g || turn, turn)
    renderHistoryRows($('#recent'), [...firstTurnByChat.values()])
  }

  function refresh() {
    document.body.classList.toggle('talking', !!state.chat.length)
    $('#topshare').hidden = !state.chat.some(turn => turn.a && !turn.safe)
    resizeInput()
    renderRecentChats()
    const thread = $('#thread')
    thread.replaceChildren()
    for (const turn of state.chat) renderTurn(thread, turn)
  }

  function renderTurn(thread, turn) {
    const turnIcon = turn.safe ? SERIOUS_ICON : PERSONAS[turn.m].icon
    const moodName = MOODS[turn.n].name
    const article = document.createElement('article')
    article.innerHTML = '<p></p><strong>' + icon(turnIcon) + moodName +
      '<small></small></strong><h3></h3><div class="actions"></div>'
    thread.append(article)
    article.querySelector('p').textContent = turn.q
    article.querySelector('h3').textContent = turn.a || t('Looking busy…', '바쁜 척하는 중…')
    if (!turn.a) return

    article.querySelector('small').textContent = turn.safe
      ? t('Serious mode', '진지 모드')
      : turn.ai ? t('On-device AI', '기기 내 AI') : t('Scripted', '각본 모드')
    const actions = article.lastChild
    if (!turn.safe) {
      for (const vote of [1, -1]) addVoteButton(actions, turn, vote)
      createButton(actions, 'again', t('Try again', '다시 답변'),
        () => submit(turn.q, turn.m, true), false)
    }
    createButton(actions, 'copy', t('Copy', '복사'), () => copyReply(turn), false)
    if (!turn.safe) {
      createButton(actions, 'share', t('Share', '공유'), () => openShareDialog(turn))
    }
  }

  function addVoteButton(actions, turn, vote) {
    const iconName = vote === 1 ? 'yes' : 'no'
    const label = vote === 1 ? t('Funny', '웃김') : t('Meh', '별로')
    const button = createButton(actions, iconName, label, () => {
      turn.v = turn.v === vote ? 0 : vote
      if (turn.v === -1) registerTrigger('chat404')
      save()
      refresh()
    }, false)
    button.classList.toggle('active', vote === turn.v)
    button.ariaPressed = String(vote === turn.v)
  }

  async function copyReply(turn) {
    try {
      await window.navigator.clipboard.writeText(turn.a)
      notify(t('Copied', '복사했어'))
    } catch {
      openDialog(t('Copy', '복사'))
      dialogOptions.textContent = turn.a
    }
  }

  // ---- Menus and chats -----------------------------------------------------

  function toggleLanguage() {
    state.koreanUi = !state.koreanUi
    save()
    render()
  }

  function openPersonaMenu() {
    openDialog(t('Choose your disappointment', '어떤 실망을 원해?'))
    personaLabels().forEach((label, personaIndex) => {
      const persona = PERSONAS[personaIndex]
      const button = createButton(dialogOptions, persona.icon, label, () => {
        state.personaIndex = personaIndex
        registerTrigger('fml')
        save()
        render()
        dialog.close()
      }, false)
      const tagline = t(persona.tagline.en, persona.tagline.ko)
      button.innerHTML += '<div>' + label + '<small>' + tagline + '</small></div>'
      if (state.personaIndex === personaIndex) button.className = 'chosen'
    })
  }

  function openAbout() {
    openDialog(t('Behind the nap', '낮잠의 원리'))
    dialogOptions.textContent = t(
      'Each question stands alone. English prompts can use an already available browser AI model. Otherwise we pick a written joke by topic and character. Korean replies use written jokes. No downloads or cloud AI. The last 60 exchanges and ratings stay in this browser. Clear them in Settings. This comedy toy is not an advice service.',
      '질문 하나씩 독립적으로 답해. 영어는 브라우저에 준비된 AI가 있으면 사용하고, 나머지는 주제와 성격에 맞게 미리 쓴 농담을 골라. 한국어는 각본 모드야. 클라우드 AI 호출이나 모델 다운로드는 없어. 최근 대화 60개와 평가는 이 브라우저에만 저장돼. 설정에서 지울 수 있어. 상담용이 아닌 코미디 앱이야.'
    )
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
        (turn.q + ' ' + turn.a).toLowerCase().includes(query)
      )
      renderHistoryRows(resultRows, matches)
    }
    searchField.oninput()
    searchField.focus()
  }

  function openFavorites() {
    closeMobileSidebar()
    openDialog(t('Favorites · liked replies', '즐겨찾기 · 좋아요 표시한 답변'))
    renderHistoryRows(dialogOptions, state.history.filter(turn => turn.v === 1))
  }

  function startFreshChat(temporary = false) {
    if (state.busy) return
    state.temporary = temporary
    state.chatGroup = now()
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
    state.temporary = false
    state.chatGroup = turn.g
    state.chat = state.chatGroup
      ? state.history.filter(saved => saved.g === state.chatGroup).reverse()
      : [turn]
    // Turns saved before chat groups existed get a group now.
    state.chatGroup = state.chatGroup || now()
    turn.g = state.chatGroup
    state.recentSendTimes = []
    state.pendingTriggerMoodId = null
    state.personaIndex = turn.m
    input.value = ''
    changeMood(MOODS[turn.n].id)
    render()
    dialog.close()
    closeMobileSidebar()
    scrollThreadToBottom()
  }

  function openSettings() {
    closeMobileSidebar()
    openDialog(t('Settings', '설정'))
    createButton(dialogOptions, 'system', t('Appearance', '테마'), openAppearanceMenu)
    createButton(dialogOptions, 'tune', t('Change language', '언어 변경'), () => {
      dialog.close()
      toggleLanguage()
    })
    createButton(dialogOptions, 'face', t('How it works', '작동 원리'), () => {
      dialog.close()
      openAbout()
    })
    const clearLabel = t('Clear history and favorites', '기록 및 즐겨찾기 삭제')
    createButton(dialogOptions, 'clock', clearLabel, clearHistory)
  }

  function clearHistory() {
    if (state.busy) return
    const question = t('Delete your local chats and ratings?', '기기의 대화와 평가를 지울까?')
    if (!window.confirm(question)) return
    state.history = []
    save()
    startFreshChat()
    dialog.close()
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

  async function submit(prompt, personaIndex, isRetry = false) {
    if (state.busy || !prompt) return
    state.busy = true
    state.longDraft = false
    if (!isRetry) input.value = ''

    const isKoreanPrompt = HANGUL_PATTERN.test(normalizeForMatching(prompt))
    const language = isKoreanPrompt || state.koreanUi ? 'ko' : 'en'
    const turn = { q: prompt, m: personaIndex, v: 0, g: state.chatGroup }
    const urgent = isUrgentMessage(prompt)
    if (urgent) {
      turn.safe = true
      showMood(SERIOUS_MOOD_ID)
    } else {
      changeMood(decideNextMood(prompt, isRetry))
    }
    // Any send uses up a pending trigger, even when another rule won.
    state.pendingTriggerMoodId = null
    turn.n = moodIndexOf(state.currentMoodId)
    state.chat.push(turn)
    state.chat = state.chat.slice(-CHAT_LIMIT)
    refresh()
    scrollThreadToBottom()

    // The model is tried only for English, alongside the display delay.
    const modelAttempt = !urgent && language === 'en' ? askModelWithTimeout(turn) : null
    const [modelReply] = await Promise.all([modelAttempt, wait(TIMING.displayDelayMs)])

    turn.safe = urgent || modelReply === PASS_SIGNAL
    turn.ai = !!modelReply && !turn.safe
    if (turn.safe) {
      turn.n = moodIndexOf(SERIOUS_MOOD_ID)
      turn.a = SERIOUS_REPLY[language]
      showMood(SERIOUS_MOOD_ID)
    } else {
      turn.a = modelReply || scriptedReply(turn, language)
    }
    // A serious exchange is shown but never saved. Earlier turns stay saved.
    if (!state.temporary && !turn.safe) {
      state.history.unshift(turn)
      state.history.length = Math.min(state.history.length, HISTORY_LIMIT)
      save()
    }
    state.busy = false
    refresh()
    scrollThreadToBottom()
    resetIdleTimer()
  }

  // Resolves with the model's reply, or undefined after the timeout. The
  // timeout also aborts generation so a late model never keeps running.
  function askModelWithTimeout(turn) {
    const abortController = new AbortController()
    let timeoutId
    const timeout = new Promise(resolve => {
      timeoutId = setTimeout(() => {
        abortController.abort()
        resolve(undefined)
      }, TIMING.modelTimeoutMs)
    })
    const modelReply = askModel(turn, abortController.signal)
      .finally(() => clearTimeout(timeoutId))
    return Promise.race([modelReply, timeout])
  }

  function askModel(turn, signal) {
    const recentSavedTurns = state.history.slice(0, RECENT_MODEL_REPLY_COUNT)
    return askBrowserModel({
      languageModelApi: window.LanguageModel,
      prompt: turn.q,
      personaRole: PERSONAS[turn.m].modelRole,
      moodName: MOODS[turn.n].name,
      recentReplies: recentSavedTurns.map(saved => saved.a),
      signal
    })
  }

  function scriptedReply(turn, language) {
    // In a temporary chat nothing is saved, so the chat itself is the history.
    const replySource = state.temporary ? state.chat.slice().reverse() : state.history
    const recentPersonaReplies = replySource
      .filter(saved => saved.m === turn.m)
      .slice(0, RECENT_PERSONA_REPLY_COUNT)
      .map(saved => saved.a)
    // The chat already ends with this turn, which has no reply yet.
    const earlierTurns = state.chat.slice(0, -1)
    const recentChatTurns = state.chat.slice(-RECENT_CHAT_REPLY_COUNT)
    const reply = pickScriptedReply({
      prompt: turn.q,
      moodId: MOODS[turn.n].id,
      personaId: PERSONAS[turn.m].id,
      language,
      earlierPrompts: earlierTurns.map(saved => saved.q),
      recentChatReplies: recentChatTurns.map(saved => saved.a),
      recentPersonaReplies
    })
    return reply.text
  }

  // ---- Sharing -------------------------------------------------------------

  function openShareDialog(turn) {
    openDialog(t('Share this exchange', '이 대화 공유'))
    const cardCanvas = drawShareCard({
      document,
      mascotCanvas,
      prompt: turn.q,
      reply: turn.a,
      moodName: MOODS[turn.n].name,
      personaName: personaLabels()[turn.m],
      footerText: $('#about').textContent,
      dark: isDark()
    })
    const cardImage = document.createElement('img')
    cardImage.src = cardCanvas.toDataURL()
    cardImage.alt = turn.q + ' ' + turn.a
    dialogOptions.append(cardImage)

    const downloadCard = () => {
      const downloadLink = document.createElement('a')
      downloadLink.href = cardImage.src
      downloadLink.download = 'artificial-incompetence.png'
      downloadLink.click()
    }
    const saveLabel = t('Save PNG', 'PNG 저장')
    const saveButton = createButton(dialogOptions, 'share', saveLabel, downloadCard)
    saveButton.className = 'orange'

    cardCanvas.toBlob(blob => {
      if (!blob || !dialog.open || !cardImage.isConnected) return
      const files = [new window.File([blob], 'incompetence.png', { type: 'image/png' })]
      if (!window.navigator.canShare?.({ files })) return
      createButton(dialogOptions, 'share', t('Share image', '이미지 공유'),
        () => window.navigator.share({ files }).catch(() => {}))
    })
  }

  // ---- Wiring --------------------------------------------------------------

  drawMascot(mascotCanvas)

  // Rewrite storage when loading dropped turns (unreadable ones, or serious
  // exchanges saved by an older version), so they do not stay on the device.
  if (removedTurnCount > 0) save()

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
    submit(input.value.trim(), state.personaIndex)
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
  $('#settings').onclick = openSettings
  $('#topshare').onclick = () => {
    const latestShareableTurn = state.chat.findLast(turn => turn.a && !turn.safe)
    openShareDialog(latestShareableTurn)
  }
  $('#shuffle').onclick = surpriseMe
  $('#plus').onclick = openChatOptions

  render()
  resetIdleTimer()

  return { state, submit }
}
