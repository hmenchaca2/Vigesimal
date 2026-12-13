import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname } from 'node:path'
import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { isDeepStrictEqual } from 'node:util'
import { encode, decode, analyze, inferSchema } from '../dist/index.mjs'
import { encode as toonEncode, decode as toonDecode } from '@toon-format/toon'
import { stringify as csvEncode } from 'csv-stringify/sync'
import { parse as csvDecode } from 'csv-parse/sync'
import { getEncoding } from 'js-tiktoken'

const root = fileURLToPath(new URL('../../', import.meta.url))
const tokenizer = getEncoding('o200k_base')
const count = value => tokenizer.encode(value, [], []).length
const hash = value => createHash('sha256').update(value).digest('hex')
const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const results = []
for (const filename of readdirSync(join(root, 'benchmark/datasets')).filter(f => f.endsWith('.json')).sort()) {
  const source = readFileSync(join(root, 'benchmark/datasets', filename), 'utf8')
  const data = JSON.parse(source)
  let schema
  try { schema = inferSchema(filename.slice(0, -5), data) } catch {}
  const flat = !!schema && data.every(row => schema.fields.every(f => Object.hasOwn(row, f.name)))
  const records = Array.isArray(data)
  const encoders = [
    ['json_compact', () => JSON.stringify(data), JSON.parse],
    ['json_pretty', () => JSON.stringify(data, null, 2), JSON.parse],
    ['toon_official', () => toonEncode(data), toonDecode],
  ]
  if (flat) {
    // Default codes; comma or tab chosen per block by measured tokens.
    encoders.push(['vigesimal_typed', () => encode(data, { name: filename.slice(0, -5), est: count, separator: 'auto' }), decode])
    // Experimental single-letter codes (one token cheaper per coded cell).
    encoders.push(['vigesimal_short_codes', () => encode(data, { name: filename.slice(0, -5), est: count, separator: 'auto', codes: 'short' }), decode])
    // CSV is a text table, not a self-describing JSON codec. Verify textual cell
    // fidelity only; do not imply that null and empty string retain JSON types.
    const fields = schema.fields.map(f => f.name)
    const cells = data.map(row => fields.map(f => row[f] == null ? '' : String(row[f])))
    encoders.push(['csv_rfc4180', () => csvEncode([fields, ...cells], { record_delimiter: '\r\n' }),
      text => ({ csvCells: csvDecode(text) }), { csvCells: [fields, ...cells] }])
  }
  if (records && !flat) {
    // Missing fields and nested values; CSV has no lossless form for these.
    const options = { name: filename.slice(0, -5), est: count, separator: 'auto', nested: 'flatten' }
    encoders.push(['vigesimal_typed', () => encode(data, options), decode])
    encoders.push(['vigesimal_short_codes', () => encode(data, { ...options, codes: 'short' }), decode])
  }
  for (const [encoder, render, parse, expected = data] of encoders) {
    render() // warm up
    const samples = []
    let output
    for (let i = 0; i < 5; i++) {
      const start = performance.now(); output = render(); samples.push(performance.now() - start)
    }
    if (!isDeepStrictEqual(parse(output), expected)) throw new Error(`${filename}/${encoder}: round-trip failed`)
    results.push({ dataset: filename.slice(0, -5), track: flat ? 'flat' : records ? 'sparse or nested' : 'nested', encoder,
      tokens: count(output), bytes: Buffer.byteLength(output),
      medianEncodingMs: samples.sort((a, b) => a - b)[2],
      roundTrip: encoder.startsWith('csv') ? 'textual cells only' : 'JSON values',
      datasetSha256: hash(source), payloadSha256: hash(output) })
  }
  const selected = analyze(data, { est: count, tokenizer: 'o200k_base' })
  if (selected.outputTokens > selected.inputTokens) throw new Error('Fallback expanded payload')
}
const path = join(root, 'benchmark/results/current-serialization.json')
// --check compares with the committed results and writes nothing.
if (process.argv.includes('--check')) {
  const key = row => `${row.dataset} / ${row.encoder}`
  const ours = rows => new Map(rows.filter(r => r.encoder.startsWith('vigesimal')).map(r => [key(r), r.tokens]))
  const stored = ours(JSON.parse(readFileSync(path, 'utf8')).results)
  const current = ours(results)
  const problems = []
  let improved = 0
  for (const [name, tokens] of stored) {
    const now = current.get(name)
    if (now === undefined) problems.push(`${name}: missing from this run`)
    else if (now > tokens) problems.push(`${name}: ${tokens} -> ${now} tokens`)
    else if (now < tokens) improved++
  }
  for (const name of current.keys()) if (!stored.has(name)) problems.push(`${name}: no stored result`)
  if (!stored.size) problems.push('no stored Vigesimal results to compare with')
  if (problems.length) {
    console.error(['Token regression check failed:', ...problems.map(p => `  ${p}`),
      'If the change is intended, run `npm run benchmark` and commit the results.'].join('\n'))
    process.exit(1)
  }
  console.log(`Token counts checked: ${stored.size} results, none larger than stored` +
    (improved ? `; ${improved} smaller, run \`npm run benchmark\` to store them` : ''))
  process.exit(0)
}
const manifest = { generatedAt: new Date().toISOString(), kind: 'local-serialization-only',
  tokenizer: 'o200k_base', runtime: process.version, vigesimalVersion: pkg.version,
  dependencies: pkg.devDependencies,
  librarySha256: hash(readFileSync(new URL('../dist/index.mjs', import.meta.url))),
  harnessSha256: hash(readFileSync(fileURLToPath(import.meta.url))),
  modelCalls: 0, encodingSamples: 5,
  limitations: ['Synthetic datasets', 'No model quality, API billing, or end-to-end latency measured',
    'o200k_base counts are not Claude token counts', 'CSV checks textual cells, not typed JSON round-trips',
    'A single nested object is excluded from Vigesimal and CSV; sparse and nested records are excluded from CSV', 'Single-machine encoding timings are descriptive only'], results }
