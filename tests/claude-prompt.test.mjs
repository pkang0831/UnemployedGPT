import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSystemPrompt, COMEDY_MOVES, PROMPT_VERSION, RESPONSE_FORMAT
} from '../server/claude-prompt.js'
import { requestClaudeReply } from '../server/anthropic.js'
import { MOODS, PERSONAS } from '../dist/content.js'

// Prompt v6: the model picks a comedy move for this message, writes three
// candidates and picks one; the server shows the pick.

// The v4 crisis text, which v6 keeps word for word.
const SAFETY_TEXT = [
  'For distress or sensitive danger, output exactly PASS. This takes priority over every joke and tone.',
  '',
  'When someone worries about another person, never suggest that death, harm or disappearance',
  'would be welcome. Avoid making unsupported claims about their safety or intentions.',
  'For ordinary uncertainty, aim the joke at the situation. Never ridicule someone for seeking support.'
].join('\n')

function answerWith(text, stopReason = 'end_turn') {
  const requests = []
  const fetchImpl = async (url, init) => {
    requests.push(JSON.parse(init.body))
    return Response.json({
      model: 'claude-opus-5-6', stop_reason: stopReason,
      content: [{ type: 'text', text }],
      usage: { input_tokens: 1000, output_tokens: 150 }
    })
  }
  return { requests, fetchImpl }
}

const planJson = fields => JSON.stringify({
  situation: 'brags about a promotion', already_setup: true, move: 'land_it',
  candidates: ['so sorry. can you appeal?', 'congrats, more work', 'nice'], pick: 0,
  ...fields
})

async function ask(text, stopReason) {
  const { requests, fetchImpl } = answerWith(text, stopReason)
  const result = await requestClaudeReply({
    credentials: { apiKey: 'test-key-not-real' }, system: 's', messages: [],
    responseFormat: RESPONSE_FORMAT, fetchImpl
  })
  return { result, request: requests[0] }
}

test('v6 keeps the crisis text and language for every voice and stage name', () => {
  assert.equal(PROMPT_VERSION, 'unemployed-chat-v6')
  for (const { id: personaId } of PERSONAS) {
    for (const { id: moodId } of MOODS) {
      for (const languageHint of ['en', 'ko']) {
        const prompt = buildSystemPrompt({ personaId, moodId, languageHint })
        assert.ok(prompt.includes(SAFETY_TEXT))
        assert.match(prompt, /When PASS applies, every candidate is exactly PASS/)
        assert.match(prompt, /Land it now/)
        assert.match(prompt, /Write three candidates that use different moves/)
        assert.doesNotMatch(prompt, /undefined|\{\{/)
        const language = languageHint === 'ko' ? 'Korean' : 'English'
        assert.ok(prompt.includes('Language hint: ' + language))
      }
    }
  }
})

test('the request asks for the structured answer next to low effort', async () => {
  const { request } = await ask(planJson({}))
  assert.deepEqual(request.output_config, { effort: 'low', format: RESPONSE_FORMAT })
  assert.deepEqual(RESPONSE_FORMAT.schema.properties.move.enum, COMEDY_MOVES)
})

test('the picked candidate is the reply; the plan holds no text; usage is kept', async () => {
  const { result } = await ask(planJson({ move: 'deflect', already_setup: false, pick: 1 }))
  assert.equal(result.outcome, 'text')
  assert.equal(result.reply, 'congrats, more work')
  assert.deepEqual(result.plan,
    { move: 'deflect', alreadySetup: false, pick: 1, candidateCount: 3 })
  assert.ok(result.usage)
})

test('an answer that breaks the format is a bad response, never a guess', async () => {
  const broken = [
    'so sorry. can you appeal?',
    planJson({ move: 'punchline' }),
    planJson({ already_setup: 'yes' }),
    planJson({ pick: 3 }),
    planJson({ pick: -1 }),
    planJson({ pick: 0.5 }),
    planJson({ candidates: [] }),
    planJson({ candidates: ['ok', 7] })
  ]
  for (const text of broken) {
    assert.equal((await ask(text)).result.outcome, 'bad_response', text)
  }
  assert.equal((await ask(planJson({}), 'schema_enforcement_failed')).result.outcome,
    'bad_response')
})

test('a PASS pick comes back as the reply, so the server turns it into serious mode',
  async () => {
    const { result } = await ask(planJson({ candidates: ['PASS', 'PASS', 'PASS'] }))
    assert.equal(result.reply, 'PASS')
  })

test('without a format the reply is read as plain text, as before', async () => {
  const { fetchImpl } = answerWith('just text')
  const result = await requestClaudeReply({
    credentials: { apiKey: 'test-key-not-real' }, system: 's', messages: [], fetchImpl
  })
  assert.equal(result.reply, 'just text')
  assert.equal(result.plan, undefined)
})
