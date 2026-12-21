import { putContentAddressedBlob } from "./blobs";
import type { GroundedDomainDO } from "./domain-do";
import type { Env } from "./env";

const MAX_WITNESS_BYTES = 16 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT = "tether/0.1 (+https://github.com/comnik/tether)";

export const URL_WITNESS_TTL_MS = 5 * 60 * 1000;
const URL_ERROR_BACKOFF_MS = 30 * 1000;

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
  for (const wm of source.matchAll(witnessRegex)) {
    for (const sm of wm[1].matchAll(stringRegex)) {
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
  last_modified?: string | null;
  changed?: boolean;
  dirtied_note_paths?: string[];
  error?: string;
}

async function touchWitness(
  stub: DurableObjectStub<GroundedDomainDO>,
  uri: string,
  checkedAt: number,
  validators?: { etag?: string | null; last_modified?: string | null },
): Promise<void> {
  await stub.fetch(
    new Request("https://tether.internal/witnesses/touch", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        uri,
        checked_at: checkedAt,
        ...(validators?.etag !== undefined ? { etag: validators.etag } : {}),
        ...(validators?.last_modified !== undefined
          ? { last_modified: validators.last_modified }
          : {}),
      }),
    }),
  );
}

/**
 * Fetch a single `https://` witness in the stateless Worker, store it
 * content-addressed in R2 (`BLOBS`), and commit metadata to `GroundedDomainDO`.
 */
export async function syncUrlWitness(
  space: string,
  uri: string,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
  options?: {
    forceFetch?: boolean;
    overrideFetchUrl?: string;
    overrideEtag?: string;
    existingEtag?: string | null;
    existingLastModified?: string | null;
  },
): Promise<UrlWitnessSyncOutcome> {
  const fetchSource = options?.overrideFetchUrl ?? uri;
  if (!isFetchableUrl(fetchSource)) {
    return { uri, status: "error", error: "blocked or non-https URL" };
  }

  let existingEtag: string | null = options?.existingEtag ?? null;
  let existingLastModified: string | null = options?.existingLastModified ?? null;

  if (!options?.forceFetch && !options?.overrideFetchUrl) {
    const metaResp = await stub.fetch(
      new Request(`https://tether.internal/witnesses?uri=${encodeURIComponent(uri)}`, {
        method: "GET",
      }),
    );
    if (metaResp.ok) {
      const existing = (await metaResp.json()) as {
        witness?: {
          r2_key: string;
          content_sha256: string;
          etag: string | null;
          last_modified: string | null;
          checked_at?: number;
        };
      };
      if (existing.witness) {
        const checkedAt = existing.witness.checked_at ?? 0;
        if (Date.now() - checkedAt < URL_WITNESS_TTL_MS) {
          return {
            uri,
            status: "cached",
            r2_key: existing.witness.r2_key,
            content_sha256: existing.witness.content_sha256,
            etag: existing.witness.etag,
            last_modified: existing.witness.last_modified,
          };
        }
        existingEtag = existing.witness.etag;
        existingLastModified = existing.witness.last_modified;
      }
    }
  }

  const { fetchUrl, isGitHub } = resolveFetchTarget(fetchSource);
  const headers = new Headers({ "user-agent": USER_AGENT });
  if (!options?.overrideFetchUrl) {
    if (existingEtag) {
      headers.set("if-none-match", existingEtag);
    }
    if (existingLastModified) {
      headers.set("if-modified-since", existingLastModified);
    }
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

  const now = Date.now();
  if (res.status === 304) {
    const newEtag = res.headers.get("etag") ?? existingEtag;
    const newLastModified = res.headers.get("last-modified") ?? existingLastModified;
    await touchWitness(stub, uri, now, { etag: newEtag, last_modified: newLastModified });
    return {
      uri,
      status: "not_modified",
      etag: newEtag,
      last_modified: newLastModified,
    };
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
  const etag = options?.overrideEtag ?? res.headers.get("etag");
  const lastModified = res.headers.get("last-modified");
  const stored = await putContentAddressedBlob(env.BLOBS, space, bytes, contentType);

  const commitResp = await stub.fetch(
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
        content_type: contentType,
        etag,
        last_modified: lastModified,
        checked_at: now,
        deduplicated: stored.deduplicated,
      }),
    }),
  );
  if (!commitResp.ok) {
    return { uri, status: "error", error: `commit failed (${commitResp.status})` };
  }
  const commitData = (await commitResp.json().catch(() => ({}))) as {
    changed?: boolean;
    dirtied_note_paths?: string[];
  };

  return {
    uri,
    status: "fetched",
    r2_key: stored.r2_key,
    content_sha256: stored.content_sha256,
    etag,
    last_modified: lastModified,
    changed: commitData.changed,
    dirtied_note_paths: commitData.dirtied_note_paths ?? [],
  };
}

