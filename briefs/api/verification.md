# Verification, Drift History & Domain Status

## Sub-features

- **Multi-brief verification (`POST /domains/:space/check`):** Verifies selected notes (`note_ids`), notes citing a `witness_uri` *(planned v1: also `witness_prefix`)*, or all notes in one shared `WasmCheckSession` (`CachingOracle<JevBatcher>`), reusing DO SQLite `oracle_cache` before calling Workers AI (`typesafe/jev`) in parallel and recording a history row per brief in `checks`.
- **Per-note drift history (`GET /domains/:space/notes/:id/checks` — *planned v1*):** Lists historical verification runs for a note ordered newest-first (`?limit=`, `?include=report`).
- **Domain status (`GET /domains/:space/status`):** Returns WASM engine metadata and SQLite row counts (`notes`, `edges`, `witnesses`, `checks`, `oracle_cache`), *(planned v1: plus latest verdict breakdown across notes)*.

<!--
```brief
(ns tether.api.verification)

(claim "POST /check selects target notes by non-empty note_ids, else by witness_uri via edges, else all notes, returning early when none match"
  (witness "../../src/domain-do.ts"))

(claim "POST /check supports filtering target notes by witness_prefix in addition to note_ids and witness_uri"
  (witness "../../src/domain-do.ts"))

(claim "GET /domains/:space/notes/:id/checks returns ordered check history rows for a note from the checks table"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "GET /status returns engine metadata from getEngineInfo and row counts for notes, edges, witnesses, checks, and oracle_cache"
  (witness "../../src/domain-do.ts"))

(claim "GET /status includes a breakdown of notes by their latest verification verdict"
  (witness "../../src/domain-do.ts"))
```
-->

## How to reach it

- `POST /domains/:space/check` with optional JSON body `{ note_ids?, witness_uri?, witness_prefix?, model? }`
- `GET /domains/:space/notes/:id/checks` *(planned v1; optional `?limit=`, `?include=report`)*
- `GET /domains/:space/status` (also the default subpath for bare `GET /domains/:space`)

<!--
```brief
(claim "Requests to /domains/:space without a subpath default to /status in src/index.ts"
  (witness "../../src/index.ts"))
```
-->

## Behavior & invariants

- **Shared deduplication & batching:** All selected notes are submitted into one `WasmCheckSession` (`CachingOracle<JevBatcher>`), which deduplicates identical `(state, question)` pairs by SHA-256 digest and batches distinct questions over the same witness state (up to 100 questions per `JevBatch`).
- **Cache-before-AI:** Before draining batches, `POST /check` queries `pending_digests()` against DO SQLite `oracle_cache` and resolves cache hits via `resolve_cached()`. Only uncached batches are sent in parallel via `Promise.all` + `runJevBatch`, and newly resolved answers are persisted back to `oracle_cache`.
- **Model-scoped oracle cache (*planned v1*):** `oracle_cache` should key entries by `(digest, model)` so switching or upgrading Jev models never serves stale verdicts.
- **Deterministic cleanup & history:** `WasmCheckSession.free()` always runs in a `finally` block. Each settled brief writes a UUID-keyed row (`verdict`, `verified_claims`, `total_claims`, `report_json`, `input_tokens`, `requests`, `duration_ms`, `checked_at`) into `checks`.

<!--
```brief
(claim "POST /check loads stored namespaces and available cited witness blobs from BLOBS into a single WasmCheckSession and calls session.free() in a finally block"
  (witness "../../src/domain-do.ts"))

(claim "POST /check resolves pending digests from SQLite oracle_cache before draining batches, runs drained batches in parallel with Promise.all and runJevBatch, and writes newly resolved answers back to oracle_cache"
  (witness "../../src/domain-do.ts"))

(claim "The oracle_cache table uses composite primary key (digest, model) and POST /check filters cache lookups by both digest and model"
  (witness "../../src/domain-do.ts"))

(claim "POST /check inserts a row per settled brief into checks with verdict, verified_claims, total_claims, report_json, usage, duration_ms, and checked_at"
  (witness "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Missing witness blobs in `witnesses` or `BLOBS` are skipped when hydrating `MemoryUniverse` so `autoground` records a structured `missing_file` failure in the report; by contrast, a missing R2 blob for a target *note* throws an error (HTTP `400`).
- Transport errors from `runJevBatch` do not abort sibling batches — they call `session.failBatch(index, error)` so each failed batch propagates cleanly through `settle()`.
- `checks.input_tokens` and `checks.requests` currently store the session-wide `settled.usage` totals on each checked brief's row.

<!--
```brief
(claim "POST /check skips missing witness blobs while throwing if a target note blob is missing from BLOBS"
  (witness "../../src/domain-do.ts"))

(claim "POST /check catches per-batch errors from runJevBatch and marks them via session.failBatch rather than aborting other batches"
  (witness "../../src/domain-do.ts"))
```
-->
