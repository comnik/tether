import type { GroundedDomainDO } from "./domain-do";
import type { Env } from "./env";
import { orderBriefsTopologically } from "./graph";
import { buildZip, type ZipEntryInput } from "./zip";

export interface ExportBriefMetadata {
  path: string;
  namespace: string | null;
  r2_key: string;
  content_sha256: string;
  verdict?: string;
  edges?: string[];
  has_requires?: number | boolean;
  updated_at?: number;
  checked_at?: number | null;
}

export interface ExportWitnessMetadata {
  uri: string;
  r2_key: string;
  etag: string | null;
  last_modified: string | null;
  content_sha256: string;
  byte_length: number;
  content_type: string;
  updated_at?: number;
  checked_at?: number;
}

export interface ExportManifestWitness {
  uri: string;
  file: string | null;
  is_url: boolean;
  content_type: string;
  byte_length: number;
  content_sha256: string;
  etag: string | null;
  last_modified: string | null;
  updated_at: number | null;
  checked_at: number | null;
}

export interface ExportManifestBrief {
  path: string;
  file: string | null;
  namespace: string | null;
  has_requires: boolean;
  content_sha256: string;
  verdict: string;
  edges: string[];
  updated_at: number | null;
  checked_at: number | null;
}

export interface TetherExportManifest {
  format: "tether-export";
  version: 2;
  tether: string;
  exported_at: string;
  witnesses: ExportManifestWitness[];
  briefs: ExportManifestBrief[];
  missing_blobs: Array<{ kind: "witness" | "brief"; id: string; r2_key: string }>;
}

/**
 * Pick a safe, collision-free archive path under `witnesses/` for any witness
 * URI (preserving readable repo-relative paths when safe, and sanitizing URLs
 * or unusual URIs into `witnesses/_urls/...`).
 */
