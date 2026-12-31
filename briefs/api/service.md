# Service & Diagnostics

## Sub-features

- **Service health & engine info:** Confirms the Worker isolate is alive and the `autoground` WASM module initializes synchronously, returning compiled engine defaults (`default_model`, `question_budget`, `default_body_bytes`).
- **Live Workers AI smoke test:** Runs an end-to-end verification pass through `WasmCheckSession` → `JevBatcher` → `env.AI.run("typesafe/jev-1.14.0", ...)` → `JevBatch::parse_response` → `Prepared::settle`, covering both multi-brief text claim deduplication/batching and an optional 280×280 PNG image witness.
- **Route discovery fallback:** Unknown paths return HTTP `404` with the list of supported routes.
- **Minimal read-only web UI:** `GET /`, `GET /ui`, and `GET /ui/:tether` serve a lightweight HTML viewer (`src/ui.ts`) for browsing verbalized briefs, proof trees, witnesses, and drifted links, plus a `.zip` export trigger.
- **Zero-dependency `.zip` export:** `GET /tethers/:tether/export` downloads a replayable `.zip` archive (`manifest.json`, `witnesses/...`, `briefs/...`) assembled in the stateless Worker directly from R2 (`src/export.ts`, `src/zip.ts`).
- **Optional bearer authentication:** When `AUTH_TOKEN` or `SCOPED_AUTH_TOKENS` is set, API routes other than `GET /health`, the static UI shell (`GET /`, `GET /ui`, `GET /ui/:tether`), and HMAC-authenticated GitHub webhooks require `Authorization: Bearer <token>` (returning HTTP `401` JSON on mismatch). `AUTH_TOKEN` grants full admin access, while `SCOPED_AUTH_TOKENS` maps individual tokens to allowed tether names (with optional `readonly: true` mode, returning HTTP `403` JSON for disallowed tethers, mutations, or global routes). `GET /health` reports `auth_enabled`.

<!--
```brief
(ns tether.api.service)

(claim "GET /health returns HTTP 200 JSON containing ok true, service tether, auth_enabled, and engine info from getEngineInfo"
  (witness "../../src/index.ts"))

(claim "GET /, GET /ui, and GET /ui/:tether serve the HTML web view from renderWebUi without requiring AUTH_TOKEN"
  (witness "../../src/index.ts" "../../src/ui.ts"))

(claim "GET /tethers/:tether/export dispatches to handleWorkerExportTether to build a zip archive containing manifest.json, witnesses, and briefs from env.BLOBS"
  (witness "../../src/index.ts" "../../src/export.ts"))

(claim "When env.AUTH_TOKEN or env.SCOPED_AUTH_TOKENS is set, src/auth.ts and src/index.ts verify Authorization Bearer using timingSafeEqual on protected API routes, returning HTTP 401 JSON on authentication failure and HTTP 403 JSON when a scoped token accesses disallowed routes, tethers, or write operations"
  (witness "../../src/auth.ts" "../../src/index.ts"))

(claim "engine_info returns JSON with default_model, question_budget, and default_body_bytes"
  (witness "../../wasm/src/lib.rs"))

(claim "Unmatched routes in src/index.ts return HTTP 404 JSON listing supported routes"
  (witness "../../src/index.ts"))
```
-->

## How to reach it

- `GET /health`
- `GET /`, `GET /ui`, `GET /ui/:tether`
- `GET /tethers/:tether/export`
- `GET /smoke/jev` or `POST /smoke/jev`
  - Optional parameters (JSON body on `POST` or query string on `GET`): `model` (defaults to `typesafe/jev-1.14.0`), `stripBodyModel` (`boolean`, defaults to `true`), `includeImage` (`boolean`, defaults to `true`).
- Local CLI runner: `npm run smoke:jev` (`scripts/smoke-jev.mjs`), which starts `cf dev`, waits for `/health`, and POSTs to `/smoke/jev`.

<!--
```brief
(claim "GET or POST /smoke/jev parses optional model, stripBodyModel, and includeImage options and invokes runJevSmokeTest"
  (witness "../../src/index.ts"))

(claim "scripts/smoke-jev.mjs starts cf dev, waits for /health, and POSTs to /smoke/jev"
  (witness "../../scripts/smoke-jev.mjs"))
```
-->

## Behavior & invariants

- `src/wasm.ts` initializes the precompiled `.wasm` module synchronously once per isolate via `initSync({ module: wasmModule })` without performing a runtime `fetch`.
- `runJevSmokeTest` exercises two text briefs over `src/server.ts` (including one duplicated claim across briefs and one contradicted claim) in a single `WasmCheckSession` and frees the WASM session in a `finally` block.
- When `includeImage` is enabled, `runJevSmokeTest` generates a valid 280×280 solid-red RGB PNG using Web Streams `CompressionStream("deflate")` and verifies claims against `swatch.png` in a second `WasmCheckSession`.
- `runJevBatch` invokes `ai.run` using `typesafe/jev-1.14.0` and the `default` AI Gateway by default, strips `body.model` by default, forwards non-empty batch headers via `extraHeaders`, and unwraps Cloudflare's `{ state: "Completed", result }` envelope.

<!--
```brief
(claim "src/wasm.ts initializes the precompiled wasm module synchronously once via initSync"
  (witness "../../src/wasm.ts"))

(claim "runJevSmokeTest runs a multi-brief text smoke session over src/server.ts with a duplicated claim and a contradicted claim, freeing the session in a finally block"
  (witness "../../src/smoke.ts"))

(claim "When includeImage is true, runJevSmokeTest generates a 280x280 solid-red PNG with CompressionStream deflate and checks claims against swatch.png"
  (witness "../../src/smoke.ts"))

(claim "runJevBatch defaults to typesafe/jev-1.14.0 and the default AI Gateway, strips body.model by default, passes non-empty batch headers via extraHeaders, and unwraps the Completed result envelope"
  (witness "../../src/jev.ts"))
```
-->

## Gotchas & boundaries

- Workers AI (`AI` binding) runs remotely (`dev: { remote: true }` in `cloudflare.config.ts`) even during local `cf dev`, so `/smoke/jev` requires Cloudflare authentication (`cf auth login` or API token) and incurs Workers AI usage.
- Uncaught errors inside `/smoke/jev` are returned as HTTP `500` JSON with `{ ok: false, error, stack }`.

<!--
```brief
(claim "cloudflare.config.ts configures the AI binding with remote dev enabled"
  (witness "../../cloudflare.config.ts"))

(claim "In src/index.ts, errors thrown by runJevSmokeTest are caught and returned as HTTP 500 JSON with ok false"
  (witness "../../src/index.ts"))
```
-->
