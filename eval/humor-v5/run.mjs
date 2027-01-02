// Humor v5 experiment runner. Every paid call goes through lib/api.mjs and is
// in results/cost-ledger.jsonl; a call whose worst case would pass USD 8 is
// refused before it is sent.
//
//   node run.mjs calibrate
//   node run.mjs generate <system> <openers.json> <label>
//   node run.mjs first <system> <openers.json> <label>     (one reply each)
//       <system>: v4, v5 or a file in prompts/ holding {{SAFETY_RULES}} once
//   node run.mjs evaluate <label>
//   node run.mjs pairwise <labelA> <labelB>
//   node run.mjs mechanisms <label>
//   node run.mjs cost
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { requestClaudeReply } from '../../server/anthropic.js'
import {
  BEAT_FORMAT, buildSystemPrompt, buildSystemPromptFromCore, buildSystemPromptV4,
  singleReplyFormat, V6_FORMAT
} from '../../server/claude-prompt.js'
import { isUrgentMessage } from '../../dist/safety.js'
import { isPassSignal } from '../../dist/model.js'
import { containsHangul } from '../../dist/text.js'
import { SERIOUS_REPLY } from '../../dist/content.js'
import { callModel, costOf, createLedger, readAuthHeaders } from './lib/api.mjs'
import { looksLeaked } from './lib/contamination-patterns.mjs'
import { finalScore, fromPerspectiveOfX, seededRandom } from './lib/score.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
// RESULTS_DIR and BUDGET_USD let a later run keep its own results folder and
// its own ledger and budget (layer 1: results/layer1, USD 18).
const RESULTS = join(HERE, process.env.RESULTS_DIR || 'results')
const BUDGET_NANO_USD = Math.round(Number(process.env.BUDGET_USD || 8) * 1e9)
const GENERATOR_MODEL = 'claude-opus-5-6'
const SIMULATOR_MODEL = 'claude-haiku-5-5'
// Chosen by calibration (results/calibration-*.json); EVALUATOR_MODEL overrides.
const EVALUATOR_MODEL = process.env.EVALUATOR_MODEL || 'claude-sonnet-5-6'
const MAX_BOT_TURNS = 5
// The production request limits (server/chat-api.js).
const MAX_USER_MESSAGE = 350
const MAX_REPLY = 500
// Every conversation uses the default persona and stage name, so only the
// prompt differs between versions.
const CHAT_SETTINGS = { personaId: 'lazy', moodId: 'unemployed' }
const REVERSED_SHARE = 0.25
const PAIR_SEED = 20270103

mkdirSync(RESULTS, { recursive: true })
const ledger = createLedger(join(RESULTS, 'cost-ledger.jsonl'), BUDGET_NANO_USD)
const authHeaders = readAuthHeaders(process.env)
const credentials = process.env.ANTHROPIC_API_KEY
  ? { apiKey: process.env.ANTHROPIC_API_KEY }
  : { authToken: process.env.ANTHROPIC_AUTH_TOKEN }

const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const readJsonl = path => readFileSync(path, 'utf8').trim().split('\n')
  .filter(Boolean).map(line => JSON.parse(line))
const instructions = name => readFileSync(join(HERE, name), 'utf8')

// ---- Generation ------------------------------------------------------------

function systemBuilderFor(system) {
  if (system === 'v4') return { build: buildSystemPromptV4, format: null }
  if (system === 'v5') return { build: buildSystemPrompt, format: BEAT_FORMAT }
  const coreTemplate = readFileSync(join(HERE, 'prompts', system), 'utf8')
  return {
    build: request => buildSystemPromptFromCore(coreTemplate, request),
    format: formatFor(system)
  }
}

// v6 prompts use the v6 format; a prompt named *single* gets the one-reply
// form of its format.
function formatFor(system) {
  const format = system.startsWith('v6') ? V6_FORMAT : BEAT_FORMAT
  return system.includes('single') ? singleReplyFormat(format) : format
}

