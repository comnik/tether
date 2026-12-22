# Grounded Briefs

## Sub-features

- **Hierarchical extensionless brief paths:** Every brief is pure `.brief` source addressed by a normalized extensionless relative `path` (primary key in SQLite, e.g. `release/notes` or `architecture/auth/oauth`) via `normalizeBriefPath` (`src/paths.ts`). File suffixes `.brief`, `.md`, and `.markdown`, as well as `is_markdown: true`, are rejected with HTTP `400`.
- **Brief-as-witness & unified path namespace:** Briefs and witnesses share one path namespace within a tether (collisions return HTTP `409`). Any brief can cite another brief by path via `(witness "release/notes")`; Tether feeds its deterministic Markdown witness view (`verbalizeBriefWitness`, omitting drifted claims) to Jev, rejects cycles (`400`), rolls up transitive `inherited_assumptions`, and exposes `citing_briefs` backlinks.
- **Brief upsert (`PUT /tethers/:tether/briefs`):** Stores immutable raw `.brief` source content-addressed under `tethers/<tether_sha256>/sha256/<content_sha256>` in R2 (`BLOBS`), enforces CAS via `expected_sha256` (HTTP `409` on mismatch), rejects witness path collisions (`409`) and citation cycles (`400`), compiles/links the brief against stored namespaces via WASM, marks the brief dirty for lazy read-repair, and updates `briefs` and bi-directional `edges`.
- **Directory browsing & bi-directional reverse lookup (`GET /tethers/:tether/briefs`):** Browses briefs hierarchically via `?path_prefix=` and `?recursive=true|false` (returning `directories` + `briefs` with live `verdict`, `drifted`, `dirty`, and `checked_at` fields), or finds briefs citing an exact witness URI or brief path (`?witness_uri=` / `?uri=`) or prefix (`?witness_prefix=` / `?prefix=`).
- **Single-brief inspection (`GET /tethers/:tether/briefs/:path`):** Supports multi-segment paths (e.g. `GET /tethers/:tether/briefs/architecture/auth`), repairs the brief (and any dirty upstream cited briefs) in topological order, and returns its live verbalized Markdown (`markdown`), metadata, cited `edges`, `citing_briefs`, `inherited_assumptions`, latest check summary, and optional `?include=source,report`.
- **Brief deletion (`DELETE /tethers/:tether/briefs/:path`):** Removes a brief and its rows from `edges` and `search_docs`, transitively dirties downstream citing briefs (and `:require` dependents if namespaced), and preserves immutable R2 blobs and historical `checks`.

<!--
```brief
(ns tether.api.briefs)

(claim "normalizeBriefPath strips leading slashes, collapses repeated slashes, and rejects empty paths, trailing slashes, dot or dot-dot segments, paths ending in /checks, and .brief or .md or .markdown extensions"
  (witness "../../src/paths.ts"))

(claim "PUT /tethers/:tether/briefs rejects is_markdown true with HTTP 400, encodes body.source as UTF-8, stores it content-addressed in env.BLOBS via putContentAddressedBlob, and forwards metadata without source to POST /briefs/commit on the DO"
  (witness "../../src/index.ts"))

(claim "GET /briefs in GroundedDomainDO supports directory browsing via path_prefix and recursive (returning directories and briefs) as well as witness reverse lookup via witness_uri or witness_prefix, repairing dirty briefs by default and returning verdict and drifted fields"
  (witness "../../src/domain-do.ts"))

(claim "GET /tethers/:tether/briefs/:path decodes multi-segment paths, repairs the brief if dirty, and returns its metadata, verbalized markdown, cited edges, citing_briefs, inherited_assumptions, and latest check summary, with optional source and report inclusion"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "DELETE /tethers/:tether/briefs/:path deletes the brief from briefs, edges, and search_docs without deleting immutable R2 blobs"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))
```
-->

## How to reach it

- `PUT /tethers/:tether/briefs` with JSON body `{ path, source, expected_sha256? }`
- `GET /tethers/:tether/briefs` (optional `?path_prefix=`, `?recursive=false`, `?witness_uri=`, `?witness_prefix=`, `?repair=false`)
- `GET /tethers/:tether/briefs/:path` (multi-segment path supported; optional `?include=source,report`)
- `DELETE /tethers/:tether/briefs/:path`
- Internal DO commit boundary: `POST /briefs/commit` with `{ path, r2_key, content_sha256, expected_sha256?, deduplicated? }`

