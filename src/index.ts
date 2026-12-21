import { putContentAddressedBlob, spaceHashHex } from "./blobs";
import { GroundedDomainDO } from "./domain-do";
import type { Env, WorkerExports } from "./env";
import {
  ensureFreshUrlWitnesses,
  ensureUrlWitnesses,
  extractCitedUrls,
} from "./fetch-witness";
import { handleGitHubWebhook } from "./github-webhook";
import { WORKERS_AI_JEV_MODEL } from "./jev";
import { handleMcpRequest } from "./mcp";
import { decodeUrlNotePath, normalizeNotePath } from "./paths";
import { runJevSmokeTest } from "./smoke";
import { renderWebUi } from "./ui";
import { getEngineInfo } from "./wasm";

export { GroundedDomainDO };

function getDomainNamespace(ctx: ExecutionContext): DurableObjectNamespace<GroundedDomainDO> {
  return (ctx as unknown as { exports: WorkerExports }).exports.GroundedDomainDO;
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  if (ab.byteLength !== bb.byteLength) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < ab.byteLength; i++) {
    diff |= ab[i] ^ bb[i];
  }
  return diff === 0;
}

function checkBearerAuth(request: Request, env: Env): Response | null {
  const expected = env.AUTH_TOKEN;
  if (!expected) {
    return null;
  }
  const auth = request.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!auth.startsWith(prefix) || !timingSafeEqual(auth.slice(prefix.length), expected)) {
    return Response.json(
      { error: "unauthorized" },
      { status: 401, headers: { "www-authenticate": "Bearer" } },
    );
  }
  return null;
}

async function handleWorkerPutNote(
  space: string,
  request: Request,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  const body = (await request.json()) as {
    path?: string;
    source?: string;
    expected_sha256?: string | null;
    is_markdown?: boolean;
  };
  if (!body.path || typeof body.source !== "string") {
    return Response.json({ error: "`path` and `source` are required" }, { status: 400 });
  }
  let notePath: string;
  try {
    notePath = normalizeNotePath(body.path);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
  const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
  const bytes = new TextEncoder().encode(body.source);
  const stored = await putContentAddressedBlob(
    env.BLOBS,
    space,
    bytes,
    isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  );

  const commitUrl = new URL(request.url);
  commitUrl.pathname = "/notes/commit";
  return stub.fetch(
    new Request(commitUrl.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tether-space-hash": stored.space_hash,
      },
      body: JSON.stringify({
        path: notePath,
        r2_key: stored.r2_key,
        content_sha256: stored.content_sha256,
        expected_sha256: body.expected_sha256,
        is_markdown: isMarkdown,
        deduplicated: stored.deduplicated,
      }),
    }),
  );
}

async function handleWorkerPublishNote(
  space: string,
  request: Request,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  const body = (await request.json()) as {
    path?: string;
    source?: string;
    expected_sha256?: string | null;
    is_markdown?: boolean;
    model?: string;
  };
  if (!body.path || typeof body.source !== "string") {
    return Response.json({ error: "`path` and `source` are required" }, { status: 400 });
  }
  let notePath: string;
  try {
    notePath = normalizeNotePath(body.path);
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 400 },
    );
  }
  const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");

  // Auto-fetch any cited https:// or GitHub witness URLs in the stateless Worker
  // so URL witnesses work with zero prior put_witness calls and zero blob bytes in the DO.
  const citedUrls = extractCitedUrls(body.source);
  if (citedUrls.length > 0) {
    await ensureUrlWitnesses(space, citedUrls, env, stub);
  }

  const bytes = new TextEncoder().encode(body.source);
  const stored = await putContentAddressedBlob(
    env.BLOBS,
    space,
    bytes,
    isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  );

  const publishUrl = new URL(request.url);
  publishUrl.pathname = "/notes/publish";
  return stub.fetch(
    new Request(publishUrl.toString(), {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-tether-space-hash": stored.space_hash,
      },
      body: JSON.stringify({
        path: notePath,
        r2_key: stored.r2_key,
        content_sha256: stored.content_sha256,
        expected_sha256: body.expected_sha256,
        is_markdown: isMarkdown,
        model: body.model,
        deduplicated: stored.deduplicated,
      }),
    }),
  );
}

