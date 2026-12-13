# Quality evaluation release gate

Status: provider-neutral evaluation preparation is implemented; paid model runs
have not been authorized for the new typed format. The local serialization
benchmark does not measure LLM comprehension, production cost, or latency.

## Prepare a frozen run

```bash
cd vigesimal
npm ci
npm run quality:test
npm run quality:prepare -- --run-id pilot-01
```

This builds the current library, verifies JSON-value round trips for compact
JSON, official TOON and typed Vigesimal, derives deterministic gold answers,
randomizes conditions with a recorded seed, and writes `requests.jsonl` plus a
hashed manifest under `benchmark/quality-runs/pilot-01/`. It makes no model
calls. Each dataset gets 24 questions by default (`--questions-per-dataset`),
sampled across the whole payload. Half target values that a Vigesimal block
writes as dictionary codes, while any remain, so code lookups are tested.

Two datasets cover what flat records cannot: `support_tickets` has missing, null
and empty fields, and `project_issues` has nested objects and lists. Half of
their questions ask whether a field is a value, null or missing, how many records
lack it, or what a list holds. Every format gets the same question text, which
describes nesting in words rather than as dotted paths. A Vigesimal prompt
explains empty cells, `nested:` and `json` columns only when its block uses them;
the manifest records the exact wording. A single object that is not an array of
records, such as `config`, is recorded as excluded.

To prepare the same experiment from a directory of sanitized real workloads,
place one JSON array of records in each `.json` file and run:

```bash
npm run quality:prepare -- \
  --run-id partner-01 \
  --datasets-dir /absolute/path/to/sanitized-json
```

The generated requests contain the complete payloads. Keep the ignored run
directory private and review every input before sending it to a provider.

To send a prepared run to Claude (sign in with `ant auth login`, or set
`ANTHROPIC_API_KEY`), dry-run first for a cost estimate, then add `--yes`:

```bash
npm run quality:run -- --run ../benchmark/quality-runs/pilot-01 --model claude-haiku-5-5
npm run quality:run -- --run ../benchmark/quality-runs/pilot-01 --model claude-haiku-5-5 --max-cost 1.5 --yes
```

The default run is 2,016 requests, estimated at about $1.22 on Haiku 5.5, so it
needs a cap above the default. `--model` is required. A run is refused when its estimate exceeds `--max-cost`
(default $1), and sending stops once reported usage reaches the cap; replies
already in flight can overshoot it slightly. The cap applies to each invocation.
Prices are listed in `scripts/quality-run-lib.mjs`; check them before a large run.

The runner is resumable; re-running retries failed requests and sends any that
remain. Each response records its model and effort, and the runner and scorer
both refuse to mix them. Prepare a separate run for each model.

Provider responses use one JSON object per line with `requestId`, `response`,
and optional `inputTokens`, `outputTokens`, `latencyMs`, `error`, `model`, or `effort`. Score them
without an LLM judge:

```bash
npm run quality:score -- \
  --requests ../benchmark/quality-runs/pilot-01/requests.jsonl \
  --responses ../benchmark/quality-runs/pilot-01/responses.jsonl
```

The report separates provider failures from wrong answers and shows both
completion rate and accuracy conditional on completed calls. Completion counts
every prepared request, so unanswered ones lower it. Accuracy differences use a
question-clustered paired bootstrap, over all questions and over those needing a
code lookup. Short codes are also compared directly with default codes. Accuracy is also
reported per dataset, with a separate comparison for the sparse and nested ones.
The gates use all questions, so read that comparison too: 48 questions can show a
large problem but cannot confirm a small difference.

Each format gets a verdict against predeclared gates: at least 30% input
reduction, at least 99% completion (JSON baseline included), and no more than a
one-percentage-point accuracy regression at the lower 95% confidence bound.

| Verdict | Meaning |
|---|---|
| `pass` | Every gate is met, with at least 100 questions compared |
| `fail` | Input reduction is too small, or the whole interval is below -1pp |
| `incomplete` | Too many missing or failed responses |
| `inconclusive` | Fewer than 100 questions, or the interval spans -1pp |

Only `pass` is a pass. One percentage point is a strict limit: the default 168
questions show large regressions, but a few answers that differ between formats
make the result inconclusive. Add questions before adding repetitions. Run directories
are ignored by Git because prompts and responses may contain pilot data; publish
only reviewed, sanitized artifacts.

Before spending: choose exact provider/model IDs and approve a capped budget.
Do not use the historical hard-coded pricing table for a new budget estimate.

## Proposed protocol

1. Freeze the built TypeScript package, official TOON version, tokenizer,
   dataset hashes, harness hash and question set in a manifest.
2. Use the same tasks and selected fields for every encoder. Compare compact
   JSON, official TOON, typed Vigesimal and CSV on the flat track. Compare only
   formats that represent sparse and nested data losslessly on those datasets.
3. Prepare a fixed retrieval/filtering task set and a separately reported
   aggregation set. Generate gold answers with code, not an LLM judge.
4. Repeat each format/question at least three times with fixed output limits,
   recorded sampling settings and randomized condition order. Include a second
   model family before making cross-model claims.
5. Record complete requests, format-instruction overhead, API usage (including
   cached and output tokens), retries, latency and task completion. Sanitize
   samples before any provider call.
6. Store infrastructure failures separately from wrong answers. Report both
   service completion rate and accuracy conditional on successful calls.
7. Report paired accuracy differences with dataset/question-clustered bootstrap
   intervals. Keep repeated observations of a question together. A small
   ranking difference is not evidence of superiority when uncertainty overlaps.
8. Report wins and losses per dataset and task category. Evaluate the actual
   `analyze()` selection policy in addition to the raw format.
9. Require no unacceptable quality regression under the pilot's predeclared
   tolerance, plus positive end-to-end savings after caching and retries.

Save raw results and the complete manifest together. Preserve historical
artifacts rather than reusing their filenames or relabeling their encoders.
