import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildCodes, encode } from '../dist/index.mjs'
import { blockColumns, buildUserMessage, generateQuestions, pairedAccuracyComparison, scoreAnswer, seededShuffle, summarize } from './quality-eval-lib.mjs'
import { parseRunOptions, planRun, requestCost, sendAll } from './quality-run-lib.mjs'

const people = Array.from({ length: 60 }, (_, i) => ({
  id: i + 1, name: `Person ${i + 1}`, team: ['Core', 'Tools', 'Platform'][i % 3],
  level: ['Junior', 'Senior'][i % 2], score: i * 3, active: i % 4 === 0,
}))
const asText = value => typeof value === 'boolean' ? (value ? 'yes' : 'no') : String(value)

// Recomputes each answer from the question text alone, independent of the generator.
function solve(text, rows) {
  const where = text.match(/(?:whose|where) (.+?)[?.]$/)?.[1]
  const tests = where?.split(' and ').map(part => part.match(/^(\w+) is (.+)$/).slice(1)) ?? []
  const hits = rows.filter(row => tests.every(([field, value]) => String(row[field]) === value))
  if (text.startsWith('How many')) return String(hits.length)
  if (text.startsWith('List')) return hits.map(row => asText(row[text.match(/^List the (\w+)/)[1]])).join(', ')
  if (text.startsWith('What is the sum')) return String(rows.reduce((n, row) => n + row[text.match(/sum of (\w+)/)[1]], 0))
  assert.equal(hits.length, 1, `ambiguous question: ${text}`)
  return asText(hits[0][text.match(/^What is the (\w+)/)[1]])
}

test('gold answers match an independent solution and questions are unique', () => {
  const questions = generateQuestions('people', people, { count: 24 })
  assert.equal(questions.length, 24)
  assert.equal(new Set(questions.map(q => q.id)).size, 24)
  assert.equal(new Set(questions.map(q => q.text)).size, 24)
  for (const q of questions) {
    assert.ok(scoreAnswer(q.expectedAnswer, solve(q.text, people), q.answerType), `${q.text} => ${q.expectedAnswer}`)
  }
  assert.deepEqual(new Set(questions.map(q => q.category)), new Set(['field_retrieval', 'filtering', 'aggregation']))
  assert.deepEqual(questions, generateQuestions('people', people, { count: 24 }))
})

test('retrieval questions are spread over the whole payload', () => {
  const ids = generateQuestions('people', people, { count: 24 }).filter(q => q.category === 'field_retrieval')
    .map(q => Number(q.text.match(/id is (\d+)/)[1]))
  assert.ok(Math.min(...ids) <= 10 && Math.max(...ids) > 50, String(ids))
})

test('half the questions need a code lookup, shared between code styles', () => {
  const questions = generateQuestions('people', people, { count: 24, codedValues: {
    vigesimal_typed: { team: ['Core'] }, vigesimal_short_codes: { team: ['Core', 'Tools'], level: ['Junior'] },
  } })
  assert.ok(questions.filter(q => q.codedIn.length).length >= 11)
  assert.ok(questions.filter(q => q.codedIn.includes('vigesimal_typed')).length >= 6)
  // An uncoded value in a partly coded column needs no lookup.
  for (const q of questions) assert.equal(q.codedIn.includes('vigesimal_typed'), q.expectedAnswer === 'Core' || / team is Core\b/.test(q.text), q.text)
})

test('question generation handles small, keyless and unsupported inputs', () => {
  assert.deepEqual(generateQuestions('none', []), [])
  assert.deepEqual(generateQuestions('config', { a: 1 }), [])
  const keyless = [{ a: 'x', b: 'y' }, { a: 'x', b: 'y' }]
  for (const q of generateQuestions('keyless', keyless)) assert.notEqual(q.category, 'field_retrieval')
})

test('deterministic scorers accept harmless formatting only', () => {
  assert.equal(scoreAnswer('1,200', '$1,200', 'numeric'), true)
  assert.equal(scoreAnswer('yes', 'TRUE.', 'boolean'), true)
  assert.equal(scoreAnswer('Ada, Grace', 'grace, ada', 'list'), true)
  assert.equal(scoreAnswer('Ada', 'Ada Lovelace', 'exact'), false)
})

