import { putContentAddressedBlob } from "./blobs";
import type { GroundedDomainDO } from "./domain-do";
import type { Env, WorkerExports } from "./env";
import { ensureFreshUrlWitnesses, ensureUrlWitnesses, extractCitedUrls } from "./fetch-witness";
import { normalizeBriefPath } from "./paths";
import { filterWitnessLines } from "./search";
import { BUNDLED_SKILLS, findSkill, findSkillByUri } from "./skills";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = "2025-03-26";

const WRITE_MCP_TOOLS = new Set(["publish", "put_witness", "delete_brief", "delete_witness"]);

const TETHER_SKILL_NOTE =
  "Note: You are running over the tether MCP server. Substitute `put_witness` + `publish` / `about` / `get_brief` for local `autoground check` CLI commands.";

function buildInstructions(defaultTether?: string, origin?: string): string {
  const tetherLine = defaultTether
    ? `This endpoint is pre-bound and pinned to tether "${defaultTether}" (you may omit the \`tether\` argument on tool calls).\n\n`
    : "";
  const webhookPath = defaultTether
    ? `/tethers/${encodeURIComponent(defaultTether)}/webhooks/github`
    : "/tethers/<tether>/webhooks/github";
  const webhookUrl = origin ? `${origin}${webhookPath}` : webhookPath;
  return `${tetherLine}You are connected to **tether (⊩)** — an associative, always-fresh, self-verifying hypertext layer grounded by \`autoground\`.

A tether stores two kinds of objects in one unified path namespace: **witnesses** (raw ground-truth files, diffs, screenshots, Markdown docs, or public \`https://\` URLs) and **briefs** (pure \`.brief\` S-expressions at extensionless paths like \`release/notes\` or \`architecture/auth\`). Reading a brief via \`get_brief\` returns its live verbalized Markdown along with its path, and any brief can cite another brief directly via \`(witness "release/notes")\`.

### Core workflow
1. **Discover & query what is already known (always fresh):**
   - Full-text search across live-verified claims, explicit assumptions, brief paths, namespaces, and cited witness URIs with \`search(query, kind?, path_prefix?, limit?)\`.
   - Retrieve derived context for one or many witnesses or briefs with \`about(uri?, prefix?, uris?, prefixes?)\` — pass \`uris: [...]\` (e.g. file paths or brief paths) to fetch all verified claims, assumptions (including inherited assumptions), and drifted briefs citing that set in one call, or call \`about()\` with no arguments for the whole tether.
   - Browse the brief directory hierarchy with \`list_briefs(path_prefix?, recursive?)\` (includes each brief's cited \`edges\`), read a brief's verbalized Markdown and backlinks with \`get_brief(path)\` (pass \`include_source: true\` when you need raw \`.brief\` source for CAS editing), or inspect stored witnesses with \`list_witnesses\` and \`get_witness(uri, query?)\`.
   - Whenever a witness or upstream brief changes, downstream briefs are transitively marked dirty and automatically re-verified in topological order on the next read (coalesced single-flight across concurrent readers) — there is no manual recheck step.
2. **Provide evidence (or cite URLs / other briefs directly):**
   - Public \`https://\` URLs and GitHub blob URLs (\`https://github.com/owner/repo/blob/ref/path\`) cited in \`(witness "https://...")\` are fetched automatically into content-addressed R2 on \`publish\` and revalidated automatically on reads after a 5-minute TTL using conditional HTTP requests (\`If-None-Match\` / \`If-Modified-Since\`).
   - For local/private files or Markdown docs not reachable over HTTPS, ingest them first with \`put_witness(uri, content)\`.
   - To build on another brief's verified claims, cite its path directly in \`(witness "release/notes")\` — tether feeds its deterministic verified Markdown projection (omitting any drifted claims) to Jev, tracks bi-directional backlinks, rejects cycles, and rolls up inherited assumptions automatically.
3. **Publish & update with CAS:** Briefs are pure \`.brief\` source addressed by hierarchical extensionless \`path\` (like \`release/notes\` or \`architecture/auth\` — omit \`.brief\` / \`.md\` suffixes). Call \`publish(path, source, expected_sha256?)\`.
   - Creating a new brief at \`path\`: omit \`expected_sha256\`.
   - Updating an existing brief at \`path\`: read it with \`get_brief(path, include_source: true)\` and pass its current \`brief.content_sha256\` as \`expected_sha256\`. Missing or stale \`expected_sha256\` returns a tool error (\`isError: true\`, HTTP 409 on REST) with \`actual_sha256\` so concurrent writers never clobber each other.
   - Brief and witness paths share one namespace within a tether: colliding with an existing witness (or brief) returns HTTP 409.
   - If all claims verify (\`verdict: "true"\`), the brief and its bi-directional edges are indexed.
   - If any claim fails (\`isError: true\`, HTTP 422 on REST), nothing is mutated and the structured \`failures\` trace is returned — tighten or decompose the failing claims (or record uncheckable premises as \`(assume ...)\`) and retry. Resolved sub-claims are cached in \`oracle_cache\` so retries are cheap.
4. **Clean up:** Use \`delete_brief(path)\` or \`delete_witness(uri)\` to remove briefs or witnesses (deleting either transitively dirties any downstream citing briefs).

### GitHub push webhook (for instant repo invalidation)
For GitHub repos you control, you can wire a GitHub \`push\` webhook (\`application/json\`) to \`${webhookUrl}\` instead of waiting for the 5-minute URL TTL:
- On push, tether intersects added/modified/removed commit paths against tracked witnesses (matching either bare repo-relative paths like \`src/server.ts\` or GitHub blob/raw URLs), fetches changed files into R2, deletes removed witnesses, and cheaply dirties affected downstream briefs transitively for lazy read-repair on the next read.
- When \`GITHUB_WEBHOOK_SECRET\` is configured on the Worker, tether verifies GitHub's \`X-Hub-Signature-256\` HMAC header (without requiring \`AUTH_TOKEN\`). For private repos, also configure \`GITHUB_TOKEN\` on the Worker.

### Minimal \`.brief\` syntax
\`\`\`brief
(name Server)
(assume "External SLA requires < 10s timeout")
(claim "Server listens on port 8787"
  (witness "src/server.ts"))
(claim "Server starts cleanly"
  (and
    "Server listens on port 8787"
    (claim "Health endpoint returns ok true"
      (witness "src/server.ts"))))
\`\`\`
- Keep leaf claims short and atomic (one concrete fact per claim).
- Never use backticks inside readings or string arguments.
- Witness paths must match either an ingested witness URI, a public \`https://\` URL, or another published brief's extensionless path (e.g. \`(witness "release/notes")\`).
- Markdown documents with prose should be stored as witnesses (via \`put_witness\`) and grounded by a pure \`.brief\` rather than embedded \`\`\`brief fences.

### Bundled \`autoground\` skills
Full reference docs and methodology guides are bundled on this server (\`brief-language\`, \`brief\`, \`verify\`, \`link\`, \`create-grounded-feature-map\`, \`ground-feature-map\`, \`briefmode\`).
Read them via MCP resources (\`tether://skills/<name>\`), MCP prompts, or the \`read_skill(name)\` tool — start with \`brief-language\` if you need namespaces, \`term\`, \`sense\`, \`detail\`, \`define\`, \`certify\`, or \`ground\`.
When following those guides over tether MCP, substitute \`put_witness\` + \`publish\` / \`about\` / \`get_brief\` for local \`autoground check\` CLI commands.`;
}

