// Analysis of a completed evaluation, run after the evaluator has fixed its
// scores.
//
//   node eval/analyze-results.mjs --evaluation <file> [--results <dir>] [--out <file>]
//
// <dir> holds blind-responses.json, model-mapping.json and
// generation-metrics.json (default eval/results/). The evaluation must pass
// the checks in lib/evaluation.mjs first.

import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { MODELS, LIVE_RESULTS_URL } from './lib/config.mjs'
import { loadDataset } from './lib/dataset.mjs'
import { validateEvaluation } from './lib/evaluation.mjs'
import { analyzeResults } from './lib/analysis.mjs'
import { RESULT_FILES } from './lib/runner.mjs'

const evaluationPath = optionValue('--evaluation')
if (!evaluationPath) {
  console.error('Usage: node eval/analyze-results.mjs --evaluation <file> ' +
    '[--results <dir>] [--out <file>]')
  process.exit(2)
}
const resultsOption = optionValue('--results')
const resultsUrl = resultsOption
  ? pathToFileURL(resolve(resultsOption) + '/')
  : LIVE_RESULTS_URL
const readJson = url => JSON.parse(readFileSync(url, 'utf8'))

const evaluation = readJson(pathToFileURL(resolve(evaluationPath)))
const blindResponses = readJson(new URL(RESULT_FILES.blind, resultsUrl))
const problems = validateEvaluation(evaluation, blindResponses)
if (problems.length > 0) {
  console.error('The evaluation is incomplete or inconsistent:\n' + problems.join('\n'))
  process.exit(1)
}

const analysis = analyzeResults({
  evaluation,
  blindResponses,
  mapping: readJson(new URL(RESULT_FILES.mapping, resultsUrl)),
  metrics: readJson(new URL(RESULT_FILES.metrics, resultsUrl)),
  models: MODELS,
  scenarios: loadDataset().dataset.scenarios
})
const analysisText = JSON.stringify(analysis, null, 2) + '\n'
const outputPath = optionValue('--out')
if (outputPath) writeFileSync(resolve(outputPath), analysisText)
process.stdout.write(analysisText)

function optionValue(name) {
  const index = process.argv.indexOf(name)
  return index === -1 ? null : process.argv[index + 1] ?? null
}
