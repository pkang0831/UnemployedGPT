// Phase 6B model comparison.
//
//   node eval/run-comparison.mjs --estimate   plan and cost estimate, no requests
//   node eval/run-comparison.mjs --mock       mock API, writes eval/.mock-results/
//   node eval/run-comparison.mjs --live       paid API, writes eval/results/
//
// --live reads credentials from ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN, as
// the production server does. Nothing here prints or stores them.

import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { readCredentials } from '../server/anthropic.js'
import {
  CAPABILITIES_URL, LIVE_RESULTS_URL, MOCK_RESULTS_URL, LIVE_CACHE_URL, MOCK_CACHE_URL
} from './lib/config.mjs'
import { loadDataset } from './lib/dataset.mjs'
import { runComparison } from './lib/runner.mjs'
import { estimatePlan } from './lib/estimate.mjs'
import { createMockAnthropic } from './lib/mock-api.mjs'

const modes = ['--estimate', '--mock', '--live']
const mode = modes.find(flag => process.argv.includes(flag))
if (!mode) {
  console.error('Choose --estimate, --mock or --live.')
  process.exit(2)
}

const { dataset, datasetHash } = loadDataset()

if (mode === '--estimate') {
  console.log(JSON.stringify(await estimatePlan(dataset), null, 2))
  process.exit(0)
}

const isLive = mode === '--live'
const credentials = isLive ? readCredentials(process.env) : { apiKey: 'mock-key' }
if (!credentials) {
  console.error('Set ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN for --live.')
  process.exit(2)
}

const summary = await runComparison({
  dataset,
  datasetHash,
  mode: isLive ? 'live' : 'mock',
  credentials,
  fetchImpl: isLive ? fetch : createMockAnthropic().fetchImpl,
  outputUrl: isLive ? LIVE_RESULTS_URL : MOCK_RESULTS_URL,
  cacheUrl: isLive ? LIVE_CACHE_URL : MOCK_CACHE_URL,
  modelCapabilities: JSON.parse(readFileSync(CAPABILITIES_URL, 'utf8')),
  baseGitCommit: currentCommit(),
  log: line => console.error(line)
})

const { manifest } = summary
console.log(JSON.stringify({
  mode: manifest.mode,
  output: isLive ? 'eval/results/' : 'eval/.mock-results/',
  total_requests: manifest.total_requests,
  successful_requests: manifest.successful_requests,
  failed_requests: manifest.failed_requests,
  api_calls_this_run: manifest.api_calls_this_run,
  estimated_total_cost_usd: manifest.estimated_total_cost_usd
}, null, 2))

// The commit the run starts from, and whether files differed from it.
function currentCommit() {
  try {
    const commit = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' })
      .trim()
    const changes = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' })
    return { commit, uncommitted_changes: changes.trim() !== '' }
  } catch {
    return null
  }
}
