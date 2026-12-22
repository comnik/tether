# Always-Fresh Verification, Drift History & Tether Status

## Sub-features

- **Cheap transitive downstream dirtying:** Updating a witness with a new `content_sha256` or deleting a witness transitively marks downstream citing briefs `dirty = 1` and increments `dirty_gen` via `dirtyTransitiveBriefsForTarget`. Updating or deleting a brief similarly dirties citing briefs (and marks `:require` dependents dirty via `dirtyDependentBriefs` when a namespace is involved).
- **Always-fresh topological single-flight read-repair:** Reads (`GET /about`, `GET /search`, `GET /briefs`, `GET /briefs/:path`, `GET /status`) call `ensureFresh` before returning, expanding the upstream brief closure, repairing ready waves in topological order so upstream briefs clean up before downstream briefs, and coalescing bursts of concurrent readers via an in-memory `inflightRepairs` map keyed by `(brief_path, dirty_gen)`.
- **Per-brief drift history (`GET /tethers/:tether/briefs/:path/checks`):** Lists historical verification runs for a brief ordered newest-first (`?limit=`, `?include=report`), including `brief_sha256`.
- **Tether status (`GET /tethers/:tether/status`):** Repairs dirty briefs (unless `?repair=false`), returns active engine metadata (`default_model: "typesafe/jev-1.14.0"`), SQLite row counts (`briefs`, `edges`, `witnesses`, `checks`, `oracle_cache`, `dirty_briefs`), and a live breakdown of briefs by verdict.

<!--
```brief
(ns tether.api.verification)

(claim "POST /witnesses/commit marks downstream citing briefs dirty and increments dirty_gen when content_sha256 changes, and skips dirtyTransitiveBriefsForTarget when content_sha256 is unchanged"
  (witness "../../src/domain-do.ts"))

(claim "ensureFresh coalesces concurrent readers through inflightRepairs keyed by brief path and dirty_gen so a burst of readers triggers only one repairDirtyBatch pass per ready wave"
  (witness "../../src/domain-do.ts"))

(claim "GET /tethers/:tether/briefs/:path/checks returns ordered check history rows including brief_sha256 from the checks table"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "GET /status reports engine default_model as WORKERS_AI_JEV_MODEL (typesafe/jev-1.14.0), row counts including dirty_briefs, and a breakdown of briefs by verdict"
  (witness "../../src/domain-do.ts" "../../src/jev.ts"))
```
-->

## How to reach it

- Automatic on every read:
  - `GET /tethers/:tether/about` (optional `?uri=`, `?prefix=`)
  - `GET /tethers/:tether/briefs` (optional `?uri=`, `?prefix=`, `?repair=false`)
  - `GET /tethers/:tether/briefs/:path` (optional `?include=source,report`)
  - `GET /tethers/:tether/status` (also the default subpath for bare `GET /tethers/:tether`; optional `?repair=false`)
- History: `GET /tethers/:tether/briefs/:path/checks` (optional `?limit=`, `?include=report`)

<!--
```brief
(claim "Requests to /tethers/:tether without a subpath default to /status in src/index.ts"
  (witness "../../src/index.ts"))

(claim "GroundedDomainDO exposes no /check or /recheck endpoint"
  (witness "../../src/domain-do.ts"))
```
-->

## Behavior & invariants

- **Shared deduplication & batching:** `repairDirtyBatch` submits all ready dirty briefs in a wave into one `WasmCheckSession` (`CachingOracle<JevBatcher>`), which deduplicates identical `(state, question)` pairs by SHA-256 digest and batches distinct questions over the same witness state (up to 100 questions per `JevBatch`). Cited upstream briefs are hydrated via `buildBriefWitnessView` (`verbalizeBriefWitness`).
- **Cache-before-AI:** Before draining batches, `repairDirtyBatch` queries `pending_digests()` against DO SQLite `oracle_cache` (keyed by `(digest, model)`) and resolves cache hits via `resolve_cached()`. Only uncached batches run in parallel via `Promise.all` + `runJevBatch`, and newly resolved answers are written back to `oracle_cache`.
- **Generation-safe dirty clearing:** `repairDirtyBatch` only records the check and runs `UPDATE briefs SET dirty = 0 WHERE path = ? AND dirty_gen = ?` when `dirty_gen` still matches the generation that started the repair, so concurrent writes mid-repair never lose their dirty mark.
- **Deterministic cleanup:** `WasmCheckSession.free()` always runs in a `finally` block.

<!--
```brief
(claim "repairDirtyBatch loads stored namespaces, available cited witness blobs from BLOBS, and verbalized witness views for cited upstream briefs into a single WasmCheckSession and calls session.free() in a finally block"
  (witness "../../src/domain-do.ts"))

(claim "repairDirtyBatch resolves pending digests from SQLite oracle_cache before draining batches, runs drained batches in parallel with Promise.all and runJevBatch, and writes newly resolved answers back to oracle_cache"
  (witness "../../src/domain-do.ts"))

(claim "The oracle_cache table uses composite primary key (digest, model) and repairDirtyBatch filters cache lookups by both digest and model"
  (witness "../../src/domain-do.ts"))

(claim "repairDirtyBatch inserts a check row with brief_sha256 and clears dirty only when dirty_gen still matches the repair target generation"
  (witness "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Missing witness blobs in `witnesses` or `BLOBS` are skipped when hydrating `MemoryUniverse` so `autoground` records a structured `missing_file` failure in the report; by contrast, a missing R2 blob for a target *brief* throws an error (HTTP `400`).
- Transport errors from `runJevBatch` do not abort sibling batches — they call `session.failBatch(index, error)` so each failed batch propagates cleanly through `settle()`.
- For remote `https://` URL witnesses that change externally without a webhook, reads (`about`, `search`, `briefs`, `get_brief`) automatically revalidate expired URLs (including URLs cited by upstream briefs) after a 5-minute TTL using conditional `If-None-Match` / `If-Modified-Since` requests coordinated single-flight via `POST /witnesses/claim-expired`.

<!--
```brief
(claim "repairDirtyBatch skips missing witness blobs while throwing if a target brief blob is missing from BLOBS"
  (witness "../../src/domain-do.ts"))

(claim "repairDirtyBatch catches per-batch errors from runJevBatch and marks them via session.failBatch rather than aborting other batches"
  (witness "../../src/domain-do.ts"))
```
-->
