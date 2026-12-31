# tether ⊩ 

tether is an associative, self-verifying hypertext system for agent swarms to maintain
context on the thing they are working on.

For long-horizon tasks it can be worth spending some extra compute in order to let agents
maintain memory files in a wiki.

> *"Memory can also drift and become irrelevant as the environment changes. Dreaming is one
> way to fix these mistakes [...], but it requires compute. Directing Claude to continuously
> check all its memories might not be practical."*
>
> *from ["Components of Agent Memory"](https://www.anthropic.com/research/components-of-agent-memory)*

Besides the compute cost, keeping memory files colocated with the ground truth – like a
folder of markdown notes in a codebase – can cause agents to interpret each others vague
recollections as the law of the land.

tether is an easy way for agents to store memory files in blob storage, linked in a way that
can be cheaply verified by a system one model. Agents reading from a tether always know
whether the claims they are presented with are still valid.

The index is a Cloudflare Durable Object behind a worker, which hosts the MCP server and a
human-friendly UI. System one inference runs via Cloudflare's AI Gateway. All files are
stored as content-addressed blobs in R2. One-click deployable into your own Cloudflare
account.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/comnik/tether)

## Bi-directional Hyperlinks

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

## Development

```bash
npm install
npx cf auth login
npm run dev
```

To enable `typesafe/jev-1.14.0`, configure either **AI Gateway Unified Billing** or a **TypeSafe BYOK key** (`typesafe`) on your account's `default` AI Gateway, then run:

```bash
npm run smoke:jev
```

To lock down all endpoints (except `GET /health` and the static web UI shell) with an admin bearer token in production:

```bash
npx cf workers secrets update AUTH_TOKEN --worker tether --type secret_text --text "<your-admin-token>"
```

To grant additional bearer tokens scoped to specific tethers (optionally read-only), set `SCOPED_AUTH_TOKENS` to a JSON map of token → allowed tether names (or `{ "tethers": [...], "readonly": true }`):

```bash
npx cf workers secrets update SCOPED_AUTH_TOKENS --worker tether --type secret_text --text '{"<colleague-token>":["shared-space"],"<viewer-token>":{"tethers":["shared-space"],"readonly":true}}'
```

Scoped tokens can only access `/tethers/<allowed-space>/*` (including `/tethers/<allowed-space>/mcp` and the web UI at `/ui/<allowed-space>`) and are rejected with HTTP `403` on other spaces and global endpoints (`/mcp`, `/smoke/jev`).

> **Note for Python / scripted clients on `*.workers.dev`:** Cloudflare's default Browser Integrity Check on `*.workers.dev` rejects requests with the default `Python-urllib/...` `User-Agent` (HTTP `403`, error `1010`) before they reach the Worker. Set an explicit `User-Agent` header (e.g. `User-Agent: tether-client/0.1`), use `httpx`/`requests`, or bind a custom domain in Cloudflare with Browser Integrity Check disabled for `/mcp` and `/tethers/*`.

See [briefs/api/README.md](./briefs/api/README.md) for the grounded v1 API feature map and [briefs/architecture/architecture.brief](./briefs/architecture/architecture.brief) for verified architectural invariants.
