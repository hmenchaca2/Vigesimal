// Send prepared quality-eval requests to the Claude Messages API and record
// responses.jsonl for `npm run quality:score`. Resumable: requests that already
// have a successful response are skipped. Nothing is sent without --yes.
//
//   node scripts/quality-run.mjs --run ../benchmark/quality-runs/pilot-01 [--model claude-opus-5-5]
//     [--effort low|medium|high] [--concurrency 4] [--limit N] [--yes]
//
// Credentials: `ant auth login` (Claude Console sign-in) or ANTHROPIC_API_KEY.
import { readFileSync, existsSync, appendFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'

// First-party $ per million tokens (input, output). Check current pricing before a large run.
const PRICES = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
}

function parseArgs(argv) {
  const options = {}
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '')
    if (key === 'yes') options.yes = true
    else options[key] = argv[++i]
  }
  return options
}

const options = parseArgs(process.argv.slice(2))
if (!options.run) {
  console.error('Usage: node scripts/quality-run.mjs --run DIR [--model ID] [--effort LEVEL] [--concurrency N] [--limit N] [--yes]')
  process.exit(1)
}
const runDir = resolve(options.run)
const model = options.model ?? 'claude-opus-5-5'
const effort = options.effort
const concurrency = Number(options.concurrency ?? 4)
const requests = readFileSync(join(runDir, 'requests.jsonl'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
const responsesPath = join(runDir, 'responses.jsonl')

const previous = existsSync(responsesPath)
  ? readFileSync(responsesPath, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
  : []
const done = new Set(previous.filter(row => !row.error).map(row => row.requestId))
let pending = requests.filter(r => !done.has(r.requestId))
if (options.limit) pending = pending.slice(0, Number(options.limit))

// Rough estimate: o200k counts from the prepared run, +25% for tokenizer
// differences, plus an allowance for adaptive thinking in the output.
const [inPrice, outPrice] = PRICES[model] ?? [NaN, NaN]
const inputTokens = pending.reduce((sum, r) => sum + r.fullInputTokens, 0) * 1.25
const outputTokens = pending.length * 600
const estimate = (inputTokens * inPrice + outputTokens * outPrice) / 1e6
console.log(`${pending.length} of ${requests.length} requests to send with ${model}${effort ? ` (effort ${effort})` : ''}.`)
console.log(`Rough cost estimate: ~$${Number.isNaN(estimate) ? '? (unknown model price)' : estimate.toFixed(2)} ` +
  `(~${Math.round(inputTokens).toLocaleString()} input, ~${outputTokens.toLocaleString()} output tokens).`)
if (!options.yes) {
  console.log('Dry run only. Re-run with --yes to send the requests.')
  process.exit(0)
}

// Retried requests replace their earlier failed row: the scorer rejects duplicates.
const retrying = new Set(pending.map(r => r.requestId))
writeFileSync(responsesPath, previous.filter(row => !retrying.has(row.requestId)).map(row => JSON.stringify(row) + '\n').join(''))

// The SDK retries 429/5xx (including 529 overloaded) with backoff.
const client = new Anthropic({ maxRetries: 6 })

async function send(request) {
  const started = Date.now()
  const row = { requestId: request.requestId }
  try {
    const response = await client.messages.create({
      model,
      // Thinking is on for current models; leave room for it before the short answer.
      max_tokens: 16000,
      system: request.system,
      messages: [{ role: 'user', content: request.user }],
      ...(effort ? { output_config: { effort } } : {}),
    })
    row.latencyMs = Date.now() - started
    row.inputTokens = response.usage.input_tokens
    row.outputTokens = response.usage.output_tokens
    if (response.stop_reason === 'refusal') {
      row.error = `refusal: ${response.stop_details?.category ?? 'unspecified'}`
    } else {
      row.response = response.content.filter(block => block.type === 'text').map(block => block.text).join('').trim()
      if (response.stop_reason === 'max_tokens') row.error = 'max_tokens'
    }
  } catch (error) {
    row.latencyMs = Date.now() - started
    if (error instanceof Anthropic.AuthenticationError) {
      console.error('Authentication failed: run `ant auth login` or set ANTHROPIC_API_KEY.')
      process.exit(1)
    }
    row.error = error instanceof Anthropic.APIError ? `api ${error.status}: ${error.message}` : String(error)
  }
  appendFileSync(responsesPath, JSON.stringify(row) + '\n')
  return row
}

let next = 0
let completed = 0
let failed = 0
async function worker() {
  while (next < pending.length) {
    const row = await send(pending[next++])
    completed++
    if (row.error) failed++
    if (completed % 20 === 0 || completed === pending.length) {
      console.log(`${completed}/${pending.length} done${failed ? `, ${failed} failed (re-run to retry them)` : ''}`)
    }
  }
}
await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
console.log(`Responses: ${responsesPath}`)
