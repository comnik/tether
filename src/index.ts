import { GroundedDomainDO } from "./domain-do";
import type { Env } from "./env";
import { runJevSmokeTest } from "./smoke";
import { getEngineInfo } from "./wasm";

export { GroundedDomainDO };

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
    const match = url.pathname.match(/^\/domains\/([^/]+)(\/.*)?$/);
    if (match) {
      const space = decodeURIComponent(match[1]);
      const subpath = match[2] || "/status";
      const id = env.DOMAIN_DO.idFromName(space);
      const stub = env.DOMAIN_DO.get(id);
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
          "GET /domains/:space/notes?uri=...&prefix=...",
          "PUT /domains/:space/witnesses",
          "POST /domains/:space/check",
        ],
      },
      { status: 404 },
    );
  },
} satisfies ExportedHandler<Env>;
