# Changelog

## 2.0.0-next.0 — preview

Breaking: typed headers, conservative legacy decoding, strict malformed-input
and schema rejection, unsupported-value rejection, and signed compression
statistics. Upgrade readers before producers; see [migration](docs/migration.md).

Fixed: underscore/null collisions, multiline rows and dictionaries, empty-string
row loss, cross-column dictionary literals, empty-array decoding, and Unicode
field-name code generation. Verification checks types and session validation
occurs before advancing state.

Review fixes: block and delta decoding reject precision-losing numbers; raw
JSON rejects duplicate keys, including escaped aliases. Session codices now
include field types. Failed playground requests can be retried unchanged.
Analysis compares coded and uncoded candidates and caches token counts. CI
checks library/playground synchronization, playground types and production build.
Keyed deltas distinguish deletion (`~field=`) from setting a field to null
(`~field=_`); added `applyDelta(state, delta)` to merge a decoded delta.

Format: booleans are written `true`/`false`, types `str`/`num`/`bool`, and the
null legend appears only when a cell is null. Blocks may be tab-separated:
`analyze` picks comma or tab by measured size, and `encode` takes `separator`.
`codes: 'short'` (CLI `--codes short`) enables experimental single-letter codes.
Decoders still read the older spellings.

Records with missing fields no longer force a JSON fallback. `analyze` writes
them as empty cells under a `missing: empty` header line, distinct from null
(`_`) and the empty string (`""`). `encode` does the same with
`missing: 'keep'`; its default is still null. `VigesimalVerifier` reports a null
that was written as missing.

Nested records no longer force a JSON fallback either. `analyze`, and `encode`
with `nested: 'flatten'`, split one level of objects into `parent.child` columns
declared by a `nested:` header line, and write arrays and deeper values as JSON
text in `json` columns.

The quality evaluation and serialization benchmark add a sparse and a nested
dataset, with questions on missing and null fields, nested values and lists.

`analyze` accepts `Date` values and `undefined` fields, converting them as
`JSON.stringify` does and reporting it in `warnings`; it previously threw. It
also ignores a requested tab separator for single-field data. Unknown
`separator` and `codes` options throw instead of writing unreadable blocks.
`applyDelta` keeps a field named `__proto__`. The CLI accepts flags in any
position and files that start with a byte-order mark.

## 1.0.1 — documentation only

Same code as 1.0.0. The README and npm description no longer claim better
accuracy or lossless encoding, and now list the known data-loss cases.

## 1.0.0 — 2026-07-03

Published format: CSV rows with a shared field header and payoff-gated base-20
dictionary codes for repeated strings. Measured on a 179-question paid
benchmark (claude-haiku-4-5): comparable token count and accuracy to TOON — a
near-tie, not a superiority claim. Published to npm as `vigesimal@1.0.0`.

Added: local `analyze` API with verified JSON fallback; CLI with optional token
counts; regression/property tests; CI and package smoke tests; official-library
serialization benchmark; local-first playground; tool-output example; pilot and
quality-evaluation protocols.

Historical accuracy claims were removed from the product introduction. No new
model-quality run, outreach, or retention claim accompanies this prerelease.
