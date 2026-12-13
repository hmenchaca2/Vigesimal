import type { VigesimalSchema } from '../types'
import { inferSchema } from '../schema/infer'
import { validateField } from '../schema/validate'

type Row = Record<string, unknown>

/** What the header must declare beyond the schema to rebuild nested records. */
export interface NestedLayout {
  /** Fields whose objects were split into "parent.child" columns. */
  parents: string[]
  /** Columns whose cells hold JSON text. Their schema type is string. */
  json: Set<string>
}

export interface FlatRecords {
  rows: Row[]
  schema: VigesimalSchema
  layout?: NestedLayout
}

// Objects sharing few keys (maps keyed by ID, say) would become many nearly
// empty columns, so a parent is split only if its columns are at least half full.
const MIN_FILL = 0.5

const isObject = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value)
const isNested = (value: unknown) => !!value && typeof value === 'object'
const own = (row: Row, key: string) => Object.prototype.hasOwnProperty.call(row, key) ? row[key] : undefined
const splits = (value: unknown): value is Row => isObject(value) && Object.keys(value).length > 0

function isValidField(name: string): boolean {
  try { validateField(name); return true } catch { return false }
}

// Child keys to split into columns, or null to keep the field in one column.
function childKeys(rows: Row[], parent: string, topLevel: string[]): string[] | null {
  const objects = rows.map(row => own(row, parent)).filter(splits)
  if (!objects.length) return null
  // "a.b" must never be readable both as a field and as b inside a.
  if (topLevel.some(key => key.startsWith(`${parent}.`))) return null
  const keys = [...new Set(objects.flatMap(Object.keys))]
  const filled = objects.reduce((sum, object) => sum + Object.keys(object).length, 0)
  if (filled < MIN_FILL * objects.length * keys.length) return null
  return keys.every(key => isValidField(`${parent}.${key}`)) ? keys : null
}

/** Split one level of nested objects into dotted columns and write arrays and
 * deeper values as JSON text. Expects JSON data; flat records pass through. A
 * parent that is null, empty or not an object keeps a column of its own name,
 * so it stays distinct from a missing one. */
export function flattenRecords(name: string, records: Row[]): FlatRecords {
  if (!Array.isArray(records) || !records.every(isObject) || !records.some(row => Object.values(row).some(isNested))) {
    return { rows: records, schema: inferSchema(name, records) }
  }
  const topLevel = [...new Set(records.flatMap(Object.keys))]
  const children = new Map<string, string[]>()
  const columns: string[] = []
  for (const key of topLevel) {
    const keys = childKeys(records, key, topLevel)
    if (!keys || records.some(row => own(row, key) !== undefined && !splits(own(row, key)))) columns.push(key)
    if (!keys) continue
    children.set(key, keys)
    columns.push(...keys.map(child => `${key}.${child}`))
  }
  const split = records.map(row => Object.entries(row).flatMap(([key, value]): [string, unknown][] =>
    children.has(key) && splits(value)
      ? Object.entries(value).map(([child, item]) => [`${key}.${child}`, item])
      : [[key, value]]))
  const json = new Set(split.flatMap(entries => entries.filter(([, value]) => isNested(value)).map(([column]) => column)))
  const rows = split.map(entries => Object.fromEntries(entries.map(([column, value]) =>
    [column, json.has(column) && value !== null ? JSON.stringify(value) : value])))
  const inferred = new Map(inferSchema(name, rows).fields.map(field => [field.name, field]))
  return {
    rows,
    schema: { name, fields: columns.map(column => inferred.get(column)!) },
    layout: { parents: [...children.keys()], json },
  }
}

/** Parent of each column, or undefined for top-level columns. */
export function columnParents(fields: string[], parents: string[]): (string | undefined)[] {
  if (new Set(parents).size !== parents.length) throw new Error('Duplicate nested field')
  const matches = fields.map(field => parents.filter(parent => field.startsWith(`${parent}.`)))
  if (matches.some(found => found.length > 1)) throw new Error('Ambiguous nested fields')
  const used = new Set(matches.flat())
  for (const parent of parents) if (!used.has(parent)) throw new Error(`Nested field ${parent} has no columns`)
  return matches.map(found => found[0])
}

/** Rebuild one record from its present cells. */
export function unflattenRow(cells: [string, unknown, string | undefined][]): Row {
  const top = new Map<string, unknown>()
  const groups = new Map<string, [string, unknown][]>()
  for (const [field, value, parent] of cells) {
    if (parent === undefined) {
      if (top.has(field)) throw new Error(`Field ${field} has both its own value and nested values`)
      top.set(field, value)
      continue
    }
    let group = groups.get(parent)
    if (!group) {
      if (top.has(parent)) throw new Error(`Field ${parent} has both its own value and nested values`)
      groups.set(parent, group = [])
      top.set(parent, group)
    }
    group.push([field.slice(parent.length + 1), value])
  }
  return Object.fromEntries([...top].map(([key, value]) => [key, groups.has(key) ? Object.fromEntries(groups.get(key)!) : value]))
}
