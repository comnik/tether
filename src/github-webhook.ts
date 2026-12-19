import type { GroundedDomainDO } from "./domain-do";
import type { Env } from "./env";
import { syncUrlWitness } from "./fetch-witness";

interface GitHubPushCommit {
  added?: string[];
  modified?: string[];
  removed?: string[];
}

interface GitHubPushPayload {
  ref?: string;
  after?: string;
  repository?: {
    full_name?: string;
    default_branch?: string;
  };
  commits?: GitHubPushCommit[];
}

async function verifyGitHubSignature(
  rawBody: ArrayBuffer,
  signatureHeader: string,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader.startsWith("sha256=")) {
    return false;
  }
  const providedHex = signatureHeader.slice("sha256=".length).toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(providedHex)) {
    return false;
  }
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, rawBody));
  const expectedHex = Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
  let diff = 0;
  for (let i = 0; i < 64; i++) {
    diff |= expectedHex.charCodeAt(i) ^ providedHex.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Check whether a tracked witness URI refers to `repoFullName` + `relPath`
 * (matching either a bare repo-relative path or a GitHub blob/raw URL).
 */
function matchesRepoPath(witnessUri: string, repoFullName: string, relPath: string): boolean {
  if (witnessUri === relPath) return true;
  try {
    const u = new URL(witnessUri);
    const repoPrefix = `/${repoFullName.toLowerCase()}/`;
    const lowerPath = u.pathname.toLowerCase();
    if (u.hostname === "github.com" && lowerPath.startsWith(repoPrefix)) {
      // /owner/repo/blob/<branch>/<relPath>
      const rest = u.pathname.slice(repoPrefix.length);
      const m = rest.match(/^blob\/[^/]+\/(.+)$/);
      return m?.[1] === relPath;
    }
    if (u.hostname === "raw.githubusercontent.com" && lowerPath.startsWith(repoPrefix)) {
      // /owner/repo/<branch>/<relPath>
      const rest = u.pathname.slice(repoPrefix.length);
      const m = rest.match(/^[^/]+\/(.+)$/);
      return m?.[1] === relPath;
    }
  } catch {
    // Not a URL
  }
  return false;
}

/**
 * Handle a GitHub `push` webhook in the stateless Worker:
 * 1. Verify HMAC signature (`X-Hub-Signature-256`) when `GITHUB_WEBHOOK_SECRET` is set.
 * 2. Intersect added/modified/removed commit paths against tracked witnesses in the space.
 * 3. Fetch changed cited files directly into R2 (`BLOBS`) and commit metadata to DO.
 * 4. Surgically `recheck` only notes citing those changed witnesses.
 */
export async function handleGitHubWebhook(
  request: Request,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  if (request.method !== "POST") {
    return Response.json({ error: "webhook expects POST" }, { status: 405 });
  }

  const rawBody = await request.arrayBuffer();
  if (env.GITHUB_WEBHOOK_SECRET) {
    const sig = request.headers.get("x-hub-signature-256") ?? "";
    const ok = await verifyGitHubSignature(rawBody, sig, env.GITHUB_WEBHOOK_SECRET);
    if (!ok) {
      return Response.json({ error: "invalid webhook signature" }, { status: 401 });
    }
  }

  const event = request.headers.get("x-github-event") ?? "push";
  if (event === "ping") {
    return Response.json({ ok: true, event: "ping" });
  }
  if (event !== "push") {
    return Response.json({ ok: true, event, ignored: true });
  }

  let payload: GitHubPushPayload;
  try {
    payload = JSON.parse(new TextDecoder().decode(rawBody)) as GitHubPushPayload;
  } catch {
    return Response.json({ error: "invalid JSON payload" }, { status: 400 });
  }

  const repoFullName = payload.repository?.full_name;
  const commitSha = payload.after;
  if (!repoFullName || !commitSha) {
    return Response.json(
      { error: "payload missing repository.full_name or after commit SHA" },
      { status: 400 },
    );
  }

  const updatedPaths = new Set<string>();
  const removedPaths = new Set<string>();
  for (const commit of payload.commits ?? []) {
    for (const p of commit.added ?? []) {
      updatedPaths.add(p);
      removedPaths.delete(p);
    }
    for (const p of commit.modified ?? []) {
      updatedPaths.add(p);
      removedPaths.delete(p);
    }
    for (const p of commit.removed ?? []) {
      removedPaths.add(p);
      updatedPaths.delete(p);
    }
  }

  // Load all tracked witnesses in this space to find which changed files are actually cited.
  const witResp = await stub.fetch(new Request("https://tether.internal/witnesses", { method: "GET" }));
  const witData = witResp.ok
    ? ((await witResp.json()) as { witnesses?: Array<{ uri: string }> })
    : { witnesses: [] };
  const trackedUris = (witData.witnesses ?? []).map((w) => w.uri);

  const affectedUris = new Set<string>();
  const updatedWitnesses: Array<{ uri: string; path: string; status: string; error?: string }> = [];
  const removedWitnesses: string[] = [];

  for (const relPath of updatedPaths) {
    const matchedUris = trackedUris.filter((u) => matchesRepoPath(u, repoFullName, relPath));
    for (const uri of matchedUris) {
      const rawUrl = `https://raw.githubusercontent.com/${repoFullName}/${commitSha}/${relPath}`;
      const outcome = await syncUrlWitness(uri, env, stub, {
        refresh: true,
        overrideFetchUrl: rawUrl,
        overrideEtag: commitSha,
      });
      updatedWitnesses.push({
        uri,
        path: relPath,
        status: outcome.status,
        ...(outcome.error ? { error: outcome.error } : {}),
      });
      affectedUris.add(uri);
    }
  }

  for (const relPath of removedPaths) {
    const matchedUris = trackedUris.filter((u) => matchesRepoPath(u, repoFullName, relPath));
    for (const uri of matchedUris) {
      await stub.fetch(
        new Request(`https://tether.internal/witnesses?uri=${encodeURIComponent(uri)}`, {
          method: "DELETE",
        }),
      );
      removedWitnesses.push(uri);
      affectedUris.add(uri);
    }
  }

  // Find all notes citing any affected witness URI and surgically recheck ONLY those notes.
  const affectedNoteIds = new Set<string>();
  for (const uri of affectedUris) {
    const notesResp = await stub.fetch(
      new Request(`https://tether.internal/notes?uri=${encodeURIComponent(uri)}`, {
        method: "GET",
      }),
    );
    if (!notesResp.ok) continue;
    const notesData = (await notesResp.json()) as { notes?: Array<{ id: string }> };
    for (const note of notesData.notes ?? []) {
      affectedNoteIds.add(note.id);
    }
  }

  let recheckResult: unknown = null;
  if (affectedNoteIds.size > 0) {
    const recheckResp = await stub.fetch(
      new Request("https://tether.internal/recheck", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ note_ids: [...affectedNoteIds] }),
      }),
    );
    if (recheckResp.ok) {
      recheckResult = await recheckResp.json();
    }
  }

  return Response.json({
    ok: true,
    event: "push",
    repository: repoFullName,
    commit: commitSha,
    updated_witnesses: updatedWitnesses,
    removed_witnesses: removedWitnesses,
    rechecked_note_ids: [...affectedNoteIds],
    recheck: recheckResult,
  });
}
