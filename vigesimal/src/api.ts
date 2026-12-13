import type { VigesimalSchema } from './types'
import type { CodeStyle, TokenEstimator } from './encoder/codes'
import { encodeTabular } from './encoder/panels'
import { decodeTabular } from './verify/decode'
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
}

/** Infer the schema and encode records as a typed block. */
export function encode(
  records: Record<string, unknown>[],
  options: EncodeOptions = {}
): string {
  const name = options.name ?? 'data'
  const schema = options.schema ?? inferSchema(name, records)
  return encodeTabular(name, records, schema, options.est, options.separator, options.codes)
}

/** Decode typed blocks exactly. Legacy blocks without metadata need a schema
 * for typed decoding; otherwise their scalars remain strings/null. */
export function decode(
  encoded: string,
  schema?: VigesimalSchema
): Record<string, unknown>[] {
  return decodeTabular(encoded, schema)
}
