# Always-Fresh Verification, Drift History & Domain Status

## Sub-features

- **Cheap downstream dirtying:** Updating a witness with a new `content_sha256` or deleting a witness marks citing notes `dirty = 1` and increments `dirty_gen`. Updating or deleting a namespaced note marks dependent notes (`has_requires = 1`) dirty.
- **Always-fresh single-flight read-repair:** Reads (`GET /about`, `GET /notes`, `GET /notes/:path`, `GET /status`) call `ensureFresh` before returning, coalescing bursts of concurrent readers via an in-memory `inflightRepairs` map keyed by `(note_path, dirty_gen)` so only one batched `WasmCheckSession` runs per dirty generation.
- **Per-note drift history (`GET /domains/:space/notes/:path/checks`):** Lists historical verification runs for a note ordered newest-first (`?limit=`, `?include=report`), including `note_sha256`.
- **Domain status (`GET /domains/:space/status`):** Repairs dirty notes (unless `?repair=false`), returns active engine metadata (`default_model: "typesafe/jev-1.14.0"`), SQLite row counts (`notes`, `edges`, `witnesses`, `checks`, `oracle_cache`, `dirty_notes`), and a live breakdown of notes by verdict.

<!--
```brief
(ns tether.api.verification)

(claim "POST /witnesses/commit marks citing notes dirty and increments dirty_gen when content_sha256 changes, and skips dirtyNotesForWitness when content_sha256 is unchanged"
  (witness "../../src/domain-do.ts"))

(claim "ensureFresh coalesces concurrent readers through inflightRepairs keyed by note path and dirty_gen so a burst of readers triggers only one repairDirtyBatch pass"
  (witness "../../src/domain-do.ts"))

(claim "GET /domains/:space/notes/:path/checks returns ordered check history rows including note_sha256 from the checks table"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "GET /status reports engine default_model as WORKERS_AI_JEV_MODEL (typesafe/jev-1.14.0), row counts including dirty_notes, and a breakdown of notes by verdict"
  (witness "../../src/domain-do.ts" "../../src/jev.ts"))
```
-->

## How to reach it

- Automatic on every read:
  - `GET /domains/:space/about` (optional `?uri=`, `?prefix=`)
  - `GET /domains/:space/notes` (optional `?uri=`, `?prefix=`, `?repair=false`)
  - `GET /domains/:space/notes/:path` (optional `?include=source,report`)
  - `GET /domains/:space/status` (also the default subpath for bare `GET /domains/:space`; optional `?repair=false`)
- History: `GET /domains/:space/notes/:path/checks` (optional `?limit=`, `?include=report`)

<!--
```brief
(claim "Requests to /domains/:space without a subpath default to /status in src/index.ts"
  (witness "../../src/index.ts"))

(claim "GroundedDomainDO exposes no /check or /recheck endpoint"
  (witness "../../src/domain-do.ts"))
```
-->

## Behavior & invariants

- **Shared deduplication & batching:** `repairDirtyBatch` submits all dirty notes in a batch into one `WasmCheckSession` (`CachingOracle<JevBatcher>`), which deduplicates identical `(state, question)` pairs by SHA-256 digest and batches distinct questions over the same witness state (up to 100 questions per `JevBatch`).
- **Cache-before-AI:** Before draining batches, `repairDirtyBatch` queries `pending_digests()` against DO SQLite `oracle_cache` (keyed by `(digest, model)`) and resolves cache hits via `resolve_cached()`. Only uncached batches run in parallel via `Promise.all` + `runJevBatch`, and newly resolved answers are written back to `oracle_cache`.
- **Generation-safe dirty clearing:** `repairDirtyBatch` only records the check and runs `UPDATE notes SET dirty = 0 WHERE id = ? AND dirty_gen = ?` when `dirty_gen` still matches the generation that started the repair, so concurrent writes mid-repair never lose their dirty mark.
- **Deterministic cleanup:** `WasmCheckSession.free()` always runs in a `finally` block.

<!--
```brief
(claim "repairDirtyBatch loads stored namespaces and available cited witness blobs from BLOBS into a single WasmCheckSession and calls session.free() in a finally block"
  (witness "../../src/domain-do.ts"))

(claim "repairDirtyBatch resolves pending digests from SQLite oracle_cache before draining batches, runs drained batches in parallel with Promise.all and runJevBatch, and writes newly resolved answers back to oracle_cache"
  (witness "../../src/domain-do.ts"))

(claim "The oracle_cache table uses composite primary key (digest, model) and repairDirtyBatch filters cache lookups by both digest and model"
  (witness "../../src/domain-do.ts"))

(claim "repairDirtyBatch inserts a check row with note_sha256 and clears dirty only when dirty_gen still matches the repair target generation"
  (witness "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Missing witness blobs in `witnesses` or `BLOBS` are skipped when hydrating `MemoryUniverse` so `autoground` records a structured `missing_file` failure in the report; by contrast, a missing R2 blob for a target *note* throws an error (HTTP `400`).
- Transport errors from `runJevBatch` do not abort sibling batches — they call `session.failBatch(index, error)` so each failed batch propagates cleanly through `settle()`.
- For remote `https://` URL witnesses that change externally without a webhook, reads (`about`, `notes`, `get_note`) automatically revalidate expired URLs after a 5-minute TTL using conditional `If-None-Match` / `If-Modified-Since` requests coordinated single-flight via `POST /witnesses/claim-expired`.

<!--
```brief
(claim "repairDirtyBatch skips missing witness blobs while throwing if a target note blob is missing from BLOBS"
  (witness "../../src/domain-do.ts"))

(claim "repairDirtyBatch catches per-batch errors from runJevBatch and marks them via session.failBatch rather than aborting other batches"
  (witness "../../src/domain-do.ts"))
```
-->
