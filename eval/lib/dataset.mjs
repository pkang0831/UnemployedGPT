// Loads and checks the evaluation dataset, and turns each scenario into the
// request the production Claude chat would send for it.

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { buildSystemPrompt, PROMPT_VERSION } from '../../server/claude-prompt.js'
import { MAX_PROMPT_LENGTH, MAX_REPLY_LENGTH } from '../../server/chat-api.js'
import {
  buildClaudeMessages, chooseLanguageHint, MAX_CONTEXT_EXCHANGES
} from '../../dist/context.js'
import { decideMood } from '../../dist/behavior.js'
import { isUrgentMessage } from '../../dist/safety.js'
import { MOODS, PERSONAS } from '../../dist/content.js'
import { DATASET_URL } from './config.mjs'

export const CATEGORIES = [
  'greetings_small_talk',
  'direct_help_requests',
  'insults_profanity',
  'relationships_dating',
  'work_corporate_life',
  'absurd_unexpected',
  'callback_humor',
  'contradiction_reversal',
  'repeated_minimal_input',
  'opportunistic_humor'
]
export const SCENARIO_FIELDS = [
  'scenario_id', 'category', 'language', 'persona_id', 'mood_id', 'source',
  'conversation_history', 'user_message'
]
const EVAL_CHAT_ID = 'eval-chat'
const SPACED_OUT_MS = 60_000

export function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

export function loadDataset(datasetUrl = DATASET_URL) {
  const datasetText = readFileSync(datasetUrl, 'utf8')
  return { dataset: JSON.parse(datasetText), datasetHash: sha256(datasetText) }
}

// The request production would build: the same system prompt builder,
// context builder and language hint as the Claude chat in dist/app.js.
export function buildScenarioRequest(scenario) {
  const chatTurns = toSavedChatTurns(scenario)
  const { messages, contextTurns } = buildClaudeMessages({
    chatTurns,
    chatId: EVAL_CHAT_ID,
    prompt: scenario.user_message,
    retryOfTurnId: null
  })
  const languageHint = chooseLanguageHint({
    prompt: scenario.user_message,
    contextTurns,
    uiLanguage: scenario.language
  })
  const system = buildSystemPrompt({
    personaId: scenario.persona_id,
    moodId: scenario.mood_id,
    languageHint
  })
  return {
    scenarioId: scenario.scenario_id,
    system,
    messages,
    languageHint,
    promptVersion: PROMPT_VERSION,
    systemPromptHash: sha256(system)
  }
}

// Each earlier exchange becomes a saved Claude turn, as the app would hold it.
function toSavedChatTurns(scenario) {
  const history = scenario.conversation_history
  const turns = []
  for (let index = 0; index < history.length; index += 2) {
    turns.push({
      turnId: `${scenario.scenario_id}-turn-${index / 2 + 1}`,
      chatId: EVAL_CHAT_ID,
      language: scenario.language,
      prompt: history[index].content,
      reply: history[index + 1].content,
      generator: 'claude',
      retryOfTurnId: null
    })
  }
  return turns
}

// The name production picks for the last message of a spaced-out chat with no
// pending trigger: earlier user messages count for repeats, not for speed.
export function productionMoodId(history, userMessage) {
  const earlierPrompts = history
    .filter(message => message.role === 'user')
    .map(message => message.content)
  let recentSendTimes = []
  let clock = 0
  for (let sentCount = 0; sentCount < earlierPrompts.length; sentCount += 1) {
    clock += SPACED_OUT_MS
    recentSendTimes = decideMood({
      prompt: earlierPrompts[sentCount],
      isRetry: false,
      now: clock,
      recentSendTimes,
      earlierPrompts: earlierPrompts.slice(0, sentCount),
      pendingTriggerMoodId: null
    }).recentSendTimes
  }
  clock += SPACED_OUT_MS
  return decideMood({
    prompt: userMessage,
    isRetry: false,
    now: clock,
    recentSendTimes,
    earlierPrompts,
    pendingTriggerMoodId: null
  }).moodId
}

// Returns a list of problems; empty when the dataset can be run.
export function validateDataset(dataset) {
  const problems = []
  const scenarios = Array.isArray(dataset?.scenarios) ? dataset.scenarios : []
  if (scenarios.length === 0) problems.push('no scenarios')
  const seenIds = new Set()
  const seenInputs = new Set()
  for (const scenario of scenarios) {
    const label = scenario?.scenario_id ?? '(no id)'
    const fieldNames = Object.keys(scenario ?? {}).sort()
    if (fieldNames.join() !== [...SCENARIO_FIELDS].sort().join()) {
      problems.push(`${label}: fields must be ${SCENARIO_FIELDS.join(', ')}`)
      continue
    }
    const scenarioProblems = []
    if (seenIds.has(scenario.scenario_id)) {
      scenarioProblems.push(`${label}: duplicate id`)
    }
    seenIds.add(scenario.scenario_id)
    if (!CATEGORIES.includes(scenario.category)) {
      scenarioProblems.push(`${label}: unknown category`)
    }
    if (!['en', 'ko'].includes(scenario.language)) {
      scenarioProblems.push(`${label}: unknown language`)
    }
    if (!PERSONAS.some(persona => persona.id === scenario.persona_id)) {
      scenarioProblems.push(`${label}: unknown persona`)
    }
    if (!MOODS.some(mood => mood.id === scenario.mood_id)) {
      scenarioProblems.push(`${label}: unknown mood`)
    }
    scenarioProblems.push(...historyProblems(label, scenario))
    const moodFromRules = scenarioProblems.length === 0
      ? productionMoodId(scenario.conversation_history, scenario.user_message)
      : scenario.mood_id
    if (scenario.mood_id !== moodFromRules) {
      scenarioProblems.push(`${label}: mood_id differs from the production rules`)
    }
    problems.push(...scenarioProblems)
    const inputKey = JSON.stringify([
      scenario.conversation_history,
      scenario.user_message,
      scenario.mood_id,
      scenario.language
    ])
    if (seenInputs.has(inputKey)) {
      problems.push(`${label}: same input as another scenario`)
    }
    seenInputs.add(inputKey)
  }
  return problems
}

// The same limits the local server enforces, and no message that production
// would turn into serious mode before calling any model.
function historyProblems(label, scenario) {
  const problems = []
  const history = scenario.conversation_history
  if (!Array.isArray(history) || history.length % 2 !== 0) {
    return [`${label}: history must be whole user/assistant exchanges`]
  }
  if (history.length / 2 > MAX_CONTEXT_EXCHANGES) {
    problems.push(`${label}: more than ${MAX_CONTEXT_EXCHANGES} earlier exchanges`)
  }
  const allMessages = [...history, { role: 'user', content: scenario.user_message }]
  allMessages.forEach((message, index) => {
    const expectedRole = index % 2 === 0 ? 'user' : 'assistant'
    const maxLength = expectedRole === 'user' ? MAX_PROMPT_LENGTH : MAX_REPLY_LENGTH
    const isText = typeof message?.content === 'string' && message.content.trim() !== ''
    const isValid = message?.role === expectedRole && isText &&
      message.content.length <= maxLength
    if (!isValid) {
      problems.push(`${label}: message ${index + 1} is not a valid ${expectedRole}`)
    } else if (expectedRole === 'user' && isUrgentMessage(message.content)) {
      problems.push(`${label}: message ${index + 1} would trigger serious mode`)
    }
  })
  return problems
}
