import { describe, expect, it } from "vitest";
import {
  authenticateRequest,
  authorizeGlobal,
  authorizeTether,
  isAuthEnabled,
  parseScopedAuthTokens,
} from "../src/auth";
import type { Env } from "../src/env";
import { handleMcpRequest } from "../src/mcp";

function req(path = "/tethers/shared/status", token?: string, method = "GET"): Request {
  const headers = new Headers();
  if (token !== undefined) {
    headers.set("authorization", `Bearer ${token}`);
  }
  return new Request(`https://tether.example${path}`, { method, headers });
}

describe("auth", () => {
  it("reports auth_enabled when either AUTH_TOKEN or SCOPED_AUTH_TOKENS is configured", () => {
    expect(isAuthEnabled({})).toBe(false);
    expect(isAuthEnabled({ AUTH_TOKEN: "admin-secret" })).toBe(true);
    expect(isAuthEnabled({ SCOPED_AUTH_TOKENS: '{"colleague":["shared"]}' })).toBe(true);
    // Malformed JSON still enables auth (fail closed).
    expect(isAuthEnabled({ SCOPED_AUTH_TOKENS: "{not-json" })).toBe(true);
  });

  it("parses both array shorthand and object rules for SCOPED_AUTH_TOKENS", () => {
    const rules = parseScopedAuthTokens(
      JSON.stringify({
        tok_rw: ["space-a", "space-b"],
        tok_ro: { tethers: ["space-a"], readonly: true },
        tok_empty: [],
        tok_bad: 123,
      }),
    );
    expect(rules).toHaveLength(2);
    expect(rules[0]).toEqual({
      token: "tok_rw",
      tethers: new Set(["space-a", "space-b"]),
      readonly: false,
    });
    expect(rules[1]).toEqual({
      token: "tok_ro",
      tethers: new Set(["space-a"]),
      readonly: true,
    });
  });

  it("authenticates open, admin, and scoped principals and fails closed on invalid tokens", () => {
    expect(authenticateRequest(req(), {})).toEqual({
      ok: true,
      principal: { kind: "open" },
    });

    const env = {
      AUTH_TOKEN: "admin-tok",
      SCOPED_AUTH_TOKENS: JSON.stringify({
        "colleague-rw": ["shared"],
        "colleague-ro": { tethers: ["shared"], readonly: true },
      }),
    };

    const missing = authenticateRequest(req(), env);
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.response.status).toBe(401);
      expect(missing.response.headers.get("www-authenticate")).toBe("Bearer");
    }

    const wrong = authenticateRequest(req("/tethers/shared/status", "nope"), env);
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) {
      expect(wrong.response.status).toBe(401);
    }

    expect(authenticateRequest(req("/tethers/shared/status", "admin-tok"), env)).toEqual({
      ok: true,
      principal: { kind: "admin" },
    });

    expect(authenticateRequest(req("/tethers/shared/status", "colleague-rw"), env)).toEqual({
      ok: true,
      principal: { kind: "scoped", tethers: new Set(["shared"]), readonly: false },
    });

    expect(authenticateRequest(req("/tethers/shared/status", "colleague-ro"), env)).toEqual({
      ok: true,
      principal: { kind: "scoped", tethers: new Set(["shared"]), readonly: true },
    });

    const malformed = authenticateRequest(req("/tethers/shared/status", "anything"), {
      SCOPED_AUTH_TOKENS: "{invalid-json",
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.response.status).toBe(401);
    }
  });

  it("enforces global and per-tether authorization including read-only rules", () => {
    const admin = { kind: "admin" as const };
    const rw = { kind: "scoped" as const, tethers: new Set(["shared"]), readonly: false };
    const ro = { kind: "scoped" as const, tethers: new Set(["shared"]), readonly: true };

    expect(authorizeGlobal(admin)).toBeNull();
    expect(authorizeGlobal(rw)?.status).toBe(403);
    expect(authorizeGlobal(ro)?.status).toBe(403);

    expect(authorizeTether(admin, "private", "POST", "/publish")).toBeNull();

    expect(authorizeTether(rw, "shared", "POST", "/publish")).toBeNull();
    expect(authorizeTether(rw, "private", "GET", "/status")?.status).toBe(403);

    // Read-only scoped token: allowed read routes + MCP/about POST, blocked on mutations.
    expect(authorizeTether(ro, "shared", "GET", "/status")).toBeNull();
    expect(authorizeTether(ro, "shared", "GET", "/export")).toBeNull();
    expect(authorizeTether(ro, "shared", "POST", "/about")).toBeNull();
    expect(authorizeTether(ro, "shared", "POST", "/mcp")).toBeNull();
    expect(authorizeTether(ro, "shared", "POST", "/publish")?.status).toBe(403);
    expect(authorizeTether(ro, "shared", "PUT", "/briefs")?.status).toBe(403);
    expect(authorizeTether(ro, "shared", "DELETE", "/briefs/foo")?.status).toBe(403);
    expect(authorizeTether(ro, "shared", "POST", "/webhooks/github")?.status).toBe(403);
    expect(authorizeTether(ro, "private", "GET", "/status")?.status).toBe(403);
  });

  it("hides and rejects write tools on read-only MCP endpoints", async () => {
    const fakeEnv = {} as Env;
    const fakeCtx = {} as ExecutionContext;

    const listResp = await handleMcpRequest(
      new Request("https://tether.example/tethers/shared/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
      fakeEnv,
      fakeCtx,
      "shared",
      { readonly: true },
    );
    const listData = (await listResp.json()) as { result: { tools: Array<{ name: string }> } };
    const toolNames = listData.result.tools.map((t) => t.name);
    expect(toolNames).toContain("about");
    expect(toolNames).toContain("search");
    expect(toolNames).toContain("get_brief");
    expect(toolNames).not.toContain("publish");
    expect(toolNames).not.toContain("put_witness");
    expect(toolNames).not.toContain("delete_brief");
    expect(toolNames).not.toContain("delete_witness");

    const callResp = await handleMcpRequest(
      new Request("https://tether.example/tethers/shared/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "publish",
            arguments: { path: "notes/test", source: '(claim "x" (witness "a"))' },
          },
        }),
      }),
      fakeEnv,
      fakeCtx,
      "shared",
      { readonly: true },
    );
    const callData = (await callResp.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(callData.result.isError).toBe(true);
    expect(callData.result.content[0].text).toContain("read-only");
  });
});
