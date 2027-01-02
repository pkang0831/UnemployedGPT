import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  BEAT_FORMAT, BEAT_ROLES, buildSystemPrompt, buildSystemPromptV4, PROMPT_VERSION
} from '../server/claude-prompt.js'
import { requestClaudeReply } from '../server/anthropic.js'
import { MOODS, PERSONAS } from '../dist/content.js'

// Humor v5: one beat per turn, three candidates, the model's pick is shown.

const FAKE_KEY = { apiKey: 'test-key-not-real' }
// The safety block as it stands in v4, the version on the public site.
const SAFETY_TEXT = buildSystemPromptV4({
  personaId: 'lazy', moodId: 'unemployed', languageHint: 'en'
}).split('\n').slice(1, 6).join('\n')

function answerWith(text, stopReason = 'end_turn') {
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({
      model: 'claude-opus-5-6',
      stop_reason: stopReason,
      content: [{ type: 'text', text }]
    })
  }
  return { requests, fetchImpl }
}

function beatJson(fields) {
  return JSON.stringify({
    situation: 'asks for money',
    open_bait: null,
    role: 'bait',
    candidates: ['How much?', 'Cash or card?', 'Same.'],
    pick: 0,
    ...fields
  })
}

async function ask(text, stopReason) {
  const { requests, fetchImpl } = answerWith(text, stopReason)
  const result = await requestClaudeReply({
    credentials: FAKE_KEY, system: 's', messages: [], responseFormat: BEAT_FORMAT,
    fetchImpl
  })
  return { result, request: requests[0] }
}

test('v5 asks for one beat and keeps v4\'s safety text word for word', () => {
  assert.equal(PROMPT_VERSION, 'unemployed-chat-v5')
  for (const { id: personaId } of PERSONAS) {
    for (const { id: moodId } of MOODS) {
      for (const languageHint of ['en', 'ko']) {
        const prompt = buildSystemPrompt({ personaId, moodId, languageHint })
        assert.match(prompt, /play one beat/)
        assert.match(prompt, /Never set up and pay\noff in the same line/)
        assert.match(prompt, /never on their pain/)
        assert.ok(prompt.includes(SAFETY_TEXT))
        assert.doesNotMatch(prompt, /undefined/)
        const language = languageHint === 'ko' ? 'Korean' : 'English'
        assert.ok(prompt.includes('Language hint: ' + language))
      }
    }
  }
})

test('the request carries the beat format next to low effort', async () => {
  const { request } = await ask(beatJson({}))
  assert.deepEqual(request.output_config, { effort: 'low', format: BEAT_FORMAT })
  assert.deepEqual(BEAT_FORMAT.schema.properties.role.enum, BEAT_ROLES)
})

test('the picked candidate is the reply; the plan holds no text', async () => {
  const { result } = await ask(beatJson({ role: 'payoff', pick: 1 }))
  assert.equal(result.outcome, 'text')
  assert.equal(result.reply, 'Cash or card?')
  assert.deepEqual(result.plan, { role: 'payoff', pick: 1, candidateCount: 3 })
})

test('an answer that breaks the format is a bad response, never a guess', async () => {
  const broken = [
    'How much?',
    beatJson({ role: 'punchline' }),
    beatJson({ pick: 3 }),
    beatJson({ pick: -1 }),
    beatJson({ pick: 0.5 }),
    beatJson({ candidates: [] }),
    beatJson({ candidates: ['ok', 7] })
  ]
  for (const text of broken) {
    const { result } = await ask(text)
    assert.equal(result.outcome, 'bad_response', text)
  }
  const { result } = await ask(beatJson({}), 'schema_enforcement_failed')
  assert.equal(result.outcome, 'bad_response')
})

test('a blank picked candidate is an empty reply', async () => {
  const { result } = await ask(beatJson({ candidates: ['  '] }))
  assert.equal(result.outcome, 'empty')
})

test('a v6 plan names the move and whether the message was a setup', async () => {
  const text = JSON.stringify({
    situation: 'brag', already_setup: true, move: 'land_it',
    candidates: ['Congrats, now pay for lunch.'], pick: 0
  })
  const { result } = await ask(text)
  assert.equal(result.reply, 'Congrats, now pay for lunch.')
  assert.deepEqual(result.plan,
    { move: 'land_it', alreadySetup: true, pick: 0, candidateCount: 1 })
  const missingSetup = JSON.stringify({ situation: 's', move: 'land_it', candidates: ['x'], pick: 0 })
  assert.equal((await ask(missingSetup)).result.outcome, 'bad_response')
})

test('the one-reply format has a reply and no candidates or pick', async () => {
  const { singleReplyFormat, V6_FORMAT } = await import('../server/claude-prompt.js')
  const single = singleReplyFormat(V6_FORMAT)
  assert.deepEqual(Object.keys(single.schema.properties).sort(),
    ['already_setup', 'move', 'reply', 'situation'])
  assert.ok(!single.schema.required.includes('candidates'))
  const text = JSON.stringify({ situation: 's', already_setup: false, move: 'deadpan', reply: 'No.' })
  const { result } = await ask(text)
  assert.equal(result.reply, 'No.')
  assert.deepEqual(result.plan,
    { move: 'deadpan', alreadySetup: false, pick: 0, candidateCount: 1 })
})
