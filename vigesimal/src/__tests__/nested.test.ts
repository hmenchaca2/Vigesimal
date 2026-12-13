import { expect, it } from 'vitest'
import fc from 'fast-check'
import { analyze, decode, encode } from '../index'

const flatten = { nested: 'flatten' } as const
type Rows = Record<string, unknown>[]
const trip = (rows: Rows) => decode(encode(rows, flatten))

it('writes one level of nesting as dotted columns and deeper values as JSON cells', () => {
  const rows = [
    { id: 1, user: { name: 'Dana', id: 7 }, tags: ['a', 'b'] },
    { id: 2, user: null, tags: [] },
    { id: 3, user: { name: 'Lee', id: 8 } },
  ]
  const block = encode(rows, flatten)
  expect(block).toBe([
    '## data: 3 rows', 'fields: id,user,user.name,user.id,tags', 'types: num,str,str,num,json',
    'nested: user', 'missing: empty', 'null: _', '',
    '1,,Dana,7,"[""a"",""b""]"', '2,_,,,[]', '3,,Lee,8,', '',
  ].join('\n'))
  expect(decode(block)).toStrictEqual(rows)
})

it('keeps missing, null, empty and scalar parents distinct', () => {
  const rows: Rows = [{ p: { a: 1 } }, { p: null }, { p: {} }, {}, { p: 'text' }, { p: { a: null } }, { p: [] }, { p: 5 }]
  expect(trip(rows)).toStrictEqual(rows)
})

it('does not confuse dotted names with nesting', () => {
  for (const rows of [
    [{ 'user.name': 'x', user: { name: 'y' } }],
    [{ 'user.name': 'x', user: { id: 1 } }],
    [{ a: { 'b.c': 1 }, 'a.b': { c: 2 } }],
    [{ 'a.b': 1, c: { 'd.e': 2, '': 3 } }],
    [{ a: { 'x,y': 1, 'p=q': 2 } }],
  ] as Rows[]) expect(trip(rows)).toStrictEqual(rows)
  expect(encode([{ 'user.name': 'x' }], flatten)).toBe(encode([{ 'user.name': 'x' }]))
})

it('keeps map-like objects in one JSON column instead of many columns', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({ id: i, counts: { [`k${i}`]: i, [`v${i}`]: 1 } }))
  const block = encode(rows, flatten)
  expect(block).toContain('fields: id,counts\ntypes: num,json\n')
  expect(decode(block)).toStrictEqual(rows)
})

it('preserves prototype-named keys at both levels', () => {
  const rows = JSON.parse('[{"__proto__":{"constructor":1,"__proto__":"x"},"a":[{"__proto__":2}]}]')
  expect(JSON.stringify(trip(rows))).toBe(JSON.stringify(rows))
})

it('requires opting in, and rejects values and options it cannot represent', () => {
  const rows = [{ a: { b: 1 } }]
  expect(() => encode(rows)).toThrow()
  expect(() => encode(rows, { nested: 'yes' as never })).toThrow('Unknown nested option')
  expect(() => encode(rows, { ...flatten, missing: 'null' })).toThrow('missing')
  expect(() => encode(rows, { ...flatten, schema: { name: 'x', fields: [{ name: 'a', type: 'string' }] } })).toThrow('schema')
  for (const value of [new Date(), new Map(), () => 1, NaN, -0, 1n]) {
    expect(() => encode([{ a: { b: value } }], flatten)).toThrow()
  }
})

it('rejects malformed nested blocks', () => {
  const block = encode([{ id: 1, user: { name: 'Dana' } }, { id: 2, user: null }], flatten)
  for (const bad of [
    block.replace('nested: user', 'nested: team'),
    block.replace('nested: user', 'nested: user,user'),
    block.replace('1,,Dana', '1,_,Dana'),
  ]) {
    expect(bad).not.toBe(block)
    expect(() => decode(bad)).toThrow()
  }
  const json = encode([{ a: [1] }], flatten)
  expect(() => decode(json.replace('[1]', '[1'))).toThrow()
  expect(() => decode(json.replace('[1]', '[12345678901234567890]'))).toThrow()
  expect(() => decode(json, { name: 'data', fields: [{ name: 'a', type: 'string' }] })).toThrow('types')
})

it('analyze selects a verified nested block when it is smaller', () => {
  const rows = Array.from({ length: 40 }, (_, id) => ({
    id, owner: id % 4 ? { login: 'octocat', admin: false } : null, labels: id % 2 ? ['bug'] : [],
  }))
  const report = analyze(rows, { est: s => s.length })
  expect(report).toMatchObject({ format: 'vigesimal', supported: true, roundTrip: true, warnings: [] })
  expect(decode(report.output)).toStrictEqual(rows)
})

const name = fc.constantFrom('a', 'b', 'a.b', 'b.c', 'c', 'a.b.c', '', '_', '__proto__', 'x y', 'q,r')
const leaf = fc.oneof(fc.string(), fc.integer(), fc.boolean(), fc.constant(null), fc.constantFrom('', '_', 'D1', '[]', '{}', '"', ',', '\n'))
const make = (value: fc.Arbitrary<unknown>, keys = name) => fc.array(fc.tuple(keys, value), { maxLength: 4 }).map(e => Object.fromEntries(e) as Record<string, unknown>)
const nested = make(fc.oneof(leaf, fc.array(leaf, { maxLength: 3 }), make(fc.oneof(leaf, make(leaf), fc.array(leaf, { maxLength: 2 })))))

it('analyze round-trips generated nested data (1,000 cases)', () => {
  let blocks = 0
  fc.assert(fc.property(fc.array(nested, { minLength: 1, maxLength: 12 }), rows => {
    const report = analyze(rows)
    if (!report.supported) return
    blocks++
    expect(report.roundTrip).toBe(true)
    expect(decode(report.encoded!)).toStrictEqual(rows.map(r => ({ ...r })))
  }), { numRuns: 1000, seed: 20261213 })
  expect(blocks).toBeGreaterThan(100)
})
