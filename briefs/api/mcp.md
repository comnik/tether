# Agent Interface (publish, about & MCP)

## Sub-features

- **Check-gated CAS publish (`POST /domains/:space/publish` / MCP `publish`):** Enforces compare-and-swap via `expected_sha256` (omitted on create, required to match current `content_sha256` on update; HTTP `409 Conflict` on mismatch) and verifies the brief before indexing it. If any claim fails verification, returns HTTP `422` (`isError: true` in MCP) with a structured `failures` trace without modifying `notes` or `edges`. If all claims pass (`verdict === "true"`), re-checks CAS atomically and indexes `notes`, bi-directional `edges`, and `checks`.
- **Always-fresh grounded lookup (`GET /domains/:space/about` / MCP `about`):** Automatically revalidates any expired `https://` URL witnesses in scope (5-minute sync TTL) and repairs any dirty matching notes via single-flight `ensureFresh` before returning **only currently-verified claims** (`value === "true"` and not assumed) plus explicit `(assume ...)` statements, while listing drifted notes separately.
- **Streamable HTTP MCP (`POST /mcp`, `POST /domains/:space/mcp`):** Exposes tools (`publish`, `about`, `put_witness`, `list_notes`, `get_note`, `delete_note`, `list_witnesses`, `delete_witness`, `status`, `read_skill`), `initialize.instructions`, MCP Resources (`tether://skills/<name>`), and MCP Prompts for bundled `autoground` skills over JSON-RPC 2.0 (`protocolVersion: "2025-03-26"`), protected by the same `AUTH_TOKEN` Bearer middleware.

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

(claim "GET /about calls ensureFresh on matching notes and populates claims only from report.claims entries whose value is true and assumed is falsy in each note's latest check"
  (witness "../../src/domain-do.ts"))

(claim "GET /about returns assumptions from notes contributing verified claims, drifted_notes for notes whose latest verdict is not true, and unchecked_note_ids for notes with no check rows"
  (witness "../../src/domain-do.ts"))
```
-->

## How to reach it

- HTTP endpoints:
  - `POST /domains/:space/publish` (`{ id, path?, source, expected_sha256?, is_markdown?, model? }`)
  - `GET /domains/:space/about` (`?uri=<exact>`, `?prefix=<dir/>`)
- Streamable HTTP MCP endpoints:
  - `POST /mcp` (tools require `space` argument)
  - `POST /domains/:space/mcp` (pre-binds and pins `space` to `:space`)

<!--
```brief
(claim "src/index.ts routes POST /mcp and /domains/:space/mcp to handleMcpRequest, passing the space parameter for space-scoped MCP routes"
  (witness "../../src/index.ts"))

(claim "handleMcpRequest implements JSON-RPC 2.0 methods initialize (returning instructions and tools, resources, prompts capabilities), notifications/initialized, ping, tools/list, tools/call, resources/list, resources/read, prompts/list, and prompts/get"
  (witness "../../src/mcp.ts"))

(claim "tools/list in src/mcp.ts exposes tools publish, about, put_witness, list_notes, get_note, delete_note, list_witnesses, delete_witness, status, and read_skill"
  (witness "../../src/mcp.ts"))

(claim "In src/mcp.ts, get_note reads GET /notes/:id from GroundedDomainDO with include_source defaulting to true and optional include_report, while delete_note and delete_witness invoke DELETE on the DO"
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
