# Migration to the unreleased typed format

This is a breaking format/API-behavior update and must ship as a new major
release, not silently replace 1.0.0. The working tree is not a published release.

1. Upgrade decoders before producers. Old decoders cannot read the new `types:`
   header. Do not mix new producers with old consumers.
2. New `encode` blocks preserve types when calling `decode(block)` directly.
3. Legacy blocks without types still decode with an explicit schema. Without a
   schema they now preserve string/null values, rather than guessing numbers.
4. Literal underscores and empty strings are quoted. Multiline values and
   cross-column dictionary collisions now round-trip correctly.
5. Malformed blocks and schema mismatches now throw. So do mixed columns, nonfinite
   numbers, negative zero and, in `encode` without `nested: 'flatten'`, nested
   values.
6. `encode` still normalizes missing/undefined fields to null. Pass
   `missing: 'keep'`, or use `analyze`, to keep them missing. Such blocks have a
   `missing: empty` header line, which older decoders reject.
7. Compression statistics can be negative when encoding expands a payload.
8. Unknown/duplicate delta fields are rejected; update your explicit schema.
9. Deletion now has its own delta syntax: `~field=` (no value) deletes a
   field, distinct from `~field=_` (sets it to null). A consumer that
   special-cased `_` as "deleted" must switch to the empty-value form, or
   use the new `applyDelta(state, decodedDelta)` helper, which does this
   correctly.
10. Booleans are spelled `true`/`false` and the legend line is now `null: _`.
   This decoder still reads blocks with the old `bool: 1=yes 0=no  null: _`
   legend and `1`/`0` booleans; older decoders cannot read new blocks. Any
   prompt or parser that assumed `1`/`0` booleans must be updated.
11. Types are written `str`/`num`/`bool`, the `null: _` legend is omitted when
    no cell is null, and blocks may be tab-separated (`analyze` picks comma or
    tab by measured size). This decoder reads all of these and the older
    spellings; parsers that split rows on commas must detect tabs from the
    `fields:` line.
12. `analyze` now writes nested records as blocks when that is smaller, with a
    `nested:` line and `json` columns. Older decoders reject these. If a
    consumer expected nested data to arrive as JSON, check `format`.

Run saved fixtures through both producers and consumers before rollout. Re-run
model-quality tests: the old benchmark does not validate the new payloads.

No npm publication, Git push, paid evaluation or external outreach has been
performed merely by preparing this update.
