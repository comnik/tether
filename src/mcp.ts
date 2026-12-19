import { putContentAddressedBlob } from "./blobs";
import type { GroundedDomainDO } from "./domain-do";
import type { Env, WorkerExports } from "./env";
import {
  ensureUrlWitnesses,
  extractCitedUrls,
  refreshTrackedUrlWitnesses,
} from "./fetch-witness";
import { BUNDLED_SKILLS, findSkill, findSkillByUri } from "./skills";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = "2025-03-26";

const TETHER_SKILL_NOTE =
  "Note: You are running over the tether MCP server. Substitute `put_witness` + `publish` / `recheck` for local `autoground check` CLI commands.";

function buildInstructions(defaultSpace?: string): string {
  const spaceLine = defaultSpace
    ? `This endpoint is pre-bound to space "${defaultSpace}" (you may omit the \`space\` argument on tool calls).\n\n`
    : "";
  return `${spaceLine}You are connected to **tether (⊩)** — an associative, self-verifying hypertext layer grounded by \`autoground\`.

Every note stored in tether is a \`.brief\` (or Markdown with \`\`\`brief fences) whose claims are machine-checked against cited witness files. Notes that pass verification are indexed bi-directionally so any agent can later query \`about(uri)\` and receive only currently-verified claims and explicit \`(assume ...)\` statements.

### Core workflow
1. **Check what is already known:** Call \`about(uri)\` or \`about(prefix)\` (or \`list_notes\`, \`get_note(id)\` for full source, or \`list_witnesses\`) before exploring from scratch.
2. **Provide evidence (or cite URLs directly):** Public \`https://\` URLs and GitHub blob URLs (\`https://github.com/owner/repo/blob/ref/path\`) cited in \`(witness "https://...")\` are fetched automatically into content-addressed R2 on \`publish\`. For local/private files not reachable over HTTPS, ingest them first with \`put_witness(uri, content)\`.
3. **Publish (verify-then-index):** Call \`publish(id, source, path?)\`.
   - If all claims verify (\`verdict: "true"\`), the note and its bi-directional witness edges are indexed.
   - If any claim fails (\`isError: true\`, HTTP 422), nothing is indexed and the structured \`failures\` trace is returned — tighten or decompose the failing claims (or record uncheckable premises as \`(assume ...)\`) and retry. Resolved sub-claims are cached in \`oracle_cache\` so retries are cheap.
4. **Detect drift:** When witnesses change, upload updated witnesses via \`put_witness\` and run \`recheck(witness_uri | witness_prefix | note_ids)\`. Drifted notes stop contributing failed claims to \`about(uri)\`.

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
When following those guides over tether MCP, substitute \`put_witness\` + \`publish\` / \`recheck\` for local \`autoground check\` CLI commands.`;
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
        'Verify and publish a grounded .brief or Markdown note. Public https:// and GitHub blob URLs in (witness "https://...") are auto-fetched; for local files call put_witness first. If any claim fails, nothing is indexed and the structured failure trace is returned so you can tighten claims and retry. Example .brief:\n(assume "External SLA < 10s")\n(claim "Server listens on port 8787" (witness "https://github.com/org/repo/blob/main/src/server.ts"))\n(Call read_skill("brief-language") for full syntax; never use backticks in readings.)',
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          id: { type: "string", description: "Stable note identifier within the space." },
          source: { type: "string", description: "Raw .brief or Markdown (with brief fences) content." },
          path: { type: "string", description: "Optional logical path (e.g. briefs/auth.brief)." },
          is_markdown: { type: "boolean", description: "Treat source as Markdown containing brief fences." },
          refresh: { type: "boolean", description: "Force conditional If-None-Match refresh on cited https:// witnesses." },
          model: { type: "string", description: "Optional Workers AI Jev model id override." },
        },
        required: [...reqSpace, "id", "source"],
      },
    },
    {
      name: "about",
      description:
        "Query grounded knowledge about a witness URI or path prefix. Returns ONLY currently-verified claims, explicit (assume ...) statements, and IDs of any citing notes that have drifted.",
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
      name: "recheck",
      description:
        "Re-verify notes in a space through CachingOracle<JevBatcher> and DO SQLite oracle_cache, reporting any verdict drift.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          note_ids: {
            type: "array",
            items: { type: "string" },
            description: "Specific note IDs to recheck.",
          },
          witness_uri: { type: "string", description: "Recheck notes citing this exact witness URI." },
          witness_prefix: { type: "string", description: "Recheck notes citing witnesses under this prefix." },
          refresh: { type: "boolean", description: "Refresh tracked https:// witnesses via If-None-Match before rechecking (default true)." },
          model: { type: "string", description: "Optional Workers AI Jev model id override." },
        },
        required: [...reqSpace],
      },
    },
    {
      name: "put_witness",
      description:
        "Ingest a text witness into content-addressed R2 storage and update its pointer in the space.",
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
        "List notes stored in the space, optionally filtered by exact witness URI or witness path prefix.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          uri: { type: "string", description: "Filter to notes citing this exact witness URI." },
          prefix: { type: "string", description: "Filter to notes citing witnesses under this prefix." },
        },
        required: [...reqSpace],
      },
    },
    {
      name: "get_note",
      description:
        "Read a note's metadata, cited witness edges, latest check summary, and full raw .brief or Markdown source (and optionally the full verification report).",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          id: { type: "string", description: "Note ID to read." },
          include_source: {
            type: "boolean",
            description: "Include the full raw note source from R2 (default true).",
          },
          include_report: {
            type: "boolean",
            description: "Include the full latest verification report JSON (default false).",
          },
        },
        required: [...reqSpace, "id"],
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
    const id = args.id;
    const source = args.source;
    if (typeof id !== "string" || !id || typeof source !== "string") {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`id` and `source` are required" }) }],
      };
    }
    const notePath = typeof args.path === "string" ? args.path : id;
    const isMarkdown =
      typeof args.is_markdown === "boolean" ? args.is_markdown : notePath.endsWith(".md");
    const citedUrls = extractCitedUrls(source);
    if (citedUrls.length > 0) {
      await ensureUrlWitnesses(citedUrls, env, stub, { refresh: Boolean(args.refresh) });
    }
    const stored = await putContentAddressedBlob(
      env.BLOBS,
      new TextEncoder().encode(source),
      isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
    );
    const resp = await stub.fetch(
      new Request("https://tether.internal/notes/publish", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id,
          path: notePath,
          r2_key: stored.r2_key,
          content_sha256: stored.content_sha256,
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
    const u = new URL("https://tether.internal/about");
    if (typeof args.uri === "string" && args.uri) u.searchParams.set("uri", args.uri);
    if (typeof args.prefix === "string" && args.prefix) u.searchParams.set("prefix", args.prefix);
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "recheck") {
    const shouldRefresh = args.refresh !== false;
    if (shouldRefresh) {
      await refreshTrackedUrlWitnesses(env, stub, {
        witness_uri: typeof args.witness_uri === "string" ? args.witness_uri : undefined,
        witness_prefix: typeof args.witness_prefix === "string" ? args.witness_prefix : undefined,
      });
    }
    const resp = await stub.fetch(
      new Request("https://tether.internal/recheck", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          note_ids: Array.isArray(args.note_ids) ? args.note_ids : undefined,
          witness_uri: typeof args.witness_uri === "string" ? args.witness_uri : undefined,
          witness_prefix: typeof args.witness_prefix === "string" ? args.witness_prefix : undefined,
          model: typeof args.model === "string" ? args.model : undefined,
        }),
      }),
    );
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
      new TextEncoder().encode(content),
      mime,
    );
    const resp = await stub.fetch(
      new Request("https://tether.internal/witnesses/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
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
    const u = new URL("https://tether.internal/notes");
    if (typeof args.uri === "string" && args.uri) u.searchParams.set("uri", args.uri);
    if (typeof args.prefix === "string" && args.prefix) u.searchParams.set("prefix", args.prefix);
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
    return {
      isError: !resp.ok,
      content: [{ type: "text", text: await resp.text() }],
    };
  }

  if (name === "get_note") {
    const id = args.id;
    if (typeof id !== "string" || !id) {
      return {
        isError: true,
        content: [{ type: "text", text: JSON.stringify({ error: "`id` is required" }) }],
      };
    }
    const includes: string[] = [];
    if (args.include_source !== false) includes.push("source");
    if (args.include_report === true) includes.push("report");
    const u = new URL(`https://tether.internal/notes/${encodeURIComponent(id)}`);
    if (includes.length > 0) {
      u.searchParams.set("include", includes.join(","));
    }
    const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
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
    return rpcResult(body.id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: {
        tools: {},
        resources: {},
        prompts: {},
      },
      serverInfo: { name: "tether", version: "0.1.0" },
      instructions: buildInstructions(defaultSpace),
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
