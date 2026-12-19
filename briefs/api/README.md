# Tether v1 API Feature Map

Tether exposes a Cloudflare Workers HTTP API backed by a per-space SQLite Durable Object (`GroundedDomainDO`), content-addressed R2 storage (`BLOBS`), an IO-free `autoground` WASM core, and Cloudflare Workers AI (`typesafe/jev`).

Ingestion follows **Tier 1** only in v1: the stateless edge Worker hashes and writes raw brief/witness payloads to R2 (`sha256/<digest>`) and forwards only metadata commits to `GroundedDomainDO`.

## Features

| Feature | File | Summary |
| --- | --- | --- |
| Service & Diagnostics | [service.md](./service.md) | Liveness check (`GET /health`), WASM engine metadata, and live `typesafe/jev` smoke test (`POST /smoke/jev`). |
| Grounded Notes | [notes.md](./notes.md) | Upsert, query (bi-directional exact URI & prefix lookup), inspect, and delete `.brief` / `.md` notes. |
| Witness Store | [witnesses.md](./witnesses.md) | Content-addressed witness ingestion (JSON or raw binary), lookup/streaming from R2, and deletion. |
| Verification & Drift | [verification.md](./verification.md) | Multi-brief verification (`POST /check`), SQLite `oracle_cache`, drift history (`checks`), and domain status. |

## Re-checking this map

Run `autoground check` across the entire directory:

```bash
autoground check briefs/api --budget 10
```

> Claims covering planned v1 endpoints that have not been implemented yet are intentionally kept in the hidden `brief` fences so `autoground check` tracks remaining v1 work automatically.
