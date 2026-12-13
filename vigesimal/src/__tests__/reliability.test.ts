import { describe, expect, it } from 'vitest'
import { analyze, encode, decode, inferSchema, VigesimalVerifier, encodeDelta, decodeDelta, DeltaTracker, applyDelta } from '../index'

describe('supported round-trips', () => {
  const cases = [[], [{ x: '_' }], [{ x: '' }], [{ x: '00123' }], [{ x: 'a\nb' }],
    [{ x: 'a\r\nb' }], [{ x: '"' }], [{ x: null }], [{ x: true }],
    [{ x: 1e-20 }], [{ x: 1e30 }],
    Array.from({ length: 30 }, () => ({ department: 'Engineering', other: 'D1' })),
    Array.from({ length: 30 }, () => ({ x: 'long\nmultiline\tvalue "quoted"' })),
    Array.from({ length: 30 }, () => ({ 'ß': 'Engineering', '日本語': 'long repeated string' })),
    [JSON.parse('{"__proto__":"safe","constructor":"value"}')],
  ]
  it.each(cases.map((rows, index) => ({ rows, index })))('case $index with and without external schema', ({ rows }) => {
    const schema = inferSchema('data', rows)
    const encoded = encode(rows)
    expect(decode(encoded)).toEqual(rows)
    expect(decode(encoded, schema)).toEqual(rows)
    expect(new VigesimalVerifier().verify(encoded, rows, schema).valid).toBe(true)
  })
  it('normalizes missing and undefined fields to null', () => {
    expect(decode(encode([{ x: 'a' }, { y: 1 }, { x: undefined }]))).toEqual([
      { x: 'a', y: null }, { x: null, y: 1 }, { x: null, y: null },
    ])
  })
  it('does not read inherited prototype properties in sparse records', () => {
    const rows: Record<string, unknown>[] = [{ constructor: 'hello' }, { x: 1 }]
    expect(decode(encode(rows))).toEqual([{ constructor: 'hello', x: null }, { constructor: null, x: 1 }])
  })
  it('tracks prototype-named delta fields as data', () => {
    const tracker = new DeltaTracker()
    tracker.update(JSON.parse('{"__proto__":"old","constructor":"old"}'))
    const next = tracker.update(JSON.parse('{"__proto__":"new"}'))
    expect(Object.keys(next.delta)).toEqual(['__proto__', 'constructor'])
    expect(encodeDelta(next.delta)).toBe('~__proto__=new,~constructor=')
  })
  it('distinguishes a deleted field from one explicitly set to null, end to end', () => {
    const tracker = new DeltaTracker()
    tracker.update({ a: 1, b: 2 })
    const next = tracker.update({ a: null })
    const schema = { name: 't', fields: [{ name: 'a', type: 'numeric' as const }, { name: 'b', type: 'numeric' as const }] }
    const encoded = encodeDelta(next.delta)
    expect(encoded).toBe('~a=_,~b=')
    const decoded = decodeDelta(encoded, schema)
    expect(decoded.a).toBe(null)
    expect(decoded.b).toBe(undefined)
    expect('b' in decoded).toBe(true)
    expect(applyDelta({ a: 1, b: 2 }, decoded)).toEqual({ a: null })
  })
  it('reads legacy blocks without guessing types', () => {
    const legacy = '## t: 1 rows\nfields: id\nbool: 1=yes 0=no  null: _\n\n00123\n'
    expect(decode(legacy)).toEqual([{ id: '00123' }])
  })
  it('handles multiline deltas and reserved strings', () => {
    const row = { x: 'a\nb,"c"', y: '_', z: '' }
    expect(decodeDelta(encodeDelta(row), inferSchema('t', [row]))).toEqual(row)
  })
})

describe('strict rejection', () => {
  it.each([[{ x: {} }], [{ x: [] }], [{ x: NaN }], [{ x: Infinity }], [{ x: -0 }],
    [{ x: true }, { x: 'hello' }], [{}], [{ 'a,b': 1 }], [{ x: new Date() }]].map(rows => ({ rows })))('rejects unsupported records $rows', ({ rows }) => {
    expect(() => encode(rows)).toThrow()
  })
  const valid = encode([{ x: 'hello', y: 1 }])
  it.each([
    valid.replace('1 rows', '2 rows'), valid.replace('hello,1', 'hello'),
    valid.replace('hello,1', 'hello,1,extra'), valid.replace('hello,1', '"hello,1'),
    valid.replace('hello,1', '"hello"junk,1'), valid.replace('hello,1', 'hello,no'),
    valid.replace('fields: x,y', 'fields: x,x'), valid.replace('str,num', 'str,nope'),
    valid.replace('\n\nhello', '\nhello'), valid.replace('\n\nhello', '\nnull: x\n\nhello'),
  ])('rejects malformed blocks', block => expect(() => decode(block)).toThrow())
  it('rejects schema mismatch and omitted source fields', () => {
    const schema = inferSchema('t', [{ x: 1 }])
    expect(() => encode([{ x: '1' }], { schema })).toThrow()
    expect(() => encode([{ x: 1, other: true }], { schema })).toThrow()
    expect(() => decode(valid, schema)).toThrow()
  })
  it('verifier rejects type changes', () => {
    const block = encode([{ x: 1 }])
    expect(new VigesimalVerifier().verify(block, [{ x: '1' }], inferSchema('t', [{ x: 1 }])).valid).toBe(false)
  })
})