function getTetherStub(ctx: ExecutionContext, tether: string): DurableObjectStub<GroundedDomainDO> {
  const ns = (ctx as unknown as { exports: WorkerExports }).exports.GroundedDomainDO;
  return ns.get(ns.idFromName(tether));
}

function rpcResult(id: string | number | null | undefined, result: unknown): Response {
  return Response.json({ jsonrpc: "2.0", id: id ?? null, result });
}

function rpcError(
  id: string | number | null | undefined,
  code: number,
  message: string,
  data?: unknown,
): Response {
  return Response.json({
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data !== undefined ? { data } : {}) },
  });
}

function toolDefinitions(defaultTether?: string, readonly = false) {
  const tetherProp = {
    type: "string",
    description: defaultTether
      ? `Target tether name (defaults to "${defaultTether}").`
      : "Target tether name.",
  };
  const reqTether = defaultTether ? [] : ["tether"];
  const skillNames = BUNDLED_SKILLS.map((s) => s.name);

  const allTools = [
    {
      name: "publish",
      description:
        'Verify and publish a pure .brief at a hierarchical extensionless path (e.g. release/notes or architecture/auth) with CAS protection. Omit expected_sha256 to create a new brief; when updating an existing path, pass its current content_sha256 (from get_brief) as expected_sha256 or receive an error (isError: true with actual_sha256; HTTP 409 on REST). Public https:// and GitHub blob URLs in (witness "https://...") are auto-fetched, local files are ingested via put_witness, and other published briefs can be cited directly by path via (witness "release/notes"). If any claim fails, nothing is mutated and the structured failure trace is returned. Example:\n(assume "External SLA < 10s")\n(claim "Server listens on port 8787" (witness "https://github.com/org/repo/blob/main/src/server.ts"))\n(Call read_skill("brief-language") for full syntax; never use backticks in readings.)',
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          path: {
            type: "string",
            description:
              "Hierarchical extensionless relative brief path within the tether (e.g. release/notes or architecture/auth — omit .brief / .md suffixes).",
          },
          source: { type: "string", description: "Raw pure .brief source content." },
          expected_sha256: {
            type: "string",
            description:
              "Required when updating an existing brief (CAS): must match the brief's current content_sha256 from get_brief. Omit when creating a new brief.",
          },
          model: { type: "string", description: "Optional Workers AI Jev model id override." },
        },
        required: [...reqTether, "path", "source"],
      },
    },
    {
      name: "about",
      description:
        "Query live grounded context about one or more witness URIs or brief paths and/or path prefixes (or call with no filters for the entire tether). Pass `uris` (e.g. file paths or brief paths) to fetch all derived verified claims, explicit/inherited `(assume ...)` statements, and drifted briefs citing that set in one call. Automatically repairs dirty briefs in topological order first.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          uri: {
            type: "string",
            description: "Single exact witness URI or brief path (e.g. src/server.ts or release/notes).",
          },
          prefix: { type: "string", description: "Single witness/brief path prefix (e.g. src/auth)." },
          uris: {
            type: "array",
            items: { type: "string" },
            description:
              "Batch of exact witness URIs or brief paths to look up derived context for in one call.",
          },
          prefixes: {
            type: "array",
            items: { type: "string" },
            description: "Batch of witness/brief path prefixes to look up derived context for in one call.",
          },
        },
        required: [...reqTether],
      },
    },
    {
      name: "search",
      description:
        "Full-text BM25 search (SQLite FTS5 with Porter stemming) over live-verified claims, explicit assumptions, brief paths, namespaces, and cited witness URIs. Automatically repairs dirty briefs before searching so drifted claims never leak as verified. Supports quoted phrases, prefix wildcards (e.g. invar*), and uppercase OR / NOT.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          query: {
            type: "string",
            description: 'Search query (e.g. "database kernel", sovereign-iam, invar* OR trajectory).',
          },
          kind: {
            type: "string",
            enum: ["all", "claim", "assumption"],
            description: "Filter hits to verified claims, explicit assumptions, or all (default all).",
          },
          path_prefix: {
            type: "string",
            description: "Optional brief directory prefix filter (e.g. opportunities/).",
          },
          limit: {
            type: "number",
            description: "Maximum number of ranked hits to return (1-100, default 20).",
          },
        },
        required: [...reqTether, "query"],
      },
    },
    {
      name: "put_witness",
      description:
        "Ingest a text witness into content-addressed R2 storage and update its pointer in the tether. Rejects paths already occupied by a brief (409). If content changed, downstream citing briefs are transitively marked dirty for lazy topological read-repair.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          uri: { type: "string", description: "Witness URI or repo-relative path." },
          content: { type: "string", description: "UTF-8 witness text." },
          content_type: { type: "string", description: "Optional MIME type." },
          etag: { type: "string", description: "Optional ETag or commit SHA." },
        },
        required: [...reqTether, "uri", "content"],
      },
    },
    {
      name: "list_briefs",
      description:
        "Browse briefs in the tether as a directory hierarchy (via path_prefix and recursive=false returning immediate briefs + child directories) or reverse-lookup briefs citing a witness_uri / witness_prefix (including another brief's path). Returns live verdict and drift state.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          path_prefix: {
            type: "string",
            description: "Filter briefs under a directory prefix (e.g. architecture/ or release/).",
          },
          recursive: {
            type: "boolean",
            description:
              "Include briefs in nested subdirectories (default true). Set false for ls-style single-directory browsing.",
          },
          witness_uri: {
            type: "string",
            description: "Filter to briefs citing this exact witness URI or brief path.",
          },
          witness_prefix: {
            type: "string",
            description: "Filter to briefs citing witnesses or briefs under this prefix.",
          },
        },
        required: [...reqTether],
      },
    },
    {
      name: "get_brief",
      description:
        "Read a brief's live verbalized Markdown (including stale banner if drifted, verified/drifted claims, own and inherited assumptions, and incoming backlinks), metadata (including path and content_sha256 for CAS updates), and cited edges. Pass include_source: true when you need the raw editable .brief S-expression source for CAS updates via publish.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          path: {
            type: "string",
            description: "Extensionless brief path to read (e.g. release/notes or architecture/auth).",
          },
          include_source: {
            type: "boolean",
            description:
              "Include the raw editable .brief source from R2 (default false; set true when preparing a CAS update via publish).",
          },
          include_report: {
            type: "boolean",
            description: "Include the full latest verification report JSON (default false).",
          },
        },
        required: [...reqTether, "path"],
      },
    },
    {
      name: "delete_brief",
      description:
        "Delete a brief and its bi-directional edges from the tether, transitively dirtying any downstream briefs that cited it (immutable R2 blobs and check history are retained).",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          path: { type: "string", description: "Extensionless brief path to delete." },
        },
        required: [...reqTether, "path"],
      },
    },
    {
      name: "list_witnesses",
      description: "List witness URIs stored in the tether, optionally filtered by path prefix.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          prefix: { type: "string", description: "Filter to witnesses starting with this prefix." },
        },
        required: [...reqTether],
      },
    },
    {
      name: "get_witness",
      description:
        "Read a stored witness's metadata, citing briefs, and live content directly from R2 (UTF-8 text or image). Optionally pass `query` to extract only matching lines with surrounding context from large text witnesses.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          uri: { type: "string", description: "Exact witness URI to read." },
          query: {
            type: "string",
            description:
              "Optional case-insensitive keyword filter to return only matching line blocks (+/- 2 lines) from text witnesses.",
          },
          max_bytes: {
            type: "number",
            description: "Maximum UTF-8 bytes of witness content to return (default 65536, max 262144).",
          },
        },
        required: [...reqTether, "uri"],
      },
    },
    {
      name: "delete_witness",
      description:
        "Delete a witness pointer from the tether (automatically dirties any downstream citing briefs transitively).",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
          uri: { type: "string", description: "Exact witness URI to delete." },
        },
        required: [...reqTether, "uri"],
      },
    },
    {
      name: "status",
      description:
        "Get tether counts (briefs, edges, witnesses, checks, oracle_cache) and latest verdict breakdown.",
      inputSchema: {
        type: "object",
        properties: {
          tether: tetherProp,
        },
        required: [...reqTether],
      },
    },
    {
      name: "read_skill",
      description:
        "Read a bundled autoground skill or language reference (start with brief-language for full .brief syntax).",
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            enum: skillNames,
            description: "Skill name to read.",
          },
        },
        required: ["name"],
      },
    },
  ];
  return readonly ? allTools.filter((t) => !WRITE_MCP_TOOLS.has(t.name)) : allTools;
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  defaultTether?: string,
  readonly = false,
): Promise<{
  content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: string }>;
  isError?: boolean;
}> {
  if (readonly && WRITE_MCP_TOOLS.has(name)) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: "forbidden: token is read-only" }) }],
    };
  }
  if (name === "read_skill") {
    const skillName = typeof args.name === "string" ? args.name : "";
    const skill = findSkill(skillName);
    if (!skill) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error: `unknown skill: ${skillName}`,
              available: BUNDLED_SKILLS.map((s) => s.name),
            }),
          },
        ],
      };
    }
    const text = skill.isWorkflow ? `${TETHER_SKILL_NOTE}\n\n${skill.content}` : skill.content;
    return { content: [{ type: "text", text }] };
  }

  const requestedTether = typeof args.tether === "string" ? args.tether.trim() : "";
  if (defaultTether && requestedTether && requestedTether !== defaultTether) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: `this endpoint is pinned to tether "${defaultTether}"`,
          }),
        },
      ],
    };
  }
  const tether = defaultTether ?? requestedTether;
  if (!tether) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: "`tether` is required" }) }],
    };
  }
  const stub = getTetherStub(ctx, tether);

  if (name === "publish") {
    const rawPath = args.path;
    const source = args.source;
    if (args.is_markdown === true) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              error:
                "Markdown briefs with brief fences are not supported; publish pure .brief source at an extensionless path",
            }),
          },
        ],
      };
    }
    if (typeof rawPath !== "string" || !rawPath || typeof source !== "string") {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`path` and `source` are required" }) }],
      };
    }
    let briefPath: string;
    try {
      briefPath = normalizeBriefPath(rawPath);
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          },
        ],
      };
    }
    const citedUrls = extractCitedUrls(source);
    if (citedUrls.length > 0) {
      await ensureUrlWitnesses(tether, citedUrls, env, stub);
    }
    const stored = await putContentAddressedBlob(
      env.BLOBS,
      tether,
      new TextEncoder().encode(source),
      "text/plain; charset=utf-8",
    );
    const resp = await stub.fetch(
      new Request("https://tether.internal/briefs/publish", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tether-hash": stored.tether_hash,
        },
        body: JSON.stringify({
          path: briefPath,
          r2_key: stored.r2_key,
          content_sha256: stored.content_sha256,
          expected_sha256: typeof args.expected_sha256 === "string" ? args.expected_sha256 : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
          deduplicated: stored.deduplicated,
        }),
      }),
    );
    const text = await resp.text();
    return {
      isError: !resp.ok,
      content: [{ type: "text", text }],
    };
  }

  if (name === "about") {
    const uris = [
      ...(typeof args.uri === "string" && args.uri.trim() ? [args.uri.trim()] : []),
      ...(Array.isArray(args.uris)
        ? args.uris
            .filter((u): u is string => typeof u === "string" && Boolean(u.trim()))
            .map((u) => u.trim())
        : []),
    ];
    const prefixes = [
      ...(typeof args.prefix === "string" && args.prefix.trim() ? [args.prefix.trim()] : []),
      ...(Array.isArray(args.prefixes)
        ? args.prefixes
            .filter((p): p is string => typeof p === "string" && Boolean(p.trim()))
            .map((p) => p.trim())
        : []),
    ];
    const uniqueUris = [...new Set(uris)];
    const uniquePrefixes = [...new Set(prefixes)];

    await ensureFreshUrlWitnesses(tether, env, stub, {
      ...(uniqueUris.length === 1 ? { witness_uri: uniqueUris[0] } : {}),
      ...(uniqueUris.length > 1 ? { uris: uniqueUris } : {}),
      ...(uniquePrefixes.length === 1 ? { witness_prefix: uniquePrefixes[0] } : {}),
      ...(uniquePrefixes.length > 1 ? { witness_prefixes: uniquePrefixes } : {}),
    });

    const resp =
      uniqueUris.length > 1 || uniquePrefixes.length > 1
        ? await stub.fetch(
            new Request("https://tether.internal/about", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                ...(uniqueUris.length > 0 ? { uris: uniqueUris } : {}),
                ...(uniquePrefixes.length > 0 ? { prefixes: uniquePrefixes } : {}),
              }),
            }),
          )
        : await (() => {
            const u = new URL("https://tether.internal/about");
            if (uniqueUris[0]) u.searchParams.set("uri", uniqueUris[0]);
            if (uniquePrefixes[0]) u.searchParams.set("prefix", uniquePrefixes[0]);
            return stub.fetch(new Request(u.toString(), { method: "GET" }));
          })();

    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "search") {
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (!query) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`query` is required" }) }],
      };
    }
    const pathPrefix =
      typeof args.path_prefix === "string" && args.path_prefix.trim() ? args.path_prefix.trim() : undefined;
    await ensureFreshUrlWitnesses(tether, env, stub, {
      ...(pathPrefix ? { path_prefix: pathPrefix } : {}),
    });
    const u = new URL("https://tether.internal/search");
    u.searchParams.set("q", query);
    if (typeof args.kind === "string" && args.kind) u.searchParams.set("kind", args.kind);
    if (pathPrefix) u.searchParams.set("path_prefix", pathPrefix);
    if (typeof args.limit === "number" && Number.isFinite(args.limit)) {
      u.searchParams.set("limit", String(Math.trunc(args.limit)));
    }
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "put_witness") {
    const uri = args.uri;
    const content = args.content;
    if (typeof uri !== "string" || !uri || typeof content !== "string") {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`uri` and `content` are required" }) }],
      };
    }
    const mime = typeof args.content_type === "string" ? args.content_type : "text/plain; charset=utf-8";
    const stored = await putContentAddressedBlob(env.BLOBS, tether, new TextEncoder().encode(content), mime);
    const resp = await stub.fetch(
      new Request("https://tether.internal/witnesses/commit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tether-hash": stored.tether_hash,
        },
        body: JSON.stringify({
          uri,
          r2_key: stored.r2_key,
          content_sha256: stored.content_sha256,
          byte_length: stored.byte_length,
          content_type: mime,
          etag: typeof args.etag === "string" ? args.etag : null,
          deduplicated: stored.deduplicated,
        }),
      }),
    );
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "list_briefs") {
    const witnessUri =
      typeof args.witness_uri === "string" && args.witness_uri ? args.witness_uri : undefined;
    const witnessPrefix =
      typeof args.witness_prefix === "string" && args.witness_prefix ? args.witness_prefix : undefined;
    const pathPrefix =
      typeof args.path_prefix === "string" && args.path_prefix ? args.path_prefix : undefined;
    const recursive = args.recursive !== false;
    await ensureFreshUrlWitnesses(tether, env, stub, {
      witness_uri: witnessUri,
      witness_prefix: witnessPrefix,
      path_prefix: pathPrefix,
    });
    const u = new URL("https://tether.internal/briefs");
    if (witnessUri) u.searchParams.set("witness_uri", witnessUri);
    if (witnessPrefix) u.searchParams.set("witness_prefix", witnessPrefix);
    if (pathPrefix) u.searchParams.set("path_prefix", pathPrefix);
    if (!recursive) u.searchParams.set("recursive", "false");
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    if (!resp.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: await resp.text() }],
      };
    }
    const data = (await resp.json()) as {
      path_prefix?: string;
      recursive: boolean;
      directories: string[];
      briefs: Array<Record<string, unknown>>;
    };
    const compactBriefs = data.briefs.map((b) => ({
      path: b.path,
      namespace: b.namespace,
      content_sha256: b.content_sha256,
      claim_count: b.claim_count,
      verified_claims: b.verified_claims,
      verdict: b.verdict,
      drifted: b.drifted,
      dirty: b.dirty,
      edges: b.edges ?? [],
      checked_at: b.checked_at,
      updated_at: b.updated_at,
    }));
    return {
      isError: false,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...(data.path_prefix ? { path_prefix: data.path_prefix } : {}),
            recursive: data.recursive,
            directories: data.directories,
            briefs: compactBriefs,
          }),
        },
      ],
    };
  }

  if (name === "get_brief") {
    const rawPath = args.path;
    if (typeof rawPath !== "string" || !rawPath) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`path` is required" }) }],
      };
    }
    let briefPath: string;
    try {
      briefPath = normalizeBriefPath(rawPath);
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          },
        ],
      };
    }
    await ensureFreshUrlWitnesses(tether, env, stub, { brief_path: briefPath });
    const includes: string[] = [];
    if (args.include_source === true) includes.push("source");
    if (args.include_report === true) includes.push("report");
    const encodedPath = briefPath.split("/").map(encodeURIComponent).join("/");
    const u = new URL(`https://tether.internal/briefs/${encodedPath}`);
    if (includes.length > 0) {
      u.searchParams.set("include", includes.join(","));
    }
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    if (!resp.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: await resp.text() }],
      };
    }
    const data = (await resp.json()) as {
      brief: Record<string, unknown>;
      markdown: string;
      edges: string[];
      citing_briefs: string[];
      inherited_assumptions: Array<{ text: string; from_brief: string }>;
      latest_check: Record<string, unknown> | null;
      source?: string;
    };
    const b = data.brief;
    return {
      isError: false,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            brief: {
              path: b.path,
              namespace: b.namespace,
              content_sha256: b.content_sha256,
              claim_count: b.claim_count,
              verdict: b.verdict,
              drifted: b.drifted,
              dirty: b.dirty,
              updated_at: b.updated_at,
            },
            markdown: data.markdown,
            edges: data.edges,
            citing_briefs: data.citing_briefs,
            inherited_assumptions: data.inherited_assumptions,
            latest_check: data.latest_check,
            ...(data.source !== undefined ? { source: data.source } : {}),
          }),
        },
      ],
    };
  }

  if (name === "delete_brief") {
    const rawPath = args.path;
    if (typeof rawPath !== "string" || !rawPath) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`path` is required" }) }],
      };
    }
    let briefPath: string;
    try {
      briefPath = normalizeBriefPath(rawPath);
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          },
        ],
      };
    }
    const encodedPath = briefPath.split("/").map(encodeURIComponent).join("/");
    const resp = await stub.fetch(
      new Request(`https://tether.internal/briefs/${encodedPath}`, { method: "DELETE" }),
    );
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "list_witnesses") {
    const u = new URL("https://tether.internal/witnesses");
    if (typeof args.prefix === "string" && args.prefix) u.searchParams.set("prefix", args.prefix);
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    if (!resp.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: await resp.text() }],
      };
    }
    const data = (await resp.json()) as { witnesses: Array<Record<string, unknown>> };
    const compact = data.witnesses.map((w) => ({
      uri: w.uri,
      content_type: w.content_type,
      byte_length: w.byte_length,
      content_sha256: w.content_sha256,
      etag: w.etag,
      checked_at: w.checked_at,
      updated_at: w.updated_at,
    }));
    return {
      isError: false,
      content: [{ type: "text", text: JSON.stringify({ witnesses: compact }) }],
    };
  }

  if (name === "get_witness") {
    const uri = typeof args.uri === "string" ? args.uri.trim() : "";
    if (!uri) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`uri` is required" }) }],
      };
    }
    await ensureFreshUrlWitnesses(tether, env, stub, { witness_uri: uri });
    const metaResp = await stub.fetch(
      new Request(`https://tether.internal/witnesses?uri=${encodeURIComponent(uri)}`, {
        method: "GET",
      }),
    );
    if (!metaResp.ok) {
      return {
        isError: true,
        content: [{ type: "text", text: await metaResp.text() }],
      };
    }
    const meta = (await metaResp.json()) as {
      witness: {
        uri: string;
        r2_key: string;
        content_sha256: string;
        byte_length: number;
        content_type: string;
        etag: string | null;
        checked_at: number;
        updated_at: number;
      };
      citing_briefs: Array<string | { path: string }>;
    };
    const obj = await env.BLOBS.get(meta.witness.r2_key);
    if (!obj) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: `blob missing for witness ${uri}` }) }],
      };
    }

    const contentType = meta.witness.content_type || "application/octet-stream";
    const citingBriefPaths = (meta.citing_briefs ?? []).map((b) => (typeof b === "string" ? b : b.path));
    const baseMeta = {
      uri: meta.witness.uri,
      content_type: contentType,
      byte_length: meta.witness.byte_length,
      content_sha256: meta.witness.content_sha256,
      etag: meta.witness.etag,
      checked_at: meta.witness.checked_at,
      citing_briefs: citingBriefPaths,
    };

    if (contentType.startsWith("image/")) {
      const buf = new Uint8Array(await obj.arrayBuffer());
      let bin = "";
      const chunkSize = 0x8000;
      for (let i = 0; i < buf.length; i += chunkSize) {
        bin += String.fromCharCode(...buf.subarray(i, i + chunkSize));
      }
      return {
        isError: false,
        content: [
          { type: "text", text: JSON.stringify(baseMeta) },
          { type: "image", data: btoa(bin), mimeType: contentType },
        ],
      };
    }

    const isLikelyText =
      contentType.startsWith("text/") ||
      contentType.includes("json") ||
      contentType.includes("xml") ||
      contentType.includes("javascript") ||
      contentType.includes("typescript") ||
      contentType.includes("yaml") ||
      contentType.includes("toml");

    if (!isLikelyText && meta.witness.byte_length > 262_144) {
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ...baseMeta,
              binary: true,
              note: "Binary witness exceeds inline text limit; fetch via REST GET /tethers/:tether/witnesses?uri=...&include=blob.",
            }),
          },
        ],
      };
    }

    const rawText = await obj.text();
    const query = typeof args.query === "string" ? args.query.trim() : "";
    if (query) {
      const filtered = filterWitnessLines(rawText, query);
      return {
        isError: false,
        content: [
          {
            type: "text",
            text: JSON.stringify({
              ...baseMeta,
              query,
              matched_lines: filtered.matched_lines,
              total_lines: filtered.total_lines,
              truncated: filtered.truncated,
              excerpt: filtered.excerpt,
            }),
          },
        ],
      };
    }

    const maxBytesRaw =
      typeof args.max_bytes === "number" && Number.isFinite(args.max_bytes)
        ? Math.trunc(args.max_bytes)
        : 65_536;
    const maxBytes = Math.min(Math.max(maxBytesRaw, 1024), 262_144);
    const truncated = rawText.length > maxBytes;
    return {
      isError: false,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            ...baseMeta,
            truncated,
            content: truncated ? rawText.slice(0, maxBytes) : rawText,
          }),
        },
      ],
    };
  }

  if (name === "delete_witness") {
    const uri = args.uri;
    if (typeof uri !== "string" || !uri) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`uri` is required" }) }],
      };
    }
    const resp = await stub.fetch(
      new Request(`https://tether.internal/witnesses?uri=${encodeURIComponent(uri)}`, {
        method: "DELETE",
      }),
    );
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "status") {
    const resp = await stub.fetch(new Request("https://tether.internal/status", { method: "GET" }));
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error: `unknown tool: ${name}` }) }],
  };
}

