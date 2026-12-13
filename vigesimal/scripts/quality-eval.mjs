#!/usr/bin/env node
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { buildCodes, encode, decode } from '../dist/index.mjs'
import { encode as toonEncode, decode as toonDecode } from '@toon-format/toon'
import { getEncoding } from 'js-tiktoken'
import { SYSTEM_PROMPT, blockColumns, buildUserMessage, formatInstructions, generateQuestions, isStructured, seededShuffle, sha256, summarize } from './quality-eval-lib.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(here, '../..')
const packageRoot = resolve(here, '..')

function parseArgs(argv) {
  const [command, ...rest] = argv
  const options = {}
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) throw new Error(`Unexpected argument: ${rest[i]}`)
    const key = rest[i].slice(2)
    const value = rest[i + 1]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`)
    options[key] = value; i++
  }
  return { command, options }
}

function readJsonl(path) {
  return readFileSync(path, 'utf8').split(/\r?\n/).filter(Boolean).map((line, index) => {
    try { return JSON.parse(line) } catch (error) { throw new Error(`${path}:${index + 1}: ${error.message}`) }
  })
}

function writeJsonl(path, rows) {
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}

function prepare(options) {
  const repetitions = Number(options.repetitions ?? 3)
  const seed = Number(options.seed ?? 20260929)
  if (!Number.isInteger(repetitions) || repetitions < 1) throw new Error('--repetitions must be a positive integer')
  const perDataset = Number(options['questions-per-dataset'] ?? 24)
  if (!Number.isInteger(perDataset) || perDataset < 1) throw new Error('--questions-per-dataset must be a positive integer')
  if (!Number.isInteger(seed)) throw new Error('--seed must be an integer')
  const runId = options['run-id'] ?? new Date().toISOString().replace(/[:.]/g, '-').replace('Z', '')
  const outputDir = resolve(options.output ?? join(repoRoot, 'benchmark/quality-runs', runId))
  mkdirSync(outputDir, { recursive: true })

  const tokenizer = getEncoding('o200k_base')
  const count = text => tokenizer.encode(text, [], []).length
  const datasetsDir = resolve(options['datasets-dir'] ?? join(repoRoot, 'benchmark/datasets'))
  const datasetFiles = readdirSync(datasetsDir).filter(name => name.endsWith('.json')).sort()
  const conditions = []
  const datasetManifest = []
  const excluded = []

  for (const filename of datasetFiles) {
    const source = readFileSync(join(datasetsDir, filename), 'utf8')
    const data = JSON.parse(source)
    const dataset = filename.slice(0, -5)
    if (!generateQuestions(dataset, data).length) { excluded.push({ dataset, reason: 'not a non-empty array of records with at least two simple fields' }); continue }
    const formats = [
      ['json_compact', JSON.stringify(data), JSON.parse],
      ['toon_official', toonEncode(data), toonDecode],
      // Same selection as analyze(): comma or tab, whichever is smaller.
      ['vigesimal_typed', encode(data, { name: dataset, est: count, separator: 'auto', nested: 'flatten' }), decode],
      ['vigesimal_short_codes', encode(data, { name: dataset, est: count, separator: 'auto', nested: 'flatten', codes: 'short' }), decode],
    ]
    // Values each Vigesimal block writes as dictionary codes.
    const codedValues = Object.fromEntries([['vigesimal_typed', 'field'], ['vigesimal_short_codes', 'short']].map(([format, style]) => {
      const block = formats.find(([name]) => name === format)[1]
      const separator = block.split('\n')[1].includes('\t') ? '\t' : ','
      const { fields, rows } = blockColumns(block, data)
      return [format, Object.fromEntries([...buildCodes(fields, rows, count, separator, style)]
        .map(([field, codes]) => [field, [...codes.keys()]]))]
    }))
    const structured = isStructured(data)
    const questions = generateQuestions(dataset, data, { count: perDataset, seed, codedValues })
    for (const [format, payload, parse] of formats) {
      if (!isDeepStrictEqual(parse(payload), data)) throw new Error(`${dataset}/${format}: round-trip verification failed`)
      for (const question of questions) {
        for (let repetition = 1; repetition <= repetitions; repetition++) {
          const user = buildUserMessage(format, payload, question.text)
          conditions.push({
            requestId: `${question.id}:${format}:r${repetition}`,
            questionId: question.id, dataset, category: question.category, answerType: question.answerType,
            expectedAnswer: question.expectedAnswer, codedIn: question.codedIn, structured, format, repetition, system: SYSTEM_PROMPT, user,
            payloadTokens: count(payload), fullInputTokens: count(SYSTEM_PROMPT) + count(user), payloadSha256: sha256(payload),
          })
        }
      }
    }
    datasetManifest.push({ dataset, sha256: sha256(source), records: data.length, questions: questions.length, structured, codedValues,
      formatInstructions: Object.fromEntries(formats.map(([format, payload]) => [format, formatInstructions(format, payload)])) })
  }

  const requests = seededShuffle(conditions, seed)
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
  const manifest = {
    schemaVersion: 1, runId, createdAt: new Date().toISOString(), status: 'prepared-no-model-calls',
    repetitions, randomizationSeed: seed, tokenizer: 'o200k_base', systemPrompt: SYSTEM_PROMPT,
    requestCount: requests.length, modelCalls: 0, formats: ['json_compact', 'toon_official', 'vigesimal_typed', 'vigesimal_short_codes'],
    package: { name: pkg.name, version: pkg.version }, dependencies: { toon: pkg.devDependencies['@toon-format/toon'], jsTiktoken: pkg.devDependencies['js-tiktoken'] },
    librarySha256: sha256(readFileSync(join(packageRoot, 'dist/index.mjs'))), harnessSha256: sha256(readFileSync(fileURLToPath(import.meta.url))),
    datasetSource: options['datasets-dir'] ? 'custom-sanitized-directory' : 'repository-fixtures', datasets: datasetManifest, excluded,
    responseSchema: { requestId: 'string', response: 'string', inputTokens: 'number?', outputTokens: 'number?', latencyMs: 'number?', error: 'string?', model: 'string?', effort: 'string?' },
  }
  writeJsonl(join(outputDir, 'requests.jsonl'), requests)
  writeFileSync(join(outputDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log(`Prepared ${requests.length} randomized requests in ${outputDir}`)
  console.log(`${datasetManifest.reduce((sum, d) => sum + d.questions, 0)} questions x 4 formats x ${repetitions} repetitions.`)
  console.log('No model calls were made. Record provider results as responses.jsonl, then run quality:score.')
}

function score(options) {
  if (!options.requests || !options.responses) throw new Error('score requires --requests <path> and --responses <path>')
  const requestsPath = resolve(options.requests)
  const responsesPath = resolve(options.responses)
  const outputDir = resolve(options.output ?? dirname(responsesPath))
  const report = summarize(readJsonl(requestsPath), readJsonl(responsesPath))
  mkdirSync(outputDir, { recursive: true })
  const serializable = { model: report.model, missingResponseCount: report.missing.length, missingRequestIds: report.missing, byFormat: report.byFormat,
    pairedAccuracyComparisons: report.comparisons, codedQuestionComparisons: report.codedComparisons, structuredDataComparisons: report.structuredComparisons, byDataset: report.byDataset,
    shortCodesVsDefault: report.shortCodesVsDefault, releaseGates: report.gates,
    results: report.rows.map(({ system, user, expectedAnswer, response, ...row }) => ({ ...row, expectedAnswer, response })) }
  writeFileSync(join(outputDir, 'score.json'), JSON.stringify(serializable, null, 2) + '\n')
  const rows = Object.entries(report.byFormat).sort().map(([format, value]) =>
    `| ${format} | ${value.completed}/${value.prepared} | ${(value.accuracyOnCompleted * 100).toFixed(1)}% | ${(value.accuracyAllAttempts * 100).toFixed(1)}% | ${value.avgLatencyMs.toFixed(1)} | ${value.inputTokens + value.outputTokens} |`)
  const points = value => `${(value * 100).toFixed(1)}pp`
  const gateRows = Object.entries(report.gates).sort().map(([format, gate]) =>
    `| ${format} | ${gate.inputReduction === null ? '—' : `${(gate.inputReduction * 100).toFixed(1)}%`} | ${gate.completionPass ? 'pass' : 'fail'} | ${gate.accuracy} | ${gate.verdict} |`)
  const comparisonRow = (label, c) => `| ${label} | ${c.questionClusters} | ${points(c.accuracyDifference)} | ${c.confidenceInterval.map(points).join(' to ')} |`
  const comparisonRows = [
    ...Object.entries(report.comparisons).map(([format, c]) => comparisonRow(`${format} vs JSON, all questions`, c)),
    ...Object.entries(report.codedComparisons).map(([format, c]) => comparisonRow(`${format} vs JSON, questions needing a code lookup`, c)),
    ...Object.entries(report.structuredComparisons).map(([format, c]) => comparisonRow(`${format} vs JSON, sparse and nested datasets`, c)),
    ...(report.shortCodesVsDefault ? [comparisonRow('short codes vs default codes, all questions', report.shortCodesVsDefault)] : []),
  ]
  const formatNames = Object.keys(report.byFormat).sort()
  const datasetRows = Object.entries(report.byDataset).sort().map(([dataset, formats]) =>
    `| ${dataset} | ${Math.max(...Object.values(formats).map(group => group.questions))} | ${formatNames.map(format =>
      formats[format]?.completed ? `${(formats[format].correct / formats[format].completed * 100).toFixed(1)}%` : '—').join(' | ')} |`)
  const markdown = ['# Quality evaluation', '', `Model: ${report.model ?? 'none'}`, '', `Responses scored: ${report.rows.length}/${report.rows.length + report.missing.length}`, '',
    '| Format | Completed | Accuracy (completed) | Accuracy (all attempts) | Avg latency ms | Provider tokens |', '|---|---:|---:|---:|---:|---:|', ...rows, '',
    '## Accuracy differences', '', '| Comparison | Questions | Difference | 95% CI |', '|---|---:|---:|---:|', ...comparisonRows, '',
    '## Accuracy by dataset', '', `| Dataset | Questions | ${formatNames.join(' | ')} |`, `|---|---:|${formatNames.map(() => '---:|').join('')}`, ...datasetRows, '',
    '## Release gates', '', '| Format | Input reduction vs JSON ≥30% | Completion ≥99% | Accuracy regression ≤1pp | Verdict |', '|---|---:|---:|---:|---:|', ...gateRows, '',
    '`incomplete`: too many missing or failed responses. `inconclusive`: too few questions, or the interval spans the 1pp limit. Neither is a pass.', '',
    report.missing.length ? `Missing responses: ${report.missing.length}` : 'All prepared requests have responses.', ''].join('\n')
  writeFileSync(join(outputDir, 'report.md'), markdown)
  console.log(markdown)
}

function usage() {
  console.log('Usage:\n  node scripts/quality-eval.mjs prepare [--output DIR] [--datasets-dir DIR] [--repetitions 3] [--questions-per-dataset 24] [--seed 20260929] [--run-id ID]\n  node scripts/quality-eval.mjs score --requests FILE --responses FILE [--output DIR]')
}

try {
  const { command, options } = parseArgs(process.argv.slice(2))
  if (command === 'prepare') prepare(options)
  else if (command === 'score') score(options)
  else { usage(); if (command) process.exitCode = 1 }
} catch (error) {
  console.error(`quality-eval: ${error.message}`)
  process.exitCode = 1
}
