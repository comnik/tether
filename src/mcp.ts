import { putContentAddressedBlob } from "./blobs";
import type { GroundedDomainDO } from "./domain-do";
import type { Env, WorkerExports } from "./env";
import {
  ensureFreshUrlWitnesses,
  ensureUrlWitnesses,
  extractCitedUrls,
} from "./fetch-witness";
import { normalizeNotePath } from "./paths";
import { BUNDLED_SKILLS, findSkill, findSkillByUri } from "./skills";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = "2025-03-26";

const TETHER_SKILL_NOTE =
  "Note: You are running over the tether MCP server. Substitute `put_witness` + `publish` / `about` / `get_note` for local `autoground check` CLI commands.";

function buildInstructions(defaultSpace?: string, origin?: string): string {
  const spaceLine = defaultSpace
    ? `This endpoint is pre-bound and pinned to space "${defaultSpace}" (you may omit the \`space\` argument on tool calls).\n\n`
    : "";
  const webhookPath = defaultSpace
    ? `/domains/${encodeURIComponent(defaultSpace)}/webhooks/github`
    : "/domains/<space>/webhooks/github";
  const webhookUrl = origin ? `${origin}${webhookPath}` : webhookPath;
  return `${spaceLine}You are connected to **tether (⊩)** — an associative, always-fresh, self-verifying hypertext layer grounded by \`autoground\`.

Every note stored in tether is a \`.brief\` (or Markdown with \`\`\`brief fences) whose claims are machine-checked against cited witness files. Notes that pass verification are indexed bi-directionally so any agent can later query \`about(uri)\` and receive only live, currently-verified claims and explicit \`(assume ...)\` statements.

### Core workflow
1. **Check what is already known (always fresh):** Call \`about(uri)\` or \`about(prefix)\`, browse the note directory hierarchy with \`list_notes(path_prefix?, recursive?)\`, read full source with \`get_note(path)\`, or inspect \`list_witnesses\`. Whenever a witness or upstream namespace changes, downstream notes are cheaply marked dirty and automatically re-verified on the next read (coalesced single-flight across concurrent readers) — there is no manual recheck step.
2. **Provide evidence (or cite URLs directly):** Public \`https://\` URLs and GitHub blob URLs (\`https://github.com/owner/repo/blob/ref/path\`) cited in \`(witness "https://...")\` are fetched automatically into content-addressed R2 on \`publish\` and revalidated automatically on reads after a 5-minute TTL using conditional HTTP requests (\`If-None-Match\` / \`If-Modified-Since\`). For local/private files not reachable over HTTPS, ingest them first with \`put_witness(uri, content)\`.
3. **Publish & update with CAS:** Notes are addressed by hierarchical relative \`path\` (like \`architecture/auth.brief\` or \`notes/deploy.md\`). Call \`publish(path, source, expected_sha256?)\`.
   - Creating a new note at \`path\`: omit \`expected_sha256\`.
   - Updating an existing note at \`path\`: first read it with \`get_note(path)\` and pass its current \`note.content_sha256\` as \`expected_sha256\`. Missing or stale \`expected_sha256\` returns a tool error (\`isError: true\`, HTTP 409 on REST) with \`actual_sha256\` so concurrent writers never clobber each other.
   - If all claims verify (\`verdict: "true"\`), the note and its bi-directional witness edges are indexed.
   - If any claim fails (\`isError: true\`, HTTP 422 on REST), nothing is mutated and the structured \`failures\` trace is returned — tighten or decompose the failing claims (or record uncheckable premises as \`(assume ...)\`) and retry. Resolved sub-claims are cached in \`oracle_cache\` so retries are cheap.
4. **Clean up:** Use \`delete_note(path)\` or \`delete_witness(uri)\` to remove notes or witnesses (deleting a witness automatically dirties any citing notes).

### GitHub push webhook (for instant repo invalidation)
For GitHub repos you control, you can wire a GitHub \`push\` webhook (\`application/json\`) to \`${webhookUrl}\` instead of waiting for the 5-minute URL TTL:
- On push, tether intersects added/modified/removed commit paths against tracked witnesses (matching either bare repo-relative paths like \`src/server.ts\` or GitHub blob/raw URLs), fetches changed files into R2, deletes removed witnesses, and cheaply dirties affected downstream notes for lazy read-repair on the next read.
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
- Witness paths must exactly match URIs ingested via \`put_witness\` (briefs cannot cite \`.brief\` files as witnesses).
- Markdown notes are supported when \`is_markdown: true\` (or \`path\` ends in \`.md\`): only fenced \`\`\`brief blocks are verified (wrap them in \`<!-- ... -->\` to keep rendered Markdown clean).

### Bundled \`autoground\` skills
Full reference docs and methodology guides are bundled on this server (\`brief-language\`, \`brief\`, \`verify\`, \`link\`, \`create-grounded-feature-map\`, \`ground-feature-map\`, \`briefmode\`).
Read them via MCP resources (\`tether://skills/<name>\`), MCP prompts, or the \`read_skill(name)\` tool — start with \`brief-language\` if you need namespaces, \`term\`, \`sense\`, \`detail\`, \`define\`, \`certify\`, or \`ground\`.
When following those guides over tether MCP, substitute \`put_witness\` + \`publish\` / \`about\` / \`get_note\` for local \`autoground check\` CLI commands.`;
}

