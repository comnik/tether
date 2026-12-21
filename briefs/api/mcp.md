# Agent Interface (publish, about & MCP)

## Sub-features

- **Check-gated CAS publish (`POST /domains/:space/publish` / MCP `publish`):** Enforces compare-and-swap via `expected_sha256` (omitted on create, required to match current `content_sha256` on update; HTTP `409 Conflict` on mismatch) and verifies the brief before indexing it. If any claim fails verification, returns HTTP `422` (`isError: true` in MCP) with a structured `failures` trace without modifying `notes` or `edges`. If all claims pass (`verdict === "true"`), re-checks CAS atomically and indexes `notes`, bi-directional `edges`, and `checks`.
- **Always-fresh grounded lookup (`GET` / `POST /domains/:space/about` / MCP `about`):** Accepts a single `uri`/`prefix`, batch `uris`/`prefixes` (e.g. a set of locally grepped file paths), or no filter for the full space. Automatically revalidates expired `https://` URL witnesses in scope (5-minute sync TTL) and repairs dirty matching notes via single-flight `ensureFresh` before returning **only currently-verified claims** (`value === "true"` and not assumed) plus explicit `(assume ...)` statements and `drifted_notes`.
- **Native DO FTS5 search (`GET /domains/:space/search` / MCP `search`):** Full-text BM25 search (`tokenize='porter unicode61'`) over live-verified claims, explicit assumptions, note paths, namespaces, and cited witness URIs stored in DO SQLite (`search_docs` + `search_fts`), keeping raw witness blobs out of DO SQLite and running `ensureFresh` on dirty notes in scope before querying.
- **Streamable HTTP MCP (`POST /mcp`, `POST /domains/:space/mcp`):** Exposes tools (`publish`, `about`, `search`, `put_witness`, `list_notes`, `get_note`, `delete_note`, `list_witnesses`, `get_witness`, `delete_witness`, `status`, `read_skill`), `initialize.instructions`, MCP Resources (`tether://skills/<name>`), and MCP Prompts for bundled `autoground` skills over JSON-RPC 2.0 (`protocolVersion: "2025-03-26"`), protected by the same `AUTH_TOKEN` Bearer middleware.

<!--
```brief
(ns tether.api.mcp)

(claim "POST /domains/:space/publish encodes body.source as UTF-8, writes it to env.BLOBS via putContentAddressedBlob, and forwards metadata including expected_sha256 without source to POST /notes/publish on the DO"
  (witness "../../src/index.ts"))

(claim "POST /notes/publish enforces CAS via checkCas both before verification and before SQLite commit, returning HTTP 409 on conflict"
  (witness "../../src/domain-do.ts"))

(claim "When report.verdict is not true in handlePublishNote, it returns early with HTTP 422, published false, and failures from collectClaimFailures before executing the SQLite writes to notes, edges, and checks"
  (witness "../../src/domain-do.ts"))

(claim "POST /notes/publish upserts notes, replaces edges, and inserts a row into checks when report.verdict is true"
  (witness "../../src/domain-do.ts"))

(claim "GET and POST /about accept single or multiple witness uris and prefixes, call ensureFresh on matching notes, and populate claims only from report.claims entries whose value is true and assumed is falsy in each note's latest check"
  (witness "../../src/domain-do.ts"))

(claim "GET and POST /about return assumptions from notes contributing verified claims, drifted_notes for notes whose latest verdict is not true, and unchecked_note_paths for notes with no check rows"
  (witness "../../src/domain-do.ts"))

(claim "GET /search repairs dirty notes in scope via ensureFresh unless repair=false and queries SQLite FTS5 search_fts joined with search_docs using bm25 ranking and snippet extraction over verified claims and explicit assumptions"
  (witness "../../src/domain-do.ts" "../../src/search.ts"))
```
-->

## How to reach it

- HTTP endpoints:
  - `POST /domains/:space/publish` (`{ path, source, expected_sha256?, is_markdown?, model? }`)
  - `GET /domains/:space/about` (single or repeated `?uri=<exact>`, `?prefix=<dir/>`) and `POST /domains/:space/about` (`{ uri?, prefix?, uris?, prefixes? }`)
  - `GET /domains/:space/search` (`?q=<query>`, optional `&kind=all|claim|assumption`, `&path_prefix=`, `&limit=`)
- Streamable HTTP MCP endpoints:
  - `POST /mcp` (tools require `space` argument)
  - `POST /domains/:space/mcp` (pre-binds and pins `space` to `:space`)

<!--
```brief
(claim "src/index.ts routes POST /mcp and /domains/:space/mcp to handleMcpRequest, passing the space parameter for space-scoped MCP routes"
  (witness "../../src/index.ts"))

(claim "handleMcpRequest implements JSON-RPC 2.0 methods initialize (returning instructions and tools, resources, prompts capabilities), notifications/initialized, ping, tools/list, tools/call, resources/list, resources/read, prompts/list, and prompts/get"
  (witness "../../src/mcp.ts"))

(claim "tools/list in src/mcp.ts exposes tools publish, about, search, put_witness, list_notes, get_note, delete_note, list_witnesses, get_witness, delete_witness, status, and read_skill"
  (witness "../../src/mcp.ts"))

(claim "In src/mcp.ts, get_note reads GET /notes/:path from GroundedDomainDO with include_source defaulting to true and optional include_report, get_witness resolves witness metadata from the DO and reads the blob directly from env.BLOBS with optional line filtering, and delete_note and delete_witness invoke DELETE on the DO"
  (witness "../../src/mcp.ts"))

(claim "src/skills.ts bundles the 7 autoground skills (brief-language, brief, verify, link, create-grounded-feature-map, ground-feature-map, briefmode) under tether://skills/<name>"
  (witness "../../src/skills.ts"))
```
-->

## Behavior & invariants

- **No upload bytes through the DO over MCP:** MCP `publish` and `put_witness` write payload bytes to `env.BLOBS` via `putContentAddressedBlob` in the stateless Worker before calling `POST /notes/publish` or `POST /witnesses/commit` on `GroundedDomainDO`.
- **Warm cache on failed publish:** Even when `POST /notes/publish` bounces back HTTP `422`, newly resolved oracle answers from that attempt are still persisted in `oracle_cache` so the agent's tightened retry reuses verified sub-claims.
- **No manual `recheck` tool:** Witness and namespace writes cheaply dirty downstream notes, and reads automatically repair them on demand.

<!--
```brief
(claim "In src/mcp.ts, publish and put_witness write content to env.BLOBS via putContentAddressedBlob before sending metadata to GroundedDomainDO"
  (witness "../../src/mcp.ts"))

(claim "POST /notes/publish writes newly resolved oracle answers to SQLite oracle_cache before checking whether report.verdict is true"
  (witness "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Non-`POST` requests to `/mcp` or `/domains/:space/mcp` return HTTP `405 Method Not Allowed` with `Allow: POST`.
- Invalid JSON or malformed JSON-RPC 2.0 requests return standard JSON-RPC error codes (`-32700`, `-32600`, `-32601`, `-32602`).

<!--
```brief
(claim "handleMcpRequest rejects non-POST requests with HTTP 405 and Allow POST"
  (witness "../../src/mcp.ts"))
```
-->
