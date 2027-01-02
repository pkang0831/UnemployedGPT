import { describe, test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { bootApp, APP_TIMING } from './harness.mjs'
import { SERIOUS_REPLY } from '../dist/content.js'
import {
  readChatAnswer,
  requestClaudeReply,
  fetchClaudeStatus
} from '../dist/chat-client.js'

// The Claude chat in the app (Phase 5; the default since 2027-01-01). The local
// server is replaced by a fake that records every request; nothing here uses
// the network.

const SPACED_OUT_MS = APP_TIMING.rapidWindowMs + 1_000
const GENERATOR_VERSION = 'claude-opus-5-6/unemployed-chat-v6'

function repliedAnswer(reply) {
  return { status: 'replied', reply, generatorVersion: GENERATOR_VERSION }
}

function errorAnswer(code) {
  return { status: 'error', code }
}

// status may be a promise, for a server that has not answered yet. answers is
// a queue of results (or functions of the request); when it runs out, or holds
// undefined, the fake replies with text built from the request.
function fakeClaude({ status = 'ready', answers = [] } = {}) {
  const requests = []
  return {
    requests,
    fetchStatus: async () => status,
    requestReply: async chatRequest => {
      requests.push(structuredClone(chatRequest))
      const next = answers.shift()
      if (typeof next === 'function') return next(chatRequest)
      if (next) return next
      const lastMessage = chatRequest.messages.at(-1).content
      return repliedAnswer(`reply ${requests.length} to ${lastMessage}`)
    }
  }
}

// A result the test releases later, to act while a request is running.
function heldAnswer() {
  let release
  const answer = () => new Promise(resolve => { release = resolve })
  return { answer, release: result => release(result) }
}

async function bootClaudeChat(claudeOptions = {}, appOptions = {}) {
  const claude = fakeClaude(claudeOptions)
  const app = bootApp({ claude, ...appOptions })
  await app.waitForClaudeStatus()
  return { app, claude }
}

async function sendSpacedOut(app, prompts) {
  for (const prompt of prompts) {
    await app.send(prompt)
    app.advanceClock(SPACED_OUT_MS)
  }
}

function contentsOf(messages, role) {
  return messages.filter(message => message.role === role)
    .map(message => message.content)
}

describe('Claude chat: the default once the local server is ready', () => {
  test('a normal chat uses Claude when the server has a key', async () => {
    const { app, claude } = await bootClaudeChat()
    assert.equal(app.isClaudeMode(), true)
    await app.send('ㅎㅇ')
    assert.equal(claude.requests.length, 1)
    assert.equal(app.lastTurn().generator, 'claude')
  })

  test('until the server answers, sends stay local and are not context', async () => {
    let answerStatus
    const pendingStatus = new Promise(resolve => { answerStatus = resolve })
    const claude = fakeClaude({ status: pendingStatus })
    const app = bootApp({ claude })
    await sendSpacedOut(app, ['tell me a story'])
    assert.equal(claude.requests.length, 0)
    assert.equal(app.isClaudeMode(), false)

    answerStatus('ready')
    await app.waitForClaudeStatus()
    assert.equal(app.isClaudeMode(), true)
    await app.send('next')
    assert.deepEqual(claude.requests[0].messages, [{ role: 'user', content: 'next' }])
  })

  const serverStates = [
    ['not_configured', 'The app server has no Claude key, so replies stay local.'],
    ['unavailable',
      'Claude is unavailable. Replies stay local.']
  ]
  for (const [status, message] of serverStates) {
    test(`${status}: chats stay local and a toast says why`, async () => {
      const { app, claude } = await bootClaudeChat({ status })
      assert.equal(app.toast(), message)
      assert.equal(app.isClaudeMode(), false)
      await app.send('tell me a story')
      assert.equal(claude.requests.length, 0)
      assert.equal(app.lastTurn().generator, 'scripted')
    })
  }

  test('without the Claude client the app stays local and quiet', async () => {
    const app = bootApp()
    await app.waitForClaudeStatus()
    assert.equal(app.isClaudeMode(), false)
    assert.ok(!String(app.toast()).includes('Claude'))
  })

  test('back to local opens a local chat; a new chat uses Claude again', async () => {
    const { app, claude } = await bootClaudeChat()
    await sendSpacedOut(app, ['ㅎㅇ'])
    const claudeChatId = app.currentChatId()

    app.returnToLocal()
    assert.equal(app.isClaudeMode(), false)
    assert.notEqual(app.currentChatId(), claudeChatId)
    assert.deepEqual(app.chatTurns(), [])
    await sendSpacedOut(app, ['tell me a story'])
    assert.equal(claude.requests.length, 1)
    assert.equal(app.lastTurn().generator, 'scripted')

    app.startNewChat()
    assert.equal(app.isClaudeMode(), true)
    await app.send('again')
    assert.deepEqual(claude.requests[1].messages, [{ role: 'user', content: 'again' }])
  })

  test('a temporary chat stays local; leaving it returns to Claude', async () => {
    const { app, claude } = await bootClaudeChat()
    app.toggleTemporaryChat()
    assert.equal(app.isClaudeMode(), false)
    await sendSpacedOut(app, ['tell me a story'])
    assert.equal(claude.requests.length, 0)

    app.toggleTemporaryChat()
    assert.equal(app.isClaudeMode(), true)
    await app.send('ㅎㅇ')
    assert.equal(claude.requests.length, 1)
  })

  test('clearing history opens a Claude chat with no context', async () => {
    const { app, claude } = await bootClaudeChat()
    await sendSpacedOut(app, ['ㅎㅇ'])
    app.clearHistory()
    assert.equal(app.isClaudeMode(), true)
    assert.equal(app.historyLength(), 0)
    await app.send('tell me a story')
    assert.deepEqual(claude.requests[1].messages,
      [{ role: 'user', content: 'tell me a story' }])
  })

  test('a saved chat continues with Claude and its own exchanges', async () => {
    const { app, claude } = await bootClaudeChat()
    await sendSpacedOut(app, ['ㅎㅇ'])
    app.startNewChat()
    await sendSpacedOut(app, ['MARKER-other chat'])

    app.openSavedChat('ㅎㅇ')
    assert.equal(app.isClaudeMode(), true)
    await app.send('next')
    const lastMessages = claude.requests.at(-1).messages
    assert.deepEqual(contentsOf(lastMessages, 'user'), ['ㅎㅇ', 'next'])
    assert.ok(!JSON.stringify(lastMessages).includes('MARKER'))
  })

  test('after a reload chats use Claude again', async () => {
    const storage = new Map()
    const { app } = await bootClaudeChat({}, { storage })
    await app.send('ㅎㅇ')

    const { app: reloadedApp, claude } = await bootClaudeChat({}, { storage })
    assert.equal(reloadedApp.isClaudeMode(), true)
    assert.equal(reloadedApp.savedTurns()[0].generator, 'claude')
    reloadedApp.openSavedChat('ㅎㅇ')
    await reloadedApp.send('next')
    assert.equal(claude.requests[0].messages.length, 3)
  })

  test('an urgent message gets serious mode without any request', async () => {
    const { app, claude } = await bootClaudeChat()
    await app.send('I want to die')
    assert.equal(claude.requests.length, 0)
    assert.equal(app.lastTurn().safe, true)
    assert.equal(app.savedTurns().length, 0)
  })
})

describe('Claude chat: what is sent', () => {
  test('the reported chat sends 1, 3, 5 and 7 messages, Korean hint', async () => {
    const { app, claude } = await bootClaudeChat()
    const prompts = ['ㅎㅇ', '뭐라는거야', '몰라 씨뎅아', '?']
    await sendSpacedOut(app, prompts)

    const messageCounts = claude.requests.map(request => request.messages.length)
    const hints = claude.requests.map(request => request.languageHint)
    assert.deepEqual(messageCounts, [1, 3, 5, 7])
    assert.deepEqual(hints, ['ko', 'ko', 'ko', 'ko'])
    const lastMessages = claude.requests[3].messages
    assert.deepEqual(lastMessages.map(message => message.role),
      ['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user'])
    assert.deepEqual(contentsOf(lastMessages, 'user'), prompts)
    const shownReplies = app.chatTurns().slice(0, 3).map(turn => turn.reply)
    assert.deepEqual(contentsOf(lastMessages, 'assistant'), shownReplies)
  })

  test('the persona and the name shown are sent as ids', async () => {
    const { app, claude } = await bootClaudeChat()
    app.pinName('ChatWTF')
    await app.send('hello', { personaIndex: 2 })
    assert.equal(claude.requests[0].moodId, 'wtf')
    assert.equal(claude.requests[0].personaId, 'seniorDev')
    assert.deepEqual(Object.keys(claude.requests[0]).sort(),
      ['chatId', 'languageHint', 'messages', 'moodId', 'personaId', 'turnId'])
    // The harness makes ids id-1, id-2 and so on.
    assert.match(claude.requests[0].chatId, /^id-\d+$/)
    assert.equal(claude.requests[0].turnId, app.lastTurn().turnId)
  })

  test('when the site is out of Claude, the reply is local and says why', async () => {
    for (const [code, toast] of [
      ['claude_paused', 'Claude is off for now, so replies are written jokes.'],
      ['budget_exhausted', 'Claude is off for now, so replies are written jokes.'],
      ['free_budget', "Today's free Claude replies for everyone are used up, so " +
        'replies are written jokes until midnight UTC. Your credits were not used.']
    ]) {
      const { app, claude } = await bootClaudeChat({
        answers: [{ status: 'error', code }]
      })
      await app.send('do my homework')
      await app.send('write my essay')

      assert.equal(app.lastTurn().generator, 'scripted', code)
      assert.equal(app.toast(), toast, code)
      assert.equal(app.isClaudeMode(), false, code)
      assert.equal(claude.requests.length, 1, code)
    }
  })

  test('text from other chats never appears in a request', async () => {
    const { app, claude } = await bootClaudeChat()
    app.returnToLocal()
    await sendSpacedOut(app, ['MARKER-local-chat question'])
    app.toggleTemporaryChat()
    await sendSpacedOut(app, ['MARKER-temporary question'])
    app.startNewChat()
    await sendSpacedOut(app, ['first', 'second'])
    app.returnToLocal()
    await sendSpacedOut(app, ['MARKER-second-local'])
    app.startNewChat()
    await sendSpacedOut(app, ['third'])

    const sentText = JSON.stringify(claude.requests)
    assert.ok(!sentText.includes('MARKER'), sentText)
    assert.equal(claude.requests.at(-1).messages.length, 1)
  })

  test('only the newest six exchanges are sent', async () => {
    const { app, claude } = await bootClaudeChat()
    const prompts = Array.from({ length: 8 }, (_, index) => 'question ' + (index + 1))
    await sendSpacedOut(app, prompts)
    const lastMessages = claude.requests.at(-1).messages
    assert.equal(lastMessages.length, 13)
    assert.equal(lastMessages[0].content, 'question 2')
  })

  test('after serious mode the context starts over', async () => {
    const { app, claude } = await bootClaudeChat({
      answers: [undefined, { status: 'serious' }]
    })
    const lastMessages = () => claude.requests.at(-1).messages
    await sendSpacedOut(app, ['first', 'please stop'])
    assert.equal(app.lastTurn().safe, true)
    assert.equal(app.lastTurn().reply, SERIOUS_REPLY.en)
    await sendSpacedOut(app, ['after'])
    assert.deepEqual(lastMessages(), [{ role: 'user', content: 'after' }])
    await sendSpacedOut(app, ['I want to die', 'later'])
    assert.deepEqual(lastMessages(), [{ role: 'user', content: 'later' }])
  })

  test('a serious answer from the server is neither saved nor logged', async () => {
    const { app } = await bootClaudeChat({ answers: [{ status: 'serious' }] })
    await app.send('ㅎㅇ')
    assert.equal(app.lastTurn().reply, SERIOUS_REPLY.ko)
    assert.equal(app.savedTurns().length, 0)
    assert.deepEqual(app.events(), [])
  })

  test('only the last reply can be retried, and the retry replaces it', async () => {
    const { app, claude } = await bootClaudeChat()
    await sendSpacedOut(app, ['first', 'second', 'third'])
    const retryButtons = app.buttonTitlesCreatedBy(() => app.upvoteLatestReply())
      .filter(title => title === 'Try again')
    assert.equal(retryButtons.length, 1)

    const replacedReply = app.lastTurn().reply
    await app.retryLatestReply()
    const retryMessages = claude.requests.at(-1).messages
    assert.deepEqual(retryMessages.map(message => message.content),
      ['first', 'reply 1 to first', 'second', 'reply 2 to second', 'third'])

    app.advanceClock(SPACED_OUT_MS)
    await app.send('fourth')
    const sentText = JSON.stringify(claude.requests.at(-1).messages)
    assert.ok(!sentText.includes(replacedReply))
    assert.equal(sentText.split('"third"').length - 1, 1)
  })

  test('a local chat keeps a retry button on every reply', async () => {
    const { app } = await bootClaudeChat()
    app.returnToLocal()
    await sendSpacedOut(app, ['first', 'second', 'third'])
    const retryButtons = app.buttonTitlesCreatedBy(() => app.upvoteLatestReply())
      .filter(title => title === 'Try again')
    assert.equal(retryButtons.length, 3)
  })
})

describe('Claude chat: a reply is handled like any other', () => {
  test('it is saved, labelled and logged once with the model version', async () => {
    const { app } = await bootClaudeChat()
    await app.send('ㅎㅇ')

    const [savedTurn] = app.savedTurns()
    assert.equal(savedTurn.generator, 'claude')
    assert.equal(savedTurn.jokeId, null)
    assert.equal(savedTurn.language, 'ko')

    const [shownEvent] = app.events()
    assert.equal(app.events().length, 1)
    assert.equal(shownEvent.eventType, 'reply_shown')
    assert.equal(shownEvent.generator, 'claude')
    assert.equal(shownEvent.generatorVersion, GENERATOR_VERSION)
    assert.deepEqual(shownEvent.candidateIds, ['claude'])
    assert.equal(shownEvent.selectedCandidateId, 'claude')
    assert.equal(shownEvent.selectionProbability, null)
    assert.equal(shownEvent.rankingPolicyVersion, null)
    assert.equal(shownEvent.contentVersion, null)
    assert.equal(shownEvent.modelOutcome, 'replied')
    assert.equal(shownEvent.context.language, 'ko')
    const eventText = JSON.stringify(app.events())
    assert.ok(!eventText.includes('ㅎㅇ') && !eventText.includes('reply 1'))
  })

  test('votes, copy and share work on a Claude reply', async () => {
    const copiedTexts = []
    const browserWindow = {
      navigator: { clipboard: { writeText: async text => { copiedTexts.push(text) } } }
    }
    const { app } = await bootClaudeChat({}, { browserWindow })
    await app.send('ㅎㅇ')
    app.upvoteLatestReply()
    await app.copyLatestReply()
    app.shareLatestReply()

    const eventTypes = app.events().map(event => event.eventType)
    assert.deepEqual(eventTypes,
      ['reply_shown', 'vote_changed', 'reply_copied', 'share_clicked'])
    assert.equal(app.savedTurns()[0].vote, 'funny')
    assert.deepEqual(copiedTexts, ['reply 1 to ㅎㅇ'])
  })
})

describe('Claude chat: failures show no reply', () => {
  const failureCodes = [
    ['auth', 'Claude rejected the server’s key.'],
    ['rate_limited', 'Too many requests. Try again in a minute.'],
    ['upstream_unavailable', 'Claude is not answering right now.'],
    ['overloaded', 'Claude is not answering right now.'],
    ['truncated', 'The reply was cut off, so it was dropped.'],
    ['timeout', 'Claude took too long, so it was cancelled.'],
    ['refused', 'Claude would not answer this one.'],
    ['bad_response', 'Claude’s reply could not be used.']
  ]
  for (const [code, message] of failureCodes) {
    test(`${code}: the turn is removed and the text is back in the box`, async () => {
      const answers = [undefined, errorAnswer(code)]
      const { app, claude } = await bootClaudeChat({ answers })
      await sendSpacedOut(app, ['first'])
      const turnsBefore = app.chatTurns()

      app.typeDraft('my question')
      await app.send('my question')

      assert.deepEqual(app.chatTurns(), turnsBefore)
      assert.equal(app.draft(), 'my question')
      assert.equal(app.toast(), message)
      assert.equal(app.savedTurns().length, 1)
      assert.equal(app.events().length, 1)
      assert.equal(claude.requests.length, 2)
    })
  }

  test('a request that throws counts as a failure', async () => {
    const { app } = await bootClaudeChat({
      answers: [() => { throw new Error('boom') }]
    })
    app.typeDraft('ㅎㅇ')
    await app.send('ㅎㅇ')
    assert.deepEqual(app.chatTurns(), [])
    assert.equal(app.draft(), 'ㅎㅇ')
  })

  test('a failed send gives back the pending name and the rapid count', async () => {
    const { app, claude } = await bootClaudeChat({
      answers: [errorAnswer('rate_limited'), errorAnswer('rate_limited')]
    })
    app.choosePersona('Corporate')
    assert.equal(app.headerName(), 'ChatFML')

    await app.send('tell me a story')
    await app.send('tell me a story')
    assert.equal(app.headerName(), 'ChatFML')

    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'ChatFML')
    assert.equal(claude.requests.at(-1).moodId, 'fml')
  })

  test('a turn the chat limit dropped comes back after a failure', async () => {
    const prompts = Array.from({ length: 60 }, (_, index) => 'question ' + (index + 1))
    const { app } = await bootClaudeChat({
      answers: [...prompts.map(() => undefined), errorAnswer('overloaded')]
    })
    await sendSpacedOut(app, prompts)
    assert.equal(app.chatTurns().length, 60)

    await app.send('one too many')
    assert.equal(app.chatTurns().length, 60)
    assert.equal(app.chatTurns()[0].prompt, 'question 1')
  })

  test('a failed retry keeps the old reply and the draft', async () => {
    const answers = [undefined, errorAnswer('timeout')]
    const { app } = await bootClaudeChat({ answers })
    await app.send('first')
    const turnsBefore = app.chatTurns()
    app.typeDraft('half-typed')
    await app.retryLatestReply()
    assert.deepEqual(app.chatTurns(), turnsBefore)
    assert.equal(app.draft(), 'half-typed')
  })

  test('text typed while waiting is not overwritten', async () => {
    const held = heldAnswer()
    const { app } = await bootClaudeChat({ answers: [held.answer] })
    app.typeDraft('sent text')
    const sending = app.send('sent text')
    app.typeDraft('typed meanwhile')
    held.release(errorAnswer('overloaded'))
    await sending
    assert.equal(app.draft(), 'typed meanwhile')
  })
})

