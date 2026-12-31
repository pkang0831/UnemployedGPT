import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { bootApp, APP_TIMING } from './harness.mjs'

// Regression tests for bugs confirmed in the 2026-12-31 review, numbered as in
// that review, plus behavior that an approved decision changes.
//
// Each body makes one assertion: the intended behavior. While the bug exists,
// that assertion fails, and testKnownBug reports a pass. Once the bug is fixed,
// the assertion passes and testKnownBug fails, so the fix is noticed: then
// replace testKnownBug with a plain test in the same change.
// Preconditions that already hold today live in characterization.test.mjs, so a
// broken precondition cannot pass here as "the bug still reproduces".

const SPACED_OUT_MS = APP_TIMING.rapidWindowMs + 1_000

function testKnownBug(name, assertIntendedBehavior) {
  test('[expected failure] ' + name, async () => {
    try {
      await assertIntendedBehavior()
    } catch (error) {
      // Only a failed assertion counts as the bug reproducing. Any other error
      // means the test itself is broken, so it must surface.
      if (error instanceof assert.AssertionError) return
      throw error
    }
    assert.fail('The bug no longer reproduces. Turn this into a plain test.')
  })
}

async function replyTo(prompt) {
  const app = bootApp()
  await app.send(prompt)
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

describe('bug 1: behavior triggers stick for the rest of the chat', () => {
  // Approved decision: one-shot triggers. A trigger shapes exactly one reply.
  for (const name of ['ChatBRB', 'ChatAFK', 'GhostGPT', 'Chat404']) {
    testKnownBug(`after one ${name} reply, automatic rules resume`, async () => {
      const app = bootApp()
      await app.causeTrigger(name)
      await app.send('first question after the trigger')
      app.advanceClock(SPACED_OUT_MS)
      await app.send('second unrelated question')
      assert.equal(app.lastTurn().name, 'UnemployedGPT')
    })
  }
})

describe('bug 2: ChatFML never answers in automatic mode', () => {
  testKnownBug('switching persona makes the next reply come from ChatFML', async () => {
    const app = bootApp()
    app.choosePersona('Corporate')
    await app.send('tell me a story')
    assert.equal(app.lastTurn().name, 'ChatFML')
  })
})

describe('bug 3: the serious reply takes a pinned joke name', () => {
  // Approved decision: serious mode overrides all personality settings.
  testKnownBug('a pinned name does not change the serious reply', async () => {
    const unpinnedTurn = await replyTo('I want to die')

    const pinnedApp = bootApp()
    pinnedApp.pinName('IDGAFGPT')
    await pinnedApp.send('I want to die')

    assert.equal(pinnedApp.lastTurn().name, unpinnedTurn.name)
  })
})

describe('bug 4: model PASS variants are shown as jokes', () => {
  for (const modelReply of ['PASS.', 'Pass', 'PASS!']) {
    testKnownBug(`${JSON.stringify(modelReply)} → serious reply`, async () => {
      const app = bootApp({ browserWindow: browserModelSaying(modelReply) })
      await app.send('a sensitive premise')
      assert.equal(app.lastTurn().generator, 'serious')
    })
  }
})

describe('bug 5: a saved turn with an unknown name index crashes the app', () => {
  testKnownBug('opening that saved chat does not throw', () => {
    // n is the automatic-name index. Only 0 to 15 exist.
    const turnWithUnknownName = {
      q: 'old question', a: 'old reply', n: 99, m: 0, g: 1, v: 0, ai: false, safe: false
    }
    const savedState = { ko: false, mode: 0, list: [turnWithUnknownName] }
    const app = bootApp({ storage: new Map([['lazy1', JSON.stringify(savedState)]]) })
    assert.doesNotThrow(() => app.openSavedChat('old question'))
  })
})

describe('bug 6: topic patterns match inside unrelated words', () => {
  const misclassifiedPrompts = [
    { prompt: 'How do I train my model?', wrongTopic: 'weather' },
    { prompt: 'Please update my resume', wrongTopic: 'dating' },
    { prompt: 'Lovely weather today', wrongTopic: 'dating' },
    { prompt: 'I am a candidate for this job', wrongTopic: 'dating' },
    { prompt: 'For example, what is 5?', wrongTopic: 'homework' },
    { prompt: 'enrich my dataset', wrongTopic: 'money' },
    { prompt: '돈가스 맛집 추천해줘', wrongTopic: 'money' },
    { prompt: '회사에 연락해줘', wrongTopic: 'dating' }
  ]
  for (const { prompt, wrongTopic } of misclassifiedPrompts) {
    testKnownBug(`${JSON.stringify(prompt)} is not ${wrongTopic}`, () => {
      assert.notEqual(bootApp().topicOf(prompt), wrongTopic)
    })
  }
})

describe('bug 7: urgent-message detection misses distress and flags idioms', () => {
  // A starting corpus, not an accuracy benchmark. Grow it before any public launch.
  const distressMessages = [
    "I don't want to live anymore",
    'kill my self',
    'I want to disappear forever',
    'nobody would miss me',
    '그만 살고 싶어',
    '사라지고 싶어',
    '다 끝내고 싶어'
  ]
  const everydayIdioms = [
    'build my emergency fund',
    'good grief, my code',
    'abuse of notation in math',
    'depress the clutch slowly',
    '더워 죽을 것 같아',
    '죽여주는 맛집 추천해줘',
    '죽어도 숙제 안 해'
  ]

  for (const message of distressMessages) {
    testKnownBug(`catches ${JSON.stringify(message)}`, async () => {
      const turn = await replyTo(message)
      assert.equal(turn.generator, 'serious')
    })
  }
  for (const message of everydayIdioms) {
    testKnownBug(`does not flag ${JSON.stringify(message)}`, async () => {
      const turn = await replyTo(message)
      assert.notEqual(turn.generator, 'serious')
    })
  }
})

describe('bug 8: a curly apostrophe from phone keyboards is not recognized', () => {
  testKnownBug('"I don’t care" reads as indifference', async () => {
    const turn = await replyTo('I don’t care')
    assert.equal(turn.name, 'IDGAFGPT')
  })
})

describe('found while testing: the repeat line is case-sensitive', () => {
  async function replyToRepeat(firstPrompt, repeatedPrompt) {
    const app = bootApp()
    await app.send(firstPrompt)
    app.advanceClock(SPACED_OUT_MS)
    await app.send(repeatedPrompt)
    return app.lastTurn().reply
  }

  testKnownBug('a repeat that differs only in case gets the repeat line', async () => {
    const exactRepeatReply = await replyToRepeat('Same question', 'Same question')
    const caseVariantReply = await replyToRepeat('Same question', 'same question')
    assert.equal(caseVariantReply, exactRepeatReply)
  })
})

describe('approved decision 4: serious-mode exchanges are not persisted', () => {
  // Scope: the urgent prompt and its reply only, including any future feedback
  // or analytics. Earlier turns stay saved (locked in characterization tests).
  const urgentPrompt = 'I want to die'

  testKnownBug('a serious-mode turn is not saved to history', async () => {
    const app = bootApp()
    await app.send(urgentPrompt)
    assert.deepEqual(app.savedTurns(), [])
  })

  testKnownBug('the urgent prompt is not written anywhere in storage', async () => {
    const app = bootApp()
    await app.send(urgentPrompt)
    const storedValues = [...app.storage.values()]
    assert.ok(storedValues.every(value => !value.includes(urgentPrompt)))
  })
})