/**
 * Stateless Streamable HTTP MCP endpoint (JSON-RPC 2.0, protocol 2025-03-26).
 * Supports both global `/mcp` and tether-scoped `/tethers/:tether/mcp`.
 */
export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  defaultTether?: string,
  options?: { readonly?: boolean },
): Promise<Response> {
  const readonly = options?.readonly === true;
  if (request.method !== "POST") {
    return Response.json(
      { error: "MCP endpoint expects POST with JSON-RPC 2.0 payload" },
      { status: 405, headers: { allow: "POST" } },
    );
  }

  let body: JsonRpcRequest;
  try {
    body = (await request.json()) as JsonRpcRequest;
  } catch {
    return rpcError(null, -32700, "Parse error");
  }

  if (body?.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return rpcError(body?.id, -32600, "Invalid Request");
  }

  if (body.method === "notifications/initialized") {
    return new Response(null, { status: 202 });
  }

  if (body.method === "initialize") {
    const origin = new URL(request.url).origin;
    return rpcResult(body.id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      serverInfo: { name: "tether", version: "0.4.0" },
      instructions: buildInstructions(defaultTether, origin),
    });
  }

  if (body.method === "ping") {
    return rpcResult(body.id, {});
  }

  if (body.method === "tools/list") {
    return rpcResult(body.id, { tools: toolDefinitions(defaultTether, readonly) });
  }

  if (body.method === "tools/call") {
    const params = body.params ?? {};
    const toolName = params.name;
    const toolArgs =
      params.arguments && typeof params.arguments === "object"
        ? (params.arguments as Record<string, unknown>)
        : {};
    if (typeof toolName !== "string") {
      return rpcError(body.id, -32602, "Invalid params: `name` is required");
    }
    const result = await callTool(toolName, toolArgs, env, ctx, defaultTether, readonly);
    return rpcResult(body.id, result);
  }

  if (body.method === "resources/list") {
    return rpcResult(body.id, {
      resources: BUNDLED_SKILLS.map((s) => ({
        uri: s.uri,
        name: s.name,
        description: s.description,
        mimeType: "text/markdown",
      })),
    });
  }

  if (body.method === "resources/read") {
    const uri = typeof body.params?.uri === "string" ? body.params.uri : "";
    const skill = findSkillByUri(uri);
    if (!skill) {
      return rpcError(body.id, -32002, `Resource not found: ${uri}`);
    }
    const text = skill.isWorkflow ? `${TETHER_SKILL_NOTE}\n\n${skill.content}` : skill.content;
    return rpcResult(body.id, {
      contents: [
        {
          uri: skill.uri,
          mimeType: "text/markdown",
          text,
        },
      ],
    });
  }

  if (body.method === "prompts/list") {
    return rpcResult(body.id, {
      prompts: BUNDLED_SKILLS.filter((s) => s.isWorkflow).map((s) => ({
        name: s.name,
        description: s.description,
        arguments: [
          {
            name: "instructions",
            description: "Optional target path, scope, or task instructions.",
            required: false,
          },
        ],
      })),
    });
  }

  if (body.method === "prompts/get") {
    const name = typeof body.params?.name === "string" ? body.params.name : "";
    const skill = findSkill(name);
    if (!skill?.isWorkflow) {
      return rpcError(body.id, -32602, `Prompt not found: ${name}`);
    }
    const args =
      body.params?.arguments && typeof body.params.arguments === "object"
        ? (body.params.arguments as Record<string, unknown>)
        : {};
    const extra =
      typeof args.instructions === "string" && args.instructions.trim()
        ? `\n\nUser instructions: ${args.instructions.trim()}`
        : "";
    return rpcResult(body.id, {
      description: skill.description,
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: `${TETHER_SKILL_NOTE}\n\n${skill.content}${extra}`,
          },
        },
      ],
    });
  }

  return rpcError(body.id, -32601, `Method not found: ${body.method}`);
}
