# Agent Interface (publish, about & MCP)

## Sub-features

- **Check-gated CAS publish (`POST /tethers/:tether/publish` / MCP `publish`):** Enforces compare-and-swap via `expected_sha256` (omitted on create, required to match current `content_sha256` on update; HTTP `409 Conflict` on mismatch), rejects witness path collisions (`409`) and brief citation cycles (`400`), auto-repairs any dirty upstream cited briefs first, and verifies the brief before indexing it. If any claim fails verification, returns HTTP `422` (`isError: true` in MCP) with a structured `failures` trace without modifying `briefs` or `edges`. If all claims pass (`verdict === "true"`), re-checks CAS atomically, indexes `briefs`, bi-directional `edges`, and `checks`, and returns the verbalized reader `markdown` plus `inherited_assumptions`.
- **Always-fresh grounded lookup (`GET` / `POST /tethers/:tether/about` / MCP `about`):** Accepts a single `uri`/`prefix`, batch `uris`/`prefixes` (e.g. a set of locally grepped file paths or brief paths), or no filter for the full tether. Automatically revalidates expired `https://` URL witnesses in scope (5-minute sync TTL) and repairs dirty matching briefs in topological order via single-flight `ensureFresh` before returning **only currently-verified claims** (`value === "true"` and not assumed) plus explicit and inherited `(assume ...)` statements and `drifted_briefs`.
- **Native DO FTS5 search (`GET /tethers/:tether/search` / MCP `search`):** Full-text BM25 search (`tokenize='porter unicode61'`) over live-verified claims, explicit assumptions, brief paths, namespaces, and cited witness URIs stored in DO SQLite (`search_docs` + `search_fts`), keeping raw witness blobs out of DO SQLite and running `ensureFresh` on dirty briefs in scope before querying.
- **Streamable HTTP MCP (`POST /mcp`, `POST /tethers/:tether/mcp`):** Exposes tools (`publish`, `about`, `search`, `put_witness`, `list_briefs`, `get_brief`, `delete_brief`, `list_witnesses`, `get_witness`, `delete_witness`, `status`, `read_skill` — omitting write tools when `readonly` is set), `initialize.instructions`, MCP Resources (`tether://skills/<name>`), and MCP Prompts for bundled `autoground` skills over JSON-RPC 2.0 (`protocolVersion: "2025-03-26"`), protected by the Bearer auth middleware (`AUTH_TOKEN` / `SCOPED_AUTH_TOKENS`).

<!--
```brief
(ns tether.api.mcp)

(claim "POST /tethers/:tether/publish encodes body.source as UTF-8, writes it to env.BLOBS via putContentAddressedBlob, and forwards metadata including expected_sha256 without source to POST /briefs/publish on the DO"
  (witness "../../src/index.ts"))

(claim "POST /briefs/publish enforces CAS via checkCas both before verification and before SQLite commit, returning HTTP 409 on conflict"
  (witness "../../src/domain-do.ts"))

(claim "When report.verdict is not true in handlePublishBrief, it returns early with HTTP 422, published false, and failures from collectClaimFailures before executing the SQLite writes to briefs, edges, and checks"
  (witness "../../src/domain-do.ts"))

(claim "POST /briefs/publish upserts briefs, replaces edges, and inserts a row into checks when report.verdict is true"
  (witness "../../src/domain-do.ts"))

(claim "GET and POST /about accept single or multiple witness uris and prefixes, call ensureFresh on matching briefs, and populate claims only from verified non-assumed statements with value true extracted via extractReportStatements from each brief's latest check"
  (witness "../../src/domain-do.ts" "../../src/verbalize.ts"))

(claim "GET and POST /about return assumptions from matching briefs, drifted_briefs for briefs whose latest verdict is not true, and unchecked_brief_paths for briefs with no check rows"
  (witness "../../src/domain-do.ts"))

(claim "GET /search repairs dirty briefs in scope via ensureFresh unless repair=false and queries SQLite FTS5 search_fts joined with search_docs using bm25 ranking over verified claims and explicit assumptions"
  (witness "../../src/domain-do.ts" "../../src/search.ts"))
```
-->

