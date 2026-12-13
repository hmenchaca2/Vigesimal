import { createHash } from 'node:crypto'

export const SYSTEM_PROMPT = [
  'Answer the question using only the supplied data.',
  'Return only the answer with no explanation.',
  'For a list, return comma-separated values sorted alphabetically.',
  'For a boolean, return yes or no.',
].join(' ')

// Added only when a Vigesimal block has the feature, so other prompts stay short.
const FEATURE_INSTRUCTIONS = [
  [/^missing: empty$/, ' An empty cell means the record has no such field.'],
  [/^nested: /, ' The nested: line lists object fields; a column parent.child holds the child field of that object. When those child cells are filled, the field is present even if its own column is empty.'],
  [/^types: (?:.*[,\t])?json(?:[,\t]|$)/, ' Columns of type json hold JSON text.'],
]

export const FORMAT_INSTRUCTIONS = {
  json_compact: 'The data is compact JSON.',
  toon_official: 'The data is TOON: indentation shows nesting and tabular headers declare array fields.',
  vigesimal_typed: 'The data is typed Vigesimal: one row per line, cells separated as in the fields line (comma or tab), types declare each column, codes: maps short codes to the repeated strings they stand for, and _ is null.',
  vigesimal_short_codes: 'The data is typed Vigesimal: one row per line, cells separated as in the fields line (comma or tab), types declare each column, codes: maps short codes to the repeated strings they stand for, and _ is null.',
}

export function sha256(value) {
  return createHash('sha256').update(value).digest('hex')
}

const isScalar = value => value === null || ['string', 'number', 'boolean'].includes(typeof value)
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined
const keysOf = objects => [...new Set(objects.flatMap(Object.keys))]
const read = (row, path) => path.reduce(own, row)

// ['build', 'checks', 'passed'] -> "passed in the checks object inside the
// build object". Dotted paths would favor formats that spell them that way.
function phrase(path) {
  const [parent, ...outer] = path.slice(0, -1).reverse()
  return path.at(-1) + (parent === undefined ? '' : ` in the ${parent} object`) + outer.map(name => ` inside the ${name} object`).join('')
}

// Scalar columns, following objects to any depth. `name` is the path for
// top-level fields, so questions about flat data read `row.field` as before.
function scalarColumns(rows, path = []) {
  const objects = rows.map(row => read(row, path)).filter(isObject)
  return keysOf(objects).flatMap(key => {
    const here = [...path, key]
    const values = objects.map(object => own(object, key)).filter(value => value !== undefined)
    if (values.every(isScalar)) return [{ path: here, name: phrase(here), get: row => read(row, here) }]
    return values.every(value => value === null || isObject(value)) ? scalarColumns(rows, here) : []
  })
}

/** Columns and cells of an encoded Vigesimal block, rebuilt from the source
 * records so that buildCodes returns the block's own dictionary. */
export function blockColumns(block, rows) {
  const lines = block.split('\n')
  const sep = lines[1].includes('\t') ? '\t' : ','
  const fields = lines[1].slice('fields: '.length).split(sep)
  const types = lines[2].slice('types: '.length).split(sep)
  const parents = lines[3].startsWith('nested: ') ? lines[3].slice('nested: '.length).split(sep) : []
  const cell = (row, field, type) => {
    const parent = parents.find(name => field.startsWith(`${name}.`))
    let value = parent === undefined ? own(row, field) : own(own(row, parent), field.slice(parent.length + 1))
    // A split object fills its child columns, not the column of its own name.
    if (parents.includes(field) && isObject(value) && Object.keys(value).length) value = undefined
    return type === 'json' && value !== undefined && value !== null ? JSON.stringify(value) : value
  }
  return { fields, rows: rows.map(row => Object.fromEntries(fields.map((field, i) => [field, cell(row, field, types[i])])
    .filter(([, value]) => value !== undefined))) }
}

/** True when a record set has missing fields, objects or arrays. */
export function isStructured(rows) {
  const width = keysOf(rows).length
  return rows.some(row => Object.keys(row).length < width || Object.values(row).some(value => !isScalar(value)))
}

// Block cell that holds a value: one level of objects is split into columns,
// anything deeper sits in a JSON cell.
const use = (row, path) => {
  const cell = read(row, path.slice(0, 2))
  return [path.slice(0, 2).join('.'), isScalar(cell) ? cell : JSON.stringify(cell)]
}

