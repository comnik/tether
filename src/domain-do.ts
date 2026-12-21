import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "./jev";
import { decodeUrlNotePath, normalizeDirPrefix, normalizeNotePath } from "./paths";
import { buildFts5Query, extractSearchEntries } from "./search";
import {
  type ClaimNodeReport,
  getEngineInfo,
  inspectBrief,
  WasmCheckSession,
} from "./wasm";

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

function assertContentAddressedKey(
  r2Key: string,
  sha256: string,
  expectedSpaceHash?: string | null,
): void {
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("`content_sha256` must be a 64-character lowercase hex SHA-256 digest");
  }
  const m = r2Key.match(/^spaces\/([0-9a-f]{64})\/sha256\/([0-9a-f]{64})$/);
  if (!m || m[2] !== sha256) {
    throw new Error("`r2_key` must match `spaces/<space_sha256>/sha256/<content_sha256>`");
  }
  if (expectedSpaceHash && m[1] !== expectedSpaceHash) {
    throw new Error("`r2_key` space prefix does not match target domain space");
  }
}

type NoteRow = {
  path: string;
  namespace: string | null;
  r2_key: string;
  content_sha256: string;
  is_markdown: number;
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
  note_path: string;
  note_sha256: string;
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
   * Per-note single-flight repair table so bursts of concurrent readers in this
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
    // Drop pre-path-unification dev tables (which used separate `id` + `path` and legacy keys).
    const existingNoteCols = this.sql
      .exec<{ name: string }>("PRAGMA table_info(notes)")
      .toArray()
      .map((c) => c.name);
    if (existingNoteCols.includes("id")) {
      this.sql.exec(`
        DROP TABLE IF EXISTS edges;
        DROP TABLE IF EXISTS checks;
        DROP TABLE IF EXISTS notes;
        DROP TABLE IF EXISTS witnesses;
        DROP TABLE IF EXISTS oracle_cache;
      `);
    }

    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS notes (
        path TEXT PRIMARY KEY,
        namespace TEXT,
        r2_key TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        is_markdown INTEGER NOT NULL DEFAULT 0,
        claim_count INTEGER NOT NULL DEFAULT 0,
        dirty INTEGER NOT NULL DEFAULT 1,
        dirty_gen INTEGER NOT NULL DEFAULT 1,
        has_requires INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_notes_namespace ON notes(namespace);

      CREATE TABLE IF NOT EXISTS edges (
        note_path TEXT NOT NULL,
        witness_uri TEXT NOT NULL,
        witness_prefix TEXT NOT NULL,
        PRIMARY KEY (note_path, witness_uri)
      );

      CREATE INDEX IF NOT EXISTS idx_edges_witness_uri ON edges(witness_uri, note_path);
      CREATE INDEX IF NOT EXISTS idx_edges_witness_prefix ON edges(witness_prefix, note_path);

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
        note_path TEXT NOT NULL,
        note_sha256 TEXT NOT NULL,
        verdict TEXT NOT NULL,
        verified_claims INTEGER NOT NULL,
        total_claims INTEGER NOT NULL,
        report_json TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        requests INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        checked_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_checks_note_time ON checks(note_path, checked_at DESC);

      CREATE TABLE IF NOT EXISTS oracle_cache (
        digest TEXT NOT NULL,
        model TEXT NOT NULL,
        answer_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (digest, model)
      );

      CREATE TABLE IF NOT EXISTS search_docs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        note_path TEXT NOT NULL,
        namespace TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        cites_json TEXT NOT NULL DEFAULT '[]',
        cites_text TEXT NOT NULL DEFAULT '',
        checked_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_search_docs_note ON search_docs(note_path);

      CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
        text,
        note_path,
        namespace,
        cites_text,
        content='search_docs',
        content_rowid='id',
        tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS search_docs_ai AFTER INSERT ON search_docs BEGIN
        INSERT INTO search_fts(rowid, text, note_path, namespace, cites_text)
        VALUES (new.id, new.text, new.note_path, new.namespace, new.cites_text);
      END;

      CREATE TRIGGER IF NOT EXISTS search_docs_ad AFTER DELETE ON search_docs BEGIN
        INSERT INTO search_fts(search_fts, rowid, text, note_path, namespace, cites_text)
        VALUES ('delete', old.id, old.text, old.note_path, old.namespace, old.cites_text);
      END;

      CREATE TRIGGER IF NOT EXISTS search_docs_au AFTER UPDATE ON search_docs BEGIN
        INSERT INTO search_fts(search_fts, rowid, text, note_path, namespace, cites_text)
        VALUES ('delete', old.id, old.text, old.note_path, old.namespace, old.cites_text);
        INSERT INTO search_fts(rowid, text, note_path, namespace, cites_text)
        VALUES (new.id, new.text, new.note_path, new.namespace, new.cites_text);
      END;
    `);

    this.backfillSearchIndexIfEmpty();
  }

  private reindexNoteSearch(
    notePath: string,
    namespace: string | null,
    report: { claims?: ClaimNodeReport[]; assumptions?: string[] },
    checkedAt: number,
  ): void {
    this.sql.exec("DELETE FROM search_docs WHERE note_path = ?", notePath);
    const entries = extractSearchEntries(notePath, namespace, report, checkedAt);
    for (const entry of entries) {
      this.sql.exec(
        `INSERT INTO search_docs (note_path, namespace, kind, text, cites_json, cites_text, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        entry.note_path,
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
    const existingSearchDocs = Number(
      this.sql.exec("SELECT COUNT(*) AS n FROM search_docs").one().n ?? 0,
    );
    if (existingSearchDocs > 0) return;

    const noteRows = this.sql
      .exec<{ path: string; namespace: string | null }>("SELECT path, namespace FROM notes")
      .toArray();
    for (const note of noteRows) {
      const latest = this.sql
        .exec<CheckRow>(
          "SELECT * FROM checks WHERE note_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
          note.path,
        )
        .toArray()[0];
      if (!latest) continue;
      try {
        const report = JSON.parse(latest.report_json) as {
          claims?: ClaimNodeReport[];
          assumptions?: string[];
        };
        this.reindexNoteSearch(note.path, note.namespace, report, latest.checked_at);
      } catch {
        // Ignore malformed historical check payloads during backfill.
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === "GET" && path === "/status") {
        return await this.handleStatus(url);
      }
      if (request.method === "POST" && path === "/notes/commit") {
        return await this.handleCommitNote(request);
      }
      if (request.method === "POST" && path === "/notes/publish") {
        return await this.handlePublishNote(request);
      }
      if (request.method === "GET" && path === "/notes") {
        return await this.handleGetNotes(url);
      }
      if ((request.method === "GET" || request.method === "POST") && path === "/about") {
        return await this.handleAbout(request, url);
      }
      if (request.method === "GET" && path === "/search") {
        return await this.handleSearch(url);
      }

      if (path.startsWith("/notes/") && path.length > "/notes/".length) {
        const rawRest = path.slice("/notes/".length);
        if (request.method === "GET" && rawRest.endsWith("/checks")) {
          const notePath = normalizeNotePath(decodeUrlNotePath(rawRest.slice(0, -"/checks".length)));
          return this.handleGetNoteChecks(notePath, url);
        }
        const notePath = normalizeNotePath(decodeUrlNotePath(rawRest));
        if (request.method === "GET") {
          return await this.handleGetNoteByPath(notePath, url);
        }
        if (request.method === "DELETE") {
          return this.handleDeleteNote(notePath);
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
   * Enforce compare-and-swap (CAS) semantics on note writes:
   * - Creating a new note requires `expected_sha256` to be omitted/empty.
   * - Updating an existing note requires `expected_sha256` to match the current `content_sha256`.
   * Returns HTTP 409 Conflict with `actual_sha256` on mismatch.
   */
  private checkCas(
    notePath: string,
    expectedSha256: string | null | undefined,
  ): Response | null {
    const existing = this.sql
      .exec<{ content_sha256: string }>("SELECT content_sha256 FROM notes WHERE path = ?", notePath)
      .toArray()[0];
    const expected = typeof expectedSha256 === "string" ? expectedSha256.trim() : "";

    if (!existing) {
      if (expected) {
        return Response.json(
          {
            error: `conflict: note "${notePath}" does not exist`,
            path: notePath,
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
          error: `conflict: note "${notePath}" already exists; pass expected_sha256 (from get_note) to update`,
          path: notePath,
          expected_sha256: null,
          actual_sha256: existing.content_sha256,
        },
        { status: 409 },
      );
    }

    if (expected !== existing.content_sha256) {
      return Response.json(
        {
          error: `conflict: expected_sha256 does not match current version of note "${notePath}"`,
          path: notePath,
          expected_sha256: expected,
          actual_sha256: existing.content_sha256,
        },
        { status: 409 },
      );
    }

    return null;
  }

  /**
   * Cheaply mark every note citing `witnessUri` as dirty (and bump `dirty_gen` so
   * any in-flight repair for an older generation cannot clear the new dirty mark).
   */
  private dirtyNotesForWitness(witnessUri: string): string[] {
    const affected = this.sql
      .exec<{ note_path: string }>(
        "SELECT DISTINCT note_path FROM edges WHERE witness_uri = ?",
        witnessUri,
      )
      .toArray()
      .map((r) => r.note_path);
    if (affected.length === 0) return [];
    this.sql.exec(
      `UPDATE notes
       SET dirty = 1, dirty_gen = dirty_gen + 1
       WHERE path IN (SELECT note_path FROM edges WHERE witness_uri = ?)`,
      witnessUri,
    );
    return affected;
  }

  /**
   * Cheaply mark downstream notes that `:require` other namespaces as dirty
   * whenever a namespaced note is created, updated with changed content, or deleted.
   */
  private dirtyDependentNotes(excludeNotePath?: string): string[] {
    const affected = excludeNotePath
      ? this.sql
          .exec<{ path: string }>(
            "SELECT path FROM notes WHERE has_requires = 1 AND path != ?",
            excludeNotePath,
          )
          .toArray()
          .map((r) => r.path)
      : this.sql
          .exec<{ path: string }>("SELECT path FROM notes WHERE has_requires = 1")
          .toArray()
          .map((r) => r.path);
    if (affected.length === 0) return [];
    if (excludeNotePath) {
      this.sql.exec(
        "UPDATE notes SET dirty = 1, dirty_gen = dirty_gen + 1 WHERE has_requires = 1 AND path != ?",
        excludeNotePath,
      );
    } else {
      this.sql.exec("UPDATE notes SET dirty = 1, dirty_gen = dirty_gen + 1 WHERE has_requires = 1");
    }
    return affected;
  }

  /**
   * Guarantee that every note in `notePaths` is freshly verified before returning a read.
   * Uses per-note single-flight coalescing (`inflightRepairs`) keyed by `(note_path, dirty_gen)`
   * so bursts of concurrent readers trigger only one batched verification pass.
   */
  private async ensureFresh(notePaths: string[], model?: string): Promise<void> {
    if (notePaths.length === 0) return;
    const uniquePaths = [...new Set(notePaths)];
    const modelId = model ?? WORKERS_AI_JEV_MODEL;

    for (let attempt = 0; attempt < 5; attempt++) {
      const placeholders = uniquePaths.map(() => "?").join(", ");
      const dirtyRows = this.sql
        .exec<{ path: string; dirty_gen: number }>(
          `SELECT path, dirty_gen FROM notes WHERE path IN (${placeholders}) AND dirty = 1`,
          ...uniquePaths,
        )
        .toArray();

      if (dirtyRows.length === 0) return;

      const toAwait = new Set<Promise<void>>();
      const toStart: Array<{ path: string; gen: number }> = [];

      for (const row of dirtyRows) {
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
   * Run one shared batched `WasmCheckSession` over `targets`, persisting newly
   * resolved `oracle_cache` entries and clearing `dirty` only when `dirty_gen`
   * has not advanced during the async verification pass.
   */
  private async repairDirtyBatch(
    targets: Array<{ path: string; gen: number }>,
    modelId: string,
  ): Promise<void> {
    const targetPaths = targets.map((t) => t.path);
    const targetGen = new Map(targets.map((t) => [t.path, t.gen]));
    const placeholders = targetPaths.map(() => "?").join(", ");
    const notes = this.sql
      .exec<NoteRow>(`SELECT * FROM notes WHERE path IN (${placeholders})`, ...targetPaths)
      .toArray();
    if (notes.length === 0) return;

    const noteShaByPath = new Map(notes.map((n) => [n.path, n.content_sha256]));
    const started = Date.now();
    const session = new WasmCheckSession();
    try {
      const namespaces = await this.loadAllNamespaces();
      for (const ns of namespaces) {
        session.addNamespace(ns.path, ns.source, ns.is_markdown);
      }

      const activePaths = notes.map((n) => n.path);
      const activePlaceholders = activePaths.map(() => "?").join(", ");
      const edgeRows = this.sql
        .exec<{ witness_uri: string }>(
          `SELECT DISTINCT witness_uri FROM edges WHERE note_path IN (${activePlaceholders})`,
          ...activePaths,
        )
        .toArray();

      for (const { witness_uri } of edgeRows) {
        const w = this.sql
          .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", witness_uri)
          .toArray()[0];
        if (!w) continue;
        const obj = await this.env.BLOBS.get(w.r2_key);
        if (!obj) continue;
        session.addWitness(witness_uri, new Uint8Array(await obj.arrayBuffer()));
      }

      for (const note of notes) {
        const obj = await this.env.BLOBS.get(note.r2_key);
        if (!obj) {
          throw new Error(`missing R2 blob ${note.r2_key} for note ${note.path}`);
        }
        session.submitBrief({
          id: note.path,
          path: note.path,
          source: await obj.text(),
          isMarkdown: note.is_markdown === 1,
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

      for (const brief of settled.briefs) {
        const notePath = brief.id;
        const expectedGen = targetGen.get(notePath);
        const cur = this.sql
          .exec<{ dirty_gen: number; namespace: string | null }>(
            "SELECT dirty_gen, namespace FROM notes WHERE path = ?",
            notePath,
          )
          .toArray()[0];
        // Only record check and clear dirty if the note still exists at the same generation.
        if (!cur || expectedGen === undefined || cur.dirty_gen !== expectedGen) {
          continue;
        }
        const verifiedClaims = brief.report.claims.filter((c) => c.value === "true").length;
        this.sql.exec(
          `INSERT INTO checks (id, note_path, note_sha256, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          notePath,
          noteShaByPath.get(notePath) ?? "",
          brief.report.verdict,
          verifiedClaims,
          brief.report.claims.length,
          JSON.stringify(brief.report),
          settled.usage.input_tokens,
          settled.usage.requests,
          brief.report.duration_ms,
          now,
        );
        this.reindexNoteSearch(notePath, cur.namespace, brief.report, now);
        this.sql.exec(
          "UPDATE notes SET dirty = 0 WHERE path = ? AND dirty_gen = ?",
          notePath,
          expectedGen,
        );
      }
    } finally {
      session.free();
    }
  }

  private async handleStatus(url: URL): Promise<Response> {
    if (url.searchParams.get("repair") !== "false") {
      const dirtyPaths = this.sql
        .exec<{ path: string }>("SELECT path FROM notes WHERE dirty = 1")
        .toArray()
        .map((r) => r.path);
      await this.ensureFresh(dirtyPaths);
    }

    const count = (table: string): number => {
      const row = this.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one();
      return Number(row.n ?? 0);
    };

    const dirtyCount = Number(
      this.sql.exec("SELECT COUNT(*) AS n FROM notes WHERE dirty = 1").one().n ?? 0,
    );

    const verdictRows = this.sql
      .exec<{ verdict: string; n: number }>(`
        SELECT
          CASE
            WHEN n.dirty = 1 THEN 'dirty'
            ELSE COALESCE(latest.verdict, 'unchecked')
          END AS verdict,
          COUNT(*) AS n
        FROM notes n
        LEFT JOIN (
          SELECT note_path, verdict
          FROM (
            SELECT note_path, verdict,
                   ROW_NUMBER() OVER (PARTITION BY note_path ORDER BY checked_at DESC, rowid DESC) AS rn
            FROM checks
          )
          WHERE rn = 1
        ) latest ON latest.note_path = n.path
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
        notes: count("notes"),
        edges: count("edges"),
        witnesses: count("witnesses"),
        checks: count("checks"),
        oracle_cache: count("oracle_cache"),
        dirty_notes: dirtyCount,
      },
      verdicts,
    });
  }

  private async loadAllNamespaces(
    excludePath?: string,
  ): Promise<Array<{ path: string; source: string; is_markdown: boolean; content_sha256: string }>> {
    const rows = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE namespace IS NOT NULL")
      .toArray();
    const loaded: Array<{
      path: string;
      source: string;
      is_markdown: boolean;
      content_sha256: string;
    }> = [];
    for (const row of rows) {
      if (excludePath && row.path === excludePath) continue;
      const obj = await this.env.BLOBS.get(row.r2_key);
      if (!obj) continue;
      loaded.push({
        path: row.path,
        source: await obj.text(),
        is_markdown: row.is_markdown === 1,
        content_sha256: row.content_sha256,
      });
    }
    return loaded;
  }

  /**
   * Commit a note whose raw brief blob has already been stored content-addressed in R2.
   * Enforces CAS via `expected_sha256`, marks the committed note `dirty = 1` so its
   * next read triggers verification, and dirties downstream dependent notes if namespaced.
   * GroundedDomainDO never accepts raw upload bytes or calls BLOBS.put.
   */
  private async handleCommitNote(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      expected_sha256?: string | null;
      is_markdown?: boolean;
      deduplicated?: boolean;
    };
    if (!body.path || !body.r2_key || !body.content_sha256) {
      return Response.json(
        { error: "`path`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    const notePath = normalizeNotePath(body.path);
    assertContentAddressedKey(
      body.r2_key,
      body.content_sha256,
      request.headers.get("x-tether-space-hash"),
    );

    const preConflict = this.checkCas(notePath, body.expected_sha256);
    if (preConflict) return preConflict;

    const obj = await this.env.BLOBS.get(body.r2_key);
    if (!obj) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }
    const source = await obj.text();
    const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
    const namespaces = await this.loadAllNamespaces(notePath);
    const inspection = inspectBrief(source, {
      isMarkdown,
      path: notePath,
      namespaces,
    });

    // Atomic CAS re-check after async R2 reads.
    const commitConflict = this.checkCas(notePath, body.expected_sha256);
    if (commitConflict) return commitConflict;

    const prevNote = this.sql
      .exec<{ namespace: string | null; content_sha256: string }>(
        "SELECT namespace, content_sha256 FROM notes WHERE path = ?",
        notePath,
      )
      .toArray()[0];

    const hasRequires = source.includes(":require") ? 1 : 0;
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO notes (path, namespace, r2_key, content_sha256, is_markdown, claim_count, dirty, dirty_gen, has_requires, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
       ON CONFLICT(path) DO UPDATE SET
         namespace = excluded.namespace,
         r2_key = excluded.r2_key,
         content_sha256 = excluded.content_sha256,
         is_markdown = excluded.is_markdown,
         claim_count = excluded.claim_count,
         dirty = 1,
         dirty_gen = notes.dirty_gen + 1,
         has_requires = excluded.has_requires,
         updated_at = excluded.updated_at`,
      notePath,
      inspection.namespace,
      body.r2_key,
      body.content_sha256,
      isMarkdown ? 1 : 0,
      inspection.claim_count,
      hasRequires,
      now,
    );

    this.sql.exec("DELETE FROM edges WHERE note_path = ?", notePath);
    for (const uri of inspection.cited_witnesses) {
      this.sql.exec(
        "INSERT OR IGNORE INTO edges (note_path, witness_uri, witness_prefix) VALUES (?, ?, ?)",
        notePath,
        uri,
        witnessPrefixOf(uri),
      );
    }

    const nsAffected = Boolean(prevNote?.namespace || inspection.namespace);
    const contentChanged = !prevNote || prevNote.content_sha256 !== body.content_sha256;
    const dirtiedNotePaths = nsAffected && contentChanged ? this.dirtyDependentNotes(notePath) : [];

    return Response.json({
      path: notePath,
      r2_key: body.r2_key,
      content_sha256: body.content_sha256,
      blob_deduplicated: body.deduplicated ?? false,
      dirty: true,
      dirtied_dependent_note_paths: dirtiedNotePaths,
      inspection,
    });
  }

  /**
   * Check-gated publish with enforced CAS (`expected_sha256`):
   * - Pre-checks CAS before running Jev (HTTP 409 on conflict).
   * - Verifies the brief stored in R2 before indexing it (HTTP 422 on failed claims).
   * - Re-checks CAS atomically at SQLite commit so concurrent writers never clobber.
   * - Marks downstream dependent notes dirty when a namespaced note changes.
   */
  private async handlePublishNote(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      expected_sha256?: string | null;
      is_markdown?: boolean;
      model?: string;
      deduplicated?: boolean;
    };
    if (!body.path || !body.r2_key || !body.content_sha256) {
      return Response.json(
        { error: "`path`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    const notePath = normalizeNotePath(body.path);
    assertContentAddressedKey(
      body.r2_key,
      body.content_sha256,
      request.headers.get("x-tether-space-hash"),
    );

    // Fast-fail on CAS mismatch before burning Workers AI tokens.
    const preConflict = this.checkCas(notePath, body.expected_sha256);
    if (preConflict) return preConflict;

    const obj = await this.env.BLOBS.get(body.r2_key);
    if (!obj) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }
    const source = await obj.text();
    const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
    const modelId = body.model ?? WORKERS_AI_JEV_MODEL;
    const namespaces = await this.loadAllNamespaces(notePath);
    const nsShaSnapshot = new Map(namespaces.map((ns) => [ns.path, ns.content_sha256]));
    const inspection = inspectBrief(source, {
      isMarkdown,
      path: notePath,
      namespaces,
    });

    const started = Date.now();
    const session = new WasmCheckSession();
    try {
      for (const ns of namespaces) {
        session.addNamespace(ns.path, ns.source, ns.is_markdown);
      }
      const witnessShaSnapshot = new Map<string, string | null>();
      for (const witnessUri of inspection.cited_witnesses) {
        const w = this.sql
          .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", witnessUri)
          .toArray()[0];
        witnessShaSnapshot.set(witnessUri, w?.content_sha256 ?? null);
        if (!w) continue;
        const wObj = await this.env.BLOBS.get(w.r2_key);
        if (!wObj) continue;
        session.addWitness(witnessUri, new Uint8Array(await wObj.arrayBuffer()));
      }

      session.submitBrief({
        id: notePath,
        path: notePath,
        source,
        isMarkdown,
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
      const brief = settled.briefs[0];
      const report = brief.report;

      if (report.verdict !== "true") {
        return Response.json(
          {
            published: false,
            path: notePath,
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

      // Atomic CAS re-check after async verification so concurrent publishers cannot clobber.
      const commitConflict = this.checkCas(notePath, body.expected_sha256);
      if (commitConflict) return commitConflict;

      // Detect if any cited witness or linked namespace changed while Jev was in flight.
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
      if (!inputsMutatedMidFlight && source.includes(":require")) {
        const curNsRows = this.sql
          .exec<{ path: string; content_sha256: string }>(
            "SELECT path, content_sha256 FROM notes WHERE namespace IS NOT NULL AND path != ?",
            notePath,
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

      const prevNote = this.sql
        .exec<{ namespace: string | null; content_sha256: string }>(
          "SELECT namespace, content_sha256 FROM notes WHERE path = ?",
          notePath,
        )
        .toArray()[0];

      const hasRequires = source.includes(":require") ? 1 : 0;
      const dirtyFlag = inputsMutatedMidFlight ? 1 : 0;

      // All claims verified — atomically index note, bi-directional edges, and check record.
      this.sql.exec(
        `INSERT INTO notes (path, namespace, r2_key, content_sha256, is_markdown, claim_count, dirty, dirty_gen, has_requires, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(path) DO UPDATE SET
           namespace = excluded.namespace,
           r2_key = excluded.r2_key,
           content_sha256 = excluded.content_sha256,
           is_markdown = excluded.is_markdown,
           claim_count = excluded.claim_count,
           dirty = excluded.dirty,
           dirty_gen = notes.dirty_gen + 1,
           has_requires = excluded.has_requires,
           updated_at = excluded.updated_at`,
        notePath,
        inspection.namespace,
        body.r2_key,
        body.content_sha256,
        isMarkdown ? 1 : 0,
        inspection.claim_count,
        dirtyFlag,
        hasRequires,
        now,
      );

      this.sql.exec("DELETE FROM edges WHERE note_path = ?", notePath);
      for (const uri of inspection.cited_witnesses) {
        this.sql.exec(
          "INSERT OR IGNORE INTO edges (note_path, witness_uri, witness_prefix) VALUES (?, ?, ?)",
          notePath,
          uri,
          witnessPrefixOf(uri),
        );
      }

      const verifiedClaims = report.claims.filter((c) => c.value === "true").length;
      this.sql.exec(
        `INSERT INTO checks (id, note_path, note_sha256, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        notePath,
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
      this.reindexNoteSearch(notePath, inspection.namespace, report, now);

      const nsAffected = Boolean(prevNote?.namespace || inspection.namespace);
      const contentChanged = !prevNote || prevNote.content_sha256 !== body.content_sha256;
      const dirtiedNotePaths = nsAffected && contentChanged ? this.dirtyDependentNotes(notePath) : [];

      return Response.json({
        published: true,
        path: notePath,
        r2_key: body.r2_key,
        content_sha256: body.content_sha256,
        blob_deduplicated: body.deduplicated ?? false,
        model: modelId,
        cited_witnesses: inspection.cited_witnesses,
        verdict: report.verdict,
        verified_claims: verifiedClaims,
        assumptions: report.assumptions,
        cache_hits: cacheHits,
        batches_run: batches.length,
        ...(dirtiedNotePaths.length > 0 ? { dirtied_dependent_note_paths: dirtiedNotePaths } : {}),
        report,
      });
    } finally {
      session.free();
    }
  }

  /**
   * Return only currently-verified claims and explicit (assume ...) statements
   * about one or more witness URIs and/or path prefixes (plus drifted/unchecked
   * note paths separately). Supports both `GET /about` (single or repeated `uri`
   * / `prefix` query params) and `POST /about` (`{ uri?, prefix?, uris?, prefixes? }`).
   * Always repairs any dirty matching notes via single-flight `ensureFresh` first.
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

    const loadMatchingNotes = (): NoteRow[] => {
      if (!hasFilter) {
        return this.sql.exec<NoteRow>("SELECT * FROM notes ORDER BY path ASC").toArray();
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
        .exec<NoteRow>(
          `SELECT DISTINCT n.* FROM notes n
           INNER JOIN edges e ON e.note_path = n.path
           WHERE ${clauses.join(" OR ")}
           ORDER BY n.path ASC`,
          ...params,
        )
        .toArray();
    };

    let notes = loadMatchingNotes();
    await this.ensureFresh(notes.map((n) => n.path));
    notes = loadMatchingNotes();

    const uriSet = new Set(uris);
    const matchedUriSet = new Set<string>();
    const verifiedClaims: Array<{
      note_path: string;
      namespace: string | null;
      text: string;
      cites: string[];
      oracle?: ClaimNodeReport["oracle"];
      checked_at: number;
    }> = [];
    const assumptions: Array<{ note_path: string; text: string }> = [];
    const seenAssumptions = new Set<string>();
    const driftedNotes: Array<{ path: string; verdict: string; checked_at: number }> = [];
    const uncheckedNotePaths: string[] = [];

    for (const note of notes) {
      const latest = this.sql
        .exec<CheckRow>(
          "SELECT * FROM checks WHERE note_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
          note.path,
        )
        .toArray()[0];

      if (!latest) {
        uncheckedNotePaths.push(note.path);
        continue;
      }

      if (latest.verdict !== "true") {
        driftedNotes.push({
          path: note.path,
          verdict: latest.verdict,
          checked_at: latest.checked_at,
        });
      }

      const report = JSON.parse(latest.report_json) as {
        claims?: ClaimNodeReport[];
        assumptions?: string[];
      };

      let contributed = 0;
      for (const claim of report.claims ?? []) {
        if (claim.value !== "true" || claim.assumed) continue;
        const cites = claim.cites ?? [];
        const matchedByUri = cites.filter((c) => uriSet.has(c));
        const matchedByPrefix =
          prefixes.length > 0 && cites.some((c) => prefixes.some((p) => c.startsWith(p)));
        const matchesScope = !hasFilter || matchedByUri.length > 0 || matchedByPrefix;
        if (matchesScope) {
          for (const u of matchedByUri) matchedUriSet.add(u);
          verifiedClaims.push({
            note_path: note.path,
            namespace: note.namespace,
            text: claim.text,
            cites,
            ...(claim.oracle ? { oracle: claim.oracle } : {}),
            checked_at: latest.checked_at,
          });
          contributed += 1;
        }
      }
      if (contributed > 0) {
        for (const text of report.assumptions ?? []) {
          const key = `${note.path}\0${text}`;
          if (!seenAssumptions.has(key)) {
            seenAssumptions.add(key);
            assumptions.push({ note_path: note.path, text });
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
      drifted_notes: driftedNotes,
      unchecked_note_paths: uncheckedNotePaths,
    });
  }

  /**
   * Native DO SQLite FTS5 BM25 search over live-verified claims, explicit
   * assumptions, note paths, namespaces, and cited witness URIs.
   * Keeps raw witness blobs completely out of DO SQLite while running
   * `ensureFresh` on dirty notes in scope before querying.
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
              "SELECT path FROM notes WHERE dirty = 1 AND path LIKE ?",
              `${pathPrefix}%`,
            )
            .toArray()
        : this.sql.exec<{ path: string }>("SELECT path FROM notes WHERE dirty = 1").toArray();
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
      whereClauses.push("d.note_path LIKE ?");
      params.push(`${pathPrefix}%`);
    }
    params.push(limit);

    const rows = this.sql
      .exec<{
        note_path: string;
        namespace: string;
        kind: "claim" | "assumption";
        text: string;
        cites_json: string;
        checked_at: number;
        rank: number;
        snippet: string;
      }>(
        `SELECT
           d.note_path,
           d.namespace,
           d.kind,
           d.text,
           d.cites_json,
           d.checked_at,
           bm25(search_fts, 4.0, 1.5, 1.0, 2.0) AS rank,
           snippet(search_fts, 0, '[', ']', '...', 24) AS snippet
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
      note_path: row.note_path,
      namespace: row.namespace || null,
      text: row.text,
      snippet: row.snippet,
      cites: JSON.parse(row.cites_json) as string[],
      rank: Number(row.rank),
      checked_at: row.checked_at,
    }));

    const driftedNotes = this.sql
      .exec<{ path: string; verdict: string; checked_at: number }>(
        `SELECT n.path, latest.verdict, latest.checked_at
         FROM notes n
         INNER JOIN (
           SELECT note_path, verdict, checked_at
           FROM (
             SELECT note_path, verdict, checked_at,
                    ROW_NUMBER() OVER (PARTITION BY note_path ORDER BY checked_at DESC, rowid DESC) AS rn
             FROM checks
           )
           WHERE rn = 1
         ) latest ON latest.note_path = n.path
         WHERE latest.verdict != 'true'${pathPrefix ? " AND n.path LIKE ?" : ""}
         ORDER BY n.path ASC`,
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
      drifted_notes: driftedNotes,
    });
  }

  /**
   * List notes with live verdict/drift status, supporting both:
   * - S3/R2-style directory browsing (`path_prefix`, `recursive=true|false`, returning `directories`)
   * - Bi-directional witness reverse lookup (`witness_uri`/`uri`, `witness_prefix`/`prefix`)
   */
  private async handleGetNotes(url: URL): Promise<Response> {
    const witnessUri = url.searchParams.get("witness_uri") ?? url.searchParams.get("uri");
    const witnessPrefix = url.searchParams.get("witness_prefix") ?? url.searchParams.get("prefix");
    const pathPrefix = normalizeDirPrefix(url.searchParams.get("path_prefix"));
    const recursive = url.searchParams.get("recursive") !== "false";

    const loadRows = (): NoteRow[] => {
      if (witnessUri) {
        return this.sql
          .exec<NoteRow>(
            `SELECT n.* FROM notes n
             INNER JOIN edges e ON e.note_path = n.path
             WHERE e.witness_uri = ?
             ORDER BY n.path ASC`,
            witnessUri,
          )
          .toArray();
      }
      if (witnessPrefix) {
        const likePattern = `${witnessPrefix}%`;
        return this.sql
          .exec<NoteRow>(
            `SELECT DISTINCT n.* FROM notes n
             INNER JOIN edges e ON e.note_path = n.path
             WHERE e.witness_uri LIKE ? OR e.witness_prefix LIKE ?
             ORDER BY n.path ASC`,
            likePattern,
            likePattern,
          )
          .toArray();
      }
      if (pathPrefix) {
        return this.sql
          .exec<NoteRow>(
            "SELECT * FROM notes WHERE path LIKE ? ORDER BY path ASC",
            `${pathPrefix}%`,
          )
          .toArray();
      }
      return this.sql.exec<NoteRow>("SELECT * FROM notes ORDER BY path ASC").toArray();
    };

    const filterAndCollectDirs = (allRows: NoteRow[]) => {
      const scoped = pathPrefix
        ? allRows.filter((r) => r.path.startsWith(pathPrefix))
        : allRows;
      const dirSet = new Set<string>();
      const visible: NoteRow[] = [];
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

    const notes = visible.map((row) => {
      const latest = this.sql
        .exec<CheckRow>(
          "SELECT * FROM checks WHERE note_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
          row.path,
        )
        .toArray()[0];
      const edges = this.sql
        .exec<{ witness_uri: string }>(
          "SELECT witness_uri FROM edges WHERE note_path = ? ORDER BY witness_uri ASC",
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
      notes,
    });
  }

  private async handleGetNoteByPath(notePath: string, url: URL): Promise<Response> {
    let note = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE path = ?", notePath)
      .toArray()[0];
    if (!note) {
      return Response.json({ error: `note ${notePath} not found` }, { status: 404 });
    }

    await this.ensureFresh([notePath]);
    note = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE path = ?", notePath)
      .toArray()[0];
    if (!note) {
      return Response.json({ error: `note ${notePath} not found` }, { status: 404 });
    }

    const edges = this.sql
      .exec<{ witness_uri: string }>(
        "SELECT witness_uri FROM edges WHERE note_path = ? ORDER BY witness_uri ASC",
        notePath,
      )
      .toArray()
      .map((r) => r.witness_uri);

    const latestRow = this.sql
      .exec<CheckRow>(
        "SELECT * FROM checks WHERE note_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
        notePath,
      )
      .toArray()[0];

    const includeSet = new Set(
      (url.searchParams.get("include") ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    );

    const latestCheck = latestRow
      ? {
          id: latestRow.id,
          note_sha256: latestRow.note_sha256,
          verdict: latestRow.verdict,
          verified_claims: latestRow.verified_claims,
          total_claims: latestRow.total_claims,
          input_tokens: latestRow.input_tokens,
          requests: latestRow.requests,
          duration_ms: latestRow.duration_ms,
          checked_at: latestRow.checked_at,
          ...(includeSet.has("report") ? { report: JSON.parse(latestRow.report_json) } : {}),
        }
      : null;

    let source: string | undefined;
    if (includeSet.has("source")) {
      const obj = await this.env.BLOBS.get(note.r2_key);
      if (obj) {
        source = await obj.text();
      }
    }

    return Response.json({
      note: {
        ...note,
        dirty: note.dirty === 1,
        verdict: note.dirty === 1 ? "dirty" : (latestRow?.verdict ?? "unchecked"),
        drifted: latestRow ? latestRow.verdict !== "true" : false,
      },
      edges,
      latest_check: latestCheck,
      ...(source !== undefined ? { source } : {}),
    });
  }

  private handleDeleteNote(notePath: string): Response {
    const existing = this.sql
      .exec<{ path: string; namespace: string | null }>(
        "SELECT path, namespace FROM notes WHERE path = ?",
        notePath,
      )
      .toArray()[0];
    if (!existing) {
      return Response.json({ error: `note ${notePath} not found` }, { status: 404 });
    }
    // Immutable R2 blobs are intentionally retained for historical checks auditability.
    this.sql.exec("DELETE FROM edges WHERE note_path = ?", notePath);
    this.sql.exec("DELETE FROM search_docs WHERE note_path = ?", notePath);
    this.sql.exec("DELETE FROM notes WHERE path = ?", notePath);
    const dirtiedNotePaths = existing.namespace ? this.dirtyDependentNotes(notePath) : [];
    return Response.json({
      deleted: true,
      path: notePath,
      ...(dirtiedNotePaths.length > 0 ? { dirtied_dependent_note_paths: dirtiedNotePaths } : {}),
    });
  }

  private handleGetNoteChecks(notePath: string, url: URL): Response {
    const limitParam = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 50;
    const includeReport = (url.searchParams.get("include") ?? "")
      .split(",")
      .map((s) => s.trim())
      .includes("report");

    const rows = this.sql
      .exec<CheckRow>(
        "SELECT * FROM checks WHERE note_path = ? ORDER BY checked_at DESC, rowid DESC LIMIT ?",
        notePath,
        limit,
      )
      .toArray();

    const checks = rows.map((row) => ({
      id: row.id,
      note_path: row.note_path,
      note_sha256: row.note_sha256,
      verdict: row.verdict,
      verified_claims: row.verified_claims,
      total_claims: row.total_claims,
      input_tokens: row.input_tokens,
      requests: row.requests,
      duration_ms: row.duration_ms,
      checked_at: row.checked_at,
      ...(includeReport ? { report: JSON.parse(row.report_json) } : {}),
    }));

    return Response.json({ note_path: notePath, checks });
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
   * in the stateless Worker. Concurrent callers seeing an already-claimed URI wait
   * on the lightweight in-memory promise instead of issuing duplicate origin requests.
   */
  private async handleClaimExpiredWitnesses(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as {
      witness_uri?: string;
      witness_prefix?: string;
      witness_prefixes?: string[];
      note_path?: string;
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
    if (body.note_path) {
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT w.* FROM witnesses w
           INNER JOIN edges e ON e.witness_uri = w.uri
           WHERE e.note_path = ? AND w.uri LIKE 'https://%' AND w.checked_at <= ?`,
          normalizeNotePath(body.note_path),
          cutoff,
        )
        .toArray();
    } else if (body.path_prefix) {
      const dirPrefix = normalizeDirPrefix(body.path_prefix);
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT DISTINCT w.* FROM witnesses w
           INNER JOIN edges e ON e.witness_uri = w.uri
           WHERE e.note_path LIKE ? AND w.uri LIKE 'https://%' AND w.checked_at <= ?`,
          `${dirPrefix}%`,
          cutoff,
        )
        .toArray();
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
        .exec<WitnessRow>(
          "SELECT * FROM witnesses WHERE uri LIKE 'https://%' AND checked_at <= ?",
          cutoff,
        )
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
   * Verifies presence via BLOBS.head without streaming witness bytes through the DO.
   * Cheaply dirties downstream citing notes whenever `content_sha256` changes.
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
      return Response.json(
        { error: "`uri`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    assertContentAddressedKey(
      body.r2_key,
      body.content_sha256,
      request.headers.get("x-tether-space-hash"),
    );

    const head = await this.env.BLOBS.head(body.r2_key);
    if (!head) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }

    const prev = this.sql
      .exec<{ content_sha256: string }>("SELECT content_sha256 FROM witnesses WHERE uri = ?", body.uri)
      .toArray()[0];
    const changed = !prev || prev.content_sha256 !== body.content_sha256;

    const byteLength = body.byte_length ?? head.size;
    const contentType =
      body.content_type ?? head.httpMetadata?.contentType ?? "application/octet-stream";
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

    const dirtiedNotePaths = changed ? this.dirtyNotesForWitness(body.uri) : [];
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
      dirtied_note_paths: dirtiedNotePaths,
    });
  }

  private handleGetWitnesses(url: URL): Response {
    const uri = url.searchParams.get("uri");
    const prefix = url.searchParams.get("prefix");

    if (uri) {
      const witness = this.sql
        .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", uri)
        .toArray()[0];
      if (!witness) {
        return Response.json({ error: `witness ${uri} not found` }, { status: 404 });
      }
      const citingNotes = this.sql
        .exec<NoteRow>(
          `SELECT n.* FROM notes n
           INNER JOIN edges e ON e.note_path = n.path
           WHERE e.witness_uri = ?
           ORDER BY n.path ASC`,
          uri,
        )
        .toArray();
      return Response.json({ witness, citing_notes: citingNotes });
    }

    const witnesses = prefix
      ? this.sql
          .exec<WitnessRow>(
            "SELECT * FROM witnesses WHERE uri LIKE ? ORDER BY updated_at DESC",
            `${prefix}%`,
          )
          .toArray()
      : this.sql
          .exec<WitnessRow>("SELECT * FROM witnesses ORDER BY updated_at DESC")
          .toArray();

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
    const dirtiedNotePaths = this.dirtyNotesForWitness(uri);
    return Response.json({ deleted: true, uri, dirtied_note_paths: dirtiedNotePaths });
  }
}
