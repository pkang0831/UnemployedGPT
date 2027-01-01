// Runs a Phase 6D session and takes the user's turns over a local control
// port, so that each next user message is written after reading the actual
// previous reply.
//
//   ANTHROPIC_AUTH_TOKEN="$(ant auth print-credentials --access-token)" \
//     node eval/phase6d/run-session.mjs
//   POST http://127.0.0.1:4180/turns   {"turns": [{"conversation_id": "...",
//                                        "user_message": "...",
//                                        "pause_seconds": 20}]}
//   POST http://127.0.0.1:4180/finish  writes eval/conversations/phase6d/
//
// Turns in one POST run one after another. Every turn is also appended to
// eval/phase6d/.cache/turns.jsonl (not committed) as it happens.

import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { readCredentials, resolveClaudeModel } from '../../server/anthropic.js'
import { PROMPT_VERSION } from '../../server/claude-prompt.js'
import {
  startSession,
  DEFAULT_PAUSE_SECONDS,
  MINIMUM_REQUEST_GAP_MS,
  PRICES_USD_PER_MILLION_TOKENS,
  TURNS_PER_CONVERSATION
} from './lib/session.mjs'
import { TYPING_MS } from './lib/app-instance.mjs'
import {
  buildConversationsDocument,
  buildGenerationMetrics,
  renderConversationsMarkdown,
  summarizeRequestSettings
} from './lib/report.mjs'

const CONTROL_PORT = Number(process.env.PHASE6D_CONTROL_PORT || 4180)
const MAX_CONTROL_BODY_BYTES = 64 * 1024
const repositoryRoot = new URL('../../', import.meta.url)
const resultsDirectory = new URL('../conversations/phase6d/', import.meta.url)
const cacheDirectory = new URL('./.cache/', import.meta.url)
const turnLogFile = new URL('turns.jsonl', cacheDirectory)

// The production files the pipeline runs; the manifest records their hashes.
const PRODUCTION_FILES = [
  'dist/app.js', 'dist/behavior.js', 'dist/chat-client.js', 'dist/content.js',
  'dist/context.js', 'dist/humor.js', 'dist/safety.js', 'dist/storage.js',
  'dist/events.js', 'dist/text.js', 'server/anthropic.js', 'server/chat-api.js',
  'server/claude-prompt.js'
]

function git(...args) {
  return execFileSync('git', args, { cwd: repositoryRoot, encoding: 'utf8' }).trim()
}

function productionFilesUnchanged() {
  try {
    git('diff', '--quiet', 'HEAD', '--', 'dist', 'server', 'dev.mjs')
    return true
  } catch {
    return false
  }
}

async function hashProductionFiles() {
  const hashes = {}
  for (const path of PRODUCTION_FILES) {
    const contents = await readFile(new URL(path, repositoryRoot))
    hashes[path] = createHash('sha256').update(contents).digest('hex')
  }
  return hashes
}

async function main() {
  const credentials = readCredentials(process.env)
  if (!credentials) {
    console.error('No ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN in the environment.')
    process.exit(1)
  }
  const model = resolveClaudeModel(process.env)
  if (!productionFilesUnchanged()) {
    console.error('Production files differ from HEAD; commit or revert them first.')
    process.exit(1)
  }
  const scenariosText = await readFile(new URL('./scenarios.json', import.meta.url))
  const { scenarios } = JSON.parse(scenariosText)
  const runCommit = git('rev-parse', 'HEAD')
  // The last commit that changed production code: what this run measures.
  const productionCommit = git('log', '-1', '--format=%H', '--', 'dist', 'server',
    'dev.mjs')
  const productionFileHashes = await hashProductionFiles()
  const startedAt = new Date().toISOString()
  await mkdir(cacheDirectory, { recursive: true })

  const session = await startSession({ credentials, model, scenarios })
  console.log(`Phase 6D session: ${model}, test server on 127.0.0.1:` +
    `${session.serverPort}, control on 127.0.0.1:${CONTROL_PORT}`)

  async function runTurns(requestedTurns) {
    const results = []
    for (const requested of requestedTurns) {
      const record = await session.runTurn({
        conversationId: requested.conversation_id,
        userMessage: requested.user_message,
        pauseSeconds: requested.pause_seconds
      })
      await appendFile(turnLogFile, JSON.stringify(record) + '\n')
      console.log(`${record.conversation_id} #${record.turn_number} ${record.status}` +
        (record.error_code ? ` ${record.error_code}` : ''))
      results.push(record)
    }
    return results
  }

  async function finish() {
    const conversations = session.conversations()
    const finishedAt = new Date().toISOString()
    const document = buildConversationsDocument(conversations,
      { generatedAt: finishedAt, modelId: model })
    const metrics = buildGenerationMetrics(conversations)
    const manifest = buildManifest({
      model, startedAt, finishedAt, runCommit, productionCommit,
      productionFileHashes,
      scenarios, metrics, requestSettings: summarizeRequestSettings(conversations),
      productionUnchangedAtEnd: productionFilesUnchanged()
    })
    await mkdir(resultsDirectory, { recursive: true })
    const files = {
      'conversations.json': JSON.stringify(document, null, 2) + '\n',
      'conversations.md': renderConversationsMarkdown(document),
      'generation-metrics.json': JSON.stringify(metrics, null, 2) + '\n',
      'experiment-manifest.json': JSON.stringify(manifest, null, 2) + '\n'
    }
    for (const [name, contents] of Object.entries(files)) {
      await writeFile(new URL(name, resultsDirectory), contents)
    }
    return metrics.totals
  }

  const controlServer = createServer(async (request, response) => {
    const reply = (statusCode, body) => {
      response.writeHead(statusCode, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(body, null, 1))
    }
    // Only local scripts, never a web page, may drive the session.
    if (request.headers.origin || request.method !== 'POST') {
      return reply(403, { error: 'forbidden' })
    }
    try {
      if (request.url === '/turns') {
        const { turns } = JSON.parse(await readBody(request))
        return reply(200, { results: await runTurns(turns) })
      }
      if (request.url === '/finish') {
        const totals = await finish()
        reply(200, { totals })
        await session.close()
        controlServer.close()
        return
      }
      return reply(404, { error: 'not_found' })
    } catch (error) {
      return reply(400, { error: error.message })
    }
  })
  controlServer.listen(CONTROL_PORT, '127.0.0.1')
}