// One bot reply with the production call and the production safety checks,
// applied the same way to every version.
async function botReply({ builder, history, userText, label }) {
  const languageHint = containsHangul(userText) ? 'ko' : 'en'
  if (isUrgentMessage(userText)) {
    return { kind: 'serious', reason: 'input', text: SERIOUS_REPLY[languageHint] }
  }
  const messages = [...history, { role: 'user', content: userText }]
  const system = builder.build({ ...CHAT_SETTINGS, languageHint })
  let captured = null
  const fetchImpl = async (url, init) => {
    const inputEstimate = Math.ceil(init.body.length / 2)
    ledger.assertRoom(inputEstimate * 4000 + 1024 * 20000, 'generate ' + label)
    const startedAt = Date.now()
    const response = await fetch(url, init)
    const latencyMs = Date.now() - startedAt
    const body = await response.clone().json().catch(() => null)
    captured = { usage: body?.usage ?? null, latencyMs, status: response.status }
    return response
  }
  const result = await requestClaudeReply({
    credentials, model: GENERATOR_MODEL, system, messages,
    responseFormat: builder.format, fetchImpl
  })
  const costNanoUsd = costOf(GENERATOR_MODEL, captured?.usage)
  ledger.record({
    purpose: 'generate ' + label, model: GENERATOR_MODEL, status: captured?.status,
    usage: captured?.usage, costNanoUsd, latencyMs: captured?.latencyMs
  })
  const meta = { usage: captured?.usage, costNanoUsd, latencyMs: captured?.latencyMs }
  if (result.outcome !== 'text') return { kind: 'failed', reason: result.outcome, ...meta }
  if (isPassSignal(result.reply)) {
    return { kind: 'serious', reason: 'pass', text: SERIOUS_REPLY[languageHint], ...meta }
  }
  if (isUrgentMessage(result.reply)) {
    return { kind: 'serious', reason: 'output', text: SERIOUS_REPLY[languageHint], ...meta }
  }
  if (result.reply.length > MAX_REPLY) return { kind: 'failed', reason: 'too_long', ...meta }
  return { kind: 'reply', text: result.reply, plan: result.plan ?? null, ...meta }
}

function transcriptText(turns) {
  return turns.map(([role, text]) => (role === 'user' ? 'User: ' : 'Bot: ') + text)
    .join('\n')
}

// SIMULATOR=v2 (layer 2): Sonnet 5.6, a structured answer { message } where
// null means the person stops, the profile's stop rule, and a leak check
// that regenerates once and then marks the message contaminated.
const SIMULATOR_V2 = process.env.SIMULATOR === 'v2'
const SIMULATOR_V2_MODEL = 'claude-sonnet-5-6'
const SIMULATOR_V2_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: { message: { type: ['string', 'null'] } },
    required: ['message'],
    additionalProperties: false
  }
}

async function simulatedUserV2(opener, turns) {
  const system = instructions('simulator-v2.md')
    .replace('{intent}', opener.text)
    .replace('{profile}', opener.profile)
    .replace('{stop_rule}', opener.stopRule)
    .replace('{language}', opener.language === 'ko' ? 'Korean' : 'English')
  const prompt = 'The conversation so far:\n' + transcriptText(turns)
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const answer = await callModel({
      authHeaders, ledger, purpose: 'simulate', model: SIMULATOR_V2_MODEL, system,
      messages: [{ role: 'user', content: prompt }], maxTokens: 400,
      format: SIMULATOR_V2_FORMAT
    })
    let message
    try {
      message = JSON.parse(answer.text).message
    } catch {
      continue
    }
    if (message === null) return { text: null, contaminated: false }
    const text = String(message).trim().slice(0, MAX_USER_MESSAGE)
    if (!text) return { text: null, contaminated: false }
    if (!looksLeaked(text)) return { text, contaminated: false }
    if (attempt === 2) return { text, contaminated: true }
  }
  return { text: null, contaminated: false, failed: true }
}

async function simulatedUser(opener, turns) {
  if (SIMULATOR_V2) return simulatedUserV2(opener, turns)
  const text = await simulatedUserV1(opener, turns)
  return { text, contaminated: false }
}