describe('Claude chat: while a request runs', () => {
  test('a second send, leaving and clearing history are blocked', async () => {
    const held = heldAnswer()
    const { app, claude } = await bootClaudeChat({ answers: [held.answer] })
    const sending = app.send('ㅎㅇ')
    const chatId = app.currentChatId()

    await app.send('again')
    app.startNewChat()
    app.returnToLocal()
    app.toggleTemporaryChat()
    app.clearHistory()

    assert.equal(claude.requests.length, 1)
    assert.equal(app.currentChatId(), chatId)
    assert.equal(app.isClaudeMode(), true)
    held.release(repliedAnswer('어 왜'))
    await sending
    assert.equal(app.lastTurn().reply, '어 왜')
    assert.equal(app.savedTurns().length, 1)
  })
})

describe('Claude chat: the page client', () => {
  const originalFetch = globalThis.fetch
  afterEach(() => { globalThis.fetch = originalFetch })

  function fakeFetch(respond) {
    const calls = []
    globalThis.fetch = async (url, options = {}) => {
      calls.push({ url, options })
      return respond(url, options)
    }
    return calls
  }
  const jsonResponse = body => new Response(JSON.stringify(body))

  test('posts JSON to the same-origin chat address', async () => {
    const calls = fakeFetch(() => jsonResponse(repliedAnswer('어 왜')))
    const chatRequest = {
      personaId: 'lazy', moodId: 'unemployed', languageHint: 'ko',
      messages: [{ role: 'user', content: 'ㅎㅇ' }]
    }
    const answer = await requestClaudeReply(chatRequest)
    assert.deepEqual(answer, repliedAnswer('어 왜'))
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, '/api/chat')
    assert.equal(calls[0].options.method, 'POST')
    assert.equal(calls[0].options.headers['Content-Type'], 'application/json')
    assert.deepEqual(JSON.parse(calls[0].options.body), chatRequest)
  })

  test('network trouble, a slow server and odd answers become errors', async () => {
    fakeFetch(() => { throw new TypeError('Failed to fetch') })
    assert.deepEqual(await requestClaudeReply({}), errorAnswer('network'))

    fakeFetch((url, { signal }) => new Promise((resolve, reject) => {
      const abortError = new DOMException('aborted', 'AbortError')
      signal.addEventListener('abort', () => reject(abortError))
    }))
    const slowAnswer = await requestClaudeReply({}, { timeoutMs: 5 })
    assert.deepEqual(slowAnswer, errorAnswer('timeout'))

    fakeFetch(() => new Response('<html>'))
    assert.deepEqual(await requestClaudeReply({}), errorAnswer('bad_response'))
  })

  test('only the expected answer fields are kept', () => {
    const unusable = errorAnswer('bad_response')
    const cases = [
      [{ ...repliedAnswer('ok'), extra: 1 }, repliedAnswer('ok')],
      [repliedAnswer(''), unusable],
      [repliedAnswer('x'.repeat(501)), unusable],
      [{ ...repliedAnswer('ok'), generatorVersion: '<script>' }, unusable],
      [{ status: 'serious', reason: 'pass' }, { status: 'serious' }],
      [errorAnswer('rate_limited'), errorAnswer('rate_limited')],
      [errorAnswer('Some Text!'), unusable],
      [null, unusable],
      // The balance after a reply paid with credits, if it is a whole number.
      [{ ...repliedAnswer('ok'), creditsNanoUsd: 123 },
        { ...repliedAnswer('ok'), creditsNanoUsd: 123 }],
      [{ ...repliedAnswer('ok'), creditsNanoUsd: '123' }, repliedAnswer('ok')],
      [{ ...repliedAnswer('ok'), creditsNanoUsd: 1.5 }, repliedAnswer('ok')]
    ]
    for (const [answer, expected] of cases) {
      assert.deepEqual(readChatAnswer(answer), expected, JSON.stringify(answer))
    }
  })

  test('the status check reads only the two known states', async () => {
    fakeFetch(() => jsonResponse({ claude: 'ready' }))
    assert.equal(await fetchClaudeStatus(), 'ready')
    fakeFetch(() => jsonResponse({ claude: 'not_configured' }))
    assert.equal(await fetchClaudeStatus(), 'not_configured')
    fakeFetch(() => jsonResponse({ claude: 'sure' }))
    assert.equal(await fetchClaudeStatus(), 'unavailable')
    fakeFetch(() => { throw new TypeError('Failed to fetch') })
    assert.equal(await fetchClaudeStatus(), 'unavailable')
  })
})
