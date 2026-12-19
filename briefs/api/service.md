# Service & Diagnostics

## Sub-features

- **Service health & engine info:** Confirms the Worker isolate is alive and the `autoground` WASM module initializes synchronously, returning compiled engine defaults (`default_model`, `question_budget`, `default_body_bytes`).
- **Live Workers AI smoke test:** Runs an end-to-end verification pass through `WasmCheckSession` → `JevBatcher` → `env.AI.run("typesafe/jev", ...)` → `JevBatch::parse_response` → `Prepared::settle`, covering both multi-brief text claim deduplication/batching and an optional 280×280 PNG image witness.
- **Route discovery fallback:** Unknown paths return HTTP `404` with the list of supported routes.

<!--
```brief
(ns tether.api.service)

(claim "GET /health returns HTTP 200 JSON containing ok true, service tether, and engine info from getEngineInfo"
  (witness "../../src/index.ts"))

(claim "engine_info returns JSON with default_model, question_budget, and default_body_bytes"
  (witness "../../wasm/src/lib.rs"))

(claim "Unmatched routes in src/index.ts return HTTP 404 JSON listing supported routes"
  (witness "../../src/index.ts"))
```
-->

## How to reach it

- `GET /health`
- `GET /smoke/jev` or `POST /smoke/jev`
  - Optional parameters (JSON body on `POST` or query string on `GET`): `model` (defaults to `typesafe/jev`), `stripBodyModel` (`boolean`), `includeImage` (`boolean`, defaults to `true`).
- Local CLI runner: `npm run smoke:jev` (`scripts/smoke-jev.mjs`), which boots the Worker via Wrangler `unstable_dev` and POSTs to `/smoke/jev`.

<!--
```brief
(claim "GET or POST /smoke/jev parses optional model, stripBodyModel, and includeImage options and invokes runJevSmokeTest"
  (witness "../../src/index.ts"))

(claim "scripts/smoke-jev.mjs runs unstable_dev on src/index.ts and POSTs to /smoke/jev"
  (witness "../../scripts/smoke-jev.mjs"))
```
-->

## Behavior & invariants

- `src/wasm.ts` initializes the precompiled `.wasm` module synchronously once per isolate via `initSync({ module: wasmModule })` without performing a runtime `fetch`.
- `runJevSmokeTest` exercises two text briefs over `src/server.ts` (including one duplicated claim across briefs and one contradicted claim) in a single `WasmCheckSession` and frees the WASM session in a `finally` block.
- When `includeImage` is enabled, `runJevSmokeTest` generates a valid 280×280 solid-red RGB PNG using Web Streams `CompressionStream("deflate")` and verifies claims against `swatch.png` in a second `WasmCheckSession`.
- `runJevBatch` invokes `ai.run` using `typesafe/jev` by default, optionally deletes `body.model` when `stripBodyModel` is true, and forwards non-empty batch headers via `extraHeaders`.

<!--
```brief
(claim "src/wasm.ts initializes the precompiled wasm module synchronously once via initSync"
  (witness "../../src/wasm.ts"))

(claim "runJevSmokeTest runs a multi-brief text smoke session over src/server.ts with a duplicated claim and a contradicted claim, freeing the session in a finally block"
  (witness "../../src/smoke.ts"))

(claim "When includeImage is true, runJevSmokeTest generates a 280x280 solid-red PNG with CompressionStream deflate and checks claims against swatch.png"
  (witness "../../src/smoke.ts"))

(claim "runJevBatch defaults to typesafe/jev, optionally deletes body.model, and passes non-empty batch headers via extraHeaders"
  (witness "../../src/jev.ts"))
```
-->

## Gotchas & boundaries

- Workers AI (`binding = "AI"`) runs remotely (`remote = true` in `wrangler.toml`) even during local `wrangler dev`, so `/smoke/jev` requires Cloudflare authentication (`wrangler login` or API token) and incurs Workers AI usage.
- Uncaught errors inside `/smoke/jev` are returned as HTTP `500` JSON with `{ ok: false, error, stack }`.

<!--
```brief
(claim "wrangler.toml configures the AI binding with remote = true"
  (witness "../../wrangler.toml"))

(claim "In src/index.ts, errors thrown by runJevSmokeTest are caught and returned as HTTP 500 JSON with ok false"
  (witness "../../src/index.ts"))
```
-->