/**
 * Ensure every fetchable `https://` URI cited by a brief being published is
 * cached in R2 + DO (revalidating expired entries automatically via 5-min TTL).
 */
export async function ensureUrlWitnesses(
  space: string,
  uris: string[],
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<UrlWitnessSyncOutcome[]> {
  const unique = [...new Set(uris.filter(isFetchableUrl))];
  if (unique.length === 0) return [];
  // Revalidate any already-tracked expired URLs single-flight first.
  await ensureFreshUrlWitnesses(space, env, stub, { uris: unique });
  // Fetch any URLs that are not yet tracked in the space.
  return Promise.all(unique.map((uri) => syncUrlWitness(space, uri, env, stub)));
}

/**
 * Automatically revalidate any `https://` witnesses in scope whose 5-minute TTL
 * has expired. Uses DO-coordinated single-flight claiming (`POST /witnesses/claim-expired`)
 * so concurrent readers trigger only one conditional HTTP request per expired URL
 * while keeping all fetched bytes in the stateless Worker + R2.
 */
export async function ensureFreshUrlWitnesses(
  space: string,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
  scope?: {
    witness_uri?: string;
    witness_prefix?: string;
    witness_prefixes?: string[];
    note_path?: string;
    path_prefix?: string;
    uris?: string[];
    ttl_ms?: number;
  },
): Promise<UrlWitnessSyncOutcome[]> {
  const ttlMs = scope?.ttl_ms ?? URL_WITNESS_TTL_MS;
  const claimResp = await stub.fetch(
    new Request("https://tether.internal/witnesses/claim-expired", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...(scope?.witness_uri ? { witness_uri: scope.witness_uri } : {}),
        ...(scope?.witness_prefix ? { witness_prefix: scope.witness_prefix } : {}),
        ...(scope?.witness_prefixes?.length ? { witness_prefixes: scope.witness_prefixes } : {}),
        ...(scope?.note_path ? { note_path: scope.note_path } : {}),
        ...(scope?.path_prefix ? { path_prefix: scope.path_prefix } : {}),
        ...(scope?.uris?.length ? { uris: scope.uris } : {}),
        ttl_ms: ttlMs,
      }),
    }),
  );
  if (!claimResp.ok) return [];

  const claimData = (await claimResp.json()) as {
    claimed?: Array<{ uri: string; etag: string | null; last_modified: string | null }>;
    wait_uris?: string[];
  };
  const claimed = claimData.claimed ?? [];
  const waitUris = claimData.wait_uris ?? [];

  const tasks: Array<Promise<UrlWitnessSyncOutcome | null>> = claimed.map(async (item) => {
    let settled = false;
    try {
      const outcome = await syncUrlWitness(space, item.uri, env, stub, {
        forceFetch: true,
        existingEtag: item.etag,
        existingLastModified: item.last_modified,
      });
      if (outcome.status === "fetched" || outcome.status === "not_modified") {
        settled = true;
      } else {
        // Fail-open on external origin error with short 30s backoff so readers stay responsive.
        const backoffCheckedAt = Date.now() - ttlMs + URL_ERROR_BACKOFF_MS;
        await touchWitness(stub, item.uri, backoffCheckedAt);
        settled = true;
      }
      return outcome;
    } catch (err) {
      return {
        uri: item.uri,
        status: "error" as const,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (!settled) {
        const backoffCheckedAt = Date.now() - ttlMs + URL_ERROR_BACKOFF_MS;
        await touchWitness(stub, item.uri, backoffCheckedAt).catch(() => {});
      }
    }
  });

  if (waitUris.length > 0) {
    tasks.push(
      stub
        .fetch(
          new Request("https://tether.internal/witnesses/wait-refresh", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ uris: waitUris }),
          }),
        )
        .then(() => null),
    );
  }

  const results = await Promise.all(tasks);
  return results.filter((r): r is UrlWitnessSyncOutcome => r !== null);
}
