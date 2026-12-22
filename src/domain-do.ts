import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import {
  type BriefEdgeMap,
  collectDownstreamBriefs,
  collectUpstreamBriefs,
  findBriefCycle,
  selectReadyDirtyBriefs,
} from "./graph";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "./jev";
import { decodeUrlBriefPath, normalizeBriefPath, normalizeDirPrefix } from "./paths";
import { buildFts5Query, extractSearchEntries } from "./search";
import {
  extractReportAssumptions,
  extractReportStatements,
  type InheritedAssumption,
  verbalizeBriefReader,
  verbalizeBriefWitness,
} from "./verbalize";
import { type ClaimNodeReport, getEngineInfo, inspectBrief, WasmCheckSession } from "./wasm";

function collectClaimFailures(claims: ClaimNodeReport[]): Array<{
  text: string;
  expanded?: string;
  source?: string;
  value: string;
  failure?: ClaimNodeReport["failure"];
  oracle?: ClaimNodeReport["oracle"];
  cites?: string[];
}> {
  return claims
    .filter((c) => c.value !== "true")
    .map((c) => ({
      text: c.text,
      ...(c.expanded ? { expanded: c.expanded } : {}),
      ...(c.source ? { source: c.source } : {}),
      value: c.value,
      ...(c.failure ? { failure: c.failure } : {}),
      ...(c.oracle ? { oracle: c.oracle } : {}),
      ...(c.cites ? { cites: c.cites } : {}),
    }));
}

function witnessPrefixOf(uri: string): string {
  const idx = uri.lastIndexOf("/");
  return idx > 0 ? uri.slice(0, idx) : "";
}

function assertContentAddressedKey(r2Key: string, sha256: string, expectedTetherHash?: string | null): void {
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("`content_sha256` must be a 64-character lowercase hex SHA-256 digest");
  }
  const m = r2Key.match(/^tethers\/([0-9a-f]{64})\/sha256\/([0-9a-f]{64})$/);
  if (!m || m[2] !== sha256) {
    throw new Error("`r2_key` must match `tethers/<tether_sha256>/sha256/<content_sha256>`");
  }
  if (expectedTetherHash && m[1] !== expectedTetherHash) {
    throw new Error("`r2_key` prefix does not match target tether");
  }
}

type BriefRow = {
  path: string;
  namespace: string | null;
  r2_key: string;
  content_sha256: string;
  claim_count: number;
  dirty: number;
  dirty_gen: number;
  has_requires: number;
  updated_at: number;
};

type WitnessRow = {
  uri: string;
  r2_key: string;
  etag: string | null;
  last_modified: string | null;
  content_sha256: string;
  byte_length: number;
  content_type: string;
  updated_at: number;
  checked_at: number;
};

const DEFAULT_URL_WITNESS_TTL_MS = 5 * 60 * 1000;
const URL_REFRESH_CLAIM_TIMEOUT_MS = 20_000;

type CheckRow = {
  id: string;
  brief_path: string;
  brief_sha256: string;
  verdict: string;
  verified_claims: number;
  total_claims: number;
  report_json: string;
  input_tokens: number;
  requests: number;
  duration_ms: number;
  checked_at: number;
};

