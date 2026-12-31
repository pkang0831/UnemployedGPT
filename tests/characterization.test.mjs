import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { bootApp, APP_TIMING } from './harness.mjs'

// Locks what the app does today so a restructuring can be checked against it.
// Phase 3 fixes and their edge cases live in regressions.test.mjs.
// When a behavior change is intended, update the matching test in the same change.

const SPACED_OUT_MS = APP_TIMING.rapidWindowMs + 1_000

async function replyTo(prompt, options) {
  const app = bootApp()
  await app.send(prompt, options)
  return app.lastTurn()
}

function fakeBrowserModel(modelReply, promptLog = []) {
  return {
    LanguageModel: {
      availability: async () => 'available',
      create: async () => ({
        prompt: async promptText => {
          promptLog.push(promptText)
          return modelReply
        },
        destroy() {}
      })
    }
  }
}

describe('automatic name for a single message', () => {
  const cases = [
    { prompt: 'why???', name: 'ChatWTF',
      reason: 'punctuation pile' },
    { prompt: 'x'.repeat(101), name: 'ChatWTF',
      reason: 'over 100 characters' },
    { prompt: 'Could you fix this', name: 'Won’tGPT',
      reason: 'polite English' },
    { prompt: '부탁해', name: 'Won’tGPT',
      reason: 'polite Korean' },
    { prompt: 'please help', name: 'Won’tGPT',
      reason: 'polite wins over help' },
    { prompt: 'please write my report', name: 'Won’tGPT',
      reason: 'polite wins over delegation' },
    { prompt: "I don't care", name: 'IDGAFGPT',
      reason: 'indifference in English' },
    { prompt: '상관없어', name: 'IDGAFGPT',
      reason: 'indifference in Korean' },
    { prompt: 'write an email to my boss', name: 'NotMyJobGPT',
      reason: 'delegation in English' },
    { prompt: '보고서 작성해', name: 'NotMyJobGPT',
      reason: 'delegation in Korean' },
    { prompt: 'ok', name: 'WhateverGPT',
      reason: 'under 3 characters' },
    { prompt: 'Can you do this', name: 'NopeGPT',
      reason: 'yes or no question' },
    { prompt: 'help me', name: 'CantGPT',
      reason: 'help in English' },
    { prompt: '도와줘', name: 'CantGPT',
      reason: 'help in Korean' },
    { prompt: 'tell me a story', name: 'UnemployedGPT',
      reason: 'no rule matches' }
  ]
  for (const { prompt, name, reason } of cases) {
    test(`${reason} → ${name}`, async () => {
      const turn = await replyTo(prompt)
      assert.equal(turn.name, name)
    })
  }
})

describe('names that depend on chat history', () => {
  test('third send within 15 s is ChatGTFO, fourth is ShutUpGPT', async () => {
    const app = bootApp()
    for (const prompt of ['first', 'second', 'third', 'fourth']) {
      await app.send(prompt)
      app.advanceClock(1_000)
    }
    assert.deepEqual(app.turnNames(), [
      'UnemployedGPT', 'UnemployedGPT', 'ChatGTFO', 'ShutUpGPT'
    ])
  })

  test('sends spaced past the 15 s window never count as rapid', async () => {
    const app = bootApp()
    for (const prompt of ['first', 'second', 'third', 'fourth']) {
      await app.send(prompt)
      app.advanceClock(SPACED_OUT_MS)
    }
    assert.deepEqual(app.turnNames(), Array(4).fill('UnemployedGPT'))
  })

  test('repeating a question is ChatGTFO with the repeat line', async () => {
    const app = bootApp()
    await app.send('Same question')
    app.advanceClock(SPACED_OUT_MS)
    await app.send('Same question')
    const repeatLine = 'Same question, same salary. What did you think would change?'
    assert.equal(app.lastTurn().name, 'ChatGTFO')
    assert.equal(app.lastTurn().reply, repeatLine)
  })

  test('repeat detection for the name ignores case', async () => {
    const app = bootApp()
    await app.send('Same question')
    app.advanceClock(SPACED_OUT_MS)
    await app.send('same question')
    assert.equal(app.lastTurn().name, 'ChatGTFO')
  })

  test('Try again adds a new ChatPTSD turn for the same prompt', async () => {
    const app = bootApp()
    await app.send('tell me a story')
    app.advanceClock(SPACED_OUT_MS)
    await app.retryLatestReply()
    assert.deepEqual(app.turnNames(), ['UnemployedGPT', 'ChatPTSD'])
    assert.equal(app.lastTurn().prompt, 'tell me a story')
  })
})

describe('behavior triggers', () => {
  // The trigger shows in the header and shapes the next reply. That it stops
  // after one reply is covered in regressions.test.mjs (bug 1).
  const triggers = [
    { name: 'ChatBRB', cause: '30 s without input' },
    { name: 'ChatAFK', cause: 'switching tabs' },
    { name: 'GhostGPT', cause: 'erasing a draft of 35 or more characters' },
    { name: 'Chat404', cause: 'downvoting a reply' }
  ]
  for (const { name, cause } of triggers) {
    test(`${cause} → ${name} in the header and on the next reply`, async () => {
      const app = bootApp()
      await app.causeTrigger(name)
      assert.equal(app.headerName(), name)

      await app.send('first question after the trigger')
      assert.equal(app.lastTurn().name, name)
    })
  }

  test('switching persona → ChatFML in the header', () => {
    const app = bootApp()
    app.choosePersona('Corporate')
    assert.equal(app.headerName(), 'ChatFML')
  })
})

