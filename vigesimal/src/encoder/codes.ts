import { encodeScalar, quoteCsv, type Separator } from './scalars'

export type TokenEstimator = (s: string) => number

// Base-20 code digits: 1-9 then A-J (19 codes max per field)
const DIGITS = '123456789ABCDEFGHIJ'

export function estTokens(s: string): number {
  return Math.max(1, Math.ceil(s.length / 4))
}

// Render a value for the codes: header line — quoted when ambiguous.
export function codesValue(s: string): string {
  if (s === '' || /[\s=,"]/.test(s)) return quoteCsv(s)
  return s
}

export function fieldLetters(fields: string[]): Map<string, string> {
  const taken = new Set<string>()
  const letters = new Map<string, string>()
  for (const field of fields) {
    let letter: string | undefined
    for (const ch of field) {
      const up = ch.toUpperCase()
      if (/^[A-Z]$/.test(up) && !taken.has(up)) {
        letter = up
        break
      }
    }
    if (letter === undefined) {
      for (const up of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') {
        if (!taken.has(up)) {
          letter = up
          break
        }
      }
    }
    if (letter === undefined) continue // >26 coded fields — leave uncoded
    taken.add(letter)
    letters.set(field, letter)
  }
  return letters
}

// Per-field value->code maps. A value is coded only when it pays for itself:
//   occurrences * (est(",value") - est(",X1")) > est(declaration)
// Cells are costed with their leading comma because BPE pre-tokenizers merge
// punctuation into a following letter run: ",Engineering" can be one token
// while ",D1" is two, so coding short words in isolation looks like a saving
// but expands the block. Costs use the fixed placeholder "X1" — the real
// letter is assigned after payoff decisions.
/** 'field': per-field codes like D1 (two tokens after a separator).
 * 'short': block-wide single letters like J (one token), at most 52. */
export type CodeStyle = 'field' | 'short'

export function buildCodes(
  fields: string[],
  records: Record<string, unknown>[],
  est: TokenEstimator = estTokens,
  sep: Separator = ',',
  style: CodeStyle = 'field'
): Map<string, Map<string, string>> {
  if (style === 'short') return buildShortCodes(fields, records, est, sep)
  const codeCost = est(`${sep}X1`)
  const qualifying = new Map<string, [string, number][]>()

  for (const field of fields) {
    const counts = new Map<string, number>()
    for (const r of records) {
      const v = r[field]
      if (typeof v === 'string') counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    const payers: [string, number][] = []
    const gain = new Map<string, number>()
    for (const [value, occ] of counts) {
      // A single occurrence cannot repay its declaration (" X1=value" costs at
      // least as much as the cell it replaces), so skip the estimator calls.
      if (occ < 2) continue
      const g = occ * (est(`${sep}${encodeScalar(value, sep)}`) - codeCost) - est(` X1=${codesValue(value)}`)
      if (g > 0) {
        payers.push([value, occ])
        gain.set(value, g)
      }
    }
    if (payers.length > 0) {
      payers.sort((a, b) => gain.get(b[0])! - gain.get(a[0])!)
      qualifying.set(field, payers.slice(0, 19))
    }
  }

  const letters = fieldLetters([...qualifying.keys()])
  const codes = new Map<string, Map<string, string>>()
  for (const [field, payers] of qualifying) {
    const letter = letters.get(field)
    if (letter === undefined) continue
    const m = new Map<string, string>()
    payers.forEach(([value], i) => m.set(value, `${letter}${DIGITS[i]}`))
    codes.set(field, m)
  }
  return codes
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'

// Block-wide single-letter codes. Every ASCII letter is one token after a
// comma, tab or newline in o200k/cl100k, one fewer than a letter+digit code.
// Letters are mnemonic where possible (J=Junior) and never equal a literal
// string in the block, so no cell has to be told apart from a code by quotes.
// Each letter is used in one case only: M and m never both appear, so a model
// never has to tell codes apart by case alone (at most 26 codes).
function buildShortCodes(
  fields: string[],
  records: Record<string, unknown>[],
  est: TokenEstimator,
  sep: Separator
): Map<string, Map<string, string>> {
  const codeCost = est(`${sep}Q`)
  const literals = new Set<string>()
  const candidates: { field: string; value: string; gain: number }[] = []
  for (const field of fields) {
    const counts = new Map<string, number>()
    for (const r of records) {
      const v = r[field]
      if (typeof v === 'string') counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    for (const [value, occ] of counts) {
      literals.add(value)
      if (occ < 2) continue
      const gain = occ * (est(`${sep}${encodeScalar(value, sep)}`) - codeCost) - est(` Q=${codesValue(value)}`)
      if (gain > 0) candidates.push({ field, value, gain })
    }
  }
  candidates.sort((a, b) => b.gain - a.gain)
  const free = [...LETTERS].filter(letter => !literals.has(letter))
  const codes = new Map<string, Map<string, string>>()
  for (const { field, value } of candidates) {
    if (!free.length) break
    // Prefer the value's initial, then its other letters, then any free letter.
    const own = [...value].filter(ch => /[A-Za-z]/.test(ch)).map(ch => ch.toUpperCase())
    const pick = own.find(l => free.includes(l)) ?? free.find(l => l === l.toUpperCase()) ?? free[0]
    for (const variant of [pick.toUpperCase(), pick.toLowerCase()]) {
      if (free.includes(variant)) free.splice(free.indexOf(variant), 1)
    }
    if (!codes.has(field)) codes.set(field, new Map())
    codes.get(field)!.set(value, pick)
  }
  return codes
}
