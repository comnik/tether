import { putContentAddressedBlob } from "./blobs";
import type { GroundedDomainDO } from "./domain-do";
import type { Env } from "./env";

const MAX_WITNESS_BYTES = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = "tether/0.1 (+https://github.com/comnik/tether)";

function isBlockedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "::1" ||
    host === "::" ||
    host.startsWith("fc") ||
    host.startsWith("fd") ||
    host.startsWith("fe80:")
  ) {
    return true;
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Return true iff `uri` is a safe, fetchable `https://` URL (blocking private/loopback hosts).
 */
export function isFetchableUrl(uri: string): boolean {
  try {
    const u = new URL(uri);
    if (u.protocol !== "https:") return false;
    if (isBlockedHost(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve human-friendly GitHub blob URLs to raw content URLs and detect
 * whether optional `GITHUB_TOKEN` auth should be attached.
 */
export function resolveFetchTarget(uri: string): { fetchUrl: string; isGitHub: boolean } {
  const u = new URL(uri);
  if (u.hostname === "github.com") {
    const m = u.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (m) {
      return {
        fetchUrl: `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`,
        isGitHub: true,
      };
    }
  }
  const isGitHub =
    u.hostname === "raw.githubusercontent.com" ||
    u.hostname === "api.github.com" ||
    u.hostname === "github.com";
  return { fetchUrl: uri, isGitHub };
}

/**
 * Extract `https://...` URLs cited inside `(witness ...)` forms from raw `.brief`
 * or Markdown source without requiring namespace resolution.
 */
export function extractCitedUrls(source: string): string[] {
  const urls = new Set<string>();
  const witnessRegex = /\(witness\s+([^)]+)\)/g;
  const stringRegex = /"([^"]+)"/g;
  let wm: RegExpExecArray | null;
  while ((wm = witnessRegex.exec(source)) !== null) {
    let sm: RegExpExecArray | null;
    stringRegex.lastIndex = 0;
    while ((sm = stringRegex.exec(wm[1])) !== null) {
      const candidate = sm[1];
      if (isFetchableUrl(candidate)) {
        urls.add(candidate);
      }
    }
  }
  return [...urls];
}

export interface UrlWitnessSyncOutcome {
  uri: string;
  status: "cached" | "fetched" | "not_modified" | "error";
  r2_key?: string;
  content_sha256?: string;
  etag?: string | null;
  changed?: boolean;
  dirtied_note_ids?: string[];
  error?: string;
}

/**
 * Fetch a single `https://` witness in the stateless Worker, store it
 * content-addressed in R2 (`BLOBS`), and commit metadata to `GroundedDomainDO`.
 */
export async function syncUrlWitness(
  uri: string,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
  options?: { refresh?: boolean; overrideFetchUrl?: string; overrideEtag?: string },
): Promise<UrlWitnessSyncOutcome> {
  const fetchSource = options?.overrideFetchUrl ?? uri;
  if (!isFetchableUrl(fetchSource)) {
    return { uri, status: "error", error: "blocked or non-https URL" };
  }

  // Check existing DO witness metadata first.
  const metaResp = await stub.fetch(
    new Request(`https://tether.internal/witnesses?uri=${encodeURIComponent(uri)}`, {
      method: "GET",
    }),
  );
  let existingEtag: string | null = null;
  if (metaResp.ok) {
    const existing = (await metaResp.json()) as {
      witness?: { r2_key: string; content_sha256: string; etag: string | null };
    };
    if (existing.witness) {
      if (!options?.refresh) {
        return {
          uri,
          status: "cached",
          r2_key: existing.witness.r2_key,
          content_sha256: existing.witness.content_sha256,
          etag: existing.witness.etag,
        };
      }
      existingEtag = existing.witness.etag;
    }
  }

  const { fetchUrl, isGitHub } = resolveFetchTarget(fetchSource);
  const headers = new Headers({ "user-agent": USER_AGENT });
  if (existingEtag && !options?.overrideFetchUrl) {
    headers.set("if-none-match", existingEtag);
  }
  if (isGitHub && env.GITHUB_TOKEN) {
    headers.set("authorization", `Bearer ${env.GITHUB_TOKEN}`);
  }

  let res: Response;
  try {
    res = await fetch(fetchUrl, {
      method: "GET",
      headers,
      redirect: "follow",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
  } catch (err) {
    return {
      uri,
      status: "error",
      error: err instanceof Error ? err.message : String(err),
    };
  }

  if (res.status === 304) {
    return { uri, status: "not_modified", etag: existingEtag };
  }
  if (!res.ok) {
    return { uri, status: "error", error: `HTTP ${res.status} fetching ${fetchUrl}` };
  }

  const contentLength = Number(res.headers.get("content-length") ?? 0);
  if (contentLength > MAX_WITNESS_BYTES) {
    return { uri, status: "error", error: `witness exceeds ${MAX_WITNESS_BYTES} byte limit` };
  }

  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > MAX_WITNESS_BYTES) {
    return { uri, status: "error", error: `witness exceeds ${MAX_WITNESS_BYTES} byte limit` };
  }

  const contentType = res.headers.get("content-type") ?? "text/plain; charset=utf-8";
  const etag = options?.overrideEtag ?? res.headers.get("etag") ?? res.headers.get("last-modified");
  const stored = await putContentAddressedBlob(env.BLOBS, bytes, contentType);

  const commitResp = await stub.fetch(
    new Request("https://tether.internal/witnesses/commit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        uri,
        r2_key: stored.r2_key,
        content_sha256: stored.content_sha256,
        byte_length: stored.byte_length,
        content_type: contentType,
        etag,
        deduplicated: stored.deduplicated,
      }),
    }),
  );
  if (!commitResp.ok) {
    return { uri, status: "error", error: `commit failed (${commitResp.status})` };
  }
  const commitData = (await commitResp.json().catch(() => ({}))) as {
    changed?: boolean;
    dirtied_note_ids?: string[];
  };

  return {
    uri,
    status: "fetched",
    r2_key: stored.r2_key,
    content_sha256: stored.content_sha256,
    etag,
    changed: commitData.changed,
    dirtied_note_ids: commitData.dirtied_note_ids ?? [],
  };
}