mkdirSync(dirname(path), { recursive: true })
writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n')
// Computed, so the prose cannot drift from the table or be lost on a re-run.
const flatResults = results.filter(r => r.track === 'flat')
const datasets = [...new Set(flatResults.map(r => r.dataset))]
const tokensOf = (dataset, encoder) => flatResults.find(r => r.dataset === dataset && r.encoder === encoder).tokens
const total = encoder => datasets.reduce((sum, dataset) => sum + tokensOf(dataset, encoder), 0)
const compare = (encoder, other) => {
  const count = test => datasets.filter(d => test(tokensOf(d, encoder) - tokensOf(d, other))).length
  return `| ${encoder} | ${other} | ${count(d => d < 0)} | ${count(d => d === 0)} | ${count(d => d > 0)} |`
}
const reading = ['## Reading the numbers', '',
  `Totals over the ${datasets.length} flat datasets:`, '',
  '| Encoder | Total tokens | vs compact JSON |', '|---|---:|---:|',
  ...[...new Set(flatResults.map(r => r.encoder))].map(encoder => {
    const change = (total(encoder) / total('json_compact') - 1) * 100
    return `| ${encoder} | ${total(encoder)} | ${change > 0 ? '+' : ''}${change.toFixed(1)}% |`
  }), '',
  'Number of flat datasets where the first encoder uses fewer, equal or more tokens:', '',
  '| Encoder | Compared with | Fewer | Equal | More |', '|---|---|---:|---:|---:|',
  ...['vigesimal_typed', 'vigesimal_short_codes'].flatMap(encoder =>
    ['toon_official', 'csv_rfc4180'].map(other => compare(encoder, other))), '',
  'These are token counts on synthetic data, not a ranking of formats. CSV checks',
  'only textual cells: no booleans, nulls or numeric fidelity.', '',
  '`vigesimal_typed` uses default `D1`-style codes and picks comma or tab cells per',
  'block by measured tokens. `vigesimal_short_codes` uses experimental single-letter',
  'codes, which code more values. They are not the default because they add lookups',
  'for the model, and their task quality has not been evaluated.', '',
  'Token choices follow how o200k/cl100k pre-tokenize. A leading separator merges',
  'into a following letter run, not into digits: `,true` is one token, `,1` is two;',
  '`,J` is one token, `,D1` is two.', '',
  'Encode times for Vigesimal include `separator: \'auto\'`, which counts two whole',
  'candidate blocks with js-tiktoken. A fixed separator skips that step.', '']
const markdown = ['# Current serialization benchmark', '',
  'Generated by `cd vigesimal && npm run benchmark`. No model calls or accuracy claims.', '',
  '| Dataset | Track | Encoder | o200k_base tokens | Median encode ms | Fidelity check |',
  '|---|---|---|---:|---:|---|',
  ...results.map(r => `| ${r.dataset} | ${r.track} | ${r.encoder} | ${r.tokens} | ${r.medianEncodingMs.toFixed(3)} | ${r.roundTrip} |`), '',
  ...reading, '## Limitations', '', ...manifest.limitations.map(x => `- ${x}`), '',
  'Exact dependency versions and content hashes are in [the manifest](current-serialization.json).', ''].join('\n')
writeFileSync(path.replace('.json', '.md'), markdown)
console.log(markdown)
