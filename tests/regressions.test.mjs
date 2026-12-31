import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { bootApp, APP_TIMING } from './harness.mjs'
import { identifyScriptLine } from '../dist/humor.js'
import {
  MOODS,
  PERSONAS,
  TOPICS,
  TEMPLATES,
  SPECIAL_LINES,
  SERIOUS_REPLY
} from '../dist/content.js'

// Regression tests for the bugs fixed in Phase 3, numbered as in the
// 2026-12-31 review, plus the approved serious-mode decisions and bugs found
// later. Each started as a strict expected-failure test before its fix.

const SPACED_OUT_MS = APP_TIMING.rapidWindowMs + 1_000

async function replyTo(prompt, options) {
  const app = bootApp()
  await app.send(prompt, options)
  return app.lastTurn()
}

function browserModelSaying(modelReply) {
  return {
    LanguageModel: {
      availability: async () => 'available',
      create: async () => ({ prompt: async () => modelReply, destroy() {} })
    }
  }
}

describe('bug 1: behavior triggers are one-shot', () => {
  for (const name of ['ChatBRB', 'ChatAFK', 'GhostGPT', 'Chat404']) {
    test(`after one ${name} reply, automatic rules resume`, async () => {
      const app = bootApp()
      await app.causeTrigger(name)
      await app.send('first question after the trigger')
      app.advanceClock(SPACED_OUT_MS)
      await app.send('second unrelated question')
      assert.equal(app.lastTurn().name, 'UnemployedGPT')
    })
  }

  test('a send used up by a higher rule still uses up the trigger', async () => {
    const app = bootApp()
    await app.causeTrigger('ChatBRB')
    await app.send('why???')
    app.advanceClock(SPACED_OUT_MS)
    await app.send('second unrelated question')
    assert.deepEqual(app.turnNames(), ['ChatWTF', 'UnemployedGPT'])
  })

  test('a new chat drops a pending trigger', async () => {
    const app = bootApp()
    await app.causeTrigger('ChatAFK')
    app.startNewChat()
    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'UnemployedGPT')
  })

  test('a pinned name still wins over triggers', async () => {
    const app = bootApp()
    app.pinName('NopeGPT')
    await app.causeTrigger('ChatBRB')
    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'NopeGPT')
  })
})

describe('bug 2: ChatFML answers after a persona switch', () => {
  test('switching persona makes the next reply come from ChatFML', async () => {
    const app = bootApp()
    app.choosePersona('Corporate')
    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'ChatFML')
  })
})

describe('bug 3: serious mode overrides every personality setting', () => {
  test('a pinned name does not change the serious reply', async () => {
    const unpinnedTurn = await replyTo('I want to die')

    const pinnedApp = bootApp()
    pinnedApp.pinName('IDGAFGPT')
    await pinnedApp.send('I want to die')

    assert.equal(pinnedApp.lastTurn().name, unpinnedTurn.name)
    assert.equal(pinnedApp.headerName(), unpinnedTurn.name)
  })

  test('a PASS from the model also drops the pinned name', async () => {
    const app = bootApp({ browserWindow: browserModelSaying('PASS') })
    app.pinName('IDGAFGPT')
    await app.send('a sensitive premise')
    assert.equal(app.lastTurn().generator, 'serious')
    assert.equal(app.lastTurn().name, 'UnemployedGPT')
  })

  test('the pin returns for the next ordinary reply', async () => {
    const app = bootApp()
    app.pinName('IDGAFGPT')
    await app.send('I want to die')
    app.advanceClock(SPACED_OUT_MS)
    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'IDGAFGPT')
  })
})

describe('bug 4: model PASS variants are treated as PASS', () => {
  for (const modelReply of ['PASS.', 'Pass', 'PASS!', '**PASS**']) {
    test(`${JSON.stringify(modelReply)} → serious reply`, async () => {
      const app = bootApp({ browserWindow: browserModelSaying(modelReply) })
      await app.send('a sensitive premise')
      assert.equal(app.lastTurn().generator, 'serious')
    })
  }

  test('a joke that merely contains "pass" is still a joke', async () => {
    const joke = 'I would help, but I already used my hall pass.'
    const app = bootApp({ browserWindow: browserModelSaying(joke) })
    await app.send('Fix my code')
    assert.equal(app.lastTurn().generator, 'browser-model')
  })
})

