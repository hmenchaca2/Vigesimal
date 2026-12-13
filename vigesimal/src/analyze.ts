import { decode, type EncodeOptions } from './api'
import { estTokens } from './encoder/codes'
import { flattenRecords, type FlatRecords } from './encoder/flatten'
import { sameJson, toJsonData } from './json'
import { validateName, validateOptions, validateRecords } from './schema/validate'
import { encodeHeader, encodeTabular, encodeBody, hasMissingCell, hasNullCell } from './encoder/panels'
import type { Separator } from './encoder/scalars'

export interface AnalyzeOptions extends Omit<EncodeOptions, 'missing' | 'nested'> {
  /** Label for the supplied counter, e.g. o200k_base. Never inferred. */
  tokenizer?: string
}

export interface Analysis {
  supported: boolean
  roundTrip: boolean
  format: 'vigesimal' | 'json'
  output: string
  encoded: string | null
  inputTokens: number
  vigesimalTokens: number | null
  outputTokens: number
  reduction: number
  tokenizer: string
  estimated: boolean
  warnings: string[]
}

/** Analyze complete payloads locally. Falls back to compact JSON unless a
 * supported, verified Vigesimal block is strictly smaller by the counter. */
export function analyze(input: unknown, options: AnalyzeOptions = {}): Analysis {
  validateOptions(options.separator, options.codes)
  const notes = new Set<string>()
  const data = toJsonData(input, notes)
  const json = JSON.stringify(data)
  const counter = options.est ?? estTokens
  const counts = new Map<string, number>()
  const count = (text: string) => {
    const cached = counts.get(text)
    if (cached !== undefined) return cached
    const result = counter(text)
    if (!Number.isSafeInteger(result) || result < 0) throw new Error('Token counter must return a nonnegative integer')
    counts.set(text, result)
    return result
  }
  const inputTokens = count(json)
  const warnings: string[] = [...notes]
  let supported = false
  let roundTrip = false
  let encoded: string | null = null
  let flat: FlatRecords | undefined
  // Validate separately so tokenizer errors are not mislabeled as unsupported data.
  try {
    if (!Array.isArray(data)) throw new Error('Vigesimal requires an array of records')
    const name = options.name ?? 'data'
    validateName(name)
    const records = data as Record<string, unknown>[]
    flat = options.schema ? { rows: records, schema: options.schema } : flattenRecords(name, records)
    const { rows, schema } = flat
    validateRecords(rows, schema)
    // Records with mostly unrelated keys make a huge, nearly empty grid. Skip
    // it before building or counting candidates (counters slow down sharply on
    // long separator runs): its empty cells alone would outweigh the JSON.
    const width = schema.fields.length
    const emptyCells = rows.reduce((sum, row) => sum + width - Object.keys(row).length, 0)
    if (emptyCells > json.length) throw new Error('Records share too few fields for a table; keeping JSON')
    supported = true
  } catch (error) {
    warnings.push((error as Error).message)
  }
  if (supported) {
    const { rows, schema, layout } = flat!
    // Measure every candidate block (separator x dictionary) under the
    // supplied counter and keep the smallest; ties favor comma and no codes.
    const name = options.name ?? 'data'
    const seps: Separator[] = schema.fields.length < 2 ? [','] // no separator to choose
      : options.separator && options.separator !== 'auto' ? [options.separator] : [',', '\t']
    const sparse = hasMissingCell(rows, schema)
    const hasNull = hasNullCell(rows, schema, sparse)
    let best: string | null = null
    for (const sep of seps) {
      const coded = encodeTabular(name, rows, schema, count, sep, options.codes, 'keep', layout)
      const candidates = [coded]
      if (rows.length && coded.includes('\ncodes: ')) {
        candidates.unshift(encodeHeader(name, rows.length, schema, new Map(), hasNull, sep, sparse, layout) +
          encodeBody(rows, schema, new Map(), sep, sparse))
      }
      for (const candidate of candidates) {
        if (best === null || count(candidate) < count(best)) best = candidate
      }
    }
    encoded = best!
    roundTrip = sameJson(decode(encoded), data)
    if (!roundTrip) warnings.push('Round-trip verification failed; keeping JSON')
  }
  const vigesimalTokens = encoded === null ? null : count(encoded)
  const useVigesimal = roundTrip && vigesimalTokens !== null && vigesimalTokens < inputTokens
  const outputTokens = useVigesimal ? vigesimalTokens! : inputTokens
  if (supported && !useVigesimal && roundTrip) warnings.push('Vigesimal is not smaller; keeping compact JSON')
  if (!options.est) warnings.push('Token counts are character-based estimates, not model billing counts')
  return {
    supported, roundTrip, format: useVigesimal ? 'vigesimal' : 'json',
    output: useVigesimal ? encoded! : json, encoded, inputTokens, vigesimalTokens,
    outputTokens, reduction: inputTokens ? 1 - outputTokens / inputTokens : 0,
    tokenizer: options.tokenizer ?? (options.est ? 'custom' : 'chars/4'),
    estimated: !options.est, warnings,
  }
}
