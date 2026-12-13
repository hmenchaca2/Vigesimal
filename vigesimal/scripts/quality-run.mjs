// Send prepared quality-eval requests to the Claude Messages API and record
// responses.jsonl for `npm run quality:score`. Resumable: requests that already
// have a successful response are skipped. Nothing is sent without --yes.
//
//   node scripts/quality-run.mjs --run ../benchmark/quality-runs/pilot-01 --model claude-haiku-5-5
//     [--effort low|medium|high|xhigh|max] [--max-cost 1] [--concurrency 4] [--limit N] [--yes]
//
// Credentials: `ant auth login` (Claude Console sign-in) or ANTHROPIC_API_KEY.
import { readFileSync, existsSync, appendFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import Anthropic from '@anthropic-ai/sdk'
import { estimateCost, parseRunOptions, planRun, sendAll } from './quality-run-lib.mjs'

let options
let plan
const USAGE = 'Usage: node scripts/quality-run.mjs --run DIR --model ID [--effort LEVEL] [--max-cost DOLLARS] [--concurrency N] [--limit N] [--yes]'
const readJsonl = path => readFileSync(path, 'utf8').split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
let requests, responsesPath
try {
  options = parseRunOptions(process.argv.slice(2))
  const runDir = resolve(options.run)
  requests = readJsonl(join(runDir, 'requests.jsonl'))
  responsesPath = join(runDir, 'responses.jsonl')
  plan = planRun(requests, existsSync(responsesPath) ? readJsonl(responsesPath) : [], options)
} catch (error) {
  console.error(`quality-run: ${error.message}\n${USAGE}`)
  process.exit(1)
}
const { model, effort, maxCost, concurrency } = options
const { pending, kept } = plan

const estimate = pending.reduce((sum, request) => sum + estimateCost(model, request), 0)
console.log(`${pending.length} of ${requests.length} requests to send with ${model}${effort ? ` (effort ${effort})` : ''}.`)
console.log(`Rough cost estimate: ~$${estimate.toFixed(2)}. Spending cap: $${maxCost.toFixed(2)} (--max-cost).`)
if (!options.yes) {
  console.log('Dry run only. Re-run with --yes to send the requests.')
  process.exit(0)
}
if (estimate > maxCost) {
  console.error(`quality-run: the estimate is over the cap. Raise --max-cost or send fewer with --limit. Nothing was sent.`)
  process.exit(1)
}

writeFileSync(responsesPath, kept.map(row => JSON.stringify(row) + '\n').join(''))

// The SDK retries 429/5xx (including 529 overloaded) with backoff.
const client = new Anthropic({ maxRetries: 6 })

async function send(request) {
  const started = Date.now()
  const row = { requestId: request.requestId, model, ...(effort ? { effort } : {}) }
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
    // Every request would fail the same way, so stop instead of recording failures.
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.CredentialsError) {
      console.error('Not signed in: run `ant auth login` or set ANTHROPIC_API_KEY.')
      process.exit(1)
    }
    row.error = error instanceof Anthropic.APIError ? `api ${error.status}: ${error.message}` : String(error)
  }
  appendFileSync(responsesPath, JSON.stringify(row) + '\n')
  return row
}

const result = await sendAll(pending, { model, maxCost, concurrency }, send, ({ completed, failed, spent }) => {
  if (completed % 20 === 0 || completed === pending.length) {
    console.log(`${completed}/${pending.length} done, ~$${spent.toFixed(2)} spent${failed ? `, ${failed} failed (re-run to retry them)` : ''}`)
  }
})
console.log(`Responses: ${responsesPath}`)
if (result.stopped) {
  console.error(`quality-run: stopped at the $${maxCost.toFixed(2)} cap after ${result.completed} requests. Re-run to continue; the cap applies to each invocation.`)
  process.exitCode = 1
}