function getDomainStub(
  ctx: ExecutionContext,
  space: string,
): DurableObjectStub<GroundedDomainDO> {
  const ns = (ctx as unknown as { exports: WorkerExports }).exports.GroundedDomainDO;
  return ns.get(ns.idFromName(space));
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

function toolDefinitions(defaultSpace?: string) {
  const spaceProp = {
    type: "string",
    description: defaultSpace
      ? `Domain/repo space name (defaults to "${defaultSpace}").`
      : "Domain/repo space name.",
  };
  const reqSpace = defaultSpace ? [] : ["space"];
  const skillNames = BUNDLED_SKILLS.map((s) => s.name);

  return [
    {
      name: "publish",
      description:
        'Verify and publish a grounded .brief or Markdown note at a hierarchical path (e.g. architecture/auth.brief or notes/deploy.md) with CAS protection. Omit expected_sha256 to create a new note; when updating an existing path, pass its current content_sha256 (from get_note) as expected_sha256 or receive an error (isError: true with actual_sha256; HTTP 409 on REST). Public https:// and GitHub blob URLs in (witness "https://...") are auto-fetched; for local files call put_witness first. If any claim fails, nothing is mutated and the structured failure trace is returned. Example .brief:\n(assume "External SLA < 10s")\n(claim "Server listens on port 8787" (witness "https://github.com/org/repo/blob/main/src/server.ts"))\n(Call read_skill("brief-language") for full syntax; never use backticks in readings.)',
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          path: {
            type: "string",
            description: "Hierarchical relative note path within the space (e.g. architecture/auth.brief or notes/deploy.md).",
          },
          source: { type: "string", description: "Raw .brief or Markdown (with brief fences) content." },
          expected_sha256: {
            type: "string",
            description:
              "Required when updating an existing note (CAS): must match the note's current content_sha256 from get_note. Omit when creating a new note.",
          },
          is_markdown: { type: "boolean", description: "Treat source as Markdown containing brief fences (defaults to path ending in .md)." },
          model: { type: "string", description: "Optional Workers AI Jev model id override." },
        },
        required: [...reqSpace, "path", "source"],
      },
    },
    {
      name: "about",
      description:
        "Query live grounded knowledge about a witness URI or path prefix. Automatically repairs any dirty notes before returning ONLY currently-verified claims, explicit (assume ...) statements, and any drifted notes.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          uri: { type: "string", description: "Exact witness URI (e.g. src/server.ts)." },
          prefix: { type: "string", description: "Witness path prefix (e.g. src/auth)." },
        },
        required: [...reqSpace],
      },
    },
    {
      name: "put_witness",
      description:
        "Ingest a text witness into content-addressed R2 storage and update its pointer in the space. If content changed, downstream citing notes are automatically marked dirty for lazy read-repair.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          uri: { type: "string", description: "Witness URI or repo-relative path." },
          content: { type: "string", description: "UTF-8 witness text." },
          content_type: { type: "string", description: "Optional MIME type." },
          etag: { type: "string", description: "Optional ETag or commit SHA." },
        },
        required: [...reqSpace, "uri", "content"],
      },
    },
    {
      name: "list_notes",
      description:
        "Browse notes in the space as a directory hierarchy (via path_prefix and recursive=false returning immediate notes + child directories) or reverse-lookup notes citing a witness_uri / witness_prefix. Returns live verdict and drift state.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          path_prefix: {
            type: "string",
            description: "Filter notes under a directory prefix (e.g. architecture/ or notes/deploy/).",
          },
          recursive: {
            type: "boolean",
            description: "Include notes in nested subdirectories (default true). Set false for ls-style single-directory browsing.",
          },
          witness_uri: { type: "string", description: "Filter to notes citing this exact witness URI." },
          witness_prefix: { type: "string", description: "Filter to notes citing witnesses under this prefix." },
        },
        required: [...reqSpace],
      },
    },
    {
      name: "get_note",
      description:
        "Read a note's live verification status, metadata (including content_sha256 for CAS updates), cited witness edges, and full raw .brief or Markdown source.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          path: { type: "string", description: "Note path to read (e.g. architecture/auth.brief)." },
          include_source: {
            type: "boolean",
            description: "Include the full raw note source from R2 (default true).",
          },
          include_report: {
            type: "boolean",
            description: "Include the full latest verification report JSON (default false).",
          },
        },
        required: [...reqSpace, "path"],
      },
    },
    {
      name: "delete_note",
      description:
        "Delete a note and its bi-directional edges from the space (immutable R2 blobs and check history are retained).",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          path: { type: "string", description: "Note path to delete." },
        },
        required: [...reqSpace, "path"],
      },
    },
    {
      name: "list_witnesses",
      description: "List witness URIs stored in the space, optionally filtered by path prefix.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          prefix: { type: "string", description: "Filter to witnesses starting with this prefix." },
        },
        required: [...reqSpace],
      },
    },
    {
      name: "delete_witness",
      description:
        "Delete a witness pointer from the space (automatically dirties any citing notes).",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          uri: { type: "string", description: "Exact witness URI to delete." },
        },
        required: [...reqSpace, "uri"],
      },
    },
    {
      name: "status",
      description: "Get domain counts (notes, edges, witnesses, checks, oracle_cache) and latest verdict breakdown.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
        },
        required: [...reqSpace],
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
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  defaultSpace?: string,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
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

  const requestedSpace = typeof args.space === "string" ? args.space.trim() : "";
  if (defaultSpace && requestedSpace && requestedSpace !== defaultSpace) {
    return {
      isError: true,
      content: [
        {
          type: "text",
          text: JSON.stringify({
            error: `this endpoint is pinned to space "${defaultSpace}"`,
          }),
        },
      ],
    };
  }
  const space = defaultSpace ?? requestedSpace;
  if (!space) {
    return {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ error: "`space` is required" }) }],
    };
  }
  const stub = getDomainStub(ctx, space);

  if (name === "publish") {
    const rawPath = args.path;
    const source = args.source;
    if (typeof rawPath !== "string" || !rawPath || typeof source !== "string") {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`path` and `source` are required" }) }],
      };
    }
    let notePath: string;
    try {
      notePath = normalizeNotePath(rawPath);
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) }],
      };
    }
    const isMarkdown =
      typeof args.is_markdown === "boolean" ? args.is_markdown : notePath.endsWith(".md");
    const citedUrls = extractCitedUrls(source);
    if (citedUrls.length > 0) {
      await ensureUrlWitnesses(space, citedUrls, env, stub);
    }
    const stored = await putContentAddressedBlob(
      env.BLOBS,
      space,
      new TextEncoder().encode(source),
      isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
    );
    const resp = await stub.fetch(
      new Request("https://tether.internal/notes/publish", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tether-space-hash": stored.space_hash,
        },
        body: JSON.stringify({
          path: notePath,
          r2_key: stored.r2_key,
          content_sha256: stored.content_sha256,
          expected_sha256: typeof args.expected_sha256 === "string" ? args.expected_sha256 : undefined,
          is_markdown: isMarkdown,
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
    const uri = typeof args.uri === "string" && args.uri ? args.uri : undefined;
    const prefix = typeof args.prefix === "string" && args.prefix ? args.prefix : undefined;
    await ensureFreshUrlWitnesses(space, env, stub, {
      witness_uri: uri,
      witness_prefix: prefix,
    });
    const u = new URL("https://tether.internal/about");
    if (uri) u.searchParams.set("uri", uri);
    if (prefix) u.searchParams.set("prefix", prefix);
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
    const mime =
      typeof args.content_type === "string" ? args.content_type : "text/plain; charset=utf-8";
    const stored = await putContentAddressedBlob(
      env.BLOBS,
      space,
      new TextEncoder().encode(content),
      mime,
    );
    const resp = await stub.fetch(
      new Request("https://tether.internal/witnesses/commit", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-tether-space-hash": stored.space_hash,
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

  if (name === "list_notes") {
    const witnessUri =
      typeof args.witness_uri === "string" && args.witness_uri ? args.witness_uri : undefined;
    const witnessPrefix =
      typeof args.witness_prefix === "string" && args.witness_prefix
        ? args.witness_prefix
        : undefined;
    const pathPrefix =
      typeof args.path_prefix === "string" && args.path_prefix ? args.path_prefix : undefined;
    const recursive = args.recursive === false ? false : true;
    await ensureFreshUrlWitnesses(space, env, stub, {
      witness_uri: witnessUri,
      witness_prefix: witnessPrefix,
      path_prefix: pathPrefix,
    });
    const u = new URL("https://tether.internal/notes");
    if (witnessUri) u.searchParams.set("witness_uri", witnessUri);
    if (witnessPrefix) u.searchParams.set("witness_prefix", witnessPrefix);
    if (pathPrefix) u.searchParams.set("path_prefix", pathPrefix);
    if (!recursive) u.searchParams.set("recursive", "false");
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "get_note") {
    const rawPath = args.path;
    if (typeof rawPath !== "string" || !rawPath) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`path` is required" }) }],
      };
    }
    let notePath: string;
    try {
      notePath = normalizeNotePath(rawPath);
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) }],
      };
    }
    await ensureFreshUrlWitnesses(space, env, stub, { note_path: notePath });
    const includes: string[] = [];
    if (args.include_source !== false) includes.push("source");
    if (args.include_report === true) includes.push("report");
    const encodedPath = notePath.split("/").map(encodeURIComponent).join("/");
    const u = new URL(`https://tether.internal/notes/${encodedPath}`);
    if (includes.length > 0) {
      u.searchParams.set("include", includes.join(","));
    }
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "delete_note") {
    const rawPath = args.path;
    if (typeof rawPath !== "string" || !rawPath) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`path` is required" }) }],
      };
    }
    let notePath: string;
    try {
      notePath = normalizeNotePath(rawPath);
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }) }],
      };
    }
    const encodedPath = notePath.split("/").map(encodeURIComponent).join("/");
    const resp = await stub.fetch(
      new Request(`https://tether.internal/notes/${encodedPath}`, { method: "DELETE" }),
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
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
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
 * Supports both global `/mcp` and space-scoped `/domains/:space/mcp`.
 */
export async function handleMcpRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
  defaultSpace?: string,
): Promise<Response> {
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

  if (!body || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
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
      serverInfo: { name: "tether", version: "0.1.0" },
      instructions: buildInstructions(defaultSpace, origin),
    });
  }

  if (body.method === "ping") {
    return rpcResult(body.id, {});
  }

  if (body.method === "tools/list") {
    return rpcResult(body.id, { tools: toolDefinitions(defaultSpace) });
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
    const result = await callTool(toolName, toolArgs, env, ctx, defaultSpace);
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
    if (!skill || !skill.isWorkflow) {
      return rpcError(body.id, -32602, `Prompt not found: ${name}`);
    }
    const args =
      body.params?.arguments && typeof body.params.arguments === "object"
        ? (body.params.arguments as Record<string, unknown>)
        : {};
    const extra = typeof args.instructions === "string" && args.instructions.trim()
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
