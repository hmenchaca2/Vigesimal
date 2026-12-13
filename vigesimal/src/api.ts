import type { VigesimalSchema } from './types'
import type { CodeStyle, TokenEstimator } from './encoder/codes'
import { encodeTabular } from './encoder/panels'
import { decodeTabular } from './verify/decode'
import { flattenRecords } from './encoder/flatten'
import { DATE_NOTE, toJsonData } from './json'
import { validateOptions } from './schema/validate'
import { inferSchema } from './schema/infer'

export interface EncodeOptions {
  /** Dataset name shown in the header. Default: "data". */
  name?: string
  /** Explicit schema; inferred from the records when omitted. */
  schema?: VigesimalSchema
  /** Token estimator for code-payoff decisions (e.g. js-tiktoken-backed). */
  est?: TokenEstimator
  /** Cell separator. 'auto' writes comma and tab blocks and keeps the one
   * smaller under `est`. Default ','; `analyze` defaults to 'auto'. */
  separator?: ',' | '\t' | 'auto'
  /** Dictionary code style: 'field' (D1, default) or 'short' (single
   * letters, one token cheaper per coded cell; experimental). */
  codes?: CodeStyle
  /** Absent and undefined fields: 'null' (default) writes them as null;
   * 'keep' writes empty cells, so decoding omits those fields again.
   * `analyze` always keeps them. */
  missing?: 'null' | 'keep'
  /** Objects and arrays inside records: 'reject' (default) throws; 'flatten'
   * splits one level of objects into "parent.child" columns and writes arrays
   * and deeper values as JSON cells. It keeps missing fields missing and infers
   * the schema. `analyze` always flattens unless given a schema. */
  nested?: 'reject' | 'flatten'
}

/** Infer the schema and encode records as a typed block. */
export function encode(
  records: Record<string, unknown>[],
  options: EncodeOptions = {}
): string {
  const name = options.name ?? 'data'
  validateOptions(options.separator, options.codes, options.missing, options.nested)
  if (options.nested === 'flatten') {
    if (options.schema) throw new Error('nested: "flatten" infers its own schema; remove the schema option')
    if (options.missing === 'null') throw new Error('nested: "flatten" keeps missing fields missing; remove missing: "null"')
    const notes = new Set<string>()
    const data = toJsonData(records, notes) as Record<string, unknown>[]
    if (notes.has(DATE_NOTE)) throw new Error('Dates are unsupported; convert them to strings first')
    const flat = flattenRecords(name, data)
    return encodeTabular(name, flat.rows, flat.schema, options.est, options.separator, options.codes, 'keep', flat.layout)
  }
  const schema = options.schema ?? inferSchema(name, records)
  return encodeTabular(name, records, schema, options.est, options.separator, options.codes, options.missing)
}

/** Decode typed blocks exactly. Legacy blocks without metadata need a schema
 * for typed decoding; otherwise their scalars remain strings/null. */
export function decode(
  encoded: string,
  schema?: VigesimalSchema
): Record<string, unknown>[] {
  return decodeTabular(encoded, schema)
}
