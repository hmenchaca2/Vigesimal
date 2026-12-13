# Implementation status — 2026-12-13

## Completed locally

- Prepared `2.0.0-next.0` with typed blocks, strict validation, prototype-safe
  field handling, conservative legacy decoding, and signed savings statistics.
- Added analyzer/JSON fallback, CLI, optional real-tokenizer counts, integration
  example, CI, regression tests and reproducible property tests.
- Verified the library tests (including generated cases), quality-harness tests,
  playground worker tests, TypeScript, authored-code lint and production builds.
- Verified a local package tarball's ESM, CommonJS and CLI entry points.
- Ran the official TOON / standard CSV / JSON / TypeScript serialization benchmark.
- Built the static, local-first playground and checked authored-code lint and
  TypeScript. No payload uploads or hidden telemetry were added.
- Prepared migration, contribution, pilot and quality-evaluation documents.
- Fixed review findings: reject precision-losing raw JSON numbers in browser,
  WebMCP and CLI; count delimiter-like text normally; run browser analysis in
  cancellable, deadline-bounded workers. Real token counts are the UI default.
- Extended numeric fidelity checks to block/delta decoding, rejected duplicate
  JSON keys (including escaped aliases), added typed session codices and an
  explicit retry control. The analyzer compares uncoded/coded candidates and
  caches token counts. CI checks bundle synchronization and builds the playground.
- Spelled booleans as words, shortened type names, made the null legend optional,
  added tab-separated blocks and experimental single-letter codes.
- Added lossless blocks for records with missing fields and for nested records
  (one level of columns, JSON cells below that). The benchmark and the quality
  questions cover both; no model has been evaluated on them.
- Hardened the quality harness: unanswered requests and small samples cannot
  pass, questions cover dictionary codes, and paid runs have a spending cap.

## Findings

On the five flat synthetic datasets, total o200k_base payload tokens are 18,169
for compact JSON, 10,277 for official TOON, 9,692 for CSV and 9,500 for typed
Vigesimal with default codes. These are token counts on synthetic data under one
tokenizer, not a ranking of formats; see the per-dataset table in the
[current benchmark](../benchmark/results/current-serialization.md). No inference
about model accuracy follows.

## Release / growth gates still open

1. Dependency security: `npm audit` on 2026-12-13 reports no high or critical
   advisories. The library has one low, in esbuild's Windows dev server. The
   playground has four moderate entries from one cause, `fflate` inside vinext's
   image generator, which this app does not use; no fixed vinext release exists
   yet. Re-run before release. An audit is not a security review.
2. Live quality evaluation: choose provider/model IDs and an explicit spend cap;
   run the [protocol](quality-evaluation.md). No paid calls were made for the
   typed format.
3. Browser interaction QA: the requested review covered desktop/mobile views,
   normal flows, fallback and WebMCP. Fix verification exercised precision
   rejection, delimiter counting, a 10,000-character stress-case timeout and
   recovery. This is targeted coverage, not exhaustive browser certification;
   see playground/VALIDATION.md.
4. Release review: approve the breaking-version migration and npm publication.
   Source publication does not publish the npm prerelease.
5. Pilot: select recipients and approve outreach. No developers were contacted.
   Observe four weeks of usage before claiming retention or traction.

The playground has a separate private Sites source snapshot. Publishing that
preview does not publish the library or make a public launch.