<!--
```brief
(claim "Requests to /tethers/:tether/* (other than /mcp and /webhooks/github) resolve GroundedDomainDO via ctx.exports.GroundedDomainDO.idFromName(tether)"
  (witness "../../src/index.ts"))

(claim "GroundedDomainDO handles brief commits at POST /briefs/commit and check-gated publishes at POST /briefs/publish"
  (witness "../../src/domain-do.ts"))
```
-->

## Behavior & invariants

- **No upload bytes through the DO:** The stateless Worker hashes `tether` and `source` and writes `tethers/<tether_sha256>/sha256/<content_sha256>` to R2 (skipping `put` when `head` hits); `GroundedDomainDO` never calls `BLOBS.put` and rejects any commit whose `r2_key` does not match the tether's prefix or `content_sha256` or whose blob does not exist in R2.
- **Namespace-aware inspection & cycle check on commit:** `POST /briefs/commit` reads the brief from `BLOBS.get(r2_key)`, loads all other stored namespaced briefs (`excludePath`) for `:require` linking, runs `inspectBrief` via WASM, checks `findBriefCycle` (rejecting cyclic brief citations with HTTP `400`), checks witness path collisions (`409`), upserts `briefs`, and atomically replaces the brief's rows in `edges`.
- **Two verbalized views:** `verbalizeBriefReader` renders the reader view (with a `STALE` warning banner and drifted claims section when stale, plus `Assumptions`, `Inherited Assumptions`, and `Referenced By`); `verbalizeBriefWitness` renders the witness view fed to Jev when a brief is cited by another brief (retaining only verified claims and assumptions so drifted claims cannot ground downstream briefs).
- **Bi-directional indexing:** Each cited witness URI or brief path inserts `(brief_path, witness_uri, witness_prefix)` into `edges`, where `witness_prefix` is the substring before the last `/` (or `""`).

<!--
```brief
(claim "GroundedDomainDO never calls BLOBS.put"
  (witness "../../src/domain-do.ts"))

(claim "POST /briefs/commit validates that r2_key matches tethers/<tether_sha256>/sha256/<content_sha256>, enforces CAS via checkCas, rejects witness collisions with HTTP 409, and returns HTTP 404 if the blob is missing from BLOBS"
  (witness "../../src/domain-do.ts"))

(claim "POST /briefs/commit loads other stored namespaces, runs inspectBrief on the brief text from BLOBS.get, rejects cyclic brief citations with HTTP 400, upserts briefs, and replaces the brief's rows in edges"
  (witness "../../src/domain-do.ts"))

(claim "verbalizeBriefReader renders an UNCHECKED banner when report is missing or verdict is unchecked, a PENDING RECHECK banner when verdict is dirty, a STALE banner when a report exists and verdict is not true, unchecked, or dirty, and no banner when verdict is true"
  (witness "../../src/verbalize.ts"))

(claim "verbalizeBriefWitness emits only verified claims and assumptions, omitting drifted claims and status banners"
  (witness "../../src/verbalize.ts"))
```
-->

## Gotchas & boundaries

- Missing or invalid `path`, `.brief`/`.md` suffix, `is_markdown: true`, or non-string `source` on `PUT /tethers/:tether/briefs` fails with HTTP `400`.
- Invalid brief syntax, cyclic brief citations, or unresolved `:require` namespaces return HTTP `400` JSON — note that the blob written by the Worker remains in content-addressed R2 even if the subsequent DO commit rejects the brief.
- `GET /briefs` checks `witness_uri` (`uri`) before `witness_prefix` (`prefix`) before `path_prefix`, and applies `path_prefix` filtering on top when supplied alongside witness filters.

<!--
```brief
(claim "PUT /tethers/:tether/briefs returns HTTP 400 if path is missing or invalid, source is not a string, or is_markdown is true"
  (witness "../../src/index.ts"))

(claim "GroundedDomainDO.fetch catches thrown errors and returns them as HTTP 400 JSON"
  (witness "../../src/domain-do.ts"))

(claim "GET /briefs checks witness_uri before witness_prefix before path_prefix when selecting rows"
  (witness "../../src/domain-do.ts"))
```
-->
