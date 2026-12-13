import type { FieldType } from '../types'
import { parseNumericLiteral } from '../numeric'

export function quoteCsv(s: string): string {
  return '"' + s.replace(/"/g, '""') + '"'
}

// vigesimal scalars: true/false spelled out, null/undefined->_ ; strings
// CSV-quoted when they contain a comma, quote, or newline. Booleans are words,
// not 1/0: BPE pre-tokenizers (o200k, cl100k) merge a leading comma into a
// following letter run (",true" = 1 token) but not into digits (",1" = 2).
/** Cell separator. Tabs are chosen per block when they tokenize smaller. */
export type Separator = ',' | '\t'

export function encodeScalar(v: unknown, sep: Separator = ','): string {
  if (v === true) return 'true'
  if (v === false) return 'false'
  if (v === null || v === undefined) return '_'
  if (typeof v !== 'string' && (typeof v !== 'number' || !Number.isFinite(v) || Object.is(v, -0))) {
    throw new Error('Unsupported scalar value')
  }
  const s = String(v)
  if (s === '' || s === '_' || /["\r\n]/.test(s) || s.includes(sep)) return quoteCsv(s)
  return s
}

// Decode is schema-aware: words are booleans only when the field says so.
// legacyBool accepts the pre-2.0 1/0 spelling (blocks with LEGACY_LEGEND).
export function decodeScalar(s: string, type: FieldType, legacyBool = false): unknown {
  if (s === '_') return null
  let raw = s
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    raw = raw.slice(1, -1).replace(/""/g, '"')
  }
  if (type === 'boolean') {
    const [yes, no] = legacyBool ? ['1', '0'] : ['true', 'false']
    if (raw !== yes && raw !== no) throw new Error(`Invalid boolean: ${raw}`)
    return raw === yes
  }
  if (type === 'numeric') {
    return parseNumericLiteral(raw)
  }
  return raw
}

// Split one CSV row, honoring quoted fields (quotes kept on the parts;
// decodeScalar strips them).
export function splitCsvRow(line: string, sep: Separator = ','): string[] {
  const parts: string[] = []
  let current = ''
  let inQuotes = false
  let closed = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '""'
        i++
      } else if (ch === '"') {
        current += '"'
        inQuotes = false
        closed = true
      } else {
        current += ch
      }
    } else if (ch === '"') {
      if (current !== '' && !/^~[^=]+=\s*$/.test(current)) throw new Error('Unexpected quote in CSV field')
      if (closed) throw new Error('Unexpected quote after CSV field')
      current += '"'
      inQuotes = true
    } else if (ch === sep) {
      parts.push(current)
      current = ''
      closed = false
    } else {
      if (closed) throw new Error('Unexpected text after quoted CSV field')
      current += ch
    }
  }
  if (inQuotes) throw new Error('Unterminated quoted CSV field')
  parts.push(current)
  return parts
}
