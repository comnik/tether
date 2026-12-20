# Tether v1 API Feature Map

Tether exposes a Cloudflare Workers HTTP API backed by a per-space SQLite Durable Object (`GroundedDomainDO`), content-addressed R2 storage (`BLOBS`), an IO-free `autoground` WASM core, and Cloudflare Workers AI (`typesafe/jev-1.14.0` via AI Gateway).

Ingestion follows **Tier 1** only in v1: the stateless edge Worker hashes and writes raw brief/witness payloads to R2 under a per-space prefix (`spaces/<space_sha256>/sha256/<content_sha256>`) and forwards only metadata commits to `GroundedDomainDO`.

## Features

| Feature | File | Summary |
| --- | --- | --- |
| Service & Diagnostics | [service.md](./service.md) | Liveness check (`GET /health`), WASM engine metadata, and live `typesafe/jev-1.14.0` smoke test (`POST /smoke/jev`). |
| Grounded Notes | [notes.md](./notes.md) | Upsert, query (bi-directional exact URI & prefix lookup), inspect, and delete `.brief` / `.md` notes. |
| Witness Store | [witnesses.md](./witnesses.md) | Content-addressed witness ingestion (JSON or raw binary), lookup/streaming from R2, and deletion. |
| Verification & Drift | [verification.md](./verification.md) | Always-fresh lazy single-flight read-repair (`ensureFresh`), model-scoped SQLite `oracle_cache`, drift history (`checks`), and domain status. |
| Agent Interface & MCP | [mcp.md](./mcp.md) | Check-gated CAS `publish`, always-fresh `about(uri)` & `get_note`, delete tools, and Streamable HTTP `/mcp`. |

## Re-checking this map

Run `autoground check` across the entire directory:

```bash
autoground check briefs/api --budget 10
```
