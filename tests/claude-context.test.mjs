import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildClaudeMessages,
  chooseLanguageHint,
  MAX_CONTEXT_EXCHANGES
} from '../dist/context.js'
import { loadSavedState, HISTORY_KEY } from '../dist/storage.js'
import { isPassSignal } from '../dist/model.js'

// Phase 5: what a Claude chat sends, built from the current chat only.

const CHAT_ID = 'chat-claude'
let turnCount = 0

function answeredTurn(prompt, reply, overrides = {}) {
  turnCount += 1
  return {
    turnId: 'turn-' + turnCount,
    chatId: CHAT_ID,
    language: 'ko',
    prompt,
    reply,
    generator: 'claude',
    retryOfTurnId: null,
    ...overrides
  }
}

function seriousTurn(prompt) {
  return answeredTurn(prompt, 'serious reply', { generator: 'serious' })
}

function retryOf(original, reply) {
  return answeredTurn(original.prompt, reply, { retryOfTurnId: original.turnId })
}

function messagesFor(chatTurns, prompt, retryOfTurnId = null) {
  return buildClaudeMessages({ chatTurns, chatId: CHAT_ID, prompt, retryOfTurnId })
}

function contentsOf(messages) {
  return messages.map(message => message.content)
}

describe('Claude context', () => {
  test('the first message is sent alone', () => {
    const { messages } = messagesFor([], 'ㅎㅇ')
    assert.deepEqual(messages, [{ role: 'user', content: 'ㅎㅇ' }])
  })

  test('the reported chat sends 1, 3, 5 and 7 messages, all with a Korean hint', () => {
    const prompts = ['ㅎㅇ', '뭐라는거야', '몰라 씨뎅아', '?']
    const chatTurns = []
    const messageCounts = []
    const hints = []
    for (const [index, prompt] of prompts.entries()) {
      const { messages, contextTurns } = messagesFor(chatTurns, prompt)
      messageCounts.push(messages.length)
      hints.push(chooseLanguageHint({ prompt, contextTurns, uiLanguage: 'en' }))
      assert.deepEqual(messages.at(-1), { role: 'user', content: prompt })
      chatTurns.push(answeredTurn(prompt, 'reply ' + index))
    }
    assert.deepEqual(messageCounts, [1, 3, 5, 7])
    assert.deepEqual(hints, ['ko', 'ko', 'ko', 'ko'])
  })

  test('earlier exchanges are oldest first and alternate user and assistant', () => {
    const chatTurns = [answeredTurn('first', 'one'), answeredTurn('second', 'two')]
    assert.deepEqual(messagesFor(chatTurns, 'third').messages, [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'one' },
      { role: 'user', content: 'second' },
      { role: 'assistant', content: 'two' },
      { role: 'user', content: 'third' }
    ])
  })

  test('only whole exchanges are kept, newest six', () => {
    const chatTurns = []
    for (let index = 1; index <= 8; index += 1) {
      chatTurns.push(answeredTurn('question ' + index, 'answer ' + index))
    }
    const { messages } = messagesFor(chatTurns, 'question 9')
    assert.equal(MAX_CONTEXT_EXCHANGES, 6)
    assert.equal(messages.length, 13)
    assert.deepEqual(messages[0], { role: 'user', content: 'question 3' })
    assert.deepEqual(messages[1], { role: 'assistant', content: 'answer 3' })
  })

  test('other chats, other generators and unanswered turns are left out', () => {
    const chatTurns = [
      answeredTurn('other chat marker', 'x', { chatId: 'another-chat' }),
      answeredTurn('scripted marker', 'y', { generator: 'scripted' }),
      answeredTurn('unanswered marker', null),
      answeredTurn('kept', 'kept reply')
    ]
    const sentText = JSON.stringify(messagesFor(chatTurns, 'next').messages)
    assert.ok(!sentText.includes('marker'), sentText)
    assert.ok(sentText.includes('kept reply'))
  })

  test('a serious-mode turn starts the context over', () => {
    const chatTurns = [
      answeredTurn('before', 'before reply'),
      seriousTurn('urgent words'),
      answeredTurn('after', 'after reply')
    ]
    assert.deepEqual(messagesFor(chatTurns, 'next').messages, [
      { role: 'user', content: 'after' },
      { role: 'assistant', content: 'after reply' },
      { role: 'user', content: 'next' }
    ])
  })
})