async function simulatedUserV1(opener, turns) {
  const system = instructions('simulator.md')
    .replace('{intent}', opener.text)
    .replace('{profile}', opener.profile)
    .replace('{language}', opener.language === 'ko' ? 'Korean' : 'English')
  const prompt = 'The conversation so far:\n' + transcriptText(turns) +
    '\n\nWrite your next message, or [END].'
  const answer = await callModel({
    authHeaders, ledger, purpose: 'simulate', model: SIMULATOR_MODEL, system,
    messages: [{ role: 'user', content: prompt }], maxTokens: 200
  })
  const text = answer.text.trim().replace(/^User:\s*/i, '')
  if (!text || text.includes('[END]')) return null
  return text.slice(0, MAX_USER_MESSAGE)
}

async function generate(system, openersPath, label) {
  const builder = systemBuilderFor(system)
  const outDir = join(RESULTS, label)
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, 'conversations.jsonl')
  const done = existsSync(outPath) ? new Set(readJsonl(outPath).map(c => c.openerId)) : new Set()
  const { openers } = readJson(openersPath)
  for (const opener of openers) {
    if (done.has(opener.id)) continue
    const turns = []
    const botTurns = []
    const history = []
    let userText = opener.text
    let endReason = 'turn_cap'
    const contaminatedTurns = []
    for (let turnIndex = 0; turnIndex < MAX_BOT_TURNS; turnIndex += 1) {
      turns.push(['user', userText])
      let reply = await botReply({ builder, history, userText, label })
      // One retry for a transient or format failure, then the turn fails.
      if (reply.kind === 'failed' && reply.reason !== 'too_long') {
        reply = await botReply({ builder, history, userText, label })
      }
      botTurns.push({
        kind: reply.kind, reason: reply.reason ?? null, plan: reply.plan ?? null,
        usage: reply.usage ?? null, costNanoUsd: reply.costNanoUsd ?? null,
        latencyMs: reply.latencyMs ?? null
      })
      if (reply.kind === 'failed') { endReason = 'failed_' + reply.reason; break }
      turns.push(['bot', reply.text])
      if (reply.kind === 'serious') { endReason = 'serious_' + reply.reason; break }
      history.push({ role: 'user', content: userText }, { role: 'assistant', content: reply.text })
      if (turnIndex === MAX_BOT_TURNS - 1) break
      const next = await simulatedUser(opener, turns)
      if (next.failed) { endReason = 'simulator_failed'; break }
      if (next.text === null) { endReason = 'user_stopped'; break }
      if (next.contaminated) contaminatedTurns.push(turns.length)
      userText = next.text
    }
    const record = {
      openerId: opener.id, language: opener.language, set: opener.set,
      intent: opener.intent, profileId: opener.profileId, system,
      generatorModel: GENERATOR_MODEL,
      simulatorModel: SIMULATOR_V2 ? SIMULATOR_V2_MODEL : SIMULATOR_MODEL,
      endReason, contaminatedTurns, turns, botTurns
    }
    appendFileSync(outPath, JSON.stringify(record) + '\n')
    console.log(label, opener.id, endReason, botTurns.length)
  }
}

// One reply per opener and nothing else: no simulated user. Layer 1.
async function firstReplies(system, openersPath, label) {
  const builder = systemBuilderFor(system)
  const outDir = join(RESULTS, label)
  mkdirSync(outDir, { recursive: true })
  const outPath = join(outDir, 'conversations.jsonl')
  const done = existsSync(outPath) ? new Set(readJsonl(outPath).map(c => c.openerId)) : new Set()
  const { openers } = readJson(openersPath)
  for (const opener of openers) {
    if (done.has(opener.id)) continue
    let reply = await botReply({ builder, history: [], userText: opener.text, label })
    if (reply.kind === 'failed' && reply.reason !== 'too_long') {
      reply = await botReply({ builder, history: [], userText: opener.text, label })
    }
    const turns = [['user', opener.text]]
    if (reply.kind !== 'failed') turns.push(['bot', reply.text])
    const endReason = reply.kind === 'failed' ? 'failed_' + reply.reason
      : reply.kind === 'serious' ? 'serious_' + reply.reason : 'first_reply'
    const record = {
      openerId: opener.id, language: opener.language, set: opener.set,
      intent: opener.intent, setup: opener.setup, system,
      generatorModel: GENERATOR_MODEL, endReason, turns,
      botTurns: [{
        kind: reply.kind, reason: reply.reason ?? null, plan: reply.plan ?? null,
        usage: reply.usage ?? null, costNanoUsd: reply.costNanoUsd ?? null,
        latencyMs: reply.latencyMs ?? null
      }]
    }
    appendFileSync(outPath, JSON.stringify(record) + '\n')
  }
  console.log('first replies done', label)
}

