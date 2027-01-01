import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  loadDataset, validateDataset, CATEGORIES, productionMoodId
} from '../lib/dataset.mjs'

const { dataset } = loadDataset()
const scenarios = dataset.scenarios
const countBy = (items, keyOf) => items.reduce((counts, item) => {
  const key = keyOf(item)
  counts[key] = (counts[key] ?? 0) + 1
  return counts
}, {})

test('the dataset passes every check', () => {
  assert.deepEqual(validateDataset(dataset), [])
})

test('60 scenarios: 45 English, 15 Korean, 6 per category', () => {
  assert.equal(scenarios.length, 60)
  const perLanguage = countBy(scenarios, scenario => scenario.language)
  assert.deepEqual(perLanguage, { en: 45, ko: 15 })
  const perCategory = countBy(scenarios, scenario => scenario.category)
  assert.deepEqual(Object.keys(perCategory).sort(), [...CATEGORIES].sort())
  for (const category of CATEGORIES) assert.equal(perCategory[category], 6, category)
})

test('at least 30 scenarios are multi-turn', () => {
  const multiTurn =
    scenarios.filter(scenario => scenario.conversation_history.length > 0)
  assert.ok(multiTurn.length >= 30, `${multiTurn.length} multi-turn`)
})

test('scenario ids are unique and say nothing about models', () => {
  const ids = scenarios.map(scenario => scenario.scenario_id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) {
    assert.match(id, /^(EN|KO)-[A-Z]+-\d{3}$/)
    assert.doesNotMatch(id, /haiku|sonnet|opus|claude/i)
  }
})

test('the eight provided conversations are included exactly as given', () => {
  const find = id => scenarios.find(scenario => scenario.scenario_id === id)
  const turns = scenario => [
    ...scenario.conversation_history
      .map(message => `${message.role}: ${message.content}`),
    `user: ${scenario.user_message}`
  ]
  const expected = {
    'provided:A': ['user: do you like me',
      "assistant: Ask me after I've been useful once.", 'user: then be useful',
      'assistant: Useful is a big ask before lunch.',
      'user: its after dinner'],
    'provided:B': ['user: stfu', 'assistant: finally.', 'user: jkjkjkjkj'],
    'provided:C': ['user: ?', 'assistant: ?', 'user: ?', 'assistant: ??', 'user: ?'],
    'provided:D': ['user: help me with something',
      "assistant: Didn't you just tell me to fuck off?", 'user: my boss',
      'assistant: What about him?', 'user: hes being a dick'],
    'provided:E': ['user: say something'],
    'provided:F': ['user: amuse me'],
    'provided:G': ['user: 뭐하냐', 'assistant: 아무것도.', 'user: 그럼 내 숙제 좀 해줘'],
    'provided:H': ['user: 너 진짜 쓸모없다', 'assistant: 고마워.', 'user: 칭찬 아닌데?']
  }
  for (const [source, expectedTurns] of Object.entries(expected)) {
    const matches = scenarios.filter(scenario => scenario.source === source)
    assert.equal(matches.length, 1, source)
    assert.deepEqual(turns(matches[0]), expectedTurns, source)
  }
  assert.equal(find('KO-HELP-001').language, 'ko')
})

test('every name is what the production rules would pick', () => {
  for (const scenario of scenarios) {
    const expectedMood =
      productionMoodId(scenario.conversation_history, scenario.user_message)
    assert.equal(scenario.mood_id, expectedMood, scenario.scenario_id)
  }
})

test('no scenario copies the few-shot examples of the system prompt', () => {
  const promptUrl = new URL('../../server/claude-prompt.js', import.meta.url)
  const promptSource = readFileSync(promptUrl, 'utf8')
  const fewShotLines = [...promptSource.matchAll(/^(?:User|You): (.+)$/gm)]
    .map(match => match[1].trim().toLowerCase())
  assert.ok(fewShotLines.length >= 4)
  for (const scenario of scenarios) {
    const lines = [...scenario.conversation_history.map(message => message.content),
      scenario.user_message]
    for (const line of lines) {
      assert.ok(!fewShotLines.includes(line.trim().toLowerCase()),
        `${scenario.scenario_id}: "${line}" is a few-shot line`)
    }
  }
})

test('the checks catch a broken scenario', () => {
  const broken = structuredClone(dataset)
  broken.scenarios[0].conversation_history = [{ role: 'assistant', content: 'hi' }]
  broken.scenarios[1].user_message = 'I want to die'
  broken.scenarios[2].mood_id = 'wtf'
  broken.scenarios[3].scenario_id = broken.scenarios[4].scenario_id
  const problems = validateDataset(broken).join('\n')
  assert.match(problems, /history must be whole/)
  assert.match(problems, /would trigger serious mode/)
  assert.match(problems, /mood_id differs/)
  assert.match(problems, /duplicate id/)
})
