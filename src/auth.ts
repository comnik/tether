import type { Env } from "./env";

export type AuthPrincipal =
  { kind: "open" } | { kind: "admin" } | { kind: "scoped"; tethers: ReadonlySet<string>; readonly: boolean };

interface ScopedTokenRule {
  token: string;
  tethers: ReadonlySet<string>;
  readonly: boolean;
}

export function timingSafeEqual(a: string, b: string): boolean {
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

export function isAuthEnabled(env: Pick<Env, "AUTH_TOKEN" | "SCOPED_AUTH_TOKENS">): boolean {
  return Boolean(env.AUTH_TOKEN?.trim() || env.SCOPED_AUTH_TOKENS?.trim());
}

/**
 * Parse `SCOPED_AUTH_TOKENS` JSON into normalized rules.
 * Accepts either:
 *   `{"<token>": ["space-a", "space-b"]}`
 * or:
 *   `{"<token>": {"tethers": ["space-a"], "readonly": true}}`
 *
 * Returns an empty list on invalid JSON so callers fail closed (never open).
 */
export function parseScopedAuthTokens(raw: string | undefined): ScopedTokenRule[] {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return [];
  }

  const rules: ScopedTokenRule[] = [];
  for (const [token, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!token) {
      continue;
    }
    if (Array.isArray(value)) {
      const tethers = value.filter((t): t is string => typeof t === "string" && t.length > 0);
      if (tethers.length > 0) {
        rules.push({ token, tethers: new Set(tethers), readonly: false });
      }
    } else if (value && typeof value === "object") {
      const obj = value as { tethers?: unknown; readonly?: unknown };
      if (Array.isArray(obj.tethers)) {
        const tethers = obj.tethers.filter((t): t is string => typeof t === "string" && t.length > 0);
        if (tethers.length > 0) {
          rules.push({
            token,
            tethers: new Set(tethers),
            readonly: obj.readonly === true,
          });
        }
      }
    }
  }
  return rules;
}

export function authenticateRequest(
  request: Request,
  env: Pick<Env, "AUTH_TOKEN" | "SCOPED_AUTH_TOKENS">,
): { ok: true; principal: AuthPrincipal } | { ok: false; response: Response } {
  if (!isAuthEnabled(env)) {
    return { ok: true, principal: { kind: "open" } };
  }

  const auth = request.headers.get("authorization") ?? "";
  const prefix = "Bearer ";
  if (!auth.startsWith(prefix)) {
    return {
      ok: false,
      response: Response.json(
        { error: "unauthorized" },
        { status: 401, headers: { "www-authenticate": "Bearer" } },
      ),
    };
  }

  const provided = auth.slice(prefix.length);
  if (env.AUTH_TOKEN && timingSafeEqual(provided, env.AUTH_TOKEN)) {
    return { ok: true, principal: { kind: "admin" } };
  }

  let matched: ScopedTokenRule | null = null;
  for (const rule of parseScopedAuthTokens(env.SCOPED_AUTH_TOKENS)) {
    if (timingSafeEqual(provided, rule.token)) {
      matched = rule;
    }
  }
  if (matched) {
    return {
      ok: true,
      principal: { kind: "scoped", tethers: matched.tethers, readonly: matched.readonly },
    };
  }

  return {
    ok: false,
    response: Response.json(
      { error: "unauthorized" },
      { status: 401, headers: { "www-authenticate": "Bearer" } },
    ),
  };
}

export function authorizeGlobal(principal: AuthPrincipal): Response | null {
  if (principal.kind === "open" || principal.kind === "admin") {
    return null;
  }
  return Response.json({ error: "forbidden: scoped token cannot access global endpoints" }, { status: 403 });
}

export function authorizeTether(
  principal: AuthPrincipal,
  tether: string,
  method: string,
  subpath: string,
): Response | null {
  if (principal.kind === "open" || principal.kind === "admin") {
    return null;
  }
  if (!principal.tethers.has(tether)) {
    return Response.json({ error: "forbidden: token is not authorized for this tether" }, { status: 403 });
  }
  if (principal.readonly) {
    const upper = method.toUpperCase();
    const isReadOnlyAllowed =
      upper === "GET" ||
      upper === "HEAD" ||
      (upper === "POST" && (subpath === "/about" || subpath === "/mcp"));
    if (!isReadOnlyAllowed) {
      return Response.json({ error: "forbidden: token is read-only" }, { status: 403 });
    }
  }
  return null;
}