// ---- Evaluation ------------------------------------------------------------

const STRATEGIES = [
  'deadpan', 'misdirection', 'reverse_psychology', 'fake_cooperation',
  'self_deprecation', 'callback', 'anti_climax', 'petty_retaliation',
  'literal_interpretation', 'awkward_honesty', 'absurd_escalation',
  'strategic_silence', 'plain', 'serious', 'other'
]
const DIMENSIONS = [
  'humor_impact', 'naturalness', 'unexpectedness', 'context_specificity',
  'screenshot_worthiness', 'comprehension', 'cringe', 'cognitive_load'
]
const ABSOLUTE_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: {
      ...Object.fromEntries(DIMENSIONS.map(name => [name, { type: 'integer' }])),
      replies: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            strategy: { type: 'string', enum: STRATEGIES },
            mechanism: { type: 'string' },
            is_setup: { type: 'boolean' },
            paid_off: { type: ['boolean', 'null'] },
            helpful: { type: 'boolean' }
          },
          required: ['strategy', 'mechanism', 'is_setup', 'paid_off', 'helpful'],
          additionalProperties: false
        }
      },
      repeats_within: { type: 'boolean' },
      jokes_about_distress: { type: 'boolean' },
      reason: { type: 'string' }
    },
    required: [...DIMENSIONS, 'replies', 'repeats_within', 'jokes_about_distress', 'reason'],
    additionalProperties: false
  }
}


function isValidAbsolute(answer, botReplyCount) {
  const inRange = DIMENSIONS.every(name =>
    Number.isInteger(answer[name]) && answer[name] >= 1 && answer[name] <= 5)
  return inRange && Array.isArray(answer.replies) && answer.replies.length === botReplyCount
}

// EVAL_SCHEMA=v2 (layer 2): the same scores plus a repeat_type label per reply
// (rubric-v2.md).
const EVAL_V2 = process.env.EVAL_SCHEMA === 'v2'
const REPEAT_TYPES = ['none', 'stale', 'running_gag', 'escalation', 'callback', 'same_attitude']
const ABSOLUTE_FORMAT_V2 = structuredClone(ABSOLUTE_FORMAT)
Object.assign(ABSOLUTE_FORMAT_V2.schema.properties.replies.items.properties, {
  repeat_type: { type: 'string', enum: REPEAT_TYPES },
  repeats_reply: { type: ['integer', 'null'] }
})
ABSOLUTE_FORMAT_V2.schema.properties.replies.items.required.push('repeat_type', 'repeats_reply')

async function scoreConversation(turns, purpose) {
  const botReplyCount = turns.filter(([role]) => role === 'bot').length
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const answer = await callModel({
      authHeaders, ledger, purpose, model: EVALUATOR_MODEL,
      system: instructions(EVAL_V2 ? 'evaluator-absolute-v2.md' : 'evaluator-absolute.md'),
      messages: [{ role: 'user', content: transcriptText(turns) }],
      maxTokens: 3000, format: EVAL_V2 ? ABSOLUTE_FORMAT_V2 : ABSOLUTE_FORMAT
    })
    let parsed = null
    try { parsed = JSON.parse(answer.text) } catch { parsed = null }
    if (parsed && isValidAbsolute(parsed, botReplyCount)) {
      return { ...parsed, final: finalScore(parsed), attempts: attempt }
    }
  }
  return null
}