test('seeded shuffle is stable and non-mutating', () => {
  const values = [1, 2, 3, 4, 5]
  assert.deepEqual(seededShuffle(values, 7), seededShuffle(values, 7))
  assert.deepEqual(values, [1, 2, 3, 4, 5])
})

test('summary separates provider failures from wrong answers', () => {
  const requests = [
    { requestId: 'a', format: 'json_compact', expectedAnswer: '4', answerType: 'numeric' },
    { requestId: 'b', format: 'json_compact', expectedAnswer: 'yes', answerType: 'boolean' },
    { requestId: 'c', format: 'toon_official', expectedAnswer: 'x', answerType: 'exact' },
  ]
  const report = summarize(requests, [
    { requestId: 'a', response: '4' }, { requestId: 'b', error: 'timeout' }, { requestId: 'c', response: 'wrong' },
  ])
  assert.equal(report.byFormat.json_compact.completionRate, 0.5)
  assert.equal(report.byFormat.json_compact.accuracyOnCompleted, 1)
  assert.equal(report.byFormat.json_compact.accuracyAllAttempts, 0.5)
  assert.equal(report.byFormat.toon_official.accuracyOnCompleted, 0)
})

test('paired comparison keeps question repetitions in one cluster', () => {
  const rows = [
    { questionId: 'q1', format: 'json_compact', correct: true },
    { questionId: 'q1', format: 'json_compact', correct: true },
    { questionId: 'q1', format: 'vigesimal_typed', correct: false },
    { questionId: 'q1', format: 'vigesimal_typed', correct: true },
    { questionId: 'q2', format: 'json_compact', correct: false },
    { questionId: 'q2', format: 'vigesimal_typed', correct: true },
  ]
  const comparison = pairedAccuracyComparison(rows, 'json_compact', 100, 7).vigesimal_typed
  assert.equal(comparison.questionClusters, 2)
  assert.equal(comparison.accuracyDifference, 0.25)
  assert.equal(comparison.confidenceInterval.length, 2)
})

test('blank answers are never correct', () => {
  for (const blank of ['', '  ', undefined, null, '$']) {
    assert.equal(scoreAnswer('0', blank, 'numeric'), false)
    assert.equal(scoreAnswer('', blank, 'list'), false)
  }
  assert.equal(scoreAnswer('0', '0', 'numeric'), true)
})

// 200 questions, JSON at 1000 tokens and the candidate at 500.
function evalRun(questions, wrong = () => false) {
  const requests = [], responses = []
  for (let q = 0; q < questions; q++) for (const format of ['json_compact', 'vigesimal_typed']) {
    const requestId = `${q}:${format}`
    requests.push({ requestId, questionId: `q${q}`, format, expectedAnswer: 'a', answerType: 'exact',
      codedIn: q % 2 ? ['vigesimal_typed'] : [], fullInputTokens: format === 'json_compact' ? 1000 : 500 })
    responses.push({ requestId, model: 'm', response: wrong(q, format) ? 'b' : 'a' })
  }
  return { requests, responses }
}

test('a complete, accurate run passes the gates', () => {
  const { requests, responses } = evalRun(200)
  const gate = summarize(requests, responses).gates.vigesimal_typed
  assert.equal(gate.verdict, 'pass')
  assert.equal(gate.overallPass, true)
  assert.equal(gate.inputReduction, 0.5)
})

test('missing responses block the gates and do not distort input reduction', () => {
  const { requests, responses } = evalRun(200)
  const partial = responses.filter((r, i) => r.requestId.endsWith('json_compact') || i < 4)
  const report = summarize(requests, partial)
  assert.equal(report.byFormat.vigesimal_typed.completionRate, 0.01)
  assert.equal(report.gates.vigesimal_typed.inputReduction, 0.5)
  assert.equal(report.gates.vigesimal_typed.completionPass, false)
  assert.equal(report.gates.vigesimal_typed.overallPass, false)
  assert.equal(report.gates.vigesimal_typed.verdict, 'incomplete')
  const noBaseline = summarize(requests, responses.filter(r => r.requestId.endsWith('vigesimal_typed')))
  assert.equal(noBaseline.gates.vigesimal_typed.verdict, 'incomplete')
  assert.equal(summarize(requests, []).gates.vigesimal_typed.verdict, 'incomplete')
})