export class GroundedDomainDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;
  /**
   * Per-brief single-flight repair table so bursts of concurrent readers in this
   * isolate coalesce onto one batched WasmCheckSession per dirty generation.
   */
  private readonly inflightRepairs = new Map<string, { gen: number; promise: Promise<void> }>();
  /**
   * Lightweight in-memory single-flight coordinator for external `https://` URL
   * witness TTL revalidation (stores only Promises/resolvers — zero blob bytes).
   */
  private readonly inflightUrlRefreshes = new Map<
    string,
    { promise: Promise<void>; resolve: () => void; timer: ReturnType<typeof setTimeout> }
  >();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    ctx.blockConcurrencyWhile(async () => {
      this.initSchema();
    });
  }

  private initSchema(): void {
    // Cleanly reset legacy pre-v2 `notes` tables while preserving `oracle_cache`
    // so replaying exported spaces benefits from cached Jev answers.
    const hasLegacyNotes =
      this.sql
        .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'notes'")
        .toArray().length > 0;
    if (hasLegacyNotes) {
      this.sql.exec(`
        DROP TRIGGER IF EXISTS search_docs_ai;
        DROP TRIGGER IF EXISTS search_docs_ad;
        DROP TRIGGER IF EXISTS search_docs_au;
        DROP TABLE IF EXISTS search_fts;
        DROP TABLE IF EXISTS search_docs;
        DROP TABLE IF EXISTS edges;
        DROP TABLE IF EXISTS checks;
        DROP TABLE IF EXISTS notes;
        DROP TABLE IF EXISTS witnesses;
      `);
    }

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS briefs (
        path TEXT PRIMARY KEY,
        namespace TEXT,
        r2_key TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        claim_count INTEGER NOT NULL DEFAULT 0,
        dirty INTEGER NOT NULL DEFAULT 1,
        dirty_gen INTEGER NOT NULL DEFAULT 1,
        has_requires INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_briefs_namespace ON briefs(namespace);

      CREATE TABLE IF NOT EXISTS edges (
        brief_path TEXT NOT NULL,
        witness_uri TEXT NOT NULL,
        witness_prefix TEXT NOT NULL,
        PRIMARY KEY (brief_path, witness_uri)
      );

      CREATE INDEX IF NOT EXISTS idx_edges_witness_uri ON edges(witness_uri, brief_path);
      CREATE INDEX IF NOT EXISTS idx_edges_witness_prefix ON edges(witness_prefix, brief_path);

      CREATE TABLE IF NOT EXISTS witnesses (
        uri TEXT PRIMARY KEY,
        r2_key TEXT NOT NULL,
        etag TEXT,
        last_modified TEXT,
        content_sha256 TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        checked_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS checks (
        id TEXT PRIMARY KEY,
        brief_path TEXT NOT NULL,
        brief_sha256 TEXT NOT NULL,
        verdict TEXT NOT NULL,
        verified_claims INTEGER NOT NULL,
        total_claims INTEGER NOT NULL,
        report_json TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        requests INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        checked_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_checks_brief_time ON checks(brief_path, checked_at DESC);

      CREATE TABLE IF NOT EXISTS oracle_cache (
        digest TEXT NOT NULL,
        model TEXT NOT NULL,
        answer_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (digest, model)
      );

      CREATE TABLE IF NOT EXISTS search_docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        brief_path TEXT NOT NULL,
        namespace TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        cites_json TEXT NOT NULL DEFAULT '[]',
        cites_text TEXT NOT NULL DEFAULT '',
        checked_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_search_docs_brief ON search_docs(brief_path);

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        text,
        brief_path,
        namespace,
        cites_text,
        content='search_docs',
        content_rowid='id',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS search_docs_ai AFTER INSERT ON search_docs BEGIN
        INSERT INTO search_fts(rowid, text, brief_path, namespace, cites_text)
        VALUES (new.id, new.text, new.brief_path, new.namespace, new.cites_text);
      END;

      CREATE TRIGGER IF NOT EXISTS search_docs_ad AFTER DELETE ON search_docs BEGIN
        INSERT INTO search_fts(search_fts, rowid, text, brief_path, namespace, cites_text)
        VALUES ('delete', old.id, old.text, old.brief_path, old.namespace, old.cites_text);
      END;

      CREATE TRIGGER IF NOT EXISTS search_docs_au AFTER UPDATE ON search_docs BEGIN
        INSERT INTO search_fts(search_fts, rowid, text, brief_path, namespace, cites_text)
        VALUES ('delete', old.id, old.text, old.brief_path, old.namespace, old.cites_text);
        INSERT INTO search_fts(rowid, text, brief_path, namespace, cites_text)
        VALUES (new.id, new.text, new.brief_path, new.namespace, new.cites_text);
      END;
    `);

    this.backfillSearchIndexIfEmpty();
  }

  private reindexBriefSearch(
    briefPath: string,
    namespace: string | null,
    report: { claims?: ClaimNodeReport[]; assumptions?: string[] },
    checkedAt: number,
  ): void {
    this.sql.exec("DELETE FROM search_docs WHERE brief_path = ?", briefPath);
    const entries = extractSearchEntries(briefPath, namespace, report, checkedAt);
    for (const entry of entries) {
      this.sql.exec(
        `INSERT INTO search_docs (brief_path, namespace, kind, text, cites_json, cites_text, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        entry.brief_path,
        entry.namespace,
        entry.kind,
        entry.text,
        JSON.stringify(entry.cites),
        entry.cites.join(" "),
        entry.checked_at,
      );
    }
  }

  private backfillSearchIndexIfEmpty(): void {
    const existingSearchDocs = Number(this.sql.exec("SELECT COUNT(*) AS n FROM search_docs").one().n ?? 0);
    if (existingSearchDocs > 0) return;

    const briefRows = this.sql
      .exec<{ path: string; namespace: string | null }>("SELECT path, namespace FROM briefs")
      .toArray();
    for (const brief of briefRows) {
      const latest = this.getLatestCheck(brief.path);
      if (!latest) continue;
      try {
        const report = JSON.parse(latest.report_json) as {
          claims?: ClaimNodeReport[];
          assumptions?: string[];
        };
        this.reindexBriefSearch(brief.path, brief.namespace, report, latest.checked_at);
      } catch {
        // Ignore malformed historical check payloads during backfill.
      }
    }
  }

  private getLatestCheck(briefPath: string): CheckRow | undefined {
    return this.sql
      .exec<CheckRow>(
        "SELECT * FROM checks WHERE brief_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
        briefPath,
      )
      .toArray()[0];
  }

  /**
   * Load the brief-to-brief adjacency map: `brief_path -> cited_brief_paths[]`.
   * Only edges whose `witness_uri` matches an existing row in `briefs` are included.
   */
  private loadBriefEdgeMap(): Map<string, string[]> {
    const rows = this.sql
      .exec<{ brief_path: string; witness_uri: string }>(
        `SELECT e.brief_path, e.witness_uri
         FROM edges e
         INNER JOIN briefs target ON target.path = e.witness_uri`,
      )
      .toArray();
    const map = new Map<string, string[]>();
    for (const row of rows) {
      const list = map.get(row.brief_path);
      if (list) {
        list.push(row.witness_uri);
      } else {
        map.set(row.brief_path, [row.witness_uri]);
      }
    }
    return map;
  }

  /**
   * Collect assumptions inherited transitively from upstream cited briefs.
   */
  private collectInheritedAssumptions(briefPath: string, briefEdges?: BriefEdgeMap): InheritedAssumption[] {
    const edgeMap = briefEdges ?? this.loadBriefEdgeMap();
    const upstreamPaths = collectUpstreamBriefs([briefPath], edgeMap, false);
    const out: InheritedAssumption[] = [];
    const seen = new Set<string>();

    for (const upPath of upstreamPaths) {
      const latest = this.getLatestCheck(upPath);
      if (!latest) continue;
      try {
        const report = JSON.parse(latest.report_json) as {
          claims?: ClaimNodeReport[];
          assumptions?: string[];
        };
        for (const text of extractReportAssumptions(report)) {
          const key = `${upPath}\0${text}`;
          if (!seen.has(key)) {
            seen.add(key);
            out.push({ text, from_brief: upPath });
          }
        }
      } catch {
        // Ignore malformed historical report JSON.
      }
    }
    return out;
  }

  /**
   * Build the deterministic witness-view Markdown for a brief cited as `(witness "<briefPath>")`.
   */
  private buildBriefWitnessView(
    briefPath: string,
    briefEdges?: BriefEdgeMap,
  ): { markdown: string; latestCheckId: string | null } {
    const latest = this.getLatestCheck(briefPath);
    let report: { claims?: ClaimNodeReport[]; assumptions?: string[] } | null = null;
    if (latest) {
      try {
        report = JSON.parse(latest.report_json) as {
          claims?: ClaimNodeReport[];
          assumptions?: string[];
        };
      } catch {
        report = null;
      }
    }
    const inheritedAssumptions = this.collectInheritedAssumptions(briefPath, briefEdges);
    const markdown = verbalizeBriefWitness({
      path: briefPath,
      report,
      inheritedAssumptions,
    });
    return { markdown, latestCheckId: latest?.id ?? null };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === "GET" && path === "/status") {
        return await this.handleStatus(url);
      }
      if (request.method === "POST" && path === "/briefs/commit") {
        return await this.handleCommitBrief(request);
      }
      if (request.method === "POST" && path === "/briefs/publish") {
        return await this.handlePublishBrief(request);
      }
      if (request.method === "GET" && path === "/briefs") {
        return await this.handleGetBriefs(url);
      }
      if ((request.method === "GET" || request.method === "POST") && path === "/about") {
        return await this.handleAbout(request, url);
      }
      if (request.method === "GET" && path === "/search") {
        return await this.handleSearch(url);
      }

      if (path.startsWith("/briefs/") && path.length > "/briefs/".length) {
        const rawRest = path.slice("/briefs/".length);
        if (request.method === "GET" && rawRest.endsWith("/checks")) {
          const briefPath = normalizeBriefPath(decodeUrlBriefPath(rawRest.slice(0, -"/checks".length)));
          return this.handleGetBriefChecks(briefPath, url);
        }
        const briefPath = normalizeBriefPath(decodeUrlBriefPath(rawRest));
        if (request.method === "GET") {
          return await this.handleGetBriefByPath(briefPath, url);
        }
        if (request.method === "DELETE") {
          return this.handleDeleteBrief(briefPath);
        }
      }

      if (request.method === "POST" && path === "/witnesses/commit") {
        return await this.handleCommitWitness(request);
      }
      if (request.method === "POST" && path === "/witnesses/claim-expired") {
        return await this.handleClaimExpiredWitnesses(request);
      }
      if (request.method === "POST" && path === "/witnesses/wait-refresh") {
        return await this.handleWaitUrlRefresh(request);
      }
      if (request.method === "POST" && path === "/witnesses/touch") {
        return await this.handleTouchWitness(request);
      }
      if (request.method === "GET" && path === "/witnesses") {
        return this.handleGetWitnesses(url);
      }
      if (request.method === "DELETE" && path === "/witnesses") {
        return this.handleDeleteWitness(url);
      }
      return Response.json({ error: "not found" }, { status: 404 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 400 });
    }
  }

  /**
   * Enforce compare-and-swap (CAS) semantics on brief writes:
   * - Creating a new brief requires `expected_sha256` to be omitted/empty.
   * - Updating an existing brief requires `expected_sha256` to match the current `content_sha256`.
   * Returns HTTP 409 Conflict with `actual_sha256` on mismatch.
   */
  private checkCas(briefPath: string, expectedSha256: string | null | undefined): Response | null {
    const existing = this.sql
      .exec<{ content_sha256: string }>("SELECT content_sha256 FROM briefs WHERE path = ?", briefPath)
      .toArray()[0];
    const expected = typeof expectedSha256 === "string" ? expectedSha256.trim() : "";

    if (!existing) {
      if (expected) {
        return Response.json(
          {
            error: `conflict: brief "${briefPath}" does not exist`,
            path: briefPath,
            expected_sha256: expected,
            actual_sha256: null,
          },
          { status: 409 },
        );
      }
      return null;
    }

    if (!expected) {
      return Response.json(
        {
          error: `conflict: brief "${briefPath}" already exists; pass expected_sha256 (from get_brief) to update`,
          path: briefPath,
          expected_sha256: null,
          actual_sha256: existing.content_sha256,
        },
        { status: 409 },
      );
    }

    if (expected !== existing.content_sha256) {
      return Response.json(
        {
          error: `conflict: expected_sha256 does not match current version of brief "${briefPath}"`,
          path: briefPath,
          expected_sha256: expected,
          actual_sha256: existing.content_sha256,
        },
        { status: 409 },
      );
    }

    return null;
  }

  /**
   * Cheaply mark every brief transitively citing `targetUri` (either a raw witness
   * URI or another brief path) as dirty and bump `dirty_gen`.
   */
  private dirtyTransitiveBriefsForTarget(targetUri: string, excludeBriefPath?: string): string[] {
    const directCitersOf = (uri: string): string[] =>
      this.sql
        .exec<{ brief_path: string }>("SELECT DISTINCT brief_path FROM edges WHERE witness_uri = ?", uri)
        .toArray()
        .map((r) => r.brief_path);

    const affected = collectDownstreamBriefs(targetUri, directCitersOf).filter(
      (p) => !excludeBriefPath || p !== excludeBriefPath,
    );
    if (affected.length === 0) return [];
    const placeholders = affected.map(() => "?").join(", ");
    this.sql.exec(
      `UPDATE briefs
       SET dirty = 1, dirty_gen = dirty_gen + 1
       WHERE path IN (${placeholders})`,
      ...affected,
    );
    return affected;
  }

  /**
   * Cheaply mark downstream briefs that `:require` other namespaces as dirty
   * whenever a namespaced brief is created, updated with changed content, or deleted.
   */
  private dirtyDependentBriefs(excludeBriefPath?: string): string[] {
    const affected = excludeBriefPath
      ? this.sql
          .exec<{ path: string }>(
            "SELECT path FROM briefs WHERE has_requires = 1 AND path != ?",
            excludeBriefPath,
          )
          .toArray()
          .map((r) => r.path)
      : this.sql
          .exec<{ path: string }>("SELECT path FROM briefs WHERE has_requires = 1")
          .toArray()
          .map((r) => r.path);
    if (affected.length === 0) return [];
    if (excludeBriefPath) {
      this.sql.exec(
        "UPDATE briefs SET dirty = 1, dirty_gen = dirty_gen + 1 WHERE has_requires = 1 AND path != ?",
        excludeBriefPath,
      );
    } else {
      this.sql.exec("UPDATE briefs SET dirty = 1, dirty_gen = dirty_gen + 1 WHERE has_requires = 1");
    }
    return affected;
  }

  /**
   * Guarantee that every brief in `briefPaths` (and every upstream brief it
   * transitively cites as a witness) is freshly verified in topological order
   * before returning a read. Uses per-brief single-flight coalescing
   * (`inflightRepairs`) keyed by `(brief_path, dirty_gen)`.
   */
  private async ensureFresh(briefPaths: string[], model?: string): Promise<void> {
    if (briefPaths.length === 0) return;
    const modelId = model ?? WORKERS_AI_JEV_MODEL;

    const initialClosure = collectUpstreamBriefs([...new Set(briefPaths)], this.loadBriefEdgeMap(), true);
    const maxAttempts = Math.max(10, initialClosure.length + 5);

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const briefEdgeMap = this.loadBriefEdgeMap();
      const closure = collectUpstreamBriefs([...new Set(briefPaths)], briefEdgeMap, true);
      if (closure.length === 0) return;

      const placeholders = closure.map(() => "?").join(", ");
      const dirtyRows = this.sql
        .exec<{ path: string; dirty_gen: number }>(
          `SELECT path, dirty_gen FROM briefs WHERE path IN (${placeholders}) AND dirty = 1`,
          ...closure,
        )
        .toArray();

      if (dirtyRows.length === 0) return;

      // Only repair dirty briefs whose upstream cited briefs are already clean.
      const readyPaths = new Set(
        selectReadyDirtyBriefs(
          dirtyRows.map((r) => r.path),
          briefEdgeMap,
        ),
      );
      const readyRows = dirtyRows.filter((r) => readyPaths.has(r.path));

      const toAwait = new Set<Promise<void>>();
      const toStart: Array<{ path: string; gen: number }> = [];

      for (const row of readyRows) {
        const existing = this.inflightRepairs.get(row.path);
        if (existing && existing.gen === row.dirty_gen) {
          toAwait.add(existing.promise);
        } else {
          toStart.push({ path: row.path, gen: row.dirty_gen });
        }
      }

      if (toStart.length > 0) {
        // Register synchronously BEFORE any await so concurrent readers coalesce.
        const batchPromise = this.repairDirtyBatch(toStart, modelId).finally(() => {
          for (const item of toStart) {
            const cur = this.inflightRepairs.get(item.path);
            if (cur && cur.promise === batchPromise) {
              this.inflightRepairs.delete(item.path);
            }
          }
        });
        for (const item of toStart) {
          this.inflightRepairs.set(item.path, { gen: item.gen, promise: batchPromise });
        }
        toAwait.add(batchPromise);
      }

      await Promise.all([...toAwait]);
    }
  }

  /**
   * Run one shared batched `WasmCheckSession` over `targets` (all of whose
   * upstream cited briefs are already clean), persisting newly resolved
   * `oracle_cache` entries and clearing `dirty` only when `dirty_gen` has not
   * advanced during the async verification pass.
   */
  private async repairDirtyBatch(
    targets: Array<{ path: string; gen: number }>,
    modelId: string,
  ): Promise<void> {
    const targetPaths = targets.map((t) => t.path);
    const targetGen = new Map(targets.map((t) => [t.path, t.gen]));
    const placeholders = targetPaths.map(() => "?").join(", ");
    const briefs = this.sql
      .exec<BriefRow>(`SELECT * FROM briefs WHERE path IN (${placeholders})`, ...targetPaths)
      .toArray();
    if (briefs.length === 0) return;

    const briefShaByPath = new Map(briefs.map((b) => [b.path, b.content_sha256]));
    const started = Date.now();
    const session = new WasmCheckSession();
    try {
      const namespaces = await this.loadAllNamespaces();
      for (const ns of namespaces) {
        session.addNamespace(ns.path, ns.source, false);
      }

      const activePaths = briefs.map((b) => b.path);
      const activePlaceholders = activePaths.map(() => "?").join(", ");
      const edgeRows = this.sql
        .exec<{ witness_uri: string }>(
          `SELECT DISTINCT witness_uri FROM edges WHERE brief_path IN (${activePlaceholders})`,
          ...activePaths,
        )
        .toArray();

      const briefEdgeMap = this.loadBriefEdgeMap();
      for (const { witness_uri } of edgeRows) {
        const w = this.sql
          .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", witness_uri)
          .toArray()[0];
        if (w) {
          const obj = await this.env.BLOBS.get(w.r2_key);
          if (!obj) continue;
          session.addWitness(witness_uri, new Uint8Array(await obj.arrayBuffer()));
          continue;
        }
        const upstreamBrief = this.sql
          .exec<{ path: string }>("SELECT path FROM briefs WHERE path = ?", witness_uri)
          .toArray()[0];
        if (upstreamBrief) {
          const { markdown } = this.buildBriefWitnessView(upstreamBrief.path, briefEdgeMap);
          session.addWitnessText(witness_uri, markdown);
        }
      }

      for (const brief of briefs) {
        const obj = await this.env.BLOBS.get(brief.r2_key);
        if (!obj) {
          throw new Error(`missing R2 blob ${brief.r2_key} for brief ${brief.path}`);
        }
        session.submitBrief({
          id: brief.path,
          path: brief.path,
          source: await obj.text(),
          isMarkdown: false,
        });
      }

      const pending = session.pendingDigests();
      for (const digest of pending) {
        const cached = this.sql
          .exec<{ answer_json: string }>(
            "SELECT answer_json FROM oracle_cache WHERE digest = ? AND model = ?",
            digest,
            modelId,
          )
          .toArray()[0];
        if (cached) {
          session.resolveCached(digest, cached.answer_json);
        }
      }

      const batches = session.drainBatches();
      const results = await Promise.all(
        batches.map(async (batch) => {
          try {
            const run = await runJevBatch(this.env.AI, batch, { model: modelId });
            return { batch, ok: true as const, response: run.response };
          } catch (err) {
            return {
              batch,
              ok: false as const,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );

      const now = Date.now();
      for (const item of results) {
        if (item.ok) {
          const accepted = session.acceptResponse(item.batch.index, item.response);
          for (const entry of accepted.resolved) {
            this.sql.exec(
              `INSERT OR REPLACE INTO oracle_cache (digest, model, answer_json, created_at)
               VALUES (?, ?, ?, ?)`,
              entry.digest,
              modelId,
              JSON.stringify(entry.answer),
              now,
            );
          }
        } else {
          session.failBatch(item.batch.index, item.error);
        }
      }

      const settled = session.settle(Date.now() - started);

      for (const settledBrief of settled.briefs) {
        const briefPath = settledBrief.id;
        const expectedGen = targetGen.get(briefPath);
        const cur = this.sql
          .exec<{ dirty_gen: number; namespace: string | null }>(
            "SELECT dirty_gen, namespace FROM briefs WHERE path = ?",
            briefPath,
          )
          .toArray()[0];
        // Only record check and clear dirty if the brief still exists at the same generation.
        if (!cur || expectedGen === undefined || cur.dirty_gen !== expectedGen) {
          continue;
        }
        const verifiedClaims = settledBrief.report.claims.filter((c) => c.value === "true").length;
        this.sql.exec(
          `INSERT INTO checks (id, brief_path, brief_sha256, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          briefPath,
          briefShaByPath.get(briefPath) ?? "",
          settledBrief.report.verdict,
          verifiedClaims,
          settledBrief.report.claims.length,
          JSON.stringify(settledBrief.report),
          settled.usage.input_tokens,
          settled.usage.requests,
          settledBrief.report.duration_ms,
          now,
        );
        this.reindexBriefSearch(briefPath, cur.namespace, settledBrief.report, now);
        this.sql.exec("UPDATE briefs SET dirty = 0 WHERE path = ? AND dirty_gen = ?", briefPath, expectedGen);
      }
    } finally {
      session.free();
    }
  }

  private async handleStatus(url: URL): Promise<Response> {
    if (url.searchParams.get("repair") !== "false") {
      const dirtyPaths = this.sql
        .exec<{ path: string }>("SELECT path FROM briefs WHERE dirty = 1")
        .toArray()
        .map((r) => r.path);
      await this.ensureFresh(dirtyPaths);
    }

    const count = (table: string): number => {
      const row = this.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one();
      return Number(row.n ?? 0);
    };

    const dirtyCount = Number(this.sql.exec("SELECT COUNT(*) AS n FROM briefs WHERE dirty = 1").one().n ?? 0);

    const verdictRows = this.sql
      .exec<{ verdict: string; n: number }>(`
        SELECT
          CASE
            WHEN b.dirty = 1 THEN 'dirty'
            ELSE COALESCE(latest.verdict, 'unchecked')
          END AS verdict,
          COUNT(*) AS n
        FROM briefs b
        LEFT JOIN (
          SELECT brief_path, verdict
          FROM (
            SELECT brief_path, verdict,
                   ROW_NUMBER() OVER (PARTITION BY brief_path ORDER BY checked_at DESC, rowid DESC) AS rn
            FROM checks
          )
          WHERE rn = 1
        ) latest ON latest.brief_path = b.path
        GROUP BY 1
      `)
      .toArray();

    const verdicts: Record<string, number> = {
      true: 0,
      false: 0,
      unknown: 0,
      unchecked: 0,
      dirty: 0,
    };
    for (const row of verdictRows) {
      verdicts[row.verdict] = Number(row.n ?? 0);
    }

    const wasmInfo = getEngineInfo();
    return Response.json({
      engine: {
        ...wasmInfo,
        default_model: WORKERS_AI_JEV_MODEL,
        wasm_default_model: wasmInfo.default_model,
      },
      counts: {
        briefs: count("briefs"),
        edges: count("edges"),
        witnesses: count("witnesses"),
        checks: count("checks"),
        oracle_cache: count("oracle_cache"),
        dirty_briefs: dirtyCount,
      },
      verdicts,
    });
  }

  private async loadAllNamespaces(
    excludePath?: string,
  ): Promise<Array<{ path: string; source: string; content_sha256: string }>> {
    const rows = this.sql.exec<BriefRow>("SELECT * FROM briefs WHERE namespace IS NOT NULL").toArray();
    const loaded: Array<{
      path: string;
      source: string;
      content_sha256: string;
    }> = [];
    for (const row of rows) {
      if (excludePath && row.path === excludePath) continue;
      const obj = await this.env.BLOBS.get(row.r2_key);
      if (!obj) continue;
      loaded.push({
        path: row.path,
        source: await obj.text(),
        content_sha256: row.content_sha256,
      });
    }
    return loaded;
  }

  /**
   * Commit a brief whose raw source blob has already been stored content-addressed in R2.
   * Enforces CAS via `expected_sha256`, unified path uniqueness against `witnesses`,
   * acyclicity against `briefs`, and marks downstream citing/dependent briefs dirty.
   */
  private async handleCommitBrief(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      expected_sha256?: string | null;
      is_markdown?: boolean;
      deduplicated?: boolean;
    };
    if (body.is_markdown === true) {
      return Response.json(
        {
          error:
            "Markdown briefs with brief fences are not supported; publish pure .brief source at an extensionless path",
        },
        { status: 400 },
      );
    }
    if (!body.path || !body.r2_key || !body.content_sha256) {
      return Response.json({ error: "`path`, `r2_key`, and `content_sha256` are required" }, { status: 400 });
    }
    const briefPath = normalizeBriefPath(body.path);
    assertContentAddressedKey(body.r2_key, body.content_sha256, request.headers.get("x-tether-hash"));

    const witnessCollision = this.sql
      .exec<{ uri: string }>("SELECT uri FROM witnesses WHERE uri = ?", briefPath)
      .toArray()[0];
    if (witnessCollision) {
      return Response.json(
        { error: `conflict: path "${briefPath}" is already occupied by a witness` },
        { status: 409 },
      );
    }

    const preConflict = this.checkCas(briefPath, body.expected_sha256);
    if (preConflict) return preConflict;

    const obj = await this.env.BLOBS.get(body.r2_key);
    if (!obj) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }
    const source = await obj.text();
    const namespaces = await this.loadAllNamespaces(briefPath);
    const inspection = inspectBrief(source, {
      isMarkdown: false,
      path: briefPath,
      namespaces,
    });

    // Reject cyclic brief-as-witness references.
    const briefEdgeMap = this.loadBriefEdgeMap();
    const directBriefTargets = inspection.cited_witnesses.filter(
      (uri) =>
        uri === briefPath ||
        this.sql.exec<{ path: string }>("SELECT path FROM briefs WHERE path = ?", uri).toArray().length > 0,
    );
    const cycle = findBriefCycle(briefPath, directBriefTargets, briefEdgeMap);
    if (cycle) {
      return Response.json({ error: `cyclic brief citation: ${cycle.join(" -> ")}` }, { status: 400 });
    }

    // Atomic CAS + collision re-check after async R2 reads.
    const postWitnessCollision = this.sql
      .exec<{ uri: string }>("SELECT uri FROM witnesses WHERE uri = ?", briefPath)
      .toArray()[0];
    if (postWitnessCollision) {
      return Response.json(
        { error: `conflict: path "${briefPath}" is already occupied by a witness` },
        { status: 409 },
      );
    }
    const commitConflict = this.checkCas(briefPath, body.expected_sha256);
    if (commitConflict) return commitConflict;

    const prevBrief = this.sql
      .exec<{ namespace: string | null; content_sha256: string }>(
        "SELECT namespace, content_sha256 FROM briefs WHERE path = ?",
        briefPath,
      )
      .toArray()[0];

    const hasRequires = source.includes(":require") ? 1 : 0;
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO briefs (path, namespace, r2_key, content_sha256, claim_count, dirty, dirty_gen, has_requires, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         namespace = excluded.namespace,
         r2_key = excluded.r2_key,
         content_sha256 = excluded.content_sha256,
         claim_count = excluded.claim_count,
         dirty = 1,
         dirty_gen = briefs.dirty_gen + 1,
         has_requires = excluded.has_requires,
         updated_at = excluded.updated_at`,
      briefPath,
      inspection.namespace,
      body.r2_key,
      body.content_sha256,
      inspection.claim_count,
      hasRequires,
      now,
    );

    this.sql.exec("DELETE FROM edges WHERE brief_path = ?", briefPath);
    for (const uri of inspection.cited_witnesses) {
      this.sql.exec(
        "INSERT OR IGNORE INTO edges (brief_path, witness_uri, witness_prefix) VALUES (?, ?, ?)",
        briefPath,
        uri,
        witnessPrefixOf(uri),
      );
    }

    const nsAffected = Boolean(prevBrief?.namespace || inspection.namespace);
    const contentChanged = !prevBrief || prevBrief.content_sha256 !== body.content_sha256;
    const dirtied = new Set<string>();
    if (contentChanged) {
      for (const p of this.dirtyTransitiveBriefsForTarget(briefPath, briefPath)) {
        dirtied.add(p);
      }
      if (nsAffected) {
        for (const p of this.dirtyDependentBriefs(briefPath)) {
          dirtied.add(p);
        }
      }
    }

    return Response.json({
      path: briefPath,
      r2_key: body.r2_key,
      content_sha256: body.content_sha256,
      blob_deduplicated: body.deduplicated ?? false,
      dirty: true,
      dirtied_dependent_brief_paths: [...dirtied].sort(),
      inspection,
    });
  }

  /**
   * Check-gated publish with enforced CAS (`expected_sha256`), unified path
   * uniqueness, brief-as-witness resolution (auto-repairing dirty upstream
   * briefs first), cycle rejection, and transitive downstream dirtying.
   */
  private async handlePublishBrief(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      expected_sha256?: string | null;
      is_markdown?: boolean;
      model?: string;
      deduplicated?: boolean;
    };
    if (body.is_markdown === true) {
      return Response.json(
        {
          error:
            "Markdown briefs with brief fences are not supported; publish pure .brief source at an extensionless path",
        },
        { status: 400 },
      );
    }
    if (!body.path || !body.r2_key || !body.content_sha256) {
      return Response.json({ error: "`path`, `r2_key`, and `content_sha256` are required" }, { status: 400 });
    }
    const briefPath = normalizeBriefPath(body.path);
    assertContentAddressedKey(body.r2_key, body.content_sha256, request.headers.get("x-tether-hash"));

    const witnessCollision = this.sql
      .exec<{ uri: string }>("SELECT uri FROM witnesses WHERE uri = ?", briefPath)
      .toArray()[0];
    if (witnessCollision) {
      return Response.json(
        { error: `conflict: path "${briefPath}" is already occupied by a witness` },
        { status: 409 },
      );
    }

    // Fast-fail on CAS mismatch before burning Workers AI tokens.
    const preConflict = this.checkCas(briefPath, body.expected_sha256);
    if (preConflict) return preConflict;

    const obj = await this.env.BLOBS.get(body.r2_key);
    if (!obj) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }
    const source = await obj.text();
    const modelId = body.model ?? WORKERS_AI_JEV_MODEL;
    const namespaces = await this.loadAllNamespaces(briefPath);
    const nsShaSnapshot = new Map(namespaces.map((ns) => [ns.path, ns.content_sha256]));
    const inspection = inspectBrief(source, {
      isMarkdown: false,
      path: briefPath,
      namespaces,
    });

    // Identify cited briefs and reject cycles before running Jev.
    const citedBriefPaths = inspection.cited_witnesses.filter(
      (uri) =>
        uri === briefPath ||
        this.sql.exec<{ path: string }>("SELECT path FROM briefs WHERE path = ?", uri).toArray().length > 0,
    );
    const cycle = findBriefCycle(briefPath, citedBriefPaths, this.loadBriefEdgeMap());
    if (cycle) {
      return Response.json({ error: `cyclic brief citation: ${cycle.join(" -> ")}` }, { status: 400 });
    }

    // Ensure every upstream cited brief is freshly verified before reading its witness view.
    if (citedBriefPaths.length > 0) {
      await this.ensureFresh(citedBriefPaths, modelId);
    }

    const started = Date.now();
    const session = new WasmCheckSession();
    try {
      for (const ns of namespaces) {
        session.addNamespace(ns.path, ns.source, false);
      }

      const witnessShaSnapshot = new Map<string, string | null>();
      const upstreamBriefSnapshot = new Map<
        string,
        { sha: string; dirtyGen: number; checkId: string | null }
      >();
      const briefEdgeMap = this.loadBriefEdgeMap();

      for (const witnessUri of inspection.cited_witnesses) {
        const w = this.sql.exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", witnessUri).toArray()[0];
        if (w) {
          witnessShaSnapshot.set(witnessUri, w.content_sha256);
          const wObj = await this.env.BLOBS.get(w.r2_key);
          if (!wObj) continue;
          session.addWitness(witnessUri, new Uint8Array(await wObj.arrayBuffer()));
          continue;
        }
        const upstreamBrief = this.sql
          .exec<BriefRow>("SELECT * FROM briefs WHERE path = ?", witnessUri)
          .toArray()[0];
        if (upstreamBrief) {
          const { markdown, latestCheckId } = this.buildBriefWitnessView(upstreamBrief.path, briefEdgeMap);
          upstreamBriefSnapshot.set(witnessUri, {
            sha: upstreamBrief.content_sha256,
            dirtyGen: upstreamBrief.dirty_gen,
            checkId: latestCheckId,
          });
          session.addWitnessText(witnessUri, markdown);
          continue;
        }
        witnessShaSnapshot.set(witnessUri, null);
      }

      session.submitBrief({
        id: briefPath,
        path: briefPath,
        source,
        isMarkdown: false,
      });

      const pending = session.pendingDigests();
      let cacheHits = 0;
      for (const digest of pending) {
        const cached = this.sql
          .exec<{ answer_json: string }>(
            "SELECT answer_json FROM oracle_cache WHERE digest = ? AND model = ?",
            digest,
            modelId,
          )
          .toArray()[0];
        if (cached) {
          cacheHits += session.resolveCached(digest, cached.answer_json);
        }
      }

      const batches = session.drainBatches();
      const results = await Promise.all(
        batches.map(async (batch) => {
          try {
            const run = await runJevBatch(this.env.AI, batch, { model: modelId });
            return { batch, ok: true as const, response: run.response };
          } catch (err) {
            return {
              batch,
              ok: false as const,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        }),
      );

      const now = Date.now();
      for (const item of results) {
        if (item.ok) {
          const accepted = session.acceptResponse(item.batch.index, item.response);
          for (const entry of accepted.resolved) {
            this.sql.exec(
              `INSERT OR REPLACE INTO oracle_cache (digest, model, answer_json, created_at)
               VALUES (?, ?, ?, ?)`,
              entry.digest,
              modelId,
              JSON.stringify(entry.answer),
              now,
            );
          }
        } else {
          session.failBatch(item.batch.index, item.error);
        }
      }

      const settled = session.settle(Date.now() - started);
      const settledBrief = settled.briefs[0];
      const report = settledBrief.report;

      if (report.verdict !== "true") {
        return Response.json(
          {
            published: false,
            path: briefPath,
            model: modelId,
            verdict: report.verdict,
            failures: collectClaimFailures(report.claims),
            cache_hits: cacheHits,
            batches_run: batches.length,
            report,
          },
          { status: 422 },
        );
      }

      // Atomic CAS + collision + cycle re-check after async verification.
      const postWitnessCollision = this.sql
        .exec<{ uri: string }>("SELECT uri FROM witnesses WHERE uri = ?", briefPath)
        .toArray()[0];
      if (postWitnessCollision) {
        return Response.json(
          { error: `conflict: path "${briefPath}" is already occupied by a witness` },
          { status: 409 },
        );
      }
      const commitConflict = this.checkCas(briefPath, body.expected_sha256);
      if (commitConflict) return commitConflict;

      const postCycle = findBriefCycle(briefPath, citedBriefPaths, this.loadBriefEdgeMap());
      if (postCycle) {
        return Response.json({ error: `cyclic brief citation: ${postCycle.join(" -> ")}` }, { status: 400 });
      }

      // Detect if any cited witness, upstream brief, or linked namespace changed while Jev was in flight.
      let inputsMutatedMidFlight = false;
      for (const [uri, snapSha] of witnessShaSnapshot) {
        const cur = this.sql
          .exec<{ content_sha256: string }>("SELECT content_sha256 FROM witnesses WHERE uri = ?", uri)
          .toArray()[0];
        if ((cur?.content_sha256 ?? null) !== snapSha) {
          inputsMutatedMidFlight = true;
          break;
        }
      }
      if (!inputsMutatedMidFlight) {
        for (const [upPath, snap] of upstreamBriefSnapshot) {
          const cur = this.sql
            .exec<{ content_sha256: string; dirty_gen: number }>(
              "SELECT content_sha256, dirty_gen FROM briefs WHERE path = ?",
              upPath,
            )
            .toArray()[0];
          const curCheck = this.getLatestCheck(upPath);
          if (
            !cur ||
            cur.content_sha256 !== snap.sha ||
            cur.dirty_gen !== snap.dirtyGen ||
            (curCheck?.id ?? null) !== snap.checkId
          ) {
            inputsMutatedMidFlight = true;
            break;
          }
        }
      }
      if (!inputsMutatedMidFlight && source.includes(":require")) {
        const curNsRows = this.sql
          .exec<{ path: string; content_sha256: string }>(
            "SELECT path, content_sha256 FROM briefs WHERE namespace IS NOT NULL AND path != ?",
            briefPath,
          )
          .toArray();
        if (curNsRows.length !== nsShaSnapshot.size) {
          inputsMutatedMidFlight = true;
        } else {
          for (const row of curNsRows) {
            if (nsShaSnapshot.get(row.path) !== row.content_sha256) {
              inputsMutatedMidFlight = true;
              break;
            }
          }
        }
      }

      const prevBrief = this.sql
        .exec<{ namespace: string | null; content_sha256: string }>(
          "SELECT namespace, content_sha256 FROM briefs WHERE path = ?",
          briefPath,
        )
        .toArray()[0];

      const hasRequires = source.includes(":require") ? 1 : 0;
      const dirtyFlag = inputsMutatedMidFlight ? 1 : 0;

      // All claims verified — atomically index brief, bi-directional edges, and check record.
      this.sql.exec(
        `INSERT INTO briefs (path, namespace, r2_key, content_sha256, claim_count, dirty, dirty_gen, has_requires, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           namespace = excluded.namespace,
           r2_key = excluded.r2_key,
           content_sha256 = excluded.content_sha256,
           claim_count = excluded.claim_count,
           dirty = excluded.dirty,
           dirty_gen = briefs.dirty_gen + 1,
           has_requires = excluded.has_requires,
           updated_at = excluded.updated_at`,
        briefPath,
        inspection.namespace,
        body.r2_key,
        body.content_sha256,
        inspection.claim_count,
        dirtyFlag,
        hasRequires,
        now,
      );

      this.sql.exec("DELETE FROM edges WHERE brief_path = ?", briefPath);
      for (const uri of inspection.cited_witnesses) {
        this.sql.exec(
          "INSERT OR IGNORE INTO edges (brief_path, witness_uri, witness_prefix) VALUES (?, ?, ?)",
          briefPath,
          uri,
          witnessPrefixOf(uri),
        );
      }

      const verifiedClaims = report.claims.filter((c) => c.value === "true").length;
      this.sql.exec(
        `INSERT INTO checks (id, brief_path, brief_sha256, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        briefPath,
        body.content_sha256,
        report.verdict,
        verifiedClaims,
        report.claims.length,
        JSON.stringify(report),
        settled.usage.input_tokens,
        settled.usage.requests,
        report.duration_ms,
        now,
      );
      this.reindexBriefSearch(briefPath, inspection.namespace, report, now);

      const nsAffected = Boolean(prevBrief?.namespace || inspection.namespace);
      const contentChanged = !prevBrief || prevBrief.content_sha256 !== body.content_sha256;
      const dirtied = new Set<string>();
      if (contentChanged) {
        for (const p of this.dirtyTransitiveBriefsForTarget(briefPath, briefPath)) {
          dirtied.add(p);
        }
        if (nsAffected) {
          for (const p of this.dirtyDependentBriefs(briefPath)) {
            dirtied.add(p);
          }
        }
      }
      const dirtiedBriefPaths = [...dirtied].sort();

      const inheritedAssumptions = this.collectInheritedAssumptions(briefPath);
      const citingBriefs = this.sql
        .exec<{ brief_path: string }>(
          "SELECT brief_path FROM edges WHERE witness_uri = ? ORDER BY brief_path ASC",
          briefPath,
        )
        .toArray()
        .map((r) => r.brief_path);
      const markdown = verbalizeBriefReader({
        path: briefPath,
        verdict: report.verdict,
        report,
        inheritedAssumptions,
        citingBriefs,
      });

      return Response.json({
        published: true,
        path: briefPath,
        r2_key: body.r2_key,
        content_sha256: body.content_sha256,
        blob_deduplicated: body.deduplicated ?? false,
        model: modelId,
        cited_witnesses: inspection.cited_witnesses,
        verdict: report.verdict,
        verified_claims: verifiedClaims,
        assumptions: report.assumptions,
        inherited_assumptions: inheritedAssumptions,
        markdown,
        cache_hits: cacheHits,
        batches_run: batches.length,
        ...(dirtiedBriefPaths.length > 0 ? { dirtied_dependent_brief_paths: dirtiedBriefPaths } : {}),
        report,
      });
    } finally {
      session.free();
    }
  }

  /**
   * Return only currently-verified claims and explicit (assume ...) statements
   * about one or more witness URIs (including brief paths) and/or path prefixes
   * (plus drifted/unchecked brief paths separately).
   */
  private async handleAbout(request: Request, url: URL): Promise<Response> {
    const uriList: string[] = [];
    const prefixList: string[] = [];

    if (request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        uri?: string;
        prefix?: string;
        uris?: unknown;
        prefixes?: unknown;
      };
      if (typeof body.uri === "string" && body.uri.trim()) uriList.push(body.uri.trim());
      if (Array.isArray(body.uris)) {
        for (const u of body.uris) {
          if (typeof u === "string" && u.trim()) uriList.push(u.trim());
        }
      }
      if (typeof body.prefix === "string" && body.prefix.trim()) prefixList.push(body.prefix.trim());
      if (Array.isArray(body.prefixes)) {
        for (const p of body.prefixes) {
          if (typeof p === "string" && p.trim()) prefixList.push(p.trim());
        }
      }
    } else {
      for (const u of url.searchParams.getAll("uri")) {
        if (u.trim()) uriList.push(u.trim());
      }
      for (const p of url.searchParams.getAll("prefix")) {
        if (p.trim()) prefixList.push(p.trim());
      }
    }

    const uris = [...new Set(uriList)];
    const prefixes = [...new Set(prefixList)];
    const hasFilter = uris.length > 0 || prefixes.length > 0;

    const loadMatchingBriefs = (): BriefRow[] => {
      if (!hasFilter) {
        return this.sql.exec<BriefRow>("SELECT * FROM briefs ORDER BY path ASC").toArray();
      }
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (uris.length > 0) {
        clauses.push(`e.witness_uri IN (${uris.map(() => "?").join(", ")})`);
        params.push(...uris);
      }
      for (const p of prefixes) {
        clauses.push("(e.witness_uri LIKE ? OR e.witness_prefix LIKE ?)");
        params.push(`${p}%`, `${p}%`);
      }
      return this.sql
        .exec<BriefRow>(
          `SELECT DISTINCT b.* FROM briefs b
           INNER JOIN edges e ON e.brief_path = b.path
           WHERE ${clauses.join(" OR ")}
           ORDER BY b.path ASC`,
          ...params,
        )
        .toArray();
    };

    let briefs = loadMatchingBriefs();
    await this.ensureFresh(briefs.map((b) => b.path));
    briefs = loadMatchingBriefs();

    const briefEdgeMap = this.loadBriefEdgeMap();
    const uriSet = new Set(uris);
    const matchedUriSet = new Set<string>();
    const verifiedClaims: Array<{
      brief_path: string;
      namespace: string | null;
      text: string;
      cites: string[];
      oracle?: ClaimNodeReport["oracle"];
      checked_at: number;
    }> = [];
    const assumptions: Array<{ brief_path: string; text: string; from_brief?: string }> = [];
    const seenAssumptions = new Set<string>();
    const driftedBriefs: Array<{ path: string; verdict: string; checked_at: number }> = [];
    const uncheckedBriefPaths: string[] = [];

    for (const brief of briefs) {
      const latest = this.getLatestCheck(brief.path);

      if (!latest) {
        uncheckedBriefPaths.push(brief.path);
        continue;
      }

      if (latest.verdict !== "true") {
        driftedBriefs.push({
          path: brief.path,
          verdict: latest.verdict,
          checked_at: latest.checked_at,
        });
      }

      const report = JSON.parse(latest.report_json) as {
        claims?: ClaimNodeReport[];
        assumptions?: string[];
      };
      const extracted = extractReportStatements(report);

      let contributed = 0;
      for (const stmt of extracted.verified) {
        const cites = stmt.cites;
        const matchedByUri = cites.filter((c) => uriSet.has(c));
        const matchedByPrefix =
          prefixes.length > 0 && cites.some((c) => prefixes.some((p) => c.startsWith(p)));
        const matchesScope = !hasFilter || matchedByUri.length > 0 || matchedByPrefix;
        if (matchesScope) {
          for (const u of matchedByUri) matchedUriSet.add(u);
          verifiedClaims.push({
            brief_path: brief.path,
            namespace: brief.namespace,
            text: stmt.text,
            cites,
            ...(stmt.oracle ? { oracle: stmt.oracle } : {}),
            checked_at: latest.checked_at,
          });
          contributed += 1;
        }
      }
      if (contributed > 0) {
        for (const text of extracted.assumptions) {
          const key = `${brief.path}\0\0${text}`;
          if (!seenAssumptions.has(key)) {
            seenAssumptions.add(key);
            assumptions.push({ brief_path: brief.path, text });
          }
        }
        for (const inh of this.collectInheritedAssumptions(brief.path, briefEdgeMap)) {
          const key = `${brief.path}\0${inh.from_brief}\0${inh.text}`;
          if (!seenAssumptions.has(key)) {
            seenAssumptions.add(key);
            assumptions.push({
              brief_path: brief.path,
              text: inh.text,
              from_brief: inh.from_brief,
            });
          }
        }
      }
    }

    return Response.json({
      ...(uris.length === 1 ? { uri: uris[0] } : {}),
      ...(uris.length > 1 ? { uris } : {}),
      ...(prefixes.length === 1 ? { prefix: prefixes[0] } : {}),
      ...(prefixes.length > 1 ? { prefixes } : {}),
      ...(uris.length > 0 ? { matched_uris: [...matchedUriSet].sort() } : {}),
      claims: verifiedClaims,
      assumptions,
      drifted_briefs: driftedBriefs,
      unchecked_brief_paths: uncheckedBriefPaths,
    });
  }

  /**
   * Native DO SQLite FTS5 BM25 search over live-verified claims, explicit
   * assumptions, brief paths, namespaces, and cited witness URIs.
   */
  private async handleSearch(url: URL): Promise<Response> {
    const rawQuery = (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim();
    if (!rawQuery) {
      return Response.json({ error: "`q` query parameter is required" }, { status: 400 });
    }
    const ftsQuery = buildFts5Query(rawQuery);
    if (!ftsQuery) {
      return Response.json(
        { error: "`q` must contain at least one searchable word or identifier" },
        { status: 400 },
      );
    }

    const kindParam = (url.searchParams.get("kind") ?? "all").trim().toLowerCase();
    const kindFilter = kindParam === "claim" || kindParam === "assumption" ? kindParam : null;
    const pathPrefix = normalizeDirPrefix(url.searchParams.get("path_prefix"));
    const limitParam = Number(url.searchParams.get("limit") ?? 20);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 100) : 20;

    if (url.searchParams.get("repair") !== "false") {
      const dirtyRows = pathPrefix
        ? this.sql
            .exec<{ path: string }>(
              "SELECT path FROM briefs WHERE dirty = 1 AND path LIKE ?",
              `${pathPrefix}%`,
            )
            .toArray()
        : this.sql.exec<{ path: string }>("SELECT path FROM briefs WHERE dirty = 1").toArray();
      if (dirtyRows.length > 0) {
        await this.ensureFresh(dirtyRows.map((r) => r.path));
      }
    }

    const whereClauses = ["search_fts MATCH ?"];
    const params: unknown[] = [ftsQuery];
    if (kindFilter) {
      whereClauses.push("d.kind = ?");
      params.push(kindFilter);
    }
    if (pathPrefix) {
      whereClauses.push("d.brief_path LIKE ?");
      params.push(`${pathPrefix}%`);
    }
    params.push(limit);

    const rows = this.sql
      .exec<{
        brief_path: string;
        namespace: string;
        kind: "claim" | "assumption";
        text: string;
        cites_json: string;
        checked_at: number;
        rank: number;
      }>(
        `SELECT
           d.brief_path,
           d.namespace,
           d.kind,
           d.text,
           d.cites_json,
           d.checked_at,
           bm25(search_fts, 4.0, 1.5, 1.0, 2.0) AS rank
         FROM search_fts
         INNER JOIN search_docs d ON d.id = search_fts.rowid
         WHERE ${whereClauses.join(" AND ")}
         ORDER BY rank ASC
         LIMIT ?`,
        ...params,
      )
      .toArray();

    const hits = rows.map((row) => ({
      kind: row.kind,
      brief_path: row.brief_path,
      namespace: row.namespace || null,
      text: row.text,
      cites: JSON.parse(row.cites_json) as string[],
      rank: Number(row.rank),
      checked_at: row.checked_at,
    }));

    const driftedBriefs = this.sql
      .exec<{ path: string; verdict: string; checked_at: number }>(
        `SELECT b.path, latest.verdict, latest.checked_at
         FROM briefs b
         INNER JOIN (
           SELECT brief_path, verdict, checked_at
           FROM (
             SELECT brief_path, verdict, checked_at,
                    ROW_NUMBER() OVER (PARTITION BY brief_path ORDER BY checked_at DESC, rowid DESC) AS rn
             FROM checks
           )
           WHERE rn = 1
         ) latest ON latest.brief_path = b.path
         WHERE latest.verdict != 'true'${pathPrefix ? " AND b.path LIKE ?" : ""}
         ORDER BY b.path ASC`,
        ...(pathPrefix ? [`${pathPrefix}%`] : []),
      )
      .toArray();

    return Response.json({
      query: rawQuery,
      fts_query: ftsQuery,
      ...(kindFilter ? { kind: kindFilter } : {}),
      ...(pathPrefix ? { path_prefix: pathPrefix } : {}),
      total_hits: hits.length,
      hits,
      drifted_briefs: driftedBriefs,
    });
  }

  /**
   * List briefs with live verdict/drift status, supporting both:
   * - S3/R2-style directory browsing (`path_prefix`, `recursive=true|false`, returning `directories`)
   * - Bi-directional witness/brief reverse lookup (`witness_uri`/`uri`, `witness_prefix`/`prefix`)
   */
  private async handleGetBriefs(url: URL): Promise<Response> {
    const witnessUri = url.searchParams.get("witness_uri") ?? url.searchParams.get("uri");
    const witnessPrefix = url.searchParams.get("witness_prefix") ?? url.searchParams.get("prefix");
    const pathPrefix = normalizeDirPrefix(url.searchParams.get("path_prefix"));
    const recursive = url.searchParams.get("recursive") !== "false";

    const loadRows = (): BriefRow[] => {
      if (witnessUri) {
        return this.sql
          .exec<BriefRow>(
            `SELECT b.* FROM briefs b
             INNER JOIN edges e ON e.brief_path = b.path
             WHERE e.witness_uri = ?
             ORDER BY b.path ASC`,
            witnessUri,
          )
          .toArray();
      }
      if (witnessPrefix) {
        const likePattern = `${witnessPrefix}%`;
        return this.sql
          .exec<BriefRow>(
            `SELECT DISTINCT b.* FROM briefs b
             INNER JOIN edges e ON e.brief_path = b.path
             WHERE e.witness_uri LIKE ? OR e.witness_prefix LIKE ?
             ORDER BY b.path ASC`,
            likePattern,
            likePattern,
          )
          .toArray();
      }
      if (pathPrefix) {
        return this.sql
          .exec<BriefRow>("SELECT * FROM briefs WHERE path LIKE ? ORDER BY path ASC", `${pathPrefix}%`)
          .toArray();
      }
      return this.sql.exec<BriefRow>("SELECT * FROM briefs ORDER BY path ASC").toArray();
    };

    const filterAndCollectDirs = (allRows: BriefRow[]) => {
      const scoped = pathPrefix ? allRows.filter((r) => r.path.startsWith(pathPrefix)) : allRows;
      const dirSet = new Set<string>();
      const visible: BriefRow[] = [];
      for (const row of scoped) {
        const rel = pathPrefix ? row.path.slice(pathPrefix.length) : row.path;
        const slashIdx = rel.indexOf("/");
        if (slashIdx >= 0) {
          dirSet.add(`${pathPrefix}${rel.slice(0, slashIdx + 1)}`);
          if (recursive) {
            visible.push(row);
          }
        } else {
          visible.push(row);
        }
      }
      return { visible, directories: [...dirSet].sort() };
    };

    let { visible, directories } = filterAndCollectDirs(loadRows());
    if (url.searchParams.get("repair") !== "false") {
      await this.ensureFresh(visible.map((r) => r.path));
      ({ visible, directories } = filterAndCollectDirs(loadRows()));
    }

    const briefs = visible.map((row) => {
      const latest = this.getLatestCheck(row.path);
      const edges = this.sql
        .exec<{ witness_uri: string }>(
          "SELECT witness_uri FROM edges WHERE brief_path = ? ORDER BY witness_uri ASC",
          row.path,
        )
        .toArray()
        .map((e) => e.witness_uri);
      const verdict = row.dirty === 1 ? "dirty" : (latest?.verdict ?? "unchecked");
      return {
        ...row,
        dirty: row.dirty === 1,
        verdict,
        drifted: verdict !== "true" && verdict !== "unchecked" && verdict !== "dirty",
        verified_claims: latest?.verified_claims ?? null,
        checked_at: latest?.checked_at ?? null,
        edges,
      };
    });

    return Response.json({
      ...(pathPrefix ? { path_prefix: pathPrefix } : {}),
      recursive,
      directories,
      briefs,
    });
  }

  private async handleGetBriefByPath(briefPath: string, url: URL): Promise<Response> {
    let brief = this.sql.exec<BriefRow>("SELECT * FROM briefs WHERE path = ?", briefPath).toArray()[0];
    if (!brief) {
      return Response.json({ error: `brief ${briefPath} not found` }, { status: 404 });
    }

    await this.ensureFresh([briefPath]);
    brief = this.sql.exec<BriefRow>("SELECT * FROM briefs WHERE path = ?", briefPath).toArray()[0];
    if (!brief) {
      return Response.json({ error: `brief ${briefPath} not found` }, { status: 404 });
    }

    const edges = this.sql
      .exec<{ witness_uri: string }>(
        "SELECT witness_uri FROM edges WHERE brief_path = ? ORDER BY witness_uri ASC",
        briefPath,
      )
      .toArray()
      .map((r) => r.witness_uri);

    const citingBriefs = this.sql
      .exec<{ brief_path: string }>(
        "SELECT brief_path FROM edges WHERE witness_uri = ? ORDER BY brief_path ASC",
        briefPath,
      )
      .toArray()
      .map((r) => r.brief_path);

    const latestRow = this.getLatestCheck(briefPath);
    const parsedReport = latestRow
      ? (JSON.parse(latestRow.report_json) as {
          verdict: string;
          claims?: ClaimNodeReport[];
          assumptions?: string[];
        })
      : null;

    const includeSet = new Set(
      (url.searchParams.get("include") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );

    const latestCheck = latestRow
      ? {
          id: latestRow.id,
          brief_sha256: latestRow.brief_sha256,
          verdict: latestRow.verdict,
          verified_claims: latestRow.verified_claims,
          total_claims: latestRow.total_claims,
          input_tokens: latestRow.input_tokens,
          requests: latestRow.requests,
          duration_ms: latestRow.duration_ms,
          checked_at: latestRow.checked_at,
          ...(includeSet.has("report") ? { report: parsedReport } : {}),
        }
      : null;

    let source: string | undefined;
    if (includeSet.has("source")) {
      const obj = await this.env.BLOBS.get(brief.r2_key);
      if (obj) {
        source = await obj.text();
      }
    }

    const verdict = brief.dirty === 1 ? "dirty" : (latestRow?.verdict ?? "unchecked");
    const inheritedAssumptions = this.collectInheritedAssumptions(briefPath);
    const markdown = verbalizeBriefReader({
      path: briefPath,
      verdict,
      report: parsedReport,
      inheritedAssumptions,
      citingBriefs,
    });

    return Response.json({
      brief: {
        ...brief,
        dirty: brief.dirty === 1,
        verdict,
        drifted: latestRow ? latestRow.verdict !== "true" : false,
      },
      markdown,
      edges,
      citing_briefs: citingBriefs,
      inherited_assumptions: inheritedAssumptions,
      latest_check: latestCheck,
      ...(source !== undefined ? { source } : {}),
    });
  }

  private handleDeleteBrief(briefPath: string): Response {
    const existing = this.sql
      .exec<{ path: string; namespace: string | null }>(
        "SELECT path, namespace FROM briefs WHERE path = ?",
        briefPath,
      )
      .toArray()[0];
    if (!existing) {
      return Response.json({ error: `brief ${briefPath} not found` }, { status: 404 });
    }
    const dirtied = new Set<string>(this.dirtyTransitiveBriefsForTarget(briefPath, briefPath));
    // Immutable R2 blobs are intentionally retained for historical checks auditability.
    this.sql.exec("DELETE FROM edges WHERE brief_path = ?", briefPath);
    this.sql.exec("DELETE FROM search_docs WHERE brief_path = ?", briefPath);
    this.sql.exec("DELETE FROM briefs WHERE path = ?", briefPath);
    if (existing.namespace) {
      for (const p of this.dirtyDependentBriefs(briefPath)) {
        dirtied.add(p);
      }
    }
    const dirtiedBriefPaths = [...dirtied].sort();
    return Response.json({
      deleted: true,
      path: briefPath,
      ...(dirtiedBriefPaths.length > 0 ? { dirtied_dependent_brief_paths: dirtiedBriefPaths } : {}),
    });
  }

  private handleGetBriefChecks(briefPath: string, url: URL): Response {
    const limitParam = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 50;
    const includeReport = (url.searchParams.get("include") ?? "")
      .split(",")
      .map((s) => s.trim())
      .includes("report");

    const rows = this.sql
      .exec<CheckRow>(
        "SELECT * FROM checks WHERE brief_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT ?",
        briefPath,
        limit,
      )
      .toArray();

    const checks = rows.map((row) => ({
      id: row.id,
      brief_path: row.brief_path,
      brief_sha256: row.brief_sha256,
      verdict: row.verdict,
      verified_claims: row.verified_claims,
      total_claims: row.total_claims,
      input_tokens: row.input_tokens,
      requests: row.requests,
      duration_ms: row.duration_ms,
      checked_at: row.checked_at,
      ...(includeReport ? { report: JSON.parse(row.report_json) } : {}),
    }));

    return Response.json({ brief_path: briefPath, checks });
  }

  private releaseUrlRefresh(uri: string): void {
    const entry = this.inflightUrlRefreshes.get(uri);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.inflightUrlRefreshes.delete(uri);
    entry.resolve();
  }

  /**
   * Claim expired `https://` URL witnesses in scope for single-flight TTL revalidation
   * in the stateless Worker. Expands `brief_path` and `path_prefix` transitively
   * upstream across brief-as-witness edges so expired URLs cited by upstream briefs
   * are refreshed before reading downstream briefs.
   */
  private async handleClaimExpiredWitnesses(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as {
      witness_uri?: string;
      witness_prefix?: string;
      witness_prefixes?: string[];
      brief_path?: string;
      path_prefix?: string;
      uris?: string[];
      ttl_ms?: number;
    };
    const ttlMs =
      typeof body.ttl_ms === "number" && Number.isFinite(body.ttl_ms) && body.ttl_ms >= 0
        ? body.ttl_ms
        : DEFAULT_URL_WITNESS_TTL_MS;
    const cutoff = Date.now() - ttlMs;

    let candidates: WitnessRow[];
    if (body.brief_path) {
      const rootPath = normalizeBriefPath(body.brief_path);
      const scopeBriefs = collectUpstreamBriefs([rootPath], this.loadBriefEdgeMap(), true);
      const placeholders = scopeBriefs.map(() => "?").join(", ");
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT DISTINCT w.* FROM witnesses w
           INNER JOIN edges e ON e.witness_uri = w.uri
           WHERE e.brief_path IN (${placeholders}) AND w.uri LIKE 'https://%' AND w.checked_at <= ?`,
          ...scopeBriefs,
          cutoff,
        )
        .toArray();
    } else if (body.path_prefix) {
      const dirPrefix = normalizeDirPrefix(body.path_prefix);
      const seedBriefs = this.sql
        .exec<{ path: string }>("SELECT path FROM briefs WHERE path LIKE ?", `${dirPrefix}%`)
        .toArray()
        .map((r) => r.path);
      if (seedBriefs.length === 0) {
        candidates = [];
      } else {
        const scopeBriefs = collectUpstreamBriefs(seedBriefs, this.loadBriefEdgeMap(), true);
        const placeholders = scopeBriefs.map(() => "?").join(", ");
        candidates = this.sql
          .exec<WitnessRow>(
            `SELECT DISTINCT w.* FROM witnesses w
             INNER JOIN edges e ON e.witness_uri = w.uri
             WHERE e.brief_path IN (${placeholders}) AND w.uri LIKE 'https://%' AND w.checked_at <= ?`,
            ...scopeBriefs,
            cutoff,
          )
          .toArray();
      }
    } else if (
      (Array.isArray(body.uris) && body.uris.length > 0) ||
      (Array.isArray(body.witness_prefixes) && body.witness_prefixes.length > 0)
    ) {
      const clauses: string[] = [];
      const params: unknown[] = [];
      if (Array.isArray(body.uris) && body.uris.length > 0) {
        const unique = [...new Set(body.uris)];
        clauses.push(`uri IN (${unique.map(() => "?").join(", ")})`);
        params.push(...unique);
      }
      if (Array.isArray(body.witness_prefixes) && body.witness_prefixes.length > 0) {
        for (const p of new Set(body.witness_prefixes)) {
          clauses.push("uri LIKE ?");
          params.push(`${p}%`);
        }
      }
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT * FROM witnesses
           WHERE (${clauses.join(" OR ")}) AND uri LIKE 'https://%' AND checked_at <= ?`,
          ...params,
          cutoff,
        )
        .toArray();
    } else if (body.witness_uri) {
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT * FROM witnesses
           WHERE uri = ? AND uri LIKE 'https://%' AND checked_at <= ?`,
          body.witness_uri,
          cutoff,
        )
        .toArray();
    } else if (body.witness_prefix) {
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT * FROM witnesses
           WHERE uri LIKE ? AND uri LIKE 'https://%' AND checked_at <= ?`,
          `${body.witness_prefix}%`,
          cutoff,
        )
        .toArray();
    } else {
      candidates = this.sql
        .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri LIKE 'https://%' AND checked_at <= ?", cutoff)
        .toArray();
    }

    if (candidates.length === 0) {
      return Response.json({ claimed: [], wait_uris: [], waited: false });
    }

    const claimed: Array<{ uri: string; etag: string | null; last_modified: string | null }> = [];
    const waitPromises: Promise<void>[] = [];
    const waitUris: string[] = [];

    for (const row of candidates) {
      const existing = this.inflightUrlRefreshes.get(row.uri);
      if (existing) {
        waitPromises.push(existing.promise);
        waitUris.push(row.uri);
      } else {
        let resolveFn!: () => void;
        const promise = new Promise<void>((resolve) => {
          resolveFn = resolve;
        });
        const uri = row.uri;
        const timer = setTimeout(() => {
          this.releaseUrlRefresh(uri);
        }, URL_REFRESH_CLAIM_TIMEOUT_MS);
        this.inflightUrlRefreshes.set(uri, { promise, resolve: resolveFn, timer });
        claimed.push({
          uri,
          etag: row.etag,
          last_modified: row.last_modified,
        });
      }
    }

    // If every expired URI is already being refreshed by another Worker, wait here.
    if (claimed.length === 0 && waitPromises.length > 0) {
      await Promise.all(waitPromises);
      return Response.json({ claimed: [], wait_uris: [], waited: true });
    }

    return Response.json({ claimed, wait_uris: waitUris, waited: false });
  }

  private async handleWaitUrlRefresh(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as { uris?: string[] };
    const uris = Array.isArray(body.uris) ? body.uris : [];
    const promises: Promise<void>[] = [];
    for (const uri of uris) {
      const entry = this.inflightUrlRefreshes.get(uri);
      if (entry) promises.push(entry.promise);
    }
    if (promises.length > 0) {
      await Promise.all(promises);
    }
    return Response.json({ waited: promises.length });
  }

  /**
   * Update `checked_at` (and optional cache validators) after a `304 Not Modified`
   * or fail-open origin error backoff, releasing any waiting single-flight readers.
   */
  private async handleTouchWitness(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as {
      uri?: string;
      checked_at?: number;
      etag?: string | null;
      last_modified?: string | null;
    };
    if (!body.uri) {
      return Response.json({ error: "`uri` is required" }, { status: 400 });
    }
    const checkedAt =
      typeof body.checked_at === "number" && Number.isFinite(body.checked_at)
        ? Math.trunc(body.checked_at)
        : Date.now();
    this.sql.exec(
      `UPDATE witnesses
       SET checked_at = ?,
           etag = COALESCE(?, etag),
           last_modified = COALESCE(?, last_modified)
       WHERE uri = ?`,
      checkedAt,
      body.etag ?? null,
      body.last_modified ?? null,
      body.uri,
    );
    this.releaseUrlRefresh(body.uri);
    return Response.json({ touched: true, uri: body.uri, checked_at: checkedAt });
  }

  /**
   * Commit witness metadata for a blob already stored content-addressed in R2.
   * Rejects collisions with existing brief paths (HTTP 409), verifies presence
   * via BLOBS.head without streaming bytes through the DO, and transitively
   * dirties downstream citing briefs whenever `content_sha256` changes.
   */
  private async handleCommitWitness(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      uri?: string;
      r2_key?: string;
      content_sha256?: string;
      byte_length?: number;
      content_type?: string;
      etag?: string | null;
      last_modified?: string | null;
      checked_at?: number;
      deduplicated?: boolean;
    };
    if (!body.uri || !body.r2_key || !body.content_sha256) {
      return Response.json({ error: "`uri`, `r2_key`, and `content_sha256` are required" }, { status: 400 });
    }
    assertContentAddressedKey(body.r2_key, body.content_sha256, request.headers.get("x-tether-hash"));

    const briefCollision = this.sql
      .exec<{ path: string }>("SELECT path FROM briefs WHERE path = ?", body.uri)
      .toArray()[0];
    if (briefCollision) {
      return Response.json(
        { error: `conflict: uri "${body.uri}" is already occupied by a brief` },
        { status: 409 },
      );
    }

    const head = await this.env.BLOBS.head(body.r2_key);
    if (!head) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }

    const postBriefCollision = this.sql
      .exec<{ path: string }>("SELECT path FROM briefs WHERE path = ?", body.uri)
      .toArray()[0];
    if (postBriefCollision) {
      return Response.json(
        { error: `conflict: uri "${body.uri}" is already occupied by a brief` },
        { status: 409 },
      );
    }

    const prev = this.sql
      .exec<{ content_sha256: string }>("SELECT content_sha256 FROM witnesses WHERE uri = ?", body.uri)
      .toArray()[0];
    const changed = !prev || prev.content_sha256 !== body.content_sha256;

    const byteLength = body.byte_length ?? head.size;
    const contentType = body.content_type ?? head.httpMetadata?.contentType ?? "application/octet-stream";
    const etag = body.etag ?? head.httpEtag ?? null;
    const lastModified = body.last_modified ?? null;
    const now = Date.now();
    const checkedAt =
      typeof body.checked_at === "number" && Number.isFinite(body.checked_at)
        ? Math.trunc(body.checked_at)
        : now;

    this.sql.exec(
      `INSERT INTO witnesses (uri, r2_key, etag, last_modified, content_sha256, byte_length, content_type, updated_at, checked_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uri) DO UPDATE SET
         r2_key = excluded.r2_key,
         etag = excluded.etag,
         last_modified = excluded.last_modified,
         content_sha256 = excluded.content_sha256,
         byte_length = excluded.byte_length,
         content_type = excluded.content_type,
         updated_at = excluded.updated_at,
         checked_at = excluded.checked_at`,
      body.uri,
      body.r2_key,
      etag,
      lastModified,
      body.content_sha256,
      byteLength,
      contentType,
      now,
      checkedAt,
    );

    const dirtiedBriefPaths = changed ? this.dirtyTransitiveBriefsForTarget(body.uri) : [];
    this.releaseUrlRefresh(body.uri);

    return Response.json({
      uri: body.uri,
      r2_key: body.r2_key,
      etag,
      last_modified: lastModified,
      content_sha256: body.content_sha256,
      byte_length: byteLength,
      checked_at: checkedAt,
      blob_deduplicated: body.deduplicated ?? false,
      changed,
      dirtied_brief_paths: dirtiedBriefPaths,
    });
  }

  private handleGetWitnesses(url: URL): Response {
    const uri = url.searchParams.get("uri");
    const prefix = url.searchParams.get("prefix");

    if (uri) {
      const witness = this.sql.exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", uri).toArray()[0];
      if (!witness) {
        return Response.json({ error: `witness ${uri} not found` }, { status: 404 });
      }
      const citingBriefs = this.sql
        .exec<BriefRow>(
          `SELECT b.* FROM briefs b
           INNER JOIN edges e ON e.brief_path = b.path
           WHERE e.witness_uri = ?
           ORDER BY b.path ASC`,
          uri,
        )
        .toArray();
      return Response.json({ witness, citing_briefs: citingBriefs });
    }

    const witnesses = prefix
      ? this.sql
          .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri LIKE ? ORDER BY updated_at DESC", `${prefix}%`)
          .toArray()
      : this.sql.exec<WitnessRow>("SELECT * FROM witnesses ORDER BY updated_at DESC").toArray();

    return Response.json({ witnesses });
  }

  private handleDeleteWitness(url: URL): Response {
    const uri = url.searchParams.get("uri");
    if (!uri) {
      return Response.json({ error: "`uri` query param is required" }, { status: 400 });
    }
    const existing = this.sql
      .exec<{ uri: string }>("SELECT uri FROM witnesses WHERE uri = ?", uri)
      .toArray()[0];
    if (!existing) {
      return Response.json({ error: `witness ${uri} not found` }, { status: 404 });
    }
    this.sql.exec("DELETE FROM witnesses WHERE uri = ?", uri);
    const dirtiedBriefPaths = this.dirtyTransitiveBriefsForTarget(uri);
    return Response.json({ deleted: true, uri, dirtied_brief_paths: dirtiedBriefPaths });
  }
}
