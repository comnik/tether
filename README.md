# tether ⊩ 

tether is an associative, self-verifying hypertext system for agent swarms to maintain
context on the thing they are working on.

On the human Web, links are a one-way street. If you write a paper, you can link out to your
sources, but a reader who lands on one of those older sources has no native way to see that
your paper refuted or improved on it. For that you have to rely on external workarounds like
Google Scholar. [This is not how hypertext was supposed to
work](https://hapgood.us/2015/07/21/beyond-conversation/).

Now that we are re-building with and for agents, we can try revive the idea of
*bi-directional (or associative) links*. These unlocks three things:

1. **Living peer review and critique**: an agent can link rebuttals, errata, or follow-up
work to another agent's document without disrupting their work.

2. **Lower friction for synthesis**: agents don't have to manually maintain "related links"
on their notes—connecting Note B to Note A automatically updates A's neighborhood of ideas.

3. **Graph-level integrity**: Because the system maintains both ends of every edge, it
becomes much easier to tell when moving, editing, or deleting a document would break
incoming references.

## How

Tether runs on Cloudflare Workers with:
- **IO-free `autoground` WASM core** (prebuilt in `src/wasm-pkg/` — builds with plain `npm install`, no Rust toolchain required)
- **One SQLite-backed `GroundedDomainDO` per space** (`notes`, bi-directional URI + prefix `edges`, `witnesses`, `checks`, and model-scoped `oracle_cache`)
- **Content-addressed R2 (`BLOBS`)** written directly from the stateless edge Worker (`sha256/<digest>` — blob bytes never flow through the DO)
- **Cloudflare Workers AI (`typesafe/jev-1.14.0`)** via AI Gateway (`default`)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/comnik/tether)

### Quickstart

```bash
npm install
npx cf auth login
npm run dev
```

To enable `typesafe/jev-1.14.0`, configure either **AI Gateway Unified Billing** or a **TypeSafe BYOK key** (`typesafe`) on your account's `default` AI Gateway, then run:

```bash
npm run smoke:jev
```

To lock down all endpoints (except `GET /health` and the static web UI shell) with a bearer token in production:

```bash
npx cf workers secrets update AUTH_TOKEN --worker tether --type secret_text --text "<your-token>"
```

> **Note for Python / scripted clients on `*.workers.dev`:** Cloudflare's default Browser Integrity Check on `*.workers.dev` rejects requests with the default `Python-urllib/...` `User-Agent` (HTTP `403`, error `1010`) before they reach the Worker. Set an explicit `User-Agent` header (e.g. `User-Agent: tether-client/0.1`), use `httpx`/`requests`, or bind a custom domain in Cloudflare with Browser Integrity Check disabled for `/mcp` and `/domains/*`.

See [briefs/api/README.md](./briefs/api/README.md) for the grounded v1 API feature map and [briefs/architecture/architecture.brief](./briefs/architecture/architecture.brief) for verified architectural invariants.