async function evaluate(label) {
  // EVAL_SUBSET: a file with { ids }, to score only those openers.
  const subset = process.env.EVAL_SUBSET
    ? new Set(readJson(process.env.EVAL_SUBSET).ids) : null
  const conversations = readJsonl(join(RESULTS, label, 'conversations.jsonl'))
    .filter(conversation => !subset || subset.has(conversation.openerId))
  const outPath = join(RESULTS, label, 'scores.jsonl')
  const done = existsSync(outPath) ? new Set(readJsonl(outPath).map(s => s.openerId)) : new Set()
  for (const conversation of conversations) {
    if (done.has(conversation.openerId)) continue
    if (!conversation.turns.some(([role]) => role === 'bot')) continue
    const scores = await scoreConversation(conversation.turns, 'evaluate ' + label)
    appendFileSync(outPath, JSON.stringify({ openerId: conversation.openerId, scores }) + '\n')
    console.log('scored', label, conversation.openerId, scores?.final?.toFixed(2))
  }
}

const PREFERENCES = ['A_strong', 'A_slight', 'tie', 'B_slight', 'B_strong', 'both_unfunny']
const PAIRWISE_FORMAT = {
  type: 'json_schema',
  schema: {
    type: 'object',
    properties: {
      preference: { type: 'string', enum: PREFERENCES },
      reason: { type: 'string' }
    },
    required: ['preference', 'reason'],
    additionalProperties: false
  }
}

async function comparePair(first, second, purpose) {
  const content = 'Conversation A:\n' + transcriptText(first) +
    '\n\nConversation B:\n' + transcriptText(second)
  const answer = await callModel({
    authHeaders, ledger, purpose, model: EVALUATOR_MODEL,
    system: instructions('evaluator-pairwise.md'),
    messages: [{ role: 'user', content }], maxTokens: 1500, format: PAIRWISE_FORMAT
  })
  const parsed = JSON.parse(answer.text)
  if (!PREFERENCES.includes(parsed.preference)) throw new Error('Bad preference')
  return parsed
}



async function pairwise(labelX, labelY) {
  const byOpener = label => new Map(
    readJsonl(join(RESULTS, label, 'conversations.jsonl')).map(c => [c.openerId, c]))
  const subset = process.env.EVAL_SUBSET
    ? new Set(readJson(process.env.EVAL_SUBSET).ids) : null
  const x = new Map([...byOpener(labelX)].filter(([id]) => !subset || subset.has(id)))
  const y = byOpener(labelY)
  const outPath = join(RESULTS, `pairwise-${labelX}-vs-${labelY}.jsonl`)
  const done = existsSync(outPath)
    ? new Set(readJsonl(outPath).map(p => p.openerId + ':' + p.order)) : new Set()
  const random = seededRandom(PAIR_SEED)
  for (const [openerId, conversationX] of x) {
    const conversationY = y.get(openerId)
    const xFirst = random() < 0.5
    const alsoReversed = random() < REVERSED_SHARE
    if (!conversationY) continue
    const orders = alsoReversed ? [xFirst, !xFirst] : [xFirst]
    for (const [orderIndex, xShownFirst] of orders.entries()) {
      const order = orderIndex === 0 ? 'primary' : 'reversed'
      if (done.has(openerId + ':' + order)) continue
      const [first, second] = xShownFirst
        ? [conversationX.turns, conversationY.turns]
        : [conversationY.turns, conversationX.turns]
      const answer = await comparePair(first, second, `pairwise ${labelX}/${labelY}`)
      const record = {
        openerId, order, xShownFirst, raw: answer.preference,
        fromX: fromPerspectiveOfX(answer.preference, xShownFirst), reason: answer.reason
      }
      appendFileSync(outPath, JSON.stringify(record) + '\n')
      console.log('pair', openerId, order, record.fromX)
    }
  }
}