## How to reach it

- HTTP endpoints:
  - `POST /tethers/:tether/publish` (`{ path, source, expected_sha256?, model? }`)
  - `GET /tethers/:tether/about` (single or repeated `?uri=<exact>`, `?prefix=<dir/>`) and `POST /tethers/:tether/about` (`{ uri?, prefix?, uris?, prefixes? }`)
  - `GET /tethers/:tether/search` (`?q=<query>`, optional `&kind=all|claim|assumption`, `&path_prefix=`, `&limit=`)
- Streamable HTTP MCP endpoints:
  - `POST /mcp` (tools require `tether` argument)
  - `POST /tethers/:tether/mcp` (pre-binds and pins `tether` to `:tether`)

<!--
```brief
(claim "src/index.ts routes POST /mcp and /tethers/:tether/mcp to handleMcpRequest, passing the tether parameter for tether-scoped MCP routes"
  (witness "../../src/index.ts"))

(claim "handleMcpRequest implements JSON-RPC 2.0 methods initialize (returning instructions and tools, resources, prompts capabilities), notifications/initialized, ping, tools/list, tools/call, resources/list, resources/read, prompts/list, and prompts/get"
  (witness "../../src/mcp.ts"))

(claim "tools/list in src/mcp.ts returns publish, about, search, put_witness, list_briefs, get_brief, delete_brief, list_witnesses, get_witness, delete_witness, status, and read_skill, omitting write tools (publish, put_witness, delete_brief, delete_witness) when readonly is true"
  (witness "../../src/mcp.ts"))

(claim "In src/mcp.ts, get_brief reads GET /briefs/:path from GroundedDomainDO returning verbalized markdown with optional include_source and include_report, get_witness resolves witness metadata from the DO and reads the blob directly from env.BLOBS with optional line filtering, and delete_brief and delete_witness invoke DELETE on the DO"
  (witness "../../src/mcp.ts"))

(claim "src/skills.ts bundles the 7 autoground skills (brief-language, brief, verify, link, create-grounded-feature-map, ground-feature-map, briefmode) under tether://skills/<name>"
  (witness "../../src/skills.ts"))
```
-->

## Behavior & invariants

- **No upload bytes through the DO over MCP:** MCP `publish` and `put_witness` write payload bytes to `env.BLOBS` via `putContentAddressedBlob` in the stateless Worker before calling `POST /briefs/publish` or `POST /witnesses/commit` on `GroundedDomainDO`.
- **Warm cache on failed publish:** Even when `POST /briefs/publish` bounces back HTTP `422`, newly resolved oracle answers from that attempt are still persisted in `oracle_cache` so the agent's tightened retry reuses verified sub-claims.
- **No manual `recheck` tool:** Witness and brief writes cheaply dirty downstream briefs transitively, and reads automatically repair them in topological order on demand.

<!--
```brief
(claim "In src/mcp.ts, publish and put_witness write content to env.BLOBS via putContentAddressedBlob before sending metadata to GroundedDomainDO"
  (witness "../../src/mcp.ts"))

(claim "POST /briefs/publish writes newly resolved oracle answers to SQLite oracle_cache before checking whether report.verdict is true"
  (witness "../../src/domain-do.ts"))
```
-->

## Gotchas & boundaries

- Non-`POST` requests to `/mcp` or `/tethers/:tether/mcp` return HTTP `405 Method Not Allowed` with `Allow: POST`.
- Invalid JSON or malformed JSON-RPC 2.0 requests return standard JSON-RPC error codes (`-32700`, `-32600`, `-32601`, `-32602`).

<!--
```brief
(claim "handleMcpRequest rejects non-POST requests with HTTP 405 and Allow POST"
  (witness "../../src/mcp.ts"))
```
-->
