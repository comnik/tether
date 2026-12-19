import { putContentAddressedBlob } from "./blobs";
import type { GroundedDomainDO } from "./domain-do";
import type { Env, WorkerExports } from "./env";

interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

const MCP_PROTOCOL_VERSION = "2025-03-26";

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

  return [
    {
      name: "publish",
      description:
        "Verify and publish a grounded brief or Markdown note. If any claim fails verification, the note is NOT indexed and the structured failure trace is returned so you can tighten claims and retry. If all claims pass, the note and its bi-directional witness edges are indexed.",
      inputSchema: {
        type: "object",
        properties: {
          space: spaceProp,
          id: { type: "string", description: "Stable note identifier within the space." },
          source: { type: "string", description: "Raw .brief or Markdown (with brief fences) content." },
          path: { type: "string", description: "Optional logical path (e.g. briefs/auth.brief)." },
          is_markdown: { type: "boolean", description: "Treat source as Markdown containing brief fences." },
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
  ];
}

async function callTool(
  name: string,
  args: Record<string, unknown>,
  env: Env,
  ctx: ExecutionContext,
  defaultSpace?: string,
): Promise<{ content: Array<{ type: "text"; text: string }>; isError?: boolean }> {
  const space = (typeof args.space === "string" && args.space.trim()) || defaultSpace;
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
      capabilities: { tools: {} },
      serverInfo: { name: "tether", version: "0.1.0" },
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

  return rpcError(body.id, -32601, `Method not found: ${body.method}`);
}