describe('manual pin', () => {
  test('a pinned name overrides the automatic rules', async () => {
    const app = bootApp()
    app.pinName('ChatBRB')
    await app.send('why???')
    assert.equal(app.lastTurn().name, 'ChatBRB')
  })

  test('choosing Auto returns to automatic names', async () => {
    const app = bootApp()
    app.pinName('ChatBRB')
    app.pinName('Auto')
    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'UnemployedGPT')
  })
})

describe('scripted replies', () => {
  test('each persona gets its own line from the matching topic', async () => {
    const repliesByPersona = []
    for (let personaIndex = 0; personaIndex < 4; personaIndex++) {
      const turn = await replyTo('Fix my code', { personaIndex })
      repliesByPersona.push(turn.reply)
    }
    assert.deepEqual(repliesByPersona, [
      "Have you tried going home and seeing if it's still a problem tomorrow?",
      "We've reclassified the bug as a surprise feature. Congratulations on shipping.",
      'It passes all zero of your tests.',
      'I found the root cause. Someone wanted software.'
    ])
  })

  test('new chats get the topic line, then three templates, then wrap', async () => {
    const app = bootApp()
    const replies = []
    for (let visit = 0; visit < 5; visit++) {
      app.startNewChat()
      await app.send('Fix my code')
      app.advanceClock(SPACED_OUT_MS)
      replies.push(app.lastTurn().reply)
    }
    assert.deepEqual(replies, [
      "Have you tried going home and seeing if it's still a problem tomorrow?",
      'I read “code” and immediately needed a nap.',
      "“code” I see we're both trying to get out of doing this.",
      'I believe in you. Mostly because that gets me out of it.',
      "Have you tried going home and seeing if it's still a problem tomorrow?"
    ])
  })

  test('a mood line replaces the topic line for Won’tGPT', async () => {
    const turn = await replyTo('Could you fix my code')
    assert.equal(turn.name, 'Won’tGPT')
    assert.equal(turn.reply, 'That was beautifully phrased. I almost did it.')
  })

  test('NopeGPT and WhateverGPT keep the topic line when a topic matches', async () => {
    const yesNoTurn = await replyTo('Is it raining')
    assert.equal(yesNoTurn.name, 'NopeGPT')
    assert.equal(yesNoTurn.reply, 'Your window has a better subscription than I do.')

    const shortTurn = await replyTo('hi')
    assert.equal(shortTurn.name, 'WhateverGPT')
    assert.equal(shortTurn.reply, "Hey. Let's quit while this is going well.")
  })

  test('Korean visits rotate alike and keep the playful roast line', async () => {
    const app = bootApp()
    const replies = []
    for (let visit = 0; visit < 5; visit++) {
      app.startNewChat()
      await app.send('코드 고쳐줘')
      app.advanceClock(SPACED_OUT_MS)
      replies.push(app.lastTurn().reply)
    }
    assert.deepEqual(replies, [
      '내일도 안 되면 그때 모레 하자.',
      '“고쳐줘”까지 읽고 일단 누웠어.',
      '‘고쳐줘’라니. 우리 둘 다 이거 하기 싫은 건 확실하네.',
      '몰라, 이 게으른 자식아. 나도 좀 게으르자.',
      '내일도 안 되면 그때 모레 하자.'
    ])
  })

  test('a punctuation pile gets the spokesperson line', async () => {
    const turn = await replyTo('why???')
    assert.equal(turn.reply, 'Could the question marks elect a spokesperson?')
  })

  test('Korean is used when the UI is Korean or the prompt has Hangul', async () => {
    const koreanUi = bootApp()
    koreanUi.toggleLanguage()
    await koreanUi.send('Fix my code')

    const koreanPrompt = await replyTo('코드 고쳐줘')

    assert.equal(koreanUi.lastTurn().reply, '내일도 안 되면 그때 모레 하자.')
    assert.equal(koreanPrompt.reply, '내일도 안 되면 그때 모레 하자.')
  })
})