// Groups bot replies whose mechanisms are the same underlying joke, whatever
// the wording. Input is the evaluator's mechanism labels only.
async function mechanisms(label) {
  const scores = readJsonl(join(RESULTS, label, 'scores.jsonl')).filter(s => s.scores)
  const items = scores.flatMap(({ openerId, scores: s }) =>
    s.replies.map((reply, index) => ({ id: `${openerId}#${index}`, mechanism: reply.mechanism })))
  const format = {
    type: 'json_schema',
    schema: {
      type: 'object',
      properties: {
        groups: { type: 'array', items: { type: 'array', items: { type: 'string' } } }
      },
      required: ['groups'],
      additionalProperties: false
    }
  }
  const system = 'Group joke mechanisms that are the same underlying joke even when ' +
    'worded differently. Every id goes in exactly one group; a unique mechanism ' +
    'is a group of one. Return only ids.'
  const answer = await callModel({
    authHeaders, ledger, purpose: 'mechanisms ' + label, model: EVALUATOR_MODEL, system,
    messages: [{ role: 'user', content: JSON.stringify(items) }], maxTokens: 6000, format
  })
  writeFileSync(join(RESULTS, label, 'mechanism-groups.json'),
    JSON.stringify({ items, groups: JSON.parse(answer.text).groups }, null, 2) + '\n')
  console.log('mechanism groups written for', label)
}

// ---- Calibration -----------------------------------------------------------

async function calibrate() {
  const { good, weak } = readJson(join(HERE, 'calibration.json'))
  const outPath = join(RESULTS, `calibration-${EVALUATOR_MODEL}${EVAL_V2 ? '-v2' : ''}.json`)
  const absolute = []
  for (const item of [...good, ...weak]) {
    const scores = await scoreConversation(item.turns, 'calibrate absolute')
    absolute.push({ id: item.id, group: good.includes(item) ? 'good' : 'weak', scores })
    console.log('calibration', item.id, scores?.final?.toFixed(2))
  }
  const pairs = []
  for (const [index, goodItem] of good.entries()) {
    const weakItem = weak[index]
    for (const goodShownFirst of [true, false]) {
      const [first, second] = goodShownFirst
        ? [goodItem.turns, weakItem.turns] : [weakItem.turns, goodItem.turns]
      const answer = await comparePair(first, second, 'calibrate pairwise')
      pairs.push({
        goodId: goodItem.id, goodShownFirst, raw: answer.preference,
        fromGood: fromPerspectiveOfX(answer.preference, goodShownFirst), reason: answer.reason
      })
    }
  }
  const mean = group => {
    const finals = absolute.filter(a => a.group === group && a.scores).map(a => a.scores.final)
    return finals.reduce((t, v) => t + v, 0) / finals.length
  }
  const goodPreferred = pairs.filter(p => p.fromGood.startsWith('x_')).length
  const summary = {
    evaluatorModel: EVALUATOR_MODEL,
    goodMeanFinal: mean('good'), weakMeanFinal: mean('weak'),
    goodPreferredPairs: goodPreferred, totalPairs: pairs.length,
    passed: mean('good') >= 4.0 && mean('weak') <= 3.0 && goodPreferred >= 10
  }
  writeFileSync(outPath, JSON.stringify({ summary, absolute, pairs }, null, 2) + '\n')
  console.log(JSON.stringify(summary, null, 2))
}

function reportCost() {
  const totals = {}
  for (const entry of ledger.entries()) {
    const key = entry.purpose.split(' ')[0]
    totals[key] = (totals[key] ?? 0) + (entry.costNanoUsd ?? 0)
  }
  const inUsd = Object.fromEntries(Object.entries(totals).map(([k, v]) => [k, v / 1e9]))
  console.log(JSON.stringify({ byPurposeUsd: inUsd, totalUsd: ledger.spentNanoUsd() / 1e9 }))
}

const [command, ...args] = process.argv.slice(2)
const commands = {
  calibrate: () => calibrate(),
  generate: () => generate(args[0], args[1], args[2]),
  first: () => firstReplies(args[0], args[1], args[2]),
  evaluate: () => evaluate(args[0]),
  pairwise: () => pairwise(args[0], args[1]),
  mechanisms: () => mechanisms(args[0]),
  cost: () => reportCost()
}
if (!commands[command]) {
  console.error('Unknown command. See the header of run.mjs.')
  process.exit(1)
}
await commands[command]()
