import { expect, it } from 'vitest'
import { analyze, decode, encode } from '../index'

it('selects a smaller verified complete block', () => {
  const rows = Array.from({ length: 50 }, (_, id) => ({ id, department: 'Engineering', active: true }))
  const report = analyze(rows, { est: s => s.length, tokenizer: 'characters-test' })
  expect(report.format).toBe('vigesimal')
  expect(report.outputTokens).toBeLessThan(report.inputTokens)
  expect(decode(report.output)).toEqual(rows)
  expect(report.estimated).toBe(false)
})
it('preserves tiny, nested, sparse and mixed data with JSON fallback', () => {
  for (const data of [[], [{ x: 1 }], [{ x: { y: true } }], [{ x: 1 }, { y: 2 }], [{ x: 1 }, { x: 's' }]]) {
    const result = analyze(data)
    expect(result.format).toBe('json')
    expect(JSON.parse(result.output)).toEqual(data)
  }
})
it('labels estimates and does not hide broken token counters', () => {
  expect(analyze([{ x: 1 }]).estimated).toBe(true)
  expect(() => analyze([{ x: 1 }], { est: () => NaN })).toThrow()
  expect(() => analyze([{ x: 1 }], { est: () => { throw new Error('counter failed') } })).toThrow('counter failed')
})
it('refuses lossy JSON fallbacks', () => {
  for (const data of [undefined, NaN, Infinity, -0, [undefined], { x: new Date(NaN) }, { x: 1n }, { x: () => 1 }, { x: new Map() }]) {
    expect(() => analyze(data)).toThrow()
  }
  const cyclic: Record<string, unknown> = {}; cyclic.x = cyclic
  expect(() => analyze(cyclic)).toThrow()
})

it('converts dates and undefined fields as JSON.stringify does, with a warning', () => {
  const when = new Date('2026-01-02T03:04:05.678Z')
  const rows = Array.from({ length: 30 }, (_, id) => ({ id, when, department: 'Engineering', note: undefined }))
  const report = analyze(rows, { est: s => s.length })
  expect(report.format).toBe('vigesimal')
  expect(report.roundTrip).toBe(true)
  expect(decode(report.output)).toEqual(JSON.parse(JSON.stringify(rows)))
  expect(report.warnings.filter(w => /Date|undefined/.test(w))).toHaveLength(2)
  expect(rows[0].when).toBe(when)
  expect('note' in rows[0]).toBe(true)

  const nested = { a: [{ when, gone: undefined }] }
  expect(analyze(nested).output).toBe(JSON.stringify(nested))
  expect(analyze([{ x: 1 }]).warnings.join()).not.toMatch(/Date|undefined/)
})
it('keeps JSON shape when only some rows have an undefined field', () => {
  const rows = [{ x: 1, y: 'a' }, { x: 2, y: undefined }]
  const report = analyze(rows)
  expect(report.format).toBe('json')
  expect(report.output).toBe(JSON.stringify(rows))
})
it('keeps __proto__ fields as data', () => {
  const data = JSON.parse('[{"__proto__":"x","a":1}]')
  expect(analyze(data).output).toBe('[{"__proto__":"x","a":1}]')
  expect(analyze(data).roundTrip).toBe(true)
})
it('uses commas for single-field data even when tabs are requested', () => {
  const rows = Array.from({ length: 30 }, () => ({ department: 'Engineering' }))
  const report = analyze(rows, { separator: '\t', est: s => s.length })
  expect(report.format).toBe('vigesimal')
  expect(decode(report.output)).toEqual(rows)
})
it('rejects unknown separator and code options', () => {
  const rows = [{ a: 'x', b: 'y' }]
  for (const bad of [{ separator: ';' }, { separator: '' }, { codes: 'shrt' }]) {
    const options = bad as object as Parameters<typeof analyze>[1]
    for (const data of [rows, []]) {
      expect(() => encode(data, options)).toThrow(/Unknown (separator|codes)/)
      expect(() => analyze(data, options)).toThrow(/Unknown (separator|codes)/)
    }
  }
})