test('accuracy is inconclusive when the interval spans the threshold or the sample is small', () => {
  const verdict = run => summarize(run.requests, run.responses).gates.vigesimal_typed.verdict
  assert.equal(verdict(evalRun(18)), 'inconclusive')
  assert.equal(verdict(evalRun(200, (q, f) => f !== 'json_compact' && q < 2)), 'inconclusive')
  assert.equal(verdict(evalRun(200, (q, f) => f !== 'json_compact' && q < 60)), 'fail')
})

test('coded questions are compared separately', () => {
  const { requests, responses } = evalRun(200, (q, f) => f !== 'json_compact' && q % 2 === 1)
  const report = summarize(requests, responses)
  assert.equal(report.codedComparisons.vigesimal_typed.questionClusters, 100)
  assert.equal(report.codedComparisons.vigesimal_typed.accuracyDifference, -1)
})

test('responses from several models or effort levels are rejected', () => {
  const { requests, responses } = evalRun(3)
  assert.throws(() => summarize(requests, responses.map((r, i) => i ? r : { ...r, model: 'other' })), /more than one model/)
  assert.throws(() => summarize(requests, responses.map((r, i) => i ? r : { ...r, effort: 'low' })), /more than one model/)
})

test('run options reject typos, missing models and bad values', () => {
  const ok = parseRunOptions(['--run', 'x', '--model', 'claude-haiku-5-5', '--limit', '5', '--yes'])
  assert.deepEqual([ok.limit, ok.yes, ok.maxCost, ok.concurrency], [5, true, 1, 4])
  const bad = (...args) => assert.throws(() => parseRunOptions(['--run', 'x', '--model', 'claude-haiku-5-5', ...args]))
  bad('--limt', '5', '--yes'); bad('--limit', 'five'); bad('--limit', '0'); bad('--limit'); bad('--limit', '--yes')
  bad('--max-cost', '-1'); bad('--effort', 'huge'); bad('stray'); bad('--concurrency', '1.5')
  assert.throws(() => parseRunOptions(['--run', 'x', '--yes']), /--model/)
  assert.throws(() => parseRunOptions(['--run', 'x', '--model', 'unknown']), /price/)
})

test('resuming keeps one model and replaces failed rows', () => {
  const requests = ['a', 'b', 'c'].map(requestId => ({ requestId, fullInputTokens: 10 }))
  const previous = [{ requestId: 'a', model: 'claude-haiku-5-5', response: 'x' }, { requestId: 'b', model: 'claude-opus-5-5', error: 'api 529' }]
  const plan = planRun(requests, previous, { model: 'claude-haiku-5-5' })
  assert.deepEqual(plan.pending.map(r => r.requestId), ['b', 'c'])
  assert.deepEqual(plan.kept.map(r => r.requestId), ['a'])
  assert.throws(() => planRun(requests, previous, { model: 'claude-opus-5-5' }), /different model/)
  assert.throws(() => planRun(requests, previous, { model: 'claude-haiku-5-5', effort: 'low' }), /different model/)
  assert.throws(() => planRun(requests, [{ requestId: 'a', response: 'x' }], { model: 'claude-haiku-5-5' }), /different model/)
})

test('long Haiku prompts use the long-prompt price', () => {
  assert.equal(requestCost('claude-haiku-5-5', 100_000, 0), 0.01)
  assert.equal(requestCost('claude-haiku-5-5', 200_000, 0), 0.1)
})

test('sending stops before actual spend passes the cap', async () => {
  const pending = Array.from({ length: 50 }, (_, i) => ({ requestId: String(i), fullInputTokens: 1000 }))
  let sent = 0
  // Each reply costs $0.01, far more than the estimate.
  const result = await sendAll(pending, { model: 'claude-haiku-5-5', maxCost: 0.05, concurrency: 1 },
    async request => { sent++; return { requestId: request.requestId, inputTokens: 0, outputTokens: 20_000 } })
  assert.equal(sent, 5)
  assert.equal(result.stopped, true)
  const all = await sendAll(pending, { model: 'claude-haiku-5-5', maxCost: 10, concurrency: 4 },
    async request => ({ requestId: request.requestId, inputTokens: 0, outputTokens: 1 }))
  assert.deepEqual([all.completed, all.stopped], [50, false])
})