// Questions about what flat, complete records cannot show: whether a field is
// a value, null or missing, and what its lists hold.
function structureQuestions(rows, key, seed) {
  const top = keysOf(rows)
  const states = { value: [], null: [], missing: [] }
  const totals = []
  const lists = []
  const record = row => `the record whose ${key} is ${row[key]}`
  for (const field of top.filter(name => name !== key)) {
    const values = rows.map(row => own(row, field))
    const missing = values.filter(value => value === undefined).length
    const nulls = values.filter(value => value === null).length
    if (missing || nulls) rows.forEach((row, index) => {
      const value = values[index]
      // Whether an empty string, list or object is "a value" is arguable.
      if (value === '' || (value && typeof value === 'object' && !Object.keys(value).length)) return
      const state = value === undefined ? 'missing' : value === null ? 'null' : 'value'
      states[state].push({ category: 'field_state', answerType: 'exact', uses: [],
        text: `For ${record(row)}, is the ${field} field a value, null or missing? Answer value, null or missing.`, expectedAnswer: state })
    })
    if (missing) totals.push({ category: 'field_state', answerType: 'numeric', uses: [],
      text: `How many records have no ${field} field?`, expectedAnswer: String(missing) })
    if (nulls) totals.push({ category: 'field_state', answerType: 'numeric', uses: [],
      text: `How many records have ${field} set to null?`, expectedAnswer: String(nulls) })
    const isList = value => Array.isArray(value) && value.every(item => typeof item === 'string' && item && !/[,"\n]/.test(item))
    if (!values.some(isList) || !values.every(value => value === undefined || value === null || isList(value))) continue
    for (const row of rows) {
      const items = row[field]
      if (!items) continue
      lists.push({ category: 'list_field', answerType: 'numeric', uses: [use(row, [field])],
        text: `How many items are in the ${field} list for ${record(row)}?`, expectedAnswer: String(items.length) })
      if (items.length > 1) lists.push({ category: 'list_field', answerType: 'list', uses: [use(row, [field])],
        text: `List the items in the ${field} list for ${record(row)}.`, expectedAnswer: items.join(', ') })
    }
    for (const item of new Set(values.filter(Array.isArray).flat())) {
      const hits = rows.filter(row => row[field]?.includes(item))
      lists.push({ category: 'list_field', answerType: 'numeric', uses: hits.map(row => use(row, [field])),
        text: `How many records have ${item} in their ${field} list?`, expectedAnswer: String(hits.length) })
    }
  }
  const [value, isNull, missing, total, list] = [states.value, states.null, states.missing, totals, lists].map(pool => seededShuffle(pool, seed))
  // Equal turns per state: otherwise always answering "value" would score well.
  const turns = [missing, list, isNull, list, value, total]
  const result = []
  while (turns.some(pool => pool.length)) for (const pool of turns) if (pool.length) result.push(pool.shift())
  return result
}

function answer(value) {
  if (typeof value === 'boolean') return value ? 'yes' : 'no'
  return String(value)
}

// Retrieval and list questions need a field that identifies exactly one row.
function keyField(rows, fields) {
  const unique = fields.filter(field => new Set(rows.map(row => row[field])).size === rows.length)
  return unique.find(field => field === 'id' || field.endsWith('_id') || field === 'date') ?? unique[0]
}

/** Generate deterministic, code-derived gold questions for a record set.
 * Rows are sampled across the whole payload. `codedValues` maps a format to
 * its dictionary-coded values ({ field: [values] }); every second question
 * uses one while any remain, taking turns between formats. `codedIn` records
 * the formats in which a question needs a code lookup. When records have
 * missing fields, objects or arrays, the other questions mostly ask about
 * those. */
export function generateQuestions(dataset, rows, { count = 24, seed = 20260929, codedValues = {} } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return []
  if (!rows.every(isObject)) return []
  const columns = scalarColumns(rows)
  if (columns.length < 2) return []
  const key = keyField(rows, columns.filter(({ path }) => path.length === 1).map(({ name }) => name))
  const formats = Object.keys(codedValues)
  const isCodedIn = (question, format) => question.uses.some(([field, value]) => codedValues[format][field]?.includes(value))

  const retrieval = []
  if (key) {
    // Start with evenly spaced rows so any prefix covers the payload, then
    // the rest. Each pass over the rows asks for a different field per row.
    const wanted = Math.min(rows.length, count)
    const spaced = Array.from({ length: wanted }, (_, i) => Math.floor((i + 0.5) * rows.length / wanted))
    const remaining = rows.map((_, index) => index).filter(index => !spaced.includes(index))
    const order = [...seededShuffle(spaced, seed), ...seededShuffle(remaining, seed)]
    const others = seededShuffle(columns.filter(({ name }) => name !== key), seed)
    others.forEach((_, pass) => order.forEach((index, i) => {
      const { name, path, get } = others[(i + pass) % others.length]
      const value = get(rows[index])
      if (value === undefined || value === null || value === '') return
      retrieval.push({
        category: 'field_retrieval', uses: [use(rows[index], path)],
        answerType: typeof value === 'boolean' ? 'boolean' : typeof value === 'number' ? 'numeric' : 'exact',
        text: `What is the ${name} for the record whose ${key} is ${rows[index][key]}?`, expectedAnswer: answer(value),
      })
    }))
  }

  // Filters use fields whose values repeat, so counting is not trivially 1.
  const groups = []
  for (const { name: field, path, get } of columns) {
    if (field === key || path.length > 2 || !rows.some(row => ['string', 'boolean'].includes(typeof get(row)))) continue
    const values = new Set(rows.map(get))
    if (values.size < 2 || rows.length / values.size < 1.5) continue
    for (const value of values) {
      if (value === undefined || value === null || value === '') continue
      groups.push({ field, get, value, used: [path.join('.'), value], hits: rows.filter(row => get(row) === value) })
    }
  }
  const counts = groups.map(({ field, value, used, hits }) => ({
    category: 'filtering', answerType: 'numeric', uses: [used],
    text: `How many records are there where ${field} is ${value}?`, expectedAnswer: String(hits.length),
  }))
  // Long lists mostly measure patience, so list at most 12 records.
  const lists = key ? groups.filter(group => group.hits.length <= 12).map(({ field, value, used, hits }) => ({
    category: 'filtering', answerType: 'list', uses: [used],
    text: `List the ${key} values for records where ${field} is ${value}.`,
    expectedAnswer: hits.map(row => answer(row[key])).join(', '),
  })) : []
  const pairs = []
  for (const first of groups) for (const second of groups) {
    if (first.field >= second.field) continue
    const hits = first.hits.filter(row => second.get(row) === second.value)
    if (hits.length) pairs.push({
      category: 'filtering', answerType: 'numeric', uses: [first.used, second.used],
      text: `How many records are there where ${first.field} is ${first.value} and ${second.field} is ${second.value}?`,
      expectedAnswer: String(hits.length),
    })
  }
  const filters = []
  const filterPools = [counts, lists, pairs].map(pool => seededShuffle(pool, seed))
  while (filterPools.some(pool => pool.length)) {
    for (const pool of filterPools) if (pool.length) filters.push(pool.shift())
  }

  const selected = []
  // One sum per dataset: models are weak at long sums in every format.
  const numeric = columns.findLast(({ name, get }) => name !== key && !name.toLowerCase().includes('timestamp') &&
    rows.every(row => typeof get(row) === 'number'))
  if (numeric) selected.push({
    category: 'aggregation', answerType: 'numeric', uses: [],
    text: `What is the sum of ${numeric.name} across all records?`,
    expectedAnswer: String(rows.reduce((sum, row) => sum + numeric.get(row), 0)),
  })
  const structure = key && isStructured(rows) ? structureQuestions(rows, key, seed) : []
  const pools = { structure, retrieval, filters }
  const take = (name, matches) => {
    const index = pools[name].findIndex(matches)
    return index < 0 ? undefined : pools[name].splice(index, 1)[0]
  }
  const uncoded = question => !formats.some(format => isCodedIn(question, format))
  for (let i = 0; selected.length < count; i++) {
    const names = i % 4 < 2 ? ['retrieval', 'filters'] : ['filters', 'retrieval']
    const format = formats[Math.floor(i / 2) % formats.length]
    const wanted = i % 2 === 0 && format ? question => isCodedIn(question, format) : uncoded
    if (i % 2) names.unshift('structure')
    let next
    // Structure questions keep their order, so states and lists stay balanced.
    for (const matches of [wanted, () => true]) for (const name of names) {
      next ??= take(name, name === 'structure' ? () => true : matches)
    }
    if (!next) break
    selected.push(next)
  }
  return selected.slice(0, count).map((question, index) => {
    const { uses, ...rest } = question
    return { id: `${dataset}:q${String(index + 1).padStart(3, '0')}`, dataset, ...rest,
      codedIn: formats.filter(format => isCodedIn(question, format)) }
  })
}

export function formatInstructions(format, payload) {
  let text = FORMAT_INSTRUCTIONS[format]
  if (!format.startsWith('vigesimal')) return text
  // Quoted values may contain lines that look like header lines.
  const header = payload.replace(/"(?:[^"]|"")*"/g, '""').split('\n\n')[0].split('\n').slice(2)
  for (const [pattern, sentence] of FEATURE_INSTRUCTIONS) if (header.some(line => pattern.test(line))) text += sentence
  return text
}

export function buildUserMessage(format, payload, question) {
  return `${formatInstructions(format, payload)}\n\nDATA:\n${payload}\n\nQUESTION: ${question}\n\nAnswer:`
}

function normalizeText(value) {
  return String(value ?? '').trim().replace(/^['"]|['"]$/g, '').replace(/[.!]$/, '').trim().toLowerCase()
}

export function scoreAnswer(expected, actual, answerType) {
  if (answerType === 'numeric') {
    // Number('') is 0, so a blank answer must not become a number.
    const number = value => {
      const text = String(value ?? '').replace(/[$,%\s]/g, '')
      return text === '' ? NaN : Number(text)
    }
    const left = number(expected)
    const right = number(actual)
    return Number.isFinite(left) && Number.isFinite(right) && Math.abs(left - right) <= 1e-9
  }
  if (answerType === 'boolean') {
    const bool = value => ({ yes: true, true: true, '1': true, no: false, false: false, '0': false })[normalizeText(value)]
    return bool(expected) !== undefined && bool(expected) === bool(actual)
  }
  if (answerType === 'list') {
    const items = value => String(value ?? '').split(',').map(normalizeText).filter(Boolean).sort()
    return items(actual).length > 0 && JSON.stringify(items(expected)) === JSON.stringify(items(actual))
  }
  return normalizeText(expected) === normalizeText(actual)
}

export function seededShuffle(values, seed = 20260929) {
  let state = seed >>> 0
  const next = () => {
    state ^= state << 13; state ^= state >>> 17; state ^= state << 5
    return (state >>> 0) / 4294967296
  }
  const result = [...values]
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[result[i], result[j]] = [result[j], result[i]]
  }
  return result
}

function percentile(sorted, probability) {
  if (!sorted.length) return null
  const index = Math.min(sorted.length - 1, Math.max(0, Math.floor(probability * sorted.length)))
  return sorted[index]
}

/** Question-clustered bootstrap: all repetitions of a question stay together. */
export function pairedAccuracyComparison(rows, baselineFormat = 'json_compact', samples = 2000, seed = 20260929) {
  const formats = [...new Set(rows.map(row => row.format))].filter(format => format !== baselineFormat).sort()
  const comparisons = {}
  for (const format of formats) {
    const relevant = rows.filter(row => row.format === baselineFormat || row.format === format)
    const byQuestion = new Map()
    for (const row of relevant) {
      const cluster = byQuestion.get(row.questionId) ?? { baseline: [], candidate: [] }
      cluster[row.format === baselineFormat ? 'baseline' : 'candidate'].push(Number(row.correct))
      byQuestion.set(row.questionId, cluster)
    }
    const differences = [...byQuestion.values()]
      .filter(cluster => cluster.baseline.length && cluster.candidate.length)
      .map(cluster => cluster.candidate.reduce((a, b) => a + b, 0) / cluster.candidate.length - cluster.baseline.reduce((a, b) => a + b, 0) / cluster.baseline.length)
    if (!differences.length) continue
    const observed = differences.reduce((a, b) => a + b, 0) / differences.length
    let state = seed >>> 0
    const next = () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 4294967296 }
    const estimates = []
    for (let sample = 0; sample < samples; sample++) {
      let total = 0
      for (let i = 0; i < differences.length; i++) total += differences[Math.floor(next() * differences.length)]
      estimates.push(total / differences.length)
    }
    estimates.sort((a, b) => a - b)
    comparisons[format] = {
      baselineFormat, questionClusters: differences.length, accuracyDifference: observed,
      confidenceLevel: 0.95, confidenceInterval: [percentile(estimates, 0.025), percentile(estimates, 0.975)],
    }
  }
  return comparisons
}

export const GATE_THRESHOLDS = {
  minimumInputReduction: 0.30, minimumCompletionRate: 0.99, maximumAccuracyRegression: 0.01,
  // Below this, even a run with no wrong answers says little about a 1pp change.
  minimumQuestions: 100,
}

export function summarize(requests, responses) {
  const requestById = new Map(requests.map(request => [request.requestId, request]))
  const seen = new Set()
  const rows = responses.map(response => {
    if (!response.requestId || seen.has(response.requestId)) throw new Error(`Missing or duplicate response requestId: ${response.requestId ?? '<missing>'}`)
    seen.add(response.requestId)
    const request = requestById.get(response.requestId)
    if (!request) throw new Error(`Unknown requestId: ${response.requestId}`)
    const failed = Boolean(response.error)
    return { ...request, ...response, failed, correct: failed ? false : scoreAnswer(request.expectedAnswer, response.response, request.answerType) }
  })
  const models = [...new Set(responses.map(row => [row.model ?? 'unrecorded', row.effort].filter(Boolean).join(' effort ')))]
  if (models.length > 1) throw new Error(`Responses come from more than one model or effort: ${models.join(', ')}`)

  const missing = requests.filter(request => !seen.has(request.requestId)).map(request => request.requestId)
  const byFormat = {}
  // Prepared totals come from the requests: unanswered ones must count
  // against completion, and every format must cover the same questions.
  for (const request of requests) {
    const group = byFormat[request.format] ??= { prepared: 0, attempted: 0, completed: 0, correct: 0, inputTokens: 0, outputTokens: 0, latencyMs: 0, preparedInputTokens: 0 }
    group.prepared++
    group.preparedInputTokens += Number(request.fullInputTokens ?? 0)
  }
  for (const row of rows) {
    const group = byFormat[row.format]
    group.attempted++
    if (!row.failed) {
      group.completed++
      group.correct += Number(row.correct)
      group.inputTokens += Number(row.inputTokens ?? 0)
      group.outputTokens += Number(row.outputTokens ?? 0)
      group.latencyMs += Number(row.latencyMs ?? 0)
    }
  }
  for (const group of Object.values(byFormat)) {
    group.completionRate = group.completed / group.prepared
    group.accuracyOnCompleted = group.completed ? group.correct / group.completed : 0
    group.accuracyAllAttempts = group.attempted ? group.correct / group.attempted : 0
    group.avgLatencyMs = group.completed ? group.latencyMs / group.completed : 0
  }

  const comparisons = pairedAccuracyComparison(rows)
  const codedComparisons = {}
  for (const format of Object.keys(byFormat)) {
    const result = pairedAccuracyComparison(rows.filter(row =>
      row.codedIn?.includes(format) && ['json_compact', format].includes(row.format)))[format]
    if (result) codedComparisons[format] = result
  }
  const shortCodesVsDefault = pairedAccuracyComparison(
    rows.filter(row => ['vigesimal_typed', 'vigesimal_short_codes'].includes(row.format)), 'vigesimal_typed').vigesimal_short_codes ?? null

  const structuredComparisons = pairedAccuracyComparison(rows.filter(row => row.structured))
  const byDataset = {}
  for (const request of requests) {
    const group = (byDataset[request.dataset] ??= {})[request.format] ??= { questions: new Set(), completed: 0, correct: 0 }
    group.questions.add(request.questionId)
  }
  for (const row of rows) {
    if (row.failed) continue
    const group = byDataset[row.dataset][row.format]
    group.completed++
    group.correct += Number(row.correct)
  }
  for (const formats of Object.values(byDataset)) for (const group of Object.values(formats)) group.questions = group.questions.size

  const limits = GATE_THRESHOLDS
  const baseline = byFormat.json_compact
  const gates = {}
  for (const [format, group] of Object.entries(byFormat)) {
    if (format === 'json_compact') continue
    const inputReduction = baseline?.preparedInputTokens ? 1 - group.preparedInputTokens / baseline.preparedInputTokens : null
    const inputReductionPass = inputReduction === null ? null : inputReduction >= limits.minimumInputReduction
    // A partial baseline makes the comparison just as unreliable.
    const completionPass = group.completionRate >= limits.minimumCompletionRate &&
      (baseline?.completionRate ?? 0) >= limits.minimumCompletionRate
    const comparison = comparisons[format]
    const [lower, upper] = comparison?.confidenceInterval ?? [null, null]
    const enough = (comparison?.questionClusters ?? 0) >= limits.minimumQuestions
    const accuracy = lower === null ? 'inconclusive'
      : upper < -limits.maximumAccuracyRegression ? 'fail'
        : enough && lower >= -limits.maximumAccuracyRegression ? 'pass' : 'inconclusive'
    const verdict = !completionPass ? 'incomplete'
      : inputReductionPass !== true || accuracy === 'fail' ? 'fail' : accuracy
    gates[format] = { thresholds: limits, inputReduction, inputReductionPass, completionPass,
      accuracy, accuracyPass: accuracy === 'pass', verdict, overallPass: verdict === 'pass' }
  }
  return { model: models[0] ?? null, rows, missing, byFormat, comparisons, codedComparisons, structuredComparisons, byDataset, shortCodesVsDefault, gates }
}