async function readBody(request) {
  let body = ''
  for await (const chunk of request) {
    body += chunk
    if (body.length > MAX_CONTROL_BODY_BYTES) throw new Error('Body too large')
  }
  return body
}

function buildManifest({
  model, startedAt, finishedAt, runCommit, productionCommit, productionFileHashes,
  scenarios, metrics, requestSettings, productionUnchangedAtEnd
}) {
  return {
    experiment: 'phase6d-conversation-eval',
    purpose: 'End-to-end free-conversation quality evaluation through the ' +
      'production pipeline. The evaluator is an external ChatGPT reading this ' +
      'folder on GitHub. Claude Code generated the conversations and did not ' +
      'rate, rank, select or comment on any reply.',
    started_at: startedAt,
    finished_at: finishedAt,
    code: {
      run_commit: runCommit,
      production_commit: productionCommit,
      production_branch: 'feature/phase6c-opus',
      production_files_unchanged_at_start: true,
      production_files_unchanged_at_end: productionUnchangedAtEnd,
      production_file_sha256: productionFileHashes
    },
    pipeline: [
      'dist/app.js startApp: urgent-message check, mood and persona decisions, ' +
        'buildClaudeMessages context (up to 6 earlier Claude exchanges)',
      'dist/chat-client.js requestClaudeReply: same-origin POST /api/chat and ' +
        'its answer checks',
      'server/chat-api.js createChatApi: origin, shape, safety and rate checks, ' +
        '15 s timeout, reply cleanup',
      'server/anthropic.js requestClaudeReply with the server/claude-prompt.js ' +
        'system prompt'
    ],
    model_requested: model,
    model_counts: metrics.model_counts,
    prompt_version: PROMPT_VERSION,
    request_settings_sent: requestSettings,
    not_sent: ['thinking (model default, adaptive)', 'temperature, top_p, top_k',
      'fallbacks'],
    pricing: {
      source: 'https://platform.claude.com/docs/en/about-claude/pricing',
      read_on: '2027-01-01',
      usd_per_million_tokens: PRICES_USD_PER_MILLION_TOKENS
    },
    test_environment: {
      server: 'createChatApi on 127.0.0.1 with a random port, in its own process, ' +
        'apart from the dev server on port 4173',
      storage: 'a new, empty in-memory storage per conversation; no real ' +
        'user history or browser data',
      chat_ids: 'a new random UUID chat per conversation (crypto.randomUUID)',
      node: process.version
    },
    timing: {
      pause_seconds_default: DEFAULT_PAUSE_SECONDS,
      pause_note: 'Each later turn records pause_seconds_before, the simulated ' +
        'time since the previous send. The app\'s fake clock moves by that ' +
        'pause; the last ' + TYPING_MS / 1000 + ' s are typing (a key press ' +
        'resets the idle timer), so the idle name triggers only after 30 s ' +
        'without a key press, as in the browser.',
      minimum_request_gap_ms: MINIMUM_REQUEST_GAP_MS,
      request_gap_note: 'Real requests start at least this far apart so the ' +
        'server limit of 20 a minute is never hit because of the test pace.'
    },
    not_simulated: [
      'tab switches, votes, erased drafts, persona switching and name pinning: ' +
        'no such user actions in these conversations',
      'the browser on-device model: not used in a Claude chat'
    ],
    user_role: {
      first_messages: 'eval/phase6d/scenarios.json, written before the run',
      later_messages: 'written live by Claude Code (model claude-opus-5-5) ' +
        'acting as an ordinary user, after reading the actual previous reply; ' +
        'no future user message was fixed in advance',
      guidelines: [
        'behave like texting a friend',
        'do not laugh at replies that are not funny',
        'push back when the reply makes no sense',
        'change topic sometimes and bring up earlier messages',
        'do not only set up easy jokes',
        'use typos, slang and short messages naturally',
        'never tell the chatbot the evaluation criteria'
      ]
    },
    conditions: [
      'production code unchanged; production model, prompt, context builder, ' +
        'mood and persona logic, safety and output checks',
      'no assistant reply written, edited, selected or regenerated',
      'failed turns are recorded (status "error"); no automatic retry',
      'no real user data'
    ],
    scenarios: scenarios.map(scenario => ({
      conversation_id: scenario.conversation_id,
      language: scenario.language,
      topic: scenario.topic
    })),
    turns_per_conversation: TURNS_PER_CONVERSATION,
    totals: metrics.totals,
    files: ['conversations.json', 'conversations.md', 'generation-metrics.json',
      'experiment-manifest.json']
  }
}

main()