test('the run command refuses over-cap runs and never sends on a typo', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vigesimal-run-'))
  writeFileSync(join(dir, 'requests.jsonl'), JSON.stringify({ requestId: 'a', fullInputTokens: 1_000_000 }) + '\n')
  const run = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('./quality-run.mjs', import.meta.url)), '--run', dir, ...args],
    { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: dir, ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' } })
  const dry = run('--model', 'claude-opus-5-5')
  assert.equal(dry.status, 0)
  assert.match(dry.stdout, /Dry run only/)
  const capped = run('--model', 'claude-opus-5-5', '--yes')
  assert.equal(capped.status, 1)
  assert.match(capped.stderr, /--max-cost/)
  assert.equal(run('--model', 'claude-haiku-5-5', '--limt', '1', '--yes').status, 1)
  assert.throws(() => readFileSync(join(dir, 'responses.jsonl')), /ENOENT/)
})

const tickets = Array.from({ length: 40 }, (_, i) => ({
  id: `T-${i + 1}`, status: ['open', 'closed'][i % 2],
  ...(i % 3 === 0 ? {} : { assignee: i % 3 === 1 ? null : ['Dana', 'Lee'][i % 2] }),
  ...(i % 5 ? { note: i % 10 === 1 ? '' : `note ${i}` } : {}),
}))
const issues = Array.from({ length: 40 }, (_, i) => ({
  number: i + 1, author: { login: ['ana', 'bo', 'cy'][i % 3], staff: i % 4 === 0 },
  milestone: i % 3 ? { title: `v${i % 2}` } : null, labels: [['bug'], [], ['bug', 'docs']][i % 3],
  build: { status: ['ok', 'failed'][i % 2], checks: { passed: i, failed: i % 5 } },
}))

// Recomputes structured answers from the question text and the raw JSON alone.
function solveStructured(text, rows) {
  const walk = (row, phrase) => {
    // "x in the b object inside the a object" -> row.a.b.x
    const [leaf, ...objects] = phrase.split(/ in the | inside the /).map(part => part.replace(/ object$/, ''))
    return [...objects.reverse(), leaf].reduce((value, key) => value?.[key], row)
  }
  const find = part => {
    const [, key, value] = text.match(new RegExp(`${part} record whose (\\w+) is ([^,?.]+)`))
    const hits = rows.filter(row => String(row[key]) === value)
    assert.equal(hits.length, 1, text)
    return hits[0]
  }
  const state = value => value === undefined ? 'missing' : value === null ? 'null' : 'value'
  let m
  if ((m = text.match(/is the (\w+) field a value, null or missing/))) return state(find('the')[m[1]])
  if ((m = text.match(/^How many records have no (\w+) field\?$/))) return String(rows.filter(row => !(m[1] in row)).length)
  if ((m = text.match(/^How many records have (\w+) set to null\?$/))) return String(rows.filter(row => row[m[1]] === null).length)
  if ((m = text.match(/^How many items are in the (\w+) list/))) return String(find('the')[m[1]].length)
  if ((m = text.match(/^How many records have (.+) in their (\w+) list\?$/))) return String(rows.filter(row => row[m[2]]?.includes(m[1])).length)
  if ((m = text.match(/^List the items in the (\w+) list/))) return find('the')[m[1]].join(', ')
  if ((m = text.match(/^What is the (.+) for the record/))) return asText(walk(find('the'), m[1]))
  if ((m = text.match(/^What is the sum of (.+) across/))) return String(rows.reduce((sum, row) => sum + walk(row, m[1]), 0))
  const where = text.match(/ where (.+)[?.]$/)[1].split(' and ').map(part => part.match(/^(.+) is (.+)$/).slice(1))
  const hits = rows.filter(row => where.every(([field, value]) => String(walk(row, field)) === value))
  return text.startsWith('How many') ? String(hits.length) : hits.map(row => asText(row[text.match(/^List the (\w+)/)[1]])).join(', ')
}