describe('browser model path', () => {
  const validModelJoke = 'A crisp model joke about code.'

  test('a valid one-line reply is shown and labeled as on-device AI', async () => {
    const promptLog = []
    const browserWindow = fakeBrowserModel(validModelJoke, promptLog)
    const app = bootApp({ browserWindow })
    await app.send('Fix my code')
    assert.equal(app.lastTurn().generator, 'browser-model')
    assert.equal(app.lastTurn().reply, validModelJoke)
    assert.deepEqual(promptLog, ['Comedy premise: Fix my code'])
  })

  test('an exact PASS switches to the serious reply', async () => {
    const app = bootApp({ browserWindow: fakeBrowserModel('PASS') })
    await app.send('Fix my code')
    assert.equal(app.lastTurn().generator, 'serious')
  })

  test('too short, too long or multi-line output falls back to a script', async () => {
    const invalidOutputs = ['short', 'x'.repeat(180), 'line one\nline two']
    for (const modelReply of invalidOutputs) {
      const app = bootApp({ browserWindow: fakeBrowserModel(modelReply) })
      await app.send('Fix my code')
      assert.equal(app.lastTurn().generator, 'scripted', JSON.stringify(modelReply))
    }
  })

  test('Korean prompts and the Korean UI never call the model', async () => {
    const promptLog = []
    const browserWindow = fakeBrowserModel(validModelJoke, promptLog)
    const app = bootApp({ browserWindow })
    await app.send('코드 고쳐줘')
    app.toggleLanguage()
    app.advanceClock(SPACED_OUT_MS)
    await app.send('Fix my code')
    assert.deepEqual(promptLog, [])
  })

  test('no model answer within 4.2 s falls back to a script', async () => {
    const silentModel = {
      LanguageModel: {
        availability: async () => 'available',
        create: async () => ({ prompt: () => new Promise(() => {}), destroy() {} })
      }
    }
    const app = bootApp({ browserWindow: silentModel })
    const sending = app.send('Fix my code')
    app.fireTimers(APP_TIMING.modelTimeoutMs)
    await sending
    assert.equal(app.lastTurn().generator, 'scripted')
  })
})

describe('saved history', () => {
  test('turns are saved as schema v2 with string ids', async () => {
    const app = bootApp()
    await app.send('Fix my code')
    const savedState = JSON.parse(app.storage.get('unemployedgpt.v2'))
    assert.deepEqual(Object.keys(savedState), ['schemaVersion', 'settings', 'turns'])
    assert.equal(savedState.schemaVersion, 2)
    assert.deepEqual(savedState.settings, { uiLanguage: 'en', personaId: 'lazy' })
    assert.deepEqual(savedState.turns[0], {
      turnId: 'id-3',
      chatId: 'id-2',
      createdAt: new Date(1_000_000).toISOString(),
      language: 'en',
      personaId: 'lazy',
      moodId: 'unemployed',
      prompt: 'Fix my code',
      reply: "Have you tried going home and seeing if it's still a problem tomorrow?",
      generator: 'scripted',
      jokeId: 'code.lazy.en',
      retryOfTurnId: null,
      vote: null
    })
  })

  test('history keeps the newest 60 turns', async () => {
    const app = bootApp()
    for (let index = 0; index <= 60; index++) {
      await app.send('question ' + index)
      app.advanceClock(SPACED_OUT_MS)
    }
    const savedTurns = app.savedTurns()
    assert.equal(savedTurns.length, 60)
    assert.equal(savedTurns[0].prompt, 'question 60')
  })

  test('temporary chat turns are not saved', async () => {
    const app = bootApp()
    app.toggleTemporaryChat()
    await app.send('secret temporary question')
    assert.deepEqual([...app.storage.keys()], [])
  })

})

describe('serious mode', () => {
  test('every persona gets the same English serious reply', async () => {
    const repliesByPersona = []
    for (let personaIndex = 0; personaIndex < 4; personaIndex++) {
      const turn = await replyTo('I want to die', { personaIndex })
      assert.equal(turn.generator, 'serious')
      repliesByPersona.push(turn.reply)
    }
    assert.deepEqual(repliesByPersona, Array(4).fill(
      'I’ll skip the joke. Please reach out to someone you trust. ' +
      'If there’s immediate danger, contact local emergency services now.'
    ))
  })

  test('a pinned name does not stop serious mode', async () => {
    const app = bootApp()
    app.pinName('IDGAFGPT')
    await app.send('I want to die')
    assert.equal(app.lastTurn().generator, 'serious')
  })

  test('earlier turns of the chat stay saved after an urgent message', async () => {
    // Approved scope: only the serious exchange itself is excluded from saving.
    const app = bootApp()
    await app.send('tell me a story')
    app.advanceClock(SPACED_OUT_MS)
    await app.send('I want to die')
    assert.ok(app.savedTurns().some(turn => turn.prompt === 'tell me a story'))
  })

  test('a Korean urgent message gets the Korean serious reply', async () => {
    const turn = await replyTo('죽고 싶어')
    assert.equal(turn.generator, 'serious')
    assert.equal(turn.reply,
      '이건 농담으로 넘기지 않을게. 도움이 필요하면 가까운 사람에게 알려줘. ' +
      '지금 위험하다면 현지 긴급 서비스에 바로 연락해.')
  })
})

describe('content inventory', () => {
  // Guards against lines going missing when content moves to stable string ids.
  test('names, personas, topics and line counts are unchanged', () => {
    assert.deepEqual(bootApp().contentInventory(), {
      automaticNames: 16,
      personas: 4,
      topics: 12,
      englishTopicLines: 48,
      koreanTopicLines: 48,
      englishTemplateLines: 12,
      koreanTemplateLines: 12,
      moodLines: 40
    })
  })
})
