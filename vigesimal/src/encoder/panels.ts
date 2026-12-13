import type { DeltaMap, FieldType, VigesimalSchema } from '../types'
import { encodeScalar, quoteCsv, type Separator } from './scalars'
import { buildCodes, codesValue, estTokens, type CodeStyle, type TokenEstimator } from './codes'
import type { NestedLayout } from './flatten'
import { validateField, validateName, validateOptions, validateRecords, validateSchema } from '../schema/validate'

export const LEGEND = 'null: _'
/** Header line of blocks in which an empty, unquoted cell is an absent field. */
export const MISSING_LEGEND = 'missing: empty'
/** Legend of pre-2.0 blocks, whose boolean cells are spelled 1/0. */
export const LEGACY_LEGEND = 'bool: 1=yes 0=no  null: _'

export type CodeTable = Map<string, Map<string, string>>

/** Wire spellings of field types. Each is one token after a comma in
 * o200k/cl100k ("numeric" and "boolean" cost two); decoders accept both. */
export const TYPE_WIRE: Record<FieldType, string> = { string: 'str', numeric: 'num', boolean: 'bool' }
export const TYPE_FROM_WIRE: Record<string, FieldType> = {
  str: 'string', num: 'numeric', bool: 'boolean', string: 'string', numeric: 'numeric', boolean: 'boolean',
}

/** Wire type of columns whose cells hold JSON text (arrays, deeper objects). */
export const JSON_WIRE = 'json'
/** Header line listing the fields that were split into "parent.child" columns. */
export const NESTED_PREFIX = 'nested: '

export function typesLine(schema: VigesimalSchema, sep: Separator = ',', json?: Set<string>): string {
  return `types: ${schema.fields.map(f => json?.has(f.name) ? JSON_WIRE : TYPE_WIRE[f.type]).join(sep)}`
}

// Own value of a field. undefined counts as absent, as in JSON.stringify.
function ownValue(record: Record<string, unknown>, field: string): unknown {
  return Object.prototype.hasOwnProperty.call(record, field) ? record[field] : undefined
}

/** True when any record lacks a schema field. */
export function hasMissingCell(records: Record<string, unknown>[], schema: VigesimalSchema): boolean {
  return records.some(r => schema.fields.some(f => ownValue(r, f.name) === undefined))
}

/** True when any cell would be written as null ("_"). Absent fields count
 * unless the block is sparse, where they are empty cells. */
export function hasNullCell(records: Record<string, unknown>[], schema: VigesimalSchema, sparse = false): boolean {
  return records.some(r => schema.fields.some(f => {
    const value = ownValue(r, f.name)
    return value === null || (value === undefined && !sparse)
  }))
}

export function encodeHeader(
  name: string,
  rowCount: number,
  schema: VigesimalSchema,
  codes: CodeTable,
  hasNull = true,
  sep: Separator = ',',
  sparse = false,
  layout?: NestedLayout
): string {
  validateName(name)
  validateSchema(schema)
  if (sep === '\t' && schema.fields.length < 2) throw new Error('Tab separator needs at least two fields')
  // Header lists use the row separator, so decoders detect it from "fields:".
  const lines = [`## ${name}: ${rowCount} rows`, `fields: ${schema.fields.map(f => f.name).join(sep)}`]
  lines.push(typesLine(schema, sep, layout?.json))
  if (layout?.parents.length) lines.push(NESTED_PREFIX + layout.parents.join(sep))
  if (codes.size > 0) {
    const pairs: string[] = []
    for (const field of schema.fields) {
      const m = codes.get(field.name)
      if (!m) continue
      for (const [value, code] of m) pairs.push(`${code}=${codesValue(value)}`)
    }
    lines.push('codes: ' + pairs.join(' '))
  }
  if (sparse) lines.push(MISSING_LEGEND)
  // The null legend is only needed when a "_" cell appears.
  if (hasNull) lines.push(LEGEND)
  // Blank line separates header from data rows (canonical wire format,
  // matches the benchmarked Python reference encoder); required when the
  // legend is omitted.
  lines.push('')
  lines.push('')
  return lines.join('\n')
}

export function encodeRow(
  record: Record<string, unknown>,
  schema: VigesimalSchema,
  codes: CodeTable
): string {
  validateRecords([record], schema)
  return renderRow(record, schema, codes, assignedCodes(codes), ',')
}

function assignedCodes(codes: CodeTable): Set<string> {
  return new Set([...codes.values()].flatMap(m => [...m.values()]))
}

// Unvalidated row rendering; callers validate the records once up front.
function renderRow(
  record: Record<string, unknown>,
  schema: VigesimalSchema,
  codes: CodeTable,
  assigned: Set<string>,
  sep: Separator,
  sparse = false
): string {
  return schema.fields
    .map(f => {
      const v = ownValue(record, f.name)
      if (v === undefined && sparse) return ''
      if (typeof v === 'string') {
        const code = codes.get(f.name)?.get(v)
        if (code !== undefined) return code
        if (assigned.has(v)) return quoteCsv(v)
      }
      return encodeScalar(v, sep)
    })
    .join(sep)
}

/** Encode validated rows with a given code table (no re-validation per row). */
export function encodeBody(
  records: Record<string, unknown>[],
  schema: VigesimalSchema,
  codes: CodeTable,
  sep: Separator = ',',
  sparse = false
): string {
  const assigned = assignedCodes(codes)
  return records.map(r => renderRow(r, schema, codes, assigned, sep, sparse)).join('\n') + '\n'
}

export function encodeTabular(
  name: string,
  records: Record<string, unknown>[],
  schema: VigesimalSchema,
  est?: TokenEstimator,
  separator: Separator | 'auto' = ',',
  style: CodeStyle = 'field',
  missing: 'null' | 'keep' = 'null',
  layout?: NestedLayout
): string {
  validateOptions(separator, style, missing)
  validateName(name)
  validateRecords(records, schema)
  if (records.length === 0) return `## ${name}: 0 rows\n`
  const sparse = missing === 'keep' && hasMissingCell(records, schema)
  const hasNull = hasNullCell(records, schema, sparse)
  const build = (sep: Separator) => {
    const codes = buildCodes(schema.fields.map(f => f.name), records, est, sep, style)
    return encodeHeader(name, records.length, schema, codes, hasNull, sep, sparse, layout) +
      encodeBody(records, schema, codes, sep, sparse)
  }
  if (separator !== 'auto') return build(separator)
  const comma = build(',')
  if (schema.fields.length < 2) return comma
  const tab = build('\t')
  const count = est ?? estTokens
  return count(tab) < count(comma) ? tab : comma
}

// Keyed delta: ~field=value pairs, comma-separated. undefined -> ~field (no
// value: deletion, distinct from null, which encodes as ~field=_). encodeScalar
// never produces an empty unquoted value, so the empty-value form is unambiguous.
export function encodeDelta(delta: DeltaMap): string {
  const pairs = Object.entries(delta).map(([k, v]) => {
    validateField(k)
    if (v === undefined) return `~${k}=`
    return `~${k}=${encodeScalar(v)}`
  })
  return pairs.length > 0 ? pairs.join(',') : '~'
}