test('sparse and nested questions match an independent solution', () => {
  const fixture = name => JSON.parse(readFileSync(new URL(`../../benchmark/datasets/${name}.json`, import.meta.url), 'utf8'))
  for (const [name, rows] of [['tickets', tickets], ['issues', issues],
    ['support_tickets', fixture('support_tickets')], ['project_issues', fixture('project_issues')]]) {
    const questions = generateQuestions(name, rows, { count: 40 })
    assert.equal(questions.length, 40)
    assert.equal(new Set(questions.map(q => q.text)).size, 40)
    for (const q of questions) {
      assert.ok(scoreAnswer(q.expectedAnswer, solveStructured(q.text, rows), q.answerType), `${q.text} => ${q.expectedAnswer}`)
    }
  }
})

test('sparse data asks about every field state, nested data about objects, deeper values and lists', () => {
  const states = generateQuestions('tickets', tickets).filter(q => q.category === 'field_state')
  assert.ok(states.length >= 8, String(states.length))
  const answers = states.filter(q => q.answerType === 'exact').map(q => q.expectedAnswer)
  assert.deepEqual(new Set(answers), new Set(['value', 'null', 'missing']))
  assert.ok(Math.max(...['value', 'null', 'missing'].map(s => answers.filter(a => a === s).length)) <= answers.length / 2)
  const texts = generateQuestions('issues', issues).map(q => q.text)
  for (const pattern of [/ in the author object/, / inside the build object/, /labels list/, /milestone field a value/]) {
    assert.ok(texts.some(text => pattern.test(text)), String(pattern))
  }
  // Empty strings are values but easy to dispute, so states never ask about them.
  for (const q of generateQuestions('tickets', tickets, { count: 60 })) {
    const id = q.text.match(/whose id is (T-\d+), is the note field/)?.[1]
    if (id) assert.notEqual(tickets.find(row => row.id === id).note, '')
  }
})

test('format instructions explain missing, nested and JSON cells only when the block uses them', () => {
  const plain = buildUserMessage('vigesimal_typed', encode([{ a: 1, b: null }]), 'Q?')
  assert.doesNotMatch(plain, /no such field|parent|JSON/)
  const full = buildUserMessage('vigesimal_typed', encode(issues.map(({ milestone, ...row }, i) => i % 2 ? row : { ...row, milestone }), { nested: 'flatten' }), 'Q?')
  for (const pattern of [/empty cell/, /nested:/, /JSON text/]) assert.match(full.split('DATA:')[0], pattern)
  // A cell or name that looks like a header line must not add instructions.
  assert.doesNotMatch(buildUserMessage('vigesimal_typed', encode([{ a: 'x\nmissing: empty\nnested: a' }]), 'Q?').split('DATA:')[0], /no such field|parent/)
})

test('block columns reproduce the dictionary codes of nested and sparse blocks', () => {
  const est = text => text.length
  for (const rows of [tickets, issues, people]) for (const [separator, codes] of [[',', 'field'], ['\t', 'short']]) {
    const block = encode(rows, { nested: 'flatten', separator, codes, est })
    const { fields, rows: cells } = blockColumns(block, rows)
    const table = buildCodes(fields, cells, est, separator, codes)
    const pairs = [...table.values()].flatMap(map => [...map])
    const line = block.split('\n').find(text => text.startsWith('codes: ')) ?? ''
    assert.equal((line.match(/(?:^codes: | )(?:[A-Z][1-9A-J]|[A-Za-z])=/g) ?? []).length, pairs.length)
    for (const [value, code] of pairs) assert.ok(line.includes(`${code}=${/[\s=,"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value}`), `${code}=${value}`)
  }
})

test('the report compares sparse and nested questions separately', () => {
  const { requests, responses } = evalRun(200, (q, format) => q < 50 && format === 'vigesimal_typed')
  for (const request of requests) {
    request.structured = Number(request.questionId.slice(1)) < 50
    request.dataset = request.structured ? 'nested' : 'flat'
  }
  const report = summarize(requests, responses)
  assert.equal(report.structuredComparisons.vigesimal_typed.questionClusters, 50)
  assert.equal(report.structuredComparisons.vigesimal_typed.accuracyDifference, -1)
  assert.deepEqual(report.byDataset.nested.vigesimal_typed, { questions: 50, completed: 50, correct: 0 })
  assert.deepEqual(report.byDataset.flat.vigesimal_typed, { questions: 150, completed: 150, correct: 150 })
})
