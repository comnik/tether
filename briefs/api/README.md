# Tether v1 API Feature Map

Tether exposes a Cloudflare Workers HTTP API backed by a per-tether SQLite Durable Object (`GroundedDomainDO`), content-addressed R2 storage (`BLOBS`), an IO-free `autoground` WASM core, and Cloudflare Workers AI (`typesafe/jev-1.14.0` via AI Gateway).

Ingestion follows **Tier 1** only in v1: the stateless edge Worker hashes and writes raw brief/witness payloads to R2 under a per-tether prefix (`tethers/<tether_sha256>/sha256/<content_sha256>`) and forwards only metadata commits to `GroundedDomainDO`.

## Features

| Feature | File | Summary |
| --- | --- | --- |
| Service & Diagnostics | [service.md](./service.md) | Liveness check (`GET /health`), WASM engine metadata, live `typesafe/jev-1.14.0` smoke test (`POST /smoke/jev`), web UI (`/ui/:tether`), and `.zip` export (`GET /tethers/:tether/export`). |
| Grounded Briefs | [briefs.md](./briefs.md) | Upsert, query (bi-directional exact URI & prefix lookup), brief-as-witness verbalization, inspect, and delete pure `.brief` files at extensionless paths. |
| Witness Store | [witnesses.md](./witnesses.md) | Content-addressed witness ingestion (JSON or raw binary), lookup/streaming from R2, auto-fetched `https://` URL witnesses, GitHub webhooks, and deletion. |
| Verification & Drift | [verification.md](./verification.md) | Always-fresh lazy topological single-flight read-repair (`ensureFresh`), model-scoped SQLite `oracle_cache`, drift history (`checks`), and tether status. |
| Agent Interface & MCP | [mcp.md](./mcp.md) | Check-gated CAS `publish`, always-fresh `about(uri)` & `get_brief` (reader Markdown verbalization), FTS5 `search`, delete tools, and Streamable HTTP `/mcp`. |

## Re-checking this map

Run `autoground check` across the entire directory:

```bash
autoground check briefs/api --budget 10
```
