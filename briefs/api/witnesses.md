# Witness Store

## Sub-features

- **Content-addressed witness ingestion (`PUT /tethers/:tether/witnesses`):** Accepts UTF-8 text, base64-encoded binary (e.g. PNG/JPEG images), or raw binary bodies, stores them under `tethers/<tether_sha256>/sha256/<content_sha256>` in R2 via the stateless Worker, and commits metadata (`uri`, `r2_key`, `etag`, `content_sha256`, `byte_length`, `content_type`) to DO SQLite (rejecting collisions with existing brief paths with HTTP `409`).
- **Witness lookup & streaming (`GET /tethers/:tether/witnesses`):** Lists tracked witnesses (optionally filtered by `?prefix=`) or fetches a single witness by `?uri=<exact>` along with citing briefs; `?include=blob` streams raw bytes directly from R2 in the stateless Worker without passing bytes through the DO.
- **Auto-fetched `https://` & GitHub URL witnesses (with automatic 5-minute sync TTL):** On `publish` (HTTP or MCP), any `https://` URL cited in `(witness "https://...")` is automatically fetched in the stateless edge Worker (`github.com/<owner>/<repo>/blob/<ref>/<path>` rewritten to `raw.githubusercontent.com`), stored content-addressed in R2, and committed to `GroundedDomainDO` with its `ETag`, `Last-Modified`, and `checked_at` timestamp (optional `GITHUB_TOKEN` supports private repos). On reads (`about`, `search`, `briefs`, `get_brief`), any tracked `https://` witness in scope (including upstream brief citations) past its 5-minute TTL is revalidated automatically via DO-coordinated single-flight claiming (`POST /witnesses/claim-expired`) and conditional `If-None-Match` / `If-Modified-Since` requests (`304 Not Modified` bumps `checked_at` via `POST /witnesses/touch`; errors fail-open with a 30s backoff).
- **GitHub push webhook (`POST /tethers/:tether/webhooks/github`):** Verifies `X-Hub-Signature-256` when `GITHUB_WEBHOOK_SECRET` is configured, fetches modified cited files from the pushed commit directly into R2, and deletes removed witness URIs — cheaply dirtying affected downstream briefs transitively for lazy read-repair on the next read.

<!--
```brief
(ns tether.api.witnesses)

(claim "PUT /tethers/:tether/witnesses in src/index.ts accepts JSON content or content_base64 or raw binary with a uri query parameter, writes bytes to env.BLOBS via putContentAddressedBlob, and sends metadata without content to POST /witnesses/commit on the DO"
  (witness "../../src/index.ts"))

(claim "GET /tethers/:tether/witnesses lists tracked witnesses with optional prefix filtering or fetches a single witness by exact uri query parameter"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "GET /tethers/:tether/witnesses?uri=...&include=blob streams witness bytes directly from R2 in the stateless Worker without flowing blob bytes through GroundedDomainDO"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "DELETE /tethers/:tether/witnesses?uri=... removes the witness row from the witnesses table in GroundedDomainDO"
  (witness "../../src/index.ts" "../../src/domain-do.ts"))

(claim "src/fetch-witness.ts enforces https-only URLs, blocks localhost and private IPv4/IPv6 ranges, rewrites GitHub blob URLs to raw.githubusercontent.com, uses conditional If-None-Match and If-Modified-Since requests on 5-minute TTL expiry, and writes fetched bytes to env.BLOBS via putContentAddressedBlob"
  (witness "../../src/fetch-witness.ts"))

(claim "handleGitHubWebhook verifies X-Hub-Signature-256 when GITHUB_WEBHOOK_SECRET is set, updates or removes matched tracked witnesses, and returns dirtied_brief_paths for lazy read-repair without eagerly calling recheck"
  (witness "../../src/github-webhook.ts"))
```
-->

## How to reach it

- `PUT /tethers/:tether/witnesses`
  - JSON (`content-type: application/json`): `{ uri, content?, content_base64?, etag?, content_type? }`
  - Binary (any other `content-type`): raw body with `?uri=<witness-uri>` and optional `ETag` header
- `GET /tethers/:tether/witnesses` (`?prefix=`, `?uri=`, `?include=blob`)
- `DELETE /tethers/:tether/witnesses?uri=<witness-uri>`
- Internal DO commit boundary: `POST /witnesses/commit` with `{ uri, r2_key, content_sha256, byte_length?, content_type?, etag?, deduplicated? }`

<!--
```brief
(claim "GroundedDomainDO handles witness commits exclusively at POST /witnesses/commit"
  (witness "../../src/domain-do.ts"))

(claim "For non-JSON uploads to PUT /tethers/:tether/witnesses, src/index.ts requires a uri query parameter and reads the raw body via request.arrayBuffer"
  (witness "../../src/index.ts"))
```
-->

## Behavior & invariants

- **Deduplicated per-tether R2 writes outside the DO:** `putContentAddressedBlob` checks `bucket.head("tethers/<tether_sha256>/sha256/<content_sha256>")` first and skips `bucket.put` on a hit, returning `deduplicated: true`.
- **Zero witness bytes in DO on ingest:** `POST /witnesses/commit` validates `r2_key` matches `tethers/<tether_sha256>/sha256/<content_sha256>` (and `x-tether-hash`), rejects collisions with existing brief paths (HTTP `409`), and verifies existence using `BLOBS.head(r2_key)` — it never reads witness bytes during ingestion.
- **Metadata fallbacks:** If `byte_length`, `content_type`, or `etag` are omitted on `POST /witnesses/commit`, the DO falls back to `head.size`, `head.httpMetadata?.contentType`, and `head.httpEtag`.

<!--
```brief
(claim "putContentAddressedBlob hashes bytes with SHA-256, checks bucket.head, and skips bucket.put when the object already exists"
  (witness "../../src/blobs.ts"))

(claim "POST /witnesses/commit verifies blob existence via BLOBS.head without reading blob bytes, enforces r2_key matching tethers/<tether_sha256>/sha256/<content_sha256>, rejects collisions with existing brief paths with HTTP 409, and upserts the witnesses table"
  (witness "../../src/domain-do.ts"))

(claim "POST /witnesses/commit falls back to R2 head metadata for byte_length, content_type, and etag when not supplied in the commit body"
  (witness "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Because witness URIs contain slashes (such as `src/auth/jwt.ts` or external URLs), witness endpoints take `uri` in the JSON body or as a query parameter (`?uri=...`) rather than a URL path segment.
- `POST /witnesses/commit` returns HTTP `404` if the referenced `tethers/<tether_sha256>/sha256/<content_sha256>` blob does not exist in `BLOBS`.
- Overwriting a witness URI updates the `witnesses` pointer in SQLite without deleting the previous immutable R2 blob.

<!--
```brief
(claim "POST /witnesses/commit returns HTTP 404 when the referenced r2_key does not exist in BLOBS"
  (witness "../../src/domain-do.ts"))

(claim "Updating an existing witness URI in POST /witnesses/commit updates the witnesses row via ON CONFLICT(uri) DO UPDATE without deleting prior R2 objects"
  (witness "../../src/domain-do.ts"))
```
-->