async function handleWorkerPutWitness(
  space: string,
  request: Request,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  const contentType = request.headers.get("content-type") ?? "application/octet-stream";
  let uri: string;
  let bytes: Uint8Array;
  let etag: string | null = null;
  let mime = contentType;

  if (contentType.includes("application/json")) {
    const body = (await request.json()) as {
      uri?: string;
      content?: string;
      content_base64?: string;
      etag?: string;
      content_type?: string;
    };
    if (!body.uri) {
      return Response.json({ error: "`uri` is required" }, { status: 400 });
    }
    uri = body.uri;
    etag = body.etag ?? null;
    mime = body.content_type ?? "text/plain; charset=utf-8";
    if (typeof body.content_base64 === "string") {
      const bin = atob(body.content_base64);
      bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    } else if (typeof body.content === "string") {
      bytes = new TextEncoder().encode(body.content);
    } else {
      return Response.json(
        { error: "either `content` or `content_base64` is required" },
        { status: 400 },
      );
    }
  } else {
    const url = new URL(request.url);
    const qUri = url.searchParams.get("uri");
    if (!qUri) {
      return Response.json(
        { error: "`uri` query param is required for binary upload" },
        { status: 400 },
      );
    }
    uri = qUri;
    etag = request.headers.get("etag");
    bytes = new Uint8Array(await request.arrayBuffer());
  }

  const stored = await putContentAddressedBlob(env.BLOBS, space, bytes, mime);

  const commitUrl = new URL(request.url);
  commitUrl.pathname = "/witnesses/commit";
  return stub.fetch(
    new Request(commitUrl.toString(), {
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
        etag,
        deduplicated: stored.deduplicated,
      }),
    }),
  );
}

/**
 * Stream witness bytes directly from R2 in the stateless Worker without flowing
 * blob bytes through GroundedDomainDO.
 */