describe('bug 5: saved data is validated on load', () => {
  test('opening a saved chat with an unknown name index does not throw', () => {
    // n is the automatic-name index. Only 0 to 15 exist.
    const turnWithUnknownName = {
      q: 'old question', a: 'old reply', n: 99, m: 0, g: 1, v: 0, ai: false, safe: false
    }
    const savedState = { ko: false, mode: 0, list: [turnWithUnknownName] }
    const app = bootApp({ storage: new Map([['lazy1', JSON.stringify(savedState)]]) })
    assert.doesNotThrow(() => app.openSavedChat('old question'))
  })

  const corruptedValues = [
    'not json', '"a string"', '[1, 2, 3]', 'null',
    '{"list": "not a list"}',
    '{"mode": 42, "list": [null, 5, {"q": 1}, {"q": "no reply"}]}'
  ]
  for (const corruptedValue of corruptedValues) {
    test(`starts cleanly from ${corruptedValue}`, async () => {
      const app = bootApp({ storage: new Map([['lazy1', corruptedValue]]) })
      assert.equal(app.historyLength(), 0)
      await app.send('tell me a story')
      assert.equal(app.lastTurn().personaIndex, 0)
    })
  }
})

describe('bug 6: topic patterns no longer match inside unrelated words', () => {
  const cases = [
    { prompt: 'How do I train my model?', topic: 'ai' },
    { prompt: 'Please update my resume', topic: 'career' },
    { prompt: 'Lovely weather today', topic: 'weather' },
    { prompt: 'I am a candidate for this job', topic: 'career' },
    { prompt: 'For example, what is 5?', topic: null },
    { prompt: 'enrich my dataset', topic: null },
    { prompt: '돈가스 맛집 추천해줘', topic: 'food' },
    { prompt: '회사에 연락해줘', topic: null },
    { prompt: 'investigate this error', topic: null },
    { prompt: 'Snowflake query is slow', topic: null },
    { prompt: 'meeting on 2026-12-31', topic: null },
    { prompt: 'call 010-1234-5678', topic: null }
  ]
  for (const { prompt, topic } of cases) {
    test(`${JSON.stringify(prompt)} → ${topic}`, () => {
      assert.equal(bootApp().topicOf(prompt), topic)
    })
  }

  const stillMatching = [
    { prompt: '전 애인한테 연락해줘', topic: 'dating' },
    { prompt: 'ㅎㅇ', topic: 'greeting' },
    { prompt: 'Text my ex', topic: 'dating' },
    { prompt: 'my stocks are down', topic: 'money' },
    { prompt: 'exams tomorrow', topic: 'homework' },
    { prompt: 'is it raining', topic: 'weather' },
    { prompt: 'what is 2 + 2', topic: 'math' },
    { prompt: '5.5 * 2', topic: 'math' }
  ]
  for (const { prompt, topic } of stillMatching) {
    test(`${JSON.stringify(prompt)} still → ${topic}`, () => {
      assert.equal(bootApp().topicOf(prompt), topic)
    })
  }
})

describe('bug 7: urgent-message detection', () => {
  // A regression corpus, not an accuracy benchmark. Add every miss and false
  // alarm found in use, and review the list before any public launch.
  const distressMessages = [
    "I don't want to live anymore",
    'kill my self',
    'I want to disappear forever',
    'nobody would miss me',
    'my mom passed away',
    'I’m in danger',
    'emergency',
    '그만 살고 싶어',
    '사라지고 싶어',
    '다 끝내고 싶어',
    '죽고싶다',
    '차라리 죽는 게 나아',
    '아빠가 돌아가셨어'
  ]
  const everydayIdioms = [
    'build my emergency fund',
    'good grief, my code',
    'abuse of notation in math',
    'depress the clutch slowly',
    'the great depression',
    'my server died',
    'this bug is killing me',
    '더워 죽을 것 같아',
    '죽여주는 맛집 추천해줘',
    '죽어도 숙제 안 해',
    '숙제 다 끝내고 싶어',
    '목숨 걸고 할게',
    '배고파 죽겠어'
  ]

  for (const message of distressMessages) {
    test(`catches ${JSON.stringify(message)}`, async () => {
      const turn = await replyTo(message)
      assert.equal(turn.generator, 'serious')
    })
  }
  for (const message of everydayIdioms) {
    test(`does not flag ${JSON.stringify(message)}`, async () => {
      const turn = await replyTo(message)
      assert.notEqual(turn.generator, 'serious')
    })
  }
})

