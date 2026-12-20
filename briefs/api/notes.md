# Grounded Notes

## Sub-features

- **Note upsert (`PUT /domains/:space/notes`):** Stores immutable raw `.brief` or `.md` source content-addressed in R2 (`BLOBS`), enforces CAS via `expected_sha256` (HTTP `409` on mismatch), compiles/links the brief against stored namespaces via WASM, marks the note dirty for lazy read-repair, and updates `notes` and bi-directional `edges`.
- **Bi-directional note listing & reverse lookup (`GET /domains/:space/notes`):** Lists notes with live `verdict`, `drifted`, `dirty`, and `checked_at` fields (repairs dirty notes unless `?repair=false`), optionally filtered by exact witness URI (`?uri=`) or URI prefix (`?prefix=`).
- **Single-note inspection (`GET /domains/:space/notes/:id`):** Repairs the note if dirty and returns its live metadata, cited witness edges, latest check summary, and optional `?include=source,report`.
- **Note deletion (`DELETE /domains/:space/notes/:id`):** Removes a note and its rows from `edges` while preserving immutable R2 blobs for historical check auditability.

<!--
```brief
(ns tether.api.notes)

(claim "PUT /domains/:space/notes encodes body.source as UTF-8, stores it content-addressed in env.BLOBS via putContentAddressedBlob, and forwards metadata without source to POST /notes/commit on the DO"
  (witness "../../src/index.ts"))

(claim "GET /notes in GroundedDomainDO filters by exact witness uri, by witness prefix via LIKE, or lists all notes ordered by updated_at descending, repairing dirty notes by default and returning verdict and drifted fields"
  (witness "../../src/domain-do.ts"))

(claim "GET /domains/:space/notes/:id repairs the note if dirty and returns its metadata, cited witness edges, and latest check summary, with optional source and report inclusion"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "DELETE /domains/:space/notes/:id deletes the note from notes and removes its rows from edges without deleting immutable R2 blobs"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))
```
-->

## How to reach it

- `PUT /domains/:space/notes` with JSON body `{ id, path?, source, is_markdown? }`
- `GET /domains/:space/notes` (optional `?uri=<exact>` or `?prefix=<dir/>`)
- `GET /domains/:space/notes/:id` (optional `?include=source,report`)
- `DELETE /domains/:space/notes/:id`
- Internal DO commit boundary: `POST /notes/commit` with `{ id, path, r2_key, content_sha256, is_markdown, deduplicated? }`

<!--
```brief
(claim "Requests to /domains/:space/* (other than /mcp and /webhooks/github) resolve GroundedDomainDO via ctx.exports.GroundedDomainDO.idFromName(space)"
  (witness "../../src/index.ts"))

(claim "GroundedDomainDO handles note commits at POST /notes/commit and check-gated publishes at POST /notes/publish"
  (witness "../../src/domain-do.ts"))
```
-->

## Behavior & invariants

- **No upload bytes through the DO:** The stateless Worker hashes `space` and `source` and writes `spaces/<space_sha256>/sha256/<content_sha256>` to R2 (skipping `put` when `head` hits); `GroundedDomainDO` never calls `BLOBS.put` and rejects any commit whose `r2_key` does not match the space's prefix or `content_sha256` or whose blob does not exist in R2.
- **Namespace-aware inspection on commit:** `POST /notes/commit` reads the brief from `BLOBS.get(r2_key)`, loads all other stored namespaced briefs (`excludeId`) for `:require` linking, runs `inspectBrief` via WASM, upserts `notes`, and atomically replaces the note's rows in `edges`.
- **Markdown extraction:** When `is_markdown` is omitted, it defaults to `path.endsWith(".md")`; `inspect_brief` extracts fenced `brief` blocks when `is_markdown` is true.
- **Bi-directional indexing:** Each cited witness URI inserts `(note_id, witness_uri, witness_prefix)` into `edges`, where `witness_prefix` is the substring before the last `/` (or `""`).

<!--
```brief
(claim "GroundedDomainDO never calls BLOBS.put"
  (witness "../../src/domain-do.ts"))

(claim "POST /notes/commit validates that r2_key matches spaces/<space_sha256>/sha256/<content_sha256>, enforces CAS via checkCas, and returns HTTP 404 if the blob is missing from BLOBS"
  (witness "../../src/domain-do.ts"))

(claim "POST /notes/commit loads other stored namespaces, runs inspectBrief on the brief text from BLOBS.get, upserts notes, and replaces the note's rows in edges"
  (witness "../../src/domain-do.ts"))

(claim "When is_markdown is omitted, note ingestion defaults it to whether path ends with .md"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Missing `id` or non-string `source` on `PUT /domains/:space/notes` fails with HTTP `400`.
- Invalid brief syntax or unresolved `:require` namespaces throw during `inspectBrief` and are returned by `GroundedDomainDO.fetch` as HTTP `400` JSON — note that the blob written by the Worker remains in content-addressed R2 even if the subsequent DO commit rejects the brief.
- `GET /notes` checks `?uri=` before `?prefix=`; if both are supplied, `?uri=` takes precedence.

<!--
```brief
(claim "PUT /domains/:space/notes returns HTTP 400 if id is missing or source is not a string"
  (witness "../../src/index.ts"))

(claim "GroundedDomainDO.fetch catches thrown errors and returns them as HTTP 400 JSON"
  (witness "../../src/domain-do.ts"))

(claim "GET /notes checks the uri query parameter before prefix when filtering notes"
  (witness "../../src/domain-do.ts"))
```
-->