describe('Claude context for a retry', () => {
  test('a retry sees only what came before the retried turn', () => {
    const first = answeredTurn('first', 'one')
    const retried = answeredTurn('second', 'two')
    const { messages } = messagesFor([first, retried], 'second', retried.turnId)
    assert.deepEqual(messages, [
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'one' },
      { role: 'user', content: 'second' }
    ])
  })

  test('after a retry the replaced answer is not sent again', () => {
    const first = answeredTurn('first', 'one')
    const original = answeredTurn('second', 'old answer')
    const retry = retryOf(original, 'new answer')
    const { messages } = messagesFor([first, original, retry], 'third')
    const sentText = JSON.stringify(messages)
    assert.ok(!sentText.includes('old answer'))
    assert.equal(sentText.split('"second"').length - 1, 1)
    assert.ok(sentText.includes('new answer'))
  })

  test('a retry of a retry replaces the whole chain', () => {
    const original = answeredTurn('question', 'answer A')
    const retry = retryOf(original, 'answer B')
    const secondRetry = retryOf(retry, 'answer C')
    const { messages } = messagesFor([original, retry, secondRetry], 'next')
    assert.deepEqual(contentsOf(messages), ['question', 'answer C', 'next'])
  })

  test('a retry is blocked when its turn is gone or before a serious-mode turn', () => {
    const early = answeredTurn('early', 'early reply')
    const serious = seriousTurn('urgent words')
    const blocked = { blockedReason: 'retry_unavailable' }
    assert.deepEqual(messagesFor([early, serious], 'early', early.turnId), blocked)
    assert.deepEqual(messagesFor([], 'gone', 'turn-missing'), blocked)
  })
})

describe('Claude language hint', () => {
  const previousKorean = [answeredTurn('ㅎㅇ', '어 왜', { language: 'ko' })]
  const previousEnglish = [answeredTurn('hi', 'what', { language: 'en' })]
  const cases = [
    { prompt: 'ㅎㅇ', contextTurns: [], uiLanguage: 'en', hint: 'ko' },
    { prompt: 'ㅋㅋ', contextTurns: previousEnglish, uiLanguage: 'en', hint: 'ko' },
    { prompt: 'ㅇㅇ', contextTurns: [], uiLanguage: 'en', hint: 'ko' },
    { prompt: '왜?', contextTurns: [], uiLanguage: 'en', hint: 'ko' },
    { prompt: 'hi', contextTurns: previousKorean, uiLanguage: 'ko', hint: 'en' },
    { prompt: 'ｈｉ', contextTurns: [], uiLanguage: 'ko', hint: 'en' },
    { prompt: '?', contextTurns: previousKorean, uiLanguage: 'en', hint: 'ko' },
    { prompt: '?', contextTurns: previousEnglish, uiLanguage: 'ko', hint: 'en' },
    { prompt: '😂', contextTurns: previousKorean, uiLanguage: 'en', hint: 'ko' },
    { prompt: '?', contextTurns: [], uiLanguage: 'ko', hint: 'ko' },
    { prompt: '123', contextTurns: [], uiLanguage: 'en', hint: 'en' }
  ]
  for (const { prompt, contextTurns, uiLanguage, hint } of cases) {
    const previous = contextTurns.at(-1)?.language ?? 'none'
    const title = `${JSON.stringify(prompt)}, last ${previous}, UI ${uiLanguage}: ${hint}`
    test(title, () => {
      assert.equal(chooseLanguageHint({ prompt, contextTurns, uiLanguage }), hint)
    })
  }
})

describe('storage keeps Claude turns', () => {
  test('a saved claude turn loads as claude', () => {
    const claudeTurn = {
      turnId: 't-1', chatId: 'c-1', createdAt: '2026-12-31T00:00:00.000Z',
      language: 'ko', personaId: 'lazy', moodId: 'unemployed', prompt: 'ㅎㅇ',
      reply: '어 왜', generator: 'claude', jokeId: null, retryOfTurnId: null,
      vote: null
    }
    const storedText = JSON.stringify({
      schemaVersion: 2,
      settings: { uiLanguage: 'ko', personaId: 'lazy' },
      turns: [claudeTurn]
    })
    const storage = { getItem: key => (key === HISTORY_KEY ? storedText : null) }
    const { savedState, removedTurnCount } = loadSavedState(storage, () => 'new-id')
    assert.equal(removedTurnCount, 0)
    assert.deepEqual(savedState.turns, [claudeTurn])
  })

  test('PASS variants are recognized the same way for every model', () => {
    for (const reply of ['PASS', 'Pass.', '**PASS**', 'pass!']) {
      assert.ok(isPassSignal(reply), reply)
    }
    for (const reply of ['PASSION', 'I pass on that', '']) {
      assert.ok(!isPassSignal(reply), reply)
    }
  })
})