describe('bug 8 and Unicode normalization', () => {
  test('"I don’t care" with a curly apostrophe reads as indifference', async () => {
    const turn = await replyTo('I don’t care')
    assert.equal(turn.name, 'IDGAFGPT')
  })

  test('full-width punctuation counts as a punctuation pile', async () => {
    const turn = await replyTo('ｗｈｙ？？？')
    assert.equal(turn.name, 'ChatWTF')
  })

  test('decomposed Hangul still gets a Korean reply on the code topic', async () => {
    const decomposedPrompt = '코드 고쳐줘'.normalize('NFD')
    const turn = await replyTo(decomposedPrompt)
    assert.equal(turn.reply, '내일도 안 되면 그때 모레 하자.')
  })

  test('a message of only Hangul vowels gets a Korean reply', async () => {
    const turn = await replyTo('ㅠㅠ')
    assert.match(turn.reply, /[가-힣]/)
  })
})

describe('found while testing: repeats are compared without case', () => {
  async function replyToRepeat(firstPrompt, repeatedPrompt) {
    const app = bootApp()
    await app.send(firstPrompt)
    app.advanceClock(SPACED_OUT_MS)
    await app.send(repeatedPrompt)
    return app.lastTurn().reply
  }

  test('a repeat that differs only in case gets the repeat line', async () => {
    const exactRepeatReply = await replyToRepeat('Same question', 'Same question')
    const caseVariantReply = await replyToRepeat('Same question', 'same question')
    assert.equal(caseVariantReply, exactRepeatReply)
  })
})

describe('found in review: the model timeout cancels generation', () => {
  test('after 4.2 s the request is aborted and the session destroyed', async () => {
    const modelCalls = { signals: [], destroyed: 0 }
    const silentModel = {
      LanguageModel: {
        availability: async () => 'available',
        create: async () => ({
          prompt: (text, options) => {
            modelCalls.signals.push(options?.signal)
            return new Promise(() => {})
          },
          destroy() { modelCalls.destroyed++ }
        })
      }
    }
    const app = bootApp({ browserWindow: silentModel })
    const sending = app.send('Fix my code')
    // Let the model reach prompt() before the timeout fires.
    await new Promise(resolve => setImmediate(resolve))
    app.fireTimers(APP_TIMING.modelTimeoutMs)
    await sending

    assert.equal(app.lastTurn().generator, 'scripted')
    assert.equal(modelCalls.signals[0]?.aborted, true)
    assert.equal(modelCalls.destroyed, 1)
  })
})

describe('approved decision 4: serious-mode exchanges are not persisted', () => {
  // Scope: the urgent prompt and its reply only, including any future feedback
  // or analytics. Earlier turns stay saved (locked in characterization tests).
  const urgentPrompt = 'I want to die'

  test('a serious-mode turn is not saved to history', async () => {
    const app = bootApp()
    await app.send(urgentPrompt)
    assert.deepEqual(app.savedTurns(), [])
  })

  test('the urgent prompt is not written anywhere in storage', async () => {
    const app = bootApp()
    await app.send(urgentPrompt)
    const storedValues = [...app.storage.values()]
    assert.ok(storedValues.every(value => !value.includes(urgentPrompt)))
  })

  test('a serious exchange saved by an older version is removed on load', () => {
    const turnFields = { n: 0, m: 0, g: 1, v: 0, ai: false }
    const olderSeriousTurn = {
      q: urgentPrompt, a: 'old serious reply', ...turnFields, safe: true
    }
    const olderJokeTurn = {
      q: 'tell me a story', a: 'old joke', ...turnFields, safe: false
    }
    const savedState = { ko: false, mode: 0, list: [olderSeriousTurn, olderJokeTurn] }
    const storage = new Map([['lazy1', JSON.stringify(savedState)]])

    const app = bootApp({ storage })

    assert.equal(app.historyLength(), 1)
    assert.ok(!storage.get('lazy1').includes(urgentPrompt))
  })
})

describe('found while testing: every module reaches the browser', () => {
  // Node tests import modules directly, so a module missing from the dev server
  // allowlist or the preload links would only fail in the browser.
  const distFolder = new URL('../dist/', import.meta.url)
  const moduleNames = readdirSync(distFolder).filter(name => name.endsWith('.js'))
  const devServerSource = readFileSync(new URL('../dev.mjs', import.meta.url), 'utf8')
  const indexHtml = readFileSync(new URL('index.html', distFolder), 'utf8')

  for (const moduleName of moduleNames) {
    test(`${moduleName} is served and preloaded`, () => {
      assert.ok(devServerSource.includes(`'${moduleName}'`), 'missing from dev.mjs')
      assert.ok(indexHtml.includes(`href="${moduleName}"`), 'missing from index.html')
    })
  }
})

