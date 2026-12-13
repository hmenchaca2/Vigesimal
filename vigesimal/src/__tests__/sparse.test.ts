import { expect, it } from 'vitest'
import fc from 'fast-check'
import { analyze, decode, encode, inferSchema, VigesimalVerifier } from '../index'

const keep = { missing: 'keep' } as const

it('keeps missing, null and empty-string cells distinct', () => {
  const rows = [{ id: 1, note: 'x', ok: true }, { id: 2, note: null }, { id: 3, note: '', ok: null }, { note: '_' }, {}]
  const block = encode(rows, keep)
  expect(block).toBe([
    '## data: 5 rows', 'fields: id,note,ok', 'types: num,str,bool', 'missing: empty', 'null: _', '',
    '1,x,true', '2,_,', '3,"",_', ',"_",', ',,', '',
  ].join('\n'))
  expect(decode(block)).toEqual(rows)
  expect(Object.keys(decode(block)[1])).toEqual(['id', 'note'])
  expect(decode(encode(rows, { ...keep, separator: '\t' }))).toEqual(rows)
})

it('omits the null legend when cells are missing but none is null', () => {
  const block = encode([{ a: 1, b: 2 }, { a: 3 }], keep)
  expect(block).not.toContain('null: _')
  expect(decode(block)).toEqual([{ a: 1, b: 2 }, { a: 3 }])
})

it('round-trips single-field blocks with empty rows, and treats undefined as missing', () => {
  const rows = [{ a: 'x' }, {}, { a: undefined }, { a: 'y' }, {}]
  const back = decode(encode(rows, keep))
  expect(back.map(row => Object.keys(row).length)).toEqual([1, 0, 0, 1, 0])
})

it('leaves dense blocks and the default encoding unchanged', () => {
  const dense = [{ a: 1, b: 'x' }, { a: null, b: '' }]
  expect(encode(dense, keep)).toBe(encode(dense))
  expect(encode([{ a: 1 }, { b: 2 }])).not.toContain('missing:')
  expect(decode(encode([{ a: 1 }, { b: 2 }]))).toEqual([{ a: 1, b: null }, { a: null, b: 2 }])
})

it('rejects unknown options and misplaced or repeated markers', () => {
  expect(() => encode([{ a: 1 }], { missing: 'drop' as never })).toThrow('Unknown missing option')
  const block = encode([{ a: 1, b: 2 }, { a: 3 }], keep)
  expect(() => decode(block.replace('missing: empty\n', ''))).toThrow()
  expect(() => decode(block.replace('missing: empty', 'missing: other'))).toThrow()
  expect(() => decode(block.replace('missing: empty\n', 'missing: empty\nmissing: empty\n'))).toThrow()
})

it('does not mistake inherited names for present fields', () => {
  const rows = JSON.parse('[{"__proto__":"p","constructor":"c","x":1},{"x":2}]')
  const back = decode(encode(rows, keep))
  expect(Object.keys(back[0])).toEqual(['__proto__', 'constructor', 'x'])
  expect(Object.keys(back[1])).toEqual(['x'])
})

it('analyze selects a verified sparse block when it is smaller', () => {
  const rows = Array.from({ length: 40 }, (_, id) => ({
    id, department: 'Engineering', ...(id % 3 ? { manager: 'Dana' } : {}), ...(id % 5 ? {} : { note: null }),
  }))
  const report = analyze(rows, { est: s => s.length })
  expect(report).toMatchObject({ format: 'vigesimal', supported: true, roundTrip: true, warnings: [] })
  expect(decode(report.output)).toEqual(rows)
  // The caller cannot switch analyze to the lossy encoding.
  expect(decode(analyze(rows, { est: (s: string) => s.length, missing: 'null' } as never).output)).toEqual(rows)
})

it('analyze keeps JSON without counting a grid when records share few fields', () => {
  const rows = Array.from({ length: 300 }, (_, i) => ({ [`k${i}`]: i, [`v${i}`]: 'x' }))
  let longest = 0
  const report = analyze(rows, { est: s => { longest = Math.max(longest, s.length); return s.length } })
  expect(report).toMatchObject({ format: 'json', supported: false, encoded: null })
  expect(report.warnings).toContain('Records share too few fields for a table; keeping JSON')
  expect(longest).toBe(JSON.stringify(rows).length)
})

it('the verifier flags a null that was written as missing', () => {
  const verifier = new VigesimalVerifier()
  const rows = [{ a: 1, b: null }, { a: 2 }]
  const schema = inferSchema('data', rows)
  expect(verifier.verify(encode(rows, keep), rows, schema).valid).toBe(true)
  expect(verifier.verify(encode(rows), rows, schema).valid).toBe(true)
  expect(verifier.verify(encode([{ a: 1 }, { a: 2 }], { ...keep, schema }), rows, schema).valid).toBe(false)
})

const text = fc.oneof(fc.string(), fc.constantFrom('', '_', 'D1', 'missing: empty', 'null: _', '\n', '\r\n', '"', ',', '\t', 'true'))
const row = fc.record({
  id: fc.integer(), title: fc.option(text, { nil: null }), active: fc.option(fc.boolean(), { nil: null }),
  department: fc.constantFrom('Engineering', 'Sales', 'D1', '_', '', 'E'),
}, { requiredKeys: [] })

it('round-trips generated sparse records in every block style (1,000 cases)', () => {
  fc.assert(fc.property(fc.array(row, { minLength: 1, maxLength: 40 }), rows => {
    fc.pre(rows.some(r => Object.keys(r).length))
    for (const options of [{}, { separator: '\t' }, { separator: 'auto', codes: 'short', est: (s: string) => s.length }] as const) {
      if ('separator' in options && options.separator === '\t' && new Set(rows.flatMap(r => Object.keys(r))).size < 2) continue
      const back = decode(encode(rows, { ...keep, ...options }))
      expect(back).toStrictEqual(rows.map(r => ({ ...r })))
    }
    expect(analyze(rows).roundTrip).toBe(true)
  }), { numRuns: 1000, seed: 20261213 })
})