describe('boolean wire form', () => {
  it('spells booleans as words and round-trips', () => {
    const rows = [{ id: 1, ok: true, label: 'true' }, { id: 2, ok: false, label: 'false' }]
    const block = encode(rows)
    expect(block).toContain('\n1,true,true\n2,false,false\n')
    expect(block).not.toContain('bool:')
    expect(decode(block)).toEqual(rows)
  })

  it('still decodes pre-2.0 blocks that spell booleans 1/0', () => {
    const legacy = '## t: 2 rows\nfields: id,ok\ntypes: numeric,boolean\nbool: 1=yes 0=no  null: _\n\n1,1\n2,0\n'
    expect(decode(legacy)).toEqual([{ id: 1, ok: true }, { id: 2, ok: false }])
    expect(() => decode(legacy.replace('1,1', '1,true'))).toThrow()
  })

  it('rejects 1/0 booleans in new blocks', () => {
    expect(() => decode('## t: 1 rows\nfields: ok\ntypes: boolean\nnull: _\n\n1\n')).toThrow()
  })
})

describe('boolean deltas', () => {
  it('emits word booleans and accepts legacy 1/0 deltas', () => {
    const schema = inferSchema('s', [{ ok: true }])
    expect(encodeDelta({ ok: false })).toBe('~ok=false')
    expect(decodeDelta('~ok=false', schema)).toEqual({ ok: false })
    expect(decodeDelta('~ok=1', schema)).toEqual({ ok: true })
  })
})

describe('compact header', () => {
  it('writes short type names and omits the null legend when no cell is null', () => {
    const block = encode([{ id: 1, ok: true, s: 'a' }])
    expect(block).toBe('## data: 1 rows\nfields: id,ok,s\ntypes: num,bool,str\n\n1,true,a\n')
    expect(decode(block)).toEqual([{ id: 1, ok: true, s: 'a' }])
  })

  it('keeps the null legend when a null cell is present', () => {
    const rows = [{ id: 1, s: null }, { id: 2, s: '_' }]
    const block = encode(rows)
    expect(block).toContain('\nnull: _\n\n1,_\n2,"_"\n')
    expect(decode(block)).toEqual(rows)
  })

  it('still decodes long type names', () => {
    const block = '## t: 1 rows\nfields: a,b,c\ntypes: numeric,boolean,string\nnull: _\n\n1,true,x\n'
    expect(decode(block)).toEqual([{ a: 1, b: true, c: 'x' }])
  })
})

describe('tab separator', () => {
  const rows = [{ id: 1, msg: 'a, b', tag: 'x\ty' }, { id: 2, msg: 'plain', tag: '' }]

  it('writes header lists and rows with tabs, quoting only cells that contain tabs', () => {
    const block = encode(rows, { separator: '\t' })
    expect(block).toBe('## data: 2 rows\nfields: id\tmsg\ttag\ntypes: num\tstr\tstr\n\n1\ta, b\t"x\ty"\n2\tplain\t""\n')
    expect(decode(block)).toEqual(rows)
  })

  it('detects the separator from the fields line', () => {
    expect(decode('## t: 1 rows\nfields: a\tb\ntypes: str\tstr\n\nx,y\tz\n')).toEqual([{ a: 'x,y', b: 'z' }])
    expect(() => decode('## t: 1 rows\nfields: a\tb\ntypes: str\tstr\n\nx,y\n')).toThrow()
  })

  it('keeps comma for single-field blocks and picks the smaller block on auto', () => {
    expect(encode([{ a: 'x' }], { separator: 'auto' })).toContain('fields: a\n')
    expect(() => encode([{ a: 'x' }], { separator: '\t' })).toThrow()
    const est = (s: string) => (s.match(/,/g) ?? []).length // penalize commas
    expect(encode(rows, { separator: 'auto', est })).toContain('fields: id\tmsg\ttag')
    expect(analyze(rows, { est }).output).toContain('fields: id\tmsg\ttag')
    const tabCost = (s: string) => (s.match(/\t/g) ?? []).length
    expect(encode(rows, { separator: 'auto', est: tabCost })).toContain('fields: id,msg,tag')
  })
})

describe('short dictionary codes', () => {
  const est = (s: string) => s.length // every repeated long value pays
  it('uses mnemonic single letters, one case per letter, never a literal value', () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, i) => ({ id: i, dept: 'Marketing', role: 'Manager', grade: 'M' })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: i + 6, dept: 'Engineering', role: 'Engineer', grade: 'E' })),
    ]
    const block = encode(rows, { codes: 'short', est })
    const declared = block.split('\n').find(l => l.startsWith('codes: '))!.slice(7).split(' ').map(p => p.split('=')[0])
    expect(declared.every(code => /^[A-Za-z]$/.test(code))).toBe(true)
    expect(declared).not.toContain('M') // literal grade value
    expect(declared).not.toContain('E')
    expect(new Set(declared.map(c => c.toUpperCase())).size).toBe(declared.length)
    expect(block).toContain('A=Marketing') // next letter of the value
    expect(decode(block)).toEqual(rows)
  })

  it('round-trips through analyze with either separator', () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ id: i, city: ['New York', 'San Francisco', 'Q'][i % 3], ok: i % 2 === 0 }))
    for (const separator of [',', '\t'] as const) {
      const report = analyze(rows, { codes: 'short', est, separator })
      expect(report.roundTrip).toBe(true)
      expect(decode(report.encoded!)).toEqual(rows)
    }
  })
})
