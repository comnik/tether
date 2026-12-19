import { putContentAddressedBlob } from "./blobs";
import { GroundedDomainDO } from "./domain-do";
import type { Env } from "./env";
import { runJevSmokeTest } from "./smoke";
import { getEngineInfo } from "./wasm";

export { GroundedDomainDO };

async function handleWorkerPutNote(
  request: Request,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  const body = (await request.json()) as {
    id?: string;
    path?: string;
    source?: string;
    is_markdown?: boolean;
  };
  if (!body.id || typeof body.source !== "string") {
    return Response.json({ error: "`id` and `source` are required" }, { status: 400 });
  }
  const notePath = body.path ?? body.id;
  const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
  const bytes = new TextEncoder().encode(body.source);
  const stored = await putContentAddressedBlob(
    env.BLOBS,
    bytes,
    isMarkdown ? "text/markdown; charset=utf-8" : "text/plain; charset=utf-8",
  );

  const commitUrl = new URL(request.url);
  commitUrl.pathname = "/notes/commit";
  return stub.fetch(
    new Request(commitUrl.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        id: body.id,
        path: notePath,
        r2_key: stored.r2_key,
        content_sha256: stored.content_sha256,
        is_markdown: isMarkdown,
        deduplicated: stored.deduplicated,
      }),
    }),
  );
}

async function handleWorkerPutWitness(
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

  const stored = await putContentAddressedBlob(env.BLOBS, bytes, mime);

  const commitUrl = new URL(request.url);
  commitUrl.pathname = "/witnesses/commit";
  return stub.fetch(
    new Request(commitUrl.toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({
        ok: true,
        service: "tether",
        engine: getEngineInfo(),
      });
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
        body.stripBodyModel ?? url.searchParams.get("stripBodyModel") === "true";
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
    // Raw note/witness uploads are hashed and written to R2 here in the stateless
    // Worker so blob bytes never flow through the Durable Object.
    const match = url.pathname.match(/^\/domains\/([^/]+)(\/.*)?$/);
    if (match) {
      const space = decodeURIComponent(match[1]);
      const subpath = match[2] || "/status";
      const id = env.DOMAIN_DO.idFromName(space);
      const stub = env.DOMAIN_DO.get(id);

      if (request.method === "PUT" && subpath === "/notes") {
        return await handleWorkerPutNote(request, env, stub);
      }
      if (request.method === "PUT" && subpath === "/witnesses") {
        return await handleWorkerPutWitness(request, env, stub);
      }

      const forwardUrl = new URL(request.url);
      forwardUrl.pathname = subpath;
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    return Response.json(
      {
        service: "tether",
        routes: [
          "GET /health",
          "POST /smoke/jev",
          "GET /domains/:space/status",
          "PUT /domains/:space/notes",
          "POST /domains/:space/notes/commit",
          "GET /domains/:space/notes?uri=...&prefix=...",
          "PUT /domains/:space/witnesses",
          "POST /domains/:space/witnesses/commit",
          "POST /domains/:space/check",
        ],
      },
      { status: 404 },
    );
  },
} satisfies ExportedHandler<Env>;