export function allocateWitnessZipPath(uri: string, usedPaths: Set<string>): string {
  const isUrl = /^https?:\/\//i.test(uri);

  if (!isUrl) {
    const normalized = uri.replace(/\\/g, "/").replace(/^\/+/, "");
    const segments = normalized.split("/");
    const safeRelative =
      normalized.length > 0 &&
      !normalized.endsWith("/") &&
      !normalized.includes(":") &&
      !normalized.includes("?") &&
      !normalized.includes("#") &&
      !/[\x00-\x1f\x7f]/.test(normalized) &&
      segments.every((seg) => seg.length > 0 && seg !== "." && seg !== ".." && seg !== "_urls");

    if (safeRelative) {
      const candidate = `witnesses/${normalized}`;
      if (!usedPaths.has(candidate)) {
        usedPaths.add(candidate);
        return candidate;
      }
    }
  }

  let safeBase = "witness";
  if (isUrl) {
    try {
      const u = new URL(uri);
      const raw = `${u.hostname}${u.pathname}`.replace(/^\/+|\/+$/g, "");
      const sanitized = raw
        .replace(/[^a-zA-Z0-9._/-]+/g, "_")
        .replace(/\/+/g, "/")
        .replace(/^\/+|\/+$/g, "");
      if (sanitized) safeBase = sanitized.slice(0, 140);
    } catch {
      // Fall back to generic name below.
    }
  } else {
    const sanitized = uri
      .replace(/[^a-zA-Z0-9._-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 100);
    if (sanitized) safeBase = sanitized;
  }

  let candidate = `witnesses/_urls/${safeBase}`;
  let suffix = 2;
  while (usedPaths.has(candidate)) {
    candidate = `witnesses/_urls/${safeBase}_${suffix}`;
    suffix += 1;
  }
  usedPaths.add(candidate);
  return candidate;
}

export function buildReplayInstructions(manifest: TetherExportManifest): string {
  return `# Replaying tether "${manifest.tether}"

Exported at: ${manifest.exported_at}
Witnesses: ${manifest.witnesses.length}
Briefs: ${manifest.briefs.length}

## How to replay into an empty tether

Read \`manifest.json\` as the source of truth for every witness URI and brief path.

### 1. Replay witnesses first
For each entry in \`manifest.witnesses\` (skip entries with \`file: null\`):
- **Non-URL text witnesses** (\`is_url: false\`, text/JSON/code MIME types):
  Call \`put_witness(uri, content, content_type, etag)\` with the file contents from \`entry.file\`.
- **Binary witnesses** (e.g. PNG/JPEG images):
  Upload via \`PUT /tethers/<tether>/witnesses?uri=<encoded-uri>\` with raw bytes and \`Content-Type: <content_type>\` (or JSON \`{ uri, content_base64, content_type, etag }\`).
- **URL witnesses** (\`is_url: true\`):
  If the public \`https://\` URL is still live, \`publish\` will auto-fetch it; otherwise upload the archived snapshot from \`entry.file\` using the same \`uri\` so offline/changed URLs remain reproducible.

### 2. Replay briefs in topological order
Entries in \`manifest.briefs\` are already ordered so upstream briefs (cited as witnesses or namespaced dependencies) come before downstream briefs.
For each entry in \`manifest.briefs\` (skip entries with \`file: null\`):
- Read the raw \`.brief\` source from \`entry.file\`.
- Call \`publish(path, source)\` (omit \`expected_sha256\` when creating in an empty tether).
`;
}

export function sortBriefsForReplay<
  T extends {
    path: string;
    namespace?: string | null;
    has_requires?: number | boolean;
    edges?: readonly string[];
  },
>(briefs: readonly T[]): T[] {
  return orderBriefsTopologically(briefs);
}

export function makeExportFilename(tether: string, date = new Date()): string {
  const safeTether = tether.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "tether";
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `tether-${safeTether}-${y}${m}${d}.zip`;
}

/**
 * Build a ZIP archive of a tether from metadata + a blob reader callback.
 * Keeps blob reads outside GroundedDomainDO so raw payload bytes never flow through the DO.
 */
export async function buildTetherExportZip(params: {
  tether: string;
  witnesses: readonly ExportWitnessMetadata[];
  briefs: readonly ExportBriefMetadata[];
  readBlob: (r2Key: string) => Promise<Uint8Array | null>;
  now?: Date;
}): Promise<{ zip: Uint8Array; manifest: TetherExportManifest }> {
  const now = params.now ?? new Date();
  const usedPaths = new Set<string>(["manifest.json", "REPLAY.md"]);
  const zipEntries: ZipEntryInput[] = [];
  const manifestWitnesses: ExportManifestWitness[] = [];
  const manifestBriefs: ExportManifestBrief[] = [];
  const missingBlobs: TetherExportManifest["missing_blobs"] = [];

  const sortedWitnesses = [...params.witnesses].sort((a, b) => a.uri.localeCompare(b.uri));
  for (const w of sortedWitnesses) {
    const bytes = await params.readBlob(w.r2_key);
    let file: string | null = null;
    if (bytes) {
      file = allocateWitnessZipPath(w.uri, usedPaths);
      zipEntries.push({
        name: file,
        data: bytes,
        modifiedAt: w.updated_at ? new Date(w.updated_at) : now,
      });
    } else {
      missingBlobs.push({ kind: "witness", id: w.uri, r2_key: w.r2_key });
    }
    manifestWitnesses.push({
      uri: w.uri,
      file,
      is_url: /^https?:\/\//i.test(w.uri),
      content_type: w.content_type || "application/octet-stream",
      byte_length: w.byte_length,
      content_sha256: w.content_sha256,
      etag: w.etag ?? null,
      last_modified: w.last_modified ?? null,
      updated_at: w.updated_at ?? null,
      checked_at: w.checked_at ?? null,
    });
  }

  const sortedBriefs = sortBriefsForReplay(params.briefs);
  for (const b of sortedBriefs) {
    const bytes = await params.readBlob(b.r2_key);
    let file: string | null = null;
    if (bytes) {
      const candidate = `briefs/${b.path}.brief`;
      usedPaths.add(candidate);
      file = candidate;
      zipEntries.push({
        name: file,
        data: bytes,
        modifiedAt: b.updated_at ? new Date(b.updated_at) : now,
      });
    } else {
      missingBlobs.push({ kind: "brief", id: b.path, r2_key: b.r2_key });
    }
    manifestBriefs.push({
      path: b.path,
      file,
      namespace: b.namespace ?? null,
      has_requires: Boolean(b.has_requires),
      content_sha256: b.content_sha256,
      verdict: b.verdict ?? "unchecked",
      edges: b.edges ?? [],
      updated_at: b.updated_at ?? null,
      checked_at: b.checked_at ?? null,
    });
  }

  const manifest: TetherExportManifest = {
    format: "tether-export",
    version: 2,
    tether: params.tether,
    exported_at: now.toISOString(),
    witnesses: manifestWitnesses,
    briefs: manifestBriefs,
    missing_blobs: missingBlobs,
  };

  const allEntries: ZipEntryInput[] = [
    { name: "manifest.json", data: `${JSON.stringify(manifest, null, 2)}\n`, modifiedAt: now },
    { name: "REPLAY.md", data: buildReplayInstructions(manifest), modifiedAt: now },
    ...zipEntries,
  ];

  return {
    zip: buildZip(allEntries),
    manifest,
  };
}

/**
 * Worker-side handler for `GET /tethers/:tether/export`.
 * Fetches metadata from GroundedDomainDO (no repair, no blob bytes through DO),
 * reads blobs directly from R2 (`env.BLOBS`), and returns a downloadable `.zip`.
 */
export async function handleWorkerExportTether(
  tether: string,
  env: Env,
  stub: DurableObjectStub<GroundedDomainDO>,
): Promise<Response> {
  const [briefsResp, witnessesResp] = await Promise.all([
    stub.fetch(new Request("https://tether.internal/briefs?repair=false", { method: "GET" })),
    stub.fetch(new Request("https://tether.internal/witnesses", { method: "GET" })),
  ]);

  if (!briefsResp.ok) {
    return Response.json(
      { error: `failed to list briefs for export (HTTP ${briefsResp.status})` },
      { status: 502 },
    );
  }
  if (!witnessesResp.ok) {
    return Response.json(
      { error: `failed to list witnesses for export (HTTP ${witnessesResp.status})` },
      { status: 502 },
    );
  }

  const briefsData = (await briefsResp.json()) as { briefs?: ExportBriefMetadata[] };
  const witnessesData = (await witnessesResp.json()) as { witnesses?: ExportWitnessMetadata[] };

  const { zip } = await buildTetherExportZip({
    tether,
    witnesses: witnessesData.witnesses ?? [],
    briefs: briefsData.briefs ?? [],
    readBlob: async (r2Key) => {
      const obj = await env.BLOBS.get(r2Key);
      if (!obj) return null;
      return new Uint8Array(await obj.arrayBuffer());
    },
  });

  const filename = makeExportFilename(tether);
  const body = new Uint8Array(zip.byteLength);
  body.set(zip);
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${filename}"`,
      "cache-control": "no-store",
    },
  });
}
