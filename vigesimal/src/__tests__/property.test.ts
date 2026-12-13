import { expect, it } from 'vitest'
import fc from 'fast-check'
import { encode, decode, analyze } from '../index'

const text = fc.oneof(fc.string(), fc.constantFrom('', '_', 'D1', '00123', '\n', '\r\n', '"', 'a,b', 'a\tb', '\t', 'true', '日本語', '__proto__'))
const row = fc.record({
  id: fc.integer(),
  title: fc.option(text, { nil: null }),
  active: fc.option(fc.boolean(), { nil: null }),
  department: fc.constantFrom('Engineering', 'Sales', 'D1', '_', 'E', 'S'),
})

it('round-trips supported records through embedded metadata (1,000 generated cases)', () => {
  fc.assert(fc.property(fc.array(row, { maxLength: 60 }), rows => {
    expect(decode(encode(rows))).toEqual(rows)
    expect(decode(encode(rows, { separator: '\t' }))).toEqual(rows)
    expect(decode(encode(rows, { separator: 'auto', codes: 'short', est: s => s.length }))).toEqual(rows)
  }), { numRuns: 1000, seed: 20260904 })
})

it('analyze round-trips flat records whichever candidate it selects', () => {
  fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 40 }), rows => {
    const report = analyze(rows, { est: s => s.split(/[,\t\n ]/).length, tokenizer: 'split-test' })
    expect(report.roundTrip).toBe(true)
    expect(decode(report.encoded!)).toEqual(rows)
  }), { numRuns: 300, seed: 20260904 })
})

it('analyze always preserves JSON data and never selects a larger payload', () => {
  // Canonical JSON excludes JavaScript negative zero (separately tested as rejected).
  fc.assert(fc.property(fc.jsonValue().map(value => JSON.parse(JSON.stringify(value))), data => {
    const report = analyze(data, { est: s => s.length, tokenizer: 'characters-test' })
    expect(report.outputTokens).toBeLessThanOrEqual(report.inputTokens)
    expect(report.format === 'json' ? JSON.parse(report.output) : decode(report.output)).toEqual(data)
  }), { numRuns: 500, seed: 20260904 })
})