/**
 * Ensure every fetchable `https://` URI in `uris` is cached in R2 + DO,
 * optionally refreshing with conditional `If-None-Match` requests.
 */
export async function ensureUrlWitnesses(
  uris: string[],
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
  options?: { refresh?: boolean },
): Promise<UrlWitnessSyncOutcome[]> {
  const unique = [...new Set(uris.filter(isFetchableUrl))];
  if (unique.length === 0) return [];
  return Promise.all(unique.map((uri) => syncUrlWitness(uri, env, stub, options)));
}

/**
 * Refresh tracked `https://` witnesses in a space (optionally scoped by exact URI
 * or prefix) before running `recheck`.
 */
export async function refreshTrackedUrlWitnesses(
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
  scope?: { witness_uri?: string; witness_prefix?: string },
): Promise<UrlWitnessSyncOutcome[]> {
  if (scope?.witness_uri) {
    return isFetchableUrl(scope.witness_uri)
      ? [await syncUrlWitness(scope.witness_uri, env, stub, { refresh: true })]
      : [];
  }
  const u = new URL("https://tether.internal/witnesses");
  if (scope?.witness_prefix) {
    u.searchParams.set("prefix", scope.witness_prefix);
  }
  const resp = await stub.fetch(new Request(u.toString(), { method: "GET" }));
  if (!resp.ok) return [];
  const data = (await resp.json()) as { witnesses?: Array<{ uri: string }> };
  const uris = (data.witnesses ?? []).map((w) => w.uri).filter(isFetchableUrl);
  return ensureUrlWitnesses(uris, env, stub, { refresh: true });
}