async function handleWorkerGetWitnessBlob(
  url: URL,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  const uri = url.searchParams.get("uri");
  if (!uri) {
    return Response.json({ error: "`uri` query param is required for `include=blob`" }, { status: 400 });
  }
  const metaUrl = new URL(url.toString());
  metaUrl.pathname = "/witnesses";
  metaUrl.searchParams.delete("include");
  const metaResp = await stub.fetch(new Request(metaUrl.toString(), { method: "GET" }));
  if (!metaResp.ok) {
    return metaResp;
  }
  const data = (await metaResp.json()) as {
    witness?: {
      r2_key: string;
      content_sha256: string;
      content_type: string;
      etag: string | null;
    };
  };
  if (!data.witness) {
    return Response.json({ error: "witness not found" }, { status: 404 });
  }
  const obj = await env.BLOBS.get(data.witness.r2_key);
  if (!obj) {
    return Response.json({ error: `blob ${data.witness.r2_key} not found in BLOBS` }, { status: 404 });
  }
  const headers = new Headers();
  headers.set("content-type", data.witness.content_type || "application/octet-stream");
  headers.set("x-content-sha256", data.witness.content_sha256);
  if (data.witness.etag) {
    headers.set("etag", data.witness.etag);
  }
  return new Response(obj.body, { status: 200, headers });
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      const wasmInfo = getEngineInfo();
      return Response.json({
        ok: true,
        service: "tether",
        auth_enabled: Boolean(env.AUTH_TOKEN),
        engine: {
          ...wasmInfo,
          default_model: WORKERS_AI_JEV_MODEL,
          wasm_default_model: wasmInfo.default_model,
        },
      });
    }

    if (request.method === "GET" && (url.pathname === "/" || url.pathname === "/ui")) {
      return renderWebUi(url.searchParams.get("space") ?? "demo");
    }

    const uiMatch = request.method === "GET" ? url.pathname.match(/^\/ui\/([^/]+)\/?$/) : null;
    if (uiMatch) {
      return renderWebUi(decodeURIComponent(uiMatch[1]));
    }

    // GitHub push webhooks authenticate via X-Hub-Signature-256 when GITHUB_WEBHOOK_SECRET is set.
    const ghWebhookMatch = url.pathname.match(/^\/domains\/([^/]+)\/webhooks\/github$/);
    if (ghWebhookMatch) {
      if (!env.GITHUB_WEBHOOK_SECRET) {
        const authError = checkBearerAuth(request, env);
        if (authError) return authError;
      }
      const space = decodeURIComponent(ghWebhookMatch[1]);
      const domainNs = getDomainNamespace(ctx);
      const stub = domainNs.get(domainNs.idFromName(space));
      return await handleGitHubWebhook(space, request, env, stub);
    }

    const authError = checkBearerAuth(request, env);
    if (authError) {
      return authError;
    }

    if (url.pathname === "/mcp") {
      return await handleMcpRequest(request, env, ctx);
    }

    if (url.pathname === "/smoke/jev" && (request.method === "GET" || request.method === "POST")) {
      const body =
        request.method === "POST"
          ? ((await request.json().catch(() => ({}))) as {
              model?: string;
              stripBodyModel?: boolean;
              includeImage?: boolean;
            })
          : {};
      const model = body.model ?? url.searchParams.get("model") ?? undefined;
      const stripBodyModel =
        body.stripBodyModel ??
        (url.searchParams.has("stripBodyModel")
          ? url.searchParams.get("stripBodyModel") === "true"
          : undefined);
      const includeImage =
        body.includeImage ?? url.searchParams.get("includeImage") !== "false";

      try {
        return await runJevSmokeTest(env, { model, stripBodyModel, includeImage });
      } catch (err) {
        return Response.json(
          {
            ok: false,
            error: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
          },
          { status: 500 },
        );
      }
    }

    // Route `/domains/:space/...` to the GroundedDomainDO for that space.
    // Raw note/witness uploads and witness blob streams are handled directly
    // against R2 here in the stateless Worker so blob bytes never flow through the DO.
    const match = url.pathname.match(/^\/domains\/([^/]+)(\/.*)?$/);
    if (match) {
      const space = decodeURIComponent(match[1]);
      const subpath = match[2] || "/status";
      if (subpath === "/mcp") {
        return await handleMcpRequest(request, env, ctx, space);
      }

      const domainNs = getDomainNamespace(ctx);
      const id = domainNs.idFromName(space);
      const stub = domainNs.get(id);

      if (request.method === "PUT" && subpath === "/notes") {
        return await handleWorkerPutNote(space, request, env, stub);
      }
      if (request.method === "POST" && subpath === "/publish") {
        return await handleWorkerPublishNote(space, request, env, stub);
      }
      if (request.method === "GET" && subpath === "/about") {
        const uris = url.searchParams.getAll("uri").filter(Boolean);
        const prefixes = url.searchParams.getAll("prefix").filter(Boolean);
        await ensureFreshUrlWitnesses(space, env, stub, {
          ...(uris.length === 1 ? { witness_uri: uris[0] } : {}),
          ...(uris.length > 1 ? { uris } : {}),
          ...(prefixes.length === 1 ? { witness_prefix: prefixes[0] } : {}),
          ...(prefixes.length > 1 ? { witness_prefixes: prefixes } : {}),
        });
      } else if (request.method === "POST" && subpath === "/about") {
        const rawBody = await request.text();
        let parsed: { uri?: string; prefix?: string; uris?: string[]; prefixes?: string[] } = {};
        try {
          parsed = JSON.parse(rawBody || "{}") as typeof parsed;
        } catch {
          return Response.json({ error: "invalid JSON body" }, { status: 400 });
        }
        const uris = [
          ...(typeof parsed.uri === "string" && parsed.uri.trim() ? [parsed.uri.trim()] : []),
          ...(Array.isArray(parsed.uris)
            ? parsed.uris.filter((u): u is string => typeof u === "string" && Boolean(u.trim()))
            : []),
        ];
        const prefixes = [
          ...(typeof parsed.prefix === "string" && parsed.prefix.trim() ? [parsed.prefix.trim()] : []),
          ...(Array.isArray(parsed.prefixes)
            ? parsed.prefixes.filter((p): p is string => typeof p === "string" && Boolean(p.trim()))
            : []),
        ];
        await ensureFreshUrlWitnesses(space, env, stub, {
          ...(uris.length === 1 ? { witness_uri: uris[0] } : {}),
          ...(uris.length > 1 ? { uris } : {}),
          ...(prefixes.length === 1 ? { witness_prefix: prefixes[0] } : {}),
          ...(prefixes.length > 1 ? { witness_prefixes: prefixes } : {}),
        });
        const forwardUrl = new URL(request.url);
        forwardUrl.pathname = "/about";
        return stub.fetch(
          new Request(forwardUrl.toString(), {
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-tether-space-hash": await spaceHashHex(space),
            },
            body: rawBody || "{}",
          }),
        );
      } else if (
        request.method === "GET" &&
        subpath === "/search" &&
        url.searchParams.get("repair") !== "false"
      ) {
        await ensureFreshUrlWitnesses(space, env, stub, {
          path_prefix: url.searchParams.get("path_prefix") ?? undefined,
        });
      } else if (
        request.method === "GET" &&
        subpath === "/notes" &&
        url.searchParams.get("repair") !== "false"
      ) {
        await ensureFreshUrlWitnesses(space, env, stub, {
          witness_uri:
            url.searchParams.get("witness_uri") ?? url.searchParams.get("uri") ?? undefined,
          witness_prefix:
            url.searchParams.get("witness_prefix") ?? url.searchParams.get("prefix") ?? undefined,
          path_prefix: url.searchParams.get("path_prefix") ?? undefined,
        });
      } else if (
        request.method === "GET" &&
        subpath.startsWith("/notes/") &&
        subpath.length > "/notes/".length &&
        !subpath.endsWith("/checks")
      ) {
        const rawRest = subpath.slice("/notes/".length);
        try {
          const notePath = normalizeNotePath(decodeUrlNotePath(rawRest));
          await ensureFreshUrlWitnesses(space, env, stub, { note_path: notePath });
        } catch {
          // Let the DO return a structured 400 for invalid paths.
        }
      }
      if (request.method === "PUT" && subpath === "/witnesses") {
        return await handleWorkerPutWitness(space, request, env, stub);
      }
      if (
        request.method === "GET" &&
        subpath === "/witnesses" &&
        url.searchParams.get("include") === "blob"
      ) {
        return await handleWorkerGetWitnessBlob(url, env, stub);
      }

      const forwardUrl = new URL(request.url);
      forwardUrl.pathname = subpath;
      const forwardHeaders = new Headers(request.headers);
      forwardHeaders.set("x-tether-space-hash", await spaceHashHex(space));
      return stub.fetch(new Request(forwardUrl.toString(), new Request(request, { headers: forwardHeaders })));
    }

    return Response.json(
      {
        service: "tether",
        routes: [
          "GET /",
          "GET /ui/:space",
          "GET /health",
          "POST /smoke/jev",
          "POST /mcp",
          "POST /domains/:space/mcp",
          "GET /domains/:space/status",
          "POST /domains/:space/publish",
          "GET /domains/:space/about?uri=...&prefix=...",
          "POST /domains/:space/about",
          "GET /domains/:space/search?q=...&kind=all|claim|assumption&path_prefix=...&limit=20",
          "POST /domains/:space/webhooks/github",
          "PUT /domains/:space/notes",
          "POST /domains/:space/notes/commit",
          "GET /domains/:space/notes?path_prefix=...&recursive=false&witness_uri=...&witness_prefix=...",
          "GET /domains/:space/notes/:path?include=source,report",
          "DELETE /domains/:space/notes/:path",
          "GET /domains/:space/notes/:path/checks?limit=...&include=report",
          "PUT /domains/:space/witnesses",
          "POST /domains/:space/witnesses/commit",
          "GET /domains/:space/witnesses?uri=...&prefix=...&include=blob",
          "DELETE /domains/:space/witnesses?uri=...",
        ],
      },
      { status: 404 },
    );
  },
} satisfies ExportedHandler<Env>;
