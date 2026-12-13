# Typed wire format (2.0 preview)

```text
## employees: 3 rows
fields: id,department,active
types: str,str,bool
codes: D1=Engineering
null: _

00123,D1,true
00124,D1,false
00125,_,true
```

The dictionary line is optional and selected by a payoff heuristic. The type line
is required in newly emitted nonempty blocks. Types are written `str`, `num`,
`bool` (one token each after a separator in o200k/cl100k); decoders also accept
`string`, `numeric`, `boolean`. The `null: _` legend appears only when the block
contains a null cell; without it, the blank separator line is mandatory.

### Missing fields

A block whose records do not all have the same fields declares it with
`missing: empty`, after any `codes:` line and before any null legend:

```text
## tickets: 3 rows
fields: id,assignee,note
types: num,str,str
missing: empty
null: _

1,Dana,
2,_,""
3,,late
```

An empty, unquoted cell then means the record has no such field, and decoding
omits it: ticket 1 has no `note`, ticket 2 has a null `assignee` and an empty
`note`, ticket 3 has no `assignee`. `analyze` writes these blocks whenever
fields are missing. `encode` does so with `missing: 'keep'`; by default it
writes missing fields as null. Blocks with no missing field are the same either
way. Decoders without this feature reject the line instead of misreading cells.

`analyze` keeps JSON when records share so few fields that the empty cells alone
would outnumber the characters of the JSON.

### Nested values

`analyze`, and `encode` with `nested: 'flatten'`, split one level of objects into
`parent.child` columns. Arrays and deeper values become JSON text in columns of
type `json`, quoted like any other cell:

```text
## issues: 3 rows
fields: id,user,user.name,user.id,tags
types: num,str,str,num,json
nested: user
missing: empty
null: _

1,,Dana,7,"[""a"",""b""]"
2,_,,,[]
3,,Lee,8,
```

The `nested:` line, after `types:`, lists the fields that were split; it uses the
row separator. Only their columns are nested, so a field literally named
`user.name` in other data stays a plain field. Issue 2 has a null `user`: a
parent that is null, empty or not an object in some record also gets a column of
its own name. A record cannot fill both that column and the parent's children.

An object field stays in one `json` column when splitting would be ambiguous
(another field starts with `user.`), when a child name is not a valid field name,
or when its objects share so few keys that under half of the cells would be
filled. A `json` column may mix value types; `_` is still null. Its numbers and
duplicate keys are checked as in `parseJson`. Older decoders reject both the
`nested:` line and the `json` type.

### Separator

Cells are separated by commas or tabs. The `fields:` and `types:` lists use the
same separator as the rows, and decoders detect a tab block from the `fields:`
line (field names cannot contain tabs). Single-field blocks always use commas.
Tabs tokenize smaller on multi-word text and larger on short words, so
`separator: 'auto'` (the `analyze` default) writes both and keeps the smaller
under the supplied counter. A cell is quoted when it contains the active
separator, a quote, CR or LF, or is empty or `_`; in a tab block, commas need no
quoting. Legacy blocks without types are
readable: supply a schema to recover types, or receive strings/null.

An empty dataset is `## <name>: 0 rows\n`. Nonempty datasets require at least
one field. Dataset names cannot contain quotes or control characters. Field
names cannot be empty or contain quotes, commas, equals signs, tildes, or control
characters. Duplicate fields are invalid. Object keys such as `__proto__` are
handled as data, not prototype setters.

Booleans are words, not `1`/`0`. Common BPE pre-tokenizers merge a leading
comma into a following letter run (`,true` is one token) but not into digits
(`,1` is two), so words are both clearer and cheaper. Blocks whose legend is the
pre-2.0 `bool: 1=yes 0=no  null: _` still decode with `1`/`0` booleans; new
blocks (legend `null: _`) require `true`/`false`. The words `true`/`false` in a
string column stay strings: the `types:` line decides.

## Supported scalars

| Input | Wire form |
|---|---|
| true / false | true / false in boolean columns |
| null | _ |
| missing / undefined | _ by default; an empty cell in `missing: empty` blocks |
| finite number other than -0 | JavaScript decimal or exponent representation |
| empty string | "" |
| literal underscore | "_" |
| other string | literal, quoted when necessary |

CSV quoting doubles embedded quotes. Quoted strings can contain commas, CR/LF,
and quotes. The decoder scans logical records, not physical lines. Dictionary
values follow the same quoting rule and may span lines. A literal equal to any
assigned block code is quoted, regardless of its column. Only unquoted codes
are substituted; codes cannot appear in numeric/boolean columns.

Columns other than `json` must have one non-null scalar type. `encode` rejects
objects and arrays unless `nested: 'flatten'` is set. Symbols, functions, bigints, nonfinite numbers, negative zero and mixed-type columns are rejected.
`encode` normalizes missing and undefined fields to null unless `missing: 'keep'`
is set; this is not a general-purpose JavaScript object serializer. `analyze`
keeps missing fields missing, and converts dates and undefined fields as `JSON.stringify` does, with a warning.

## Validation

Declared row counts, field counts, types, quoting, dictionary declarations and
provided schemas are checked. Extra/missing cells, duplicate declarations,
invalid numbers/booleans, precision-losing numeric literals, and incompatible schemas cause errors. Do not depend
on the older decoder's permissive repair behavior.

## Dictionaries and accounting

Default (`codes: 'field'`) codes are one uppercase letter plus a digit from
`1-9A-J`, at most 19 per field and 26 coded fields. Candidate selection estimates substitution payoff with an
`X1` placeholder, costing each cell with its leading comma (`,value` vs `,X1`),
since a one-token word would otherwise look worth replacing by a two-token code.

Experimental `codes: 'short'` uses block-wide single letters (`J=Junior`),
one token cheaper per coded cell than `D1`, and therefore codes more values.
Letters prefer the value's own letters, each letter is used in one case only
(never both `M` and `m`), at most 26 codes, and no code equals a literal string
in the block. Decoders accept both styles. Short codes put more lookups in
front of the model; measure task quality before enabling them. Even a real counter does not make that heuristic an exact
whole-block optimization. `analyze` compares complete output against compact
JSON, so dictionary overhead cannot produce a larger selected payload under
the chosen counter. The analyzer also compares coded and uncoded Vigesimal
blocks and retains the smaller candidate. The low-level encoder retains its
dictionary heuristic; use `analyze` for measured format selection.

Raw JSON entry points reject duplicate object keys, including escaped aliases,
before reporting a verified conversion. Session codices include ordered types
alongside the fields and scalar legend.

## Experimental deltas

`~field=value` pairs use scalar quoting and a caller-supplied schema. Boolean
deltas emit `true`/`false` and also accept legacy `1`/`0`. Unknown
or duplicate fields are rejected. `~` is an empty delta. `~field=_` sets the
field to null; `~field=` (no value) deletes it — `decodeDelta` returns
`undefined` for a deleted field, and `applyDelta(state, delta)` merges a
decoded delta onto a prior state, deleting fields marked that way. There is
no sequence/baseline recovery protocol. Keep the baseline available and do
not treat deltas as self-contained records.

Nested config blocks in historical Python experiments are not part of this
TypeScript API, which takes arrays of records.
