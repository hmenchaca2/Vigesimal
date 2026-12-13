// First-party $ per million tokens [input, output]; `long` applies to prompts
// over 100K tokens. Check current pricing before a large run.
export const PRICES = {
  'claude-opus-5-5': { base: [4, 20] },
  'claude-sonnet-5-5': { base: [2, 10] },
  'claude-haiku-5-5': { base: [0.1, 0.5], long: [0.5, 2.5] },
}
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export function requestCost(model, inputTokens, outputTokens) {
  const { base, long } = PRICES[model]
  const [input, output] = long && inputTokens > 100_000 ? long : base
  return (inputTokens * input + outputTokens * output) / 1e6
}

// o200k counts from the prepared run, +25% for tokenizer differences, plus an
// allowance for adaptive thinking in the output.
export const estimateTokens = request => ({ input: request.fullInputTokens * 1.25, output: 600 })
export function estimateCost(model, request) {
  const { input, output } = estimateTokens(request)
  return requestCost(model, input, output)
}

/** Strict on purpose: a mistyped --limit must not send the whole run. */
export function parseRunOptions(argv) {
  const known = ['run', 'model', 'effort', 'concurrency', 'limit', 'max-cost']
  const raw = {}
  let yes = false
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--yes') { yes = true; continue }
    const key = argv[i].startsWith('--') ? argv[i].slice(2) : ''
    if (!known.includes(key)) throw new Error(`Unknown option: ${argv[i]}`)
    const value = argv[++i]
    if (!value || value.startsWith('--')) throw new Error(`Missing value for --${key}`)
    raw[key] = value
  }
  if (!raw.run) throw new Error('--run is required')
  if (!raw.model) throw new Error('--model is required')
  if (!Object.hasOwn(PRICES, raw.model)) {
    throw new Error(`No price listed for ${raw.model}, so its cost cannot be capped. Known: ${Object.keys(PRICES).join(', ')}`)
  }
  if (raw.effort && !EFFORTS.includes(raw.effort)) throw new Error(`--effort must be one of ${EFFORTS.join(', ')}`)
  const positiveInteger = (key, fallback) => {
    if (raw[key] === undefined) return fallback
    const value = Number(raw[key])
    if (!Number.isInteger(value) || value < 1) throw new Error(`--${key} must be a positive integer`)
    return value
  }
  const maxCost = Number(raw['max-cost'] ?? 1)
  if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error('--max-cost must be a positive number of dollars')
  return { run: raw.run, model: raw.model, effort: raw.effort, yes, maxCost,
    concurrency: positiveInteger('concurrency', 4), limit: positiveInteger('limit', undefined) }
}

/** Split a run into requests to send and rows to keep. Retried requests
 * replace their earlier failed row: the scorer rejects duplicates. */
export function planRun(requests, previous, { model, effort, limit }) {
  const done = new Set(previous.filter(row => !row.error).map(row => row.requestId))
  const pending = requests.filter(request => !done.has(request.requestId)).slice(0, limit)
  const retrying = new Set(pending.map(request => request.requestId))
  const kept = previous.filter(row => !retrying.has(row.requestId))
  const other = kept.find(row => row.model !== model || row.effort !== effort)
  if (other) {
    throw new Error(`responses.jsonl already holds answers from a different model or effort (${other.model ?? 'unrecorded'}${other.effort ? ` ${other.effort}` : ''}). Prepare a separate run for ${model}.`)
  }
  return { pending, kept }
}

/** Send requests until done or until the next one could pass the cap. Costs of
 * finished requests come from reported usage; in-flight ones are estimated, so
 * the last few replies can overshoot slightly. */
export async function sendAll(pending, { model, maxCost, concurrency }, send, onRow = () => {}) {
  let next = 0, completed = 0, failed = 0, spent = 0, inFlight = 0
  let stopped = false
  async function worker() {
    while (next < pending.length && !stopped) {
      const request = pending[next]
      const estimate = estimateCost(model, request)
      if (spent + inFlight + estimate > maxCost) { stopped = true; break }
      next++
      inFlight += estimate
      const row = await send(request)
      inFlight -= estimate
      spent += requestCost(model, row.inputTokens ?? 0, row.outputTokens ?? 0)
      completed++
      if (row.error) failed++
      onRow({ completed, failed, spent })
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker))
  return { completed, failed, spent, stopped }
}