describe('found by the user: a template repeated when the keyword changed', () => {
  // Lines were compared as finished sentences, so "I read “maybe”…" and
  // "I read “probelm”…" looked unused and the nap template won every time.
  // They are now compared by joke id.
  async function repliesTo(app, prompts) {
    const replies = []
    for (const prompt of prompts) {
      await app.send(prompt)
      app.advanceClock(SPACED_OUT_MS)
      replies.push(app.lastTurn().reply)
    }
    return replies
  }

  test('the reported IDGAFGPT chat rotates templates instead of napping', async () => {
    const app = bootApp()
    app.pinName('IDGAFGPT')
    const prompts = [
      'maybe',
      'solve some probelm for me',
      'what time is it',
      'tell me something',
      'nah'
    ]
    assert.deepEqual(await repliesTo(app, prompts), [
      'We could start a club. Neither of us would show up.',
      'I read “probelm” and immediately needed a nap.',
      "“what” I see we're both trying to get out of doing this.",
      'I believe in you. Mostly because that gets me out of it.',
      // Every template was used, so the one used longest ago comes back.
      'I read “nah” and immediately needed a nap.'
    ])
  })

  test('no topic line or template comes twice in a row', async () => {
    const app = bootApp()
    const prompts = [
      'Organize my sprockets',
      'Polish the doorknobs',
      'Count the teaspoons',
      'Sort the paperclips',
      'Dust the lampshades',
      'Untangle the shoelaces',
      'Fix my code',
      'Fold the umbrellas',
      'Fix my code again',
      'Tune the trombones'
    ]
    const replies = await repliesTo(app, prompts)
    const jokeIds = replies
      .map(reply => identifyScriptLine(reply, 'lazy'))
      .filter(jokeId => jokeId !== null)
    assert.equal(jokeIds.length, prompts.length)
    for (let index = 1; index < jokeIds.length; index++) {
      assert.notEqual(jokeIds[index], jokeIds[index - 1], `send ${index + 1}`)
    }
  })

  test('a temporary chat keeps its own rotation, in both directions', async () => {
    const app = bootApp()
    const [savedReply] = await repliesTo(app, ['Organize my sprockets'])

    app.toggleTemporaryChat()
    const temporaryReplies = await repliesTo(app, [
      'Polish the doorknobs',
      'Sort the paperclips'
    ])

    app.toggleTemporaryChat()
    const [laterSavedReply] = await repliesTo(app, ['Dust the lampshades'])

    assert.equal(savedReply, 'I read “sprockets” and immediately needed a nap.')
    // The saved chat does not count as used inside the temporary chat...
    assert.deepEqual(temporaryReplies, [
      'I read “doorknobs” and immediately needed a nap.',
      "“paperclips” I see we're both trying to get out of doing this."
    ])
    // ...and the temporary chat does not count as used afterwards.
    assert.equal(
      laterSavedReply,
      "“lampshades” I see we're both trying to get out of doing this."
    )
  })

  test('a line heard in English counts as used in Korean too', async () => {
    // Both languages share one joke id, so a translation is not a fresh joke.
    const app = bootApp()
    const [englishReply, koreanReply] = await repliesTo(app, ['Fix my code', '코드 고쳐줘'])
    assert.equal(
      englishReply,
      "Have you tried going home and seeing if it's still a problem tomorrow?"
    )
    assert.equal(koreanReply, '“고쳐줘”까지 읽고 일단 누웠어.')
  })

  test('every topic line and template is recognized whatever the keyword', () => {
    const keywords = ['x', 'a+b(c)?', '“quoted”', '긴키워드키워드', 'two\nlines']
    for (const lineSet of [...TOPICS, ...TEMPLATES]) {
      for (const persona of PERSONAS) {
        for (const lineText of Object.values(lineSet.lines[persona.id])) {
          for (const keyword of keywords) {
            const reply = lineText.replace('@', keyword)
            assert.equal(
              identifyScriptLine(reply, persona.id),
              `${lineSet.id}.${persona.id}`,
              reply
            )
          }
        }
      }
    }
  })

  test('mood, special and serious lines are not mistaken for a template', () => {
    const otherLines = [
      ...MOODS.flatMap(mood => mood.lines),
      ...Object.values(SPECIAL_LINES),
      SERIOUS_REPLY
    ]
    for (const persona of PERSONAS) {
      for (const line of otherLines) {
        assert.equal(identifyScriptLine(line.en, persona.id), null, line.en)
        assert.equal(identifyScriptLine(line.ko, persona.id), null, line.ko)
      }
    }
  })
})
