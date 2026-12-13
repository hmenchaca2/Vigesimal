export const DATE_NOTE = 'Date values were written as ISO strings, as JSON.stringify does'

// JSON fallback must never silently discard values or follow cycles. Dates and
// undefined fields have a well-defined JSON form, so they are converted the way
// JSON.stringify does and reported; anything else non-JSON throws.
export function toJsonData(value: unknown, notes: Set<string>, ancestors = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value) && !Object.is(value, -0)) return value
  if (typeof value !== 'object' || !value) throw new Error('Analysis requires JSON-compatible data')
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new Error('Analysis requires valid dates')
    notes.add(DATE_NOTE)
    return value.toISOString()
  }
  if (ancestors.has(value)) throw new Error('Analysis requires acyclic JSON data')
  if (!Array.isArray(value) && ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
    throw new Error('Analysis requires plain JSON objects')
  }
  if (Object.getOwnPropertySymbols(value).length) throw new Error('Symbol keys are not JSON-compatible')
  ancestors.add(value)
  let result: unknown
  if (Array.isArray(value)) {
    // Array.from visits holes, which then fail like any other undefined item.
    result = Array.from(value, item => toJsonData(item, notes, ancestors))
  } else {
    const entries: [string, unknown][] = []
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) notes.add('Fields set to undefined were omitted, as JSON.stringify does')
      else entries.push([key, toJsonData(entry, notes, ancestors)])
    }
    result = Object.fromEntries(entries)
  }
  ancestors.delete(value)
  return result
}

/** Structural equality of JSON data, ignoring key order. */
export function sameJson(a: unknown, b: unknown): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return Object.is(a, b)
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every(key =>
    Object.prototype.hasOwnProperty.call(b, key) &&
    sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]))
}
