import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "./jev";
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
  id: string;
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
  note_id: string;
  note_sha256: string | null;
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
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY,
        path TEXT NOT NULL,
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
        note_id TEXT NOT NULL,
        witness_uri TEXT NOT NULL,
        witness_prefix TEXT NOT NULL,
        PRIMARY KEY (note_id, witness_uri)
      );

      CREATE INDEX IF NOT EXISTS idx_edges_witness_uri ON edges(witness_uri, note_id);
      CREATE INDEX IF NOT EXISTS idx_edges_witness_prefix ON edges(witness_prefix, note_id);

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
        note_id TEXT NOT NULL,
        note_sha256 TEXT,
        verdict TEXT NOT NULL,
        verified_claims INTEGER NOT NULL,
        total_claims INTEGER NOT NULL,
        report_json TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        requests INTEGER NOT NULL DEFAULT 0,
        duration_ms INTEGER NOT NULL DEFAULT 0,
        checked_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_checks_note_time ON checks(note_id, checked_at DESC);

      CREATE TABLE IF NOT EXISTS oracle_cache (
        digest TEXT NOT NULL,
        model TEXT NOT NULL,
        answer_json TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        PRIMARY KEY (digest, model)
      );
    `);

    // Additive migrations for existing DO instances.
    const noteCols = new Set(
      this.sql
        .exec<{ name: string }>("PRAGMA table_info(notes)")
        .toArray()
        .map((c) => c.name),
    );
    if (!noteCols.has("dirty")) {
      this.sql.exec("ALTER TABLE notes ADD COLUMN dirty INTEGER NOT NULL DEFAULT 1");
    }
    if (!noteCols.has("dirty_gen")) {
      this.sql.exec("ALTER TABLE notes ADD COLUMN dirty_gen INTEGER NOT NULL DEFAULT 1");
    }
    if (!noteCols.has("has_requires")) {
      // Conservative default (1) for migrated rows so namespace changes safely dirty them.
      this.sql.exec("ALTER TABLE notes ADD COLUMN has_requires INTEGER NOT NULL DEFAULT 1");
    }

    const checkCols = new Set(
      this.sql
        .exec<{ name: string }>("PRAGMA table_info(checks)")
        .toArray()
        .map((c) => c.name),
    );
    if (!checkCols.has("note_sha256")) {
      this.sql.exec("ALTER TABLE checks ADD COLUMN note_sha256 TEXT");
    }

    const witnessCols = new Set(
      this.sql
        .exec<{ name: string }>("PRAGMA table_info(witnesses)")
        .toArray()
        .map((c) => c.name),
    );
    if (!witnessCols.has("last_modified")) {
      this.sql.exec("ALTER TABLE witnesses ADD COLUMN last_modified TEXT");
    }
    if (!witnessCols.has("checked_at")) {
      this.sql.exec("ALTER TABLE witnesses ADD COLUMN checked_at INTEGER NOT NULL DEFAULT 0");
      this.sql.exec("UPDATE witnesses SET checked_at = updated_at WHERE checked_at = 0");
    }

    // Upgrade legacy single-column PK (digest) oracle_cache tables in existing local DOs.
    const cacheCols = this.sql
      .exec<{ name: string; pk: number }>("PRAGMA table_info(oracle_cache)")
      .toArray();
    const modelPk = cacheCols.find((c) => c.name === "model")?.pk ?? 0;
    if (cacheCols.length > 0 && modelPk === 0) {
      this.sql.exec(`
        DROP TABLE oracle_cache;
        CREATE TABLE oracle_cache (
          digest TEXT NOT NULL,
          model TEXT NOT NULL,
          answer_json TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          PRIMARY KEY (digest, model)
        );
      `);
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
      if (request.method === "GET" && path === "/about") {
        return await this.handleAbout(url);
      }

      const noteChecksMatch = path.match(/^\/notes\/([^/]+)\/checks$/);
      if (request.method === "GET" && noteChecksMatch) {
        return this.handleGetNoteChecks(decodeURIComponent(noteChecksMatch[1]), url);
      }

      const noteMatch = path.match(/^\/notes\/([^/]+)$/);
      if (noteMatch) {
        const noteId = decodeURIComponent(noteMatch[1]);
        if (request.method === "GET") {
          return await this.handleGetNoteById(noteId, url);
        }
        if (request.method === "DELETE") {
          return this.handleDeleteNote(noteId);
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
    noteId: string,
    expectedSha256: string | null | undefined,
  ): Response | null {
    const existing = this.sql
      .exec<{ content_sha256: string }>("SELECT content_sha256 FROM notes WHERE id = ?", noteId)
      .toArray()[0];
    const expected = typeof expectedSha256 === "string" ? expectedSha256.trim() : "";

    if (!existing) {
      if (expected) {
        return Response.json(
          {
            error: `conflict: note "${noteId}" does not exist`,
            id: noteId,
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
          error: `conflict: note "${noteId}" already exists; pass expected_sha256 (from get_note) to update`,
          id: noteId,
          expected_sha256: null,
          actual_sha256: existing.content_sha256,
        },
        { status: 409 },
      );
    }

    if (expected !== existing.content_sha256) {
      return Response.json(
        {
          error: `conflict: expected_sha256 does not match current version of note "${noteId}"`,
          id: noteId,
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
      .exec<{ note_id: string }>(
        "SELECT DISTINCT note_id FROM edges WHERE witness_uri = ?",
        witnessUri,
      )
      .toArray()
      .map((r) => r.note_id);
    if (affected.length === 0) return [];
    this.sql.exec(
      `UPDATE notes
       SET dirty = 1, dirty_gen = dirty_gen + 1
       WHERE id IN (SELECT note_id FROM edges WHERE witness_uri = ?)`,
      witnessUri,
    );
    return affected;
  }

  /**
   * Cheaply mark downstream notes that `:require` other namespaces as dirty
   * whenever a namespaced note is created, updated, or deleted.
   */
  private dirtyDependentNotes(excludeNoteId?: string): string[] {
    const affected = excludeNoteId
      ? this.sql
          .exec<{ id: string }>(
            "SELECT id FROM notes WHERE has_requires = 1 AND id != ?",
            excludeNoteId,
          )
          .toArray()
          .map((r) => r.id)
      : this.sql
          .exec<{ id: string }>("SELECT id FROM notes WHERE has_requires = 1")
          .toArray()
          .map((r) => r.id);
    if (affected.length === 0) return [];
    if (excludeNoteId) {
      this.sql.exec(
        "UPDATE notes SET dirty = 1, dirty_gen = dirty_gen + 1 WHERE has_requires = 1 AND id != ?",
        excludeNoteId,
      );
    } else {
      this.sql.exec("UPDATE notes SET dirty = 1, dirty_gen = dirty_gen + 1 WHERE has_requires = 1");
    }
    return affected;
  }

  /**
   * Guarantee that every note in `noteIds` is freshly verified before returning a read.
   * Uses per-note single-flight coalescing (`inflightRepairs`) keyed by `(note_id, dirty_gen)`
   * so bursts of concurrent readers trigger only one batched verification pass.
   */
  private async ensureFresh(noteIds: string[], model?: string): Promise<void> {
    if (noteIds.length === 0) return;
    const uniqueIds = [...new Set(noteIds)];
    const modelId = model ?? WORKERS_AI_JEV_MODEL;

    for (let attempt = 0; attempt < 5; attempt++) {
      const placeholders = uniqueIds.map(() => "?").join(", ");
      const dirtyRows = this.sql
        .exec<{ id: string; dirty_gen: number }>(
          `SELECT id, dirty_gen FROM notes WHERE id IN (${placeholders}) AND dirty = 1`,
          ...uniqueIds,
        )
        .toArray();

      if (dirtyRows.length === 0) return;

      const toAwait = new Set<Promise<void>>();
      const toStart: Array<{ id: string; gen: number }> = [];

      for (const row of dirtyRows) {
        const existing = this.inflightRepairs.get(row.id);
        if (existing && existing.gen === row.dirty_gen) {
          toAwait.add(existing.promise);
        } else {
          toStart.push({ id: row.id, gen: row.dirty_gen });
        }
      }

      if (toStart.length > 0) {
        // Register synchronously BEFORE any await so concurrent readers coalesce.
        const batchPromise = this.repairDirtyBatch(toStart, modelId).finally(() => {
          for (const item of toStart) {
            const cur = this.inflightRepairs.get(item.id);
            if (cur && cur.promise === batchPromise) {
              this.inflightRepairs.delete(item.id);
            }
          }
        });
        for (const item of toStart) {
          this.inflightRepairs.set(item.id, { gen: item.gen, promise: batchPromise });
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
    targets: Array<{ id: string; gen: number }>,
    modelId: string,
  ): Promise<void> {
    const targetIds = targets.map((t) => t.id);
    const targetGen = new Map(targets.map((t) => [t.id, t.gen]));
    const placeholders = targetIds.map(() => "?").join(", ");
    const notes = this.sql
      .exec<NoteRow>(`SELECT * FROM notes WHERE id IN (${placeholders})`, ...targetIds)
      .toArray();
    if (notes.length === 0) return;

    const noteShaById = new Map(notes.map((n) => [n.id, n.content_sha256]));
    const started = Date.now();
    const session = new WasmCheckSession();
    try {
      const namespaces = await this.loadAllNamespaces();
      for (const ns of namespaces) {
        session.addNamespace(ns.path, ns.source, ns.is_markdown);
      }

      const activeIds = notes.map((n) => n.id);
      const activePlaceholders = activeIds.map(() => "?").join(", ");
      const edgeRows = this.sql
        .exec<{ witness_uri: string }>(
          `SELECT DISTINCT witness_uri FROM edges WHERE note_id IN (${activePlaceholders})`,
          ...activeIds,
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
          throw new Error(`missing R2 blob ${note.r2_key} for note ${note.id}`);
        }
        session.submitBrief({
          id: note.id,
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
        const expectedGen = targetGen.get(brief.id);
        const cur = this.sql
          .exec<{ dirty_gen: number }>("SELECT dirty_gen FROM notes WHERE id = ?", brief.id)
          .toArray()[0];
        // Only record check and clear dirty if the note still exists at the same generation.
        if (!cur || expectedGen === undefined || cur.dirty_gen !== expectedGen) {
          continue;
        }
        const verifiedClaims = brief.report.claims.filter((c) => c.value === "true").length;
        this.sql.exec(
          `INSERT INTO checks (id, note_id, note_sha256, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          brief.id,
          noteShaById.get(brief.id) ?? null,
          brief.report.verdict,
          verifiedClaims,
          brief.report.claims.length,
          JSON.stringify(brief.report),
          settled.usage.input_tokens,
          settled.usage.requests,
          brief.report.duration_ms,
          now,
        );
        this.sql.exec(
          "UPDATE notes SET dirty = 0 WHERE id = ? AND dirty_gen = ?",
          brief.id,
          expectedGen,
        );
      }
    } finally {
      session.free();
    }
  }

  private async handleStatus(url: URL): Promise<Response> {
    if (url.searchParams.get("repair") !== "false") {
      const dirtyIds = this.sql
        .exec<{ id: string }>("SELECT id FROM notes WHERE dirty = 1")
        .toArray()
        .map((r) => r.id);
      await this.ensureFresh(dirtyIds);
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
          SELECT note_id, verdict
          FROM (
            SELECT note_id, verdict,
                   ROW_NUMBER() OVER (PARTITION BY note_id ORDER BY checked_at DESC, rowid DESC) AS rn
            FROM checks
          )
          WHERE rn = 1
        ) latest ON latest.note_id = n.id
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
    excludeId?: string,
  ): Promise<Array<{ id: string; path: string; source: string; is_markdown: boolean; content_sha256: string }>> {
    const rows = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE namespace IS NOT NULL")
      .toArray();
    const loaded: Array<{
      id: string;
      path: string;
      source: string;
      is_markdown: boolean;
      content_sha256: string;
    }> = [];
    for (const row of rows) {
      if (excludeId && row.id === excludeId) continue;
      const obj = await this.env.BLOBS.get(row.r2_key);
      if (!obj) continue;
      loaded.push({
        id: row.id,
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
      id?: string;
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      expected_sha256?: string | null;
      is_markdown?: boolean;
      deduplicated?: boolean;
    };
    if (!body.id || !body.r2_key || !body.content_sha256) {
      return Response.json(
        { error: "`id`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    assertContentAddressedKey(
      body.r2_key,
      body.content_sha256,
      request.headers.get("x-tether-space-hash"),
    );

    const preConflict = this.checkCas(body.id, body.expected_sha256);
    if (preConflict) return preConflict;

    const obj = await this.env.BLOBS.get(body.r2_key);
    if (!obj) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }
    const source = await obj.text();
    const notePath = body.path ?? body.id;
    const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
    const namespaces = await this.loadAllNamespaces(body.id);
    const inspection = inspectBrief(source, {
      isMarkdown,
      path: notePath,
      namespaces,
    });

    // Atomic CAS re-check after async R2 reads.
    const commitConflict = this.checkCas(body.id, body.expected_sha256);
    if (commitConflict) return commitConflict;

    const prevNote = this.sql
      .exec<{ namespace: string | null; content_sha256: string }>(
        "SELECT namespace, content_sha256 FROM notes WHERE id = ?",
        body.id,
      )
      .toArray()[0];

    const hasRequires = source.includes(":require") ? 1 : 0;
    const now = Date.now();
    this.sql.exec(
      `INSERT INTO notes (id, path, namespace, r2_key, content_sha256, is_markdown, claim_count, dirty, dirty_gen, has_requires, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         path = excluded.path,
         namespace = excluded.namespace,
         r2_key = excluded.r2_key,
         content_sha256 = excluded.content_sha256,
         is_markdown = excluded.is_markdown,
         claim_count = excluded.claim_count,
         dirty = 1,
         dirty_gen = notes.dirty_gen + 1,
         has_requires = excluded.has_requires,
         updated_at = excluded.updated_at`,
      body.id,
      notePath,
      inspection.namespace,
      body.r2_key,
      body.content_sha256,
      isMarkdown ? 1 : 0,
      inspection.claim_count,
      hasRequires,
      now,
    );

    this.sql.exec("DELETE FROM edges WHERE note_id = ?", body.id);
    for (const uri of inspection.cited_witnesses) {
      this.sql.exec(
        "INSERT OR IGNORE INTO edges (note_id, witness_uri, witness_prefix) VALUES (?, ?, ?)",
        body.id,
        uri,
        witnessPrefixOf(uri),
      );
    }

    const nsAffected = Boolean(prevNote?.namespace || inspection.namespace);
    const contentChanged = !prevNote || prevNote.content_sha256 !== body.content_sha256;
    const dirtiedNoteIds = nsAffected && contentChanged ? this.dirtyDependentNotes(body.id) : [];

    return Response.json({
      id: body.id,
      path: notePath,
      r2_key: body.r2_key,
      content_sha256: body.content_sha256,
      deduplicated: body.deduplicated ?? false,
      dirty: true,
      dirtied_dependent_note_ids: dirtiedNoteIds,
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
      id?: string;
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      expected_sha256?: string | null;
      is_markdown?: boolean;
      model?: string;
      deduplicated?: boolean;
    };
    if (!body.id || !body.r2_key || !body.content_sha256) {
      return Response.json(
        { error: "`id`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    assertContentAddressedKey(
      body.r2_key,
      body.content_sha256,
      request.headers.get("x-tether-space-hash"),
    );

    // Fast-fail on CAS mismatch before burning Workers AI tokens.
    const preConflict = this.checkCas(body.id, body.expected_sha256);
    if (preConflict) return preConflict;

    const obj = await this.env.BLOBS.get(body.r2_key);
    if (!obj) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }
    const source = await obj.text();
    const notePath = body.path ?? body.id;
    const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
    const modelId = body.model ?? WORKERS_AI_JEV_MODEL;
    const namespaces = await this.loadAllNamespaces(body.id);
    const nsShaSnapshot = new Map(namespaces.map((ns) => [ns.id, ns.content_sha256]));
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
        id: body.id,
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
            id: body.id,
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
      const commitConflict = this.checkCas(body.id, body.expected_sha256);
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
          .exec<{ id: string; content_sha256: string }>(
            "SELECT id, content_sha256 FROM notes WHERE namespace IS NOT NULL AND id != ?",
            body.id,
          )
          .toArray();
        if (curNsRows.length !== nsShaSnapshot.size) {
          inputsMutatedMidFlight = true;
        } else {
          for (const row of curNsRows) {
            if (nsShaSnapshot.get(row.id) !== row.content_sha256) {
              inputsMutatedMidFlight = true;
              break;
            }
          }
        }
      }

      const prevNote = this.sql
        .exec<{ namespace: string | null; content_sha256: string }>(
          "SELECT namespace, content_sha256 FROM notes WHERE id = ?",
          body.id,
        )
        .toArray()[0];

      const hasRequires = source.includes(":require") ? 1 : 0;
      const dirtyFlag = inputsMutatedMidFlight ? 1 : 0;

      // All claims verified — atomically index note, bi-directional edges, and check record.
      this.sql.exec(
        `INSERT INTO notes (id, path, namespace, r2_key, content_sha256, is_markdown, claim_count, dirty, dirty_gen, has_requires, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           path = excluded.path,
           namespace = excluded.namespace,
           r2_key = excluded.r2_key,
           content_sha256 = excluded.content_sha256,
           is_markdown = excluded.is_markdown,
           claim_count = excluded.claim_count,
           dirty = excluded.dirty,
           dirty_gen = notes.dirty_gen + 1,
           has_requires = excluded.has_requires,
           updated_at = excluded.updated_at`,
        body.id,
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

      this.sql.exec("DELETE FROM edges WHERE note_id = ?", body.id);
      for (const uri of inspection.cited_witnesses) {
        this.sql.exec(
          "INSERT OR IGNORE INTO edges (note_id, witness_uri, witness_prefix) VALUES (?, ?, ?)",
          body.id,
          uri,
          witnessPrefixOf(uri),
        );
      }

      const verifiedClaims = report.claims.filter((c) => c.value === "true").length;
      this.sql.exec(
        `INSERT INTO checks (id, note_id, note_sha256, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        crypto.randomUUID(),
        body.id,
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

      const nsAffected = Boolean(prevNote?.namespace || inspection.namespace);
      const contentChanged = !prevNote || prevNote.content_sha256 !== body.content_sha256;
      const dirtiedNoteIds = nsAffected && contentChanged ? this.dirtyDependentNotes(body.id) : [];

      return Response.json({
        published: true,
        id: body.id,
        path: notePath,
        r2_key: body.r2_key,
        content_sha256: body.content_sha256,
        deduplicated: body.deduplicated ?? false,
        model: modelId,
        cited_witnesses: inspection.cited_witnesses,
        verdict: report.verdict,
        verified_claims: verifiedClaims,
        assumptions: report.assumptions,
        cache_hits: cacheHits,
        batches_run: batches.length,
        ...(dirtiedNoteIds.length > 0 ? { dirtied_dependent_note_ids: dirtiedNoteIds } : {}),
        report,
      });
    } finally {
      session.free();
    }
  }

  /**
   * Return only currently-verified claims and explicit (assume ...) statements
   * about a witness URI or path prefix (plus drifted/unchecked note IDs separately).
   * Always repairs any dirty matching notes via single-flight `ensureFresh` first.
   */
  private async handleAbout(url: URL): Promise<Response> {
    const uri = url.searchParams.get("uri");
    const prefix = url.searchParams.get("prefix");

    const loadMatchingNotes = (): NoteRow[] => {
      if (uri) {
        return this.sql
          .exec<NoteRow>(
            `SELECT n.* FROM notes n
             INNER JOIN edges e ON e.note_id = n.id
             WHERE e.witness_uri = ?
             ORDER BY n.updated_at DESC`,
            uri,
          )
          .toArray();
      }
      if (prefix) {
        const likePattern = `${prefix}%`;
        return this.sql
          .exec<NoteRow>(
            `SELECT DISTINCT n.* FROM notes n
             INNER JOIN edges e ON e.note_id = n.id
             WHERE e.witness_uri LIKE ? OR e.witness_prefix LIKE ?
             ORDER BY n.updated_at DESC`,
            likePattern,
            likePattern,
          )
          .toArray();
      }
      return this.sql.exec<NoteRow>("SELECT * FROM notes ORDER BY updated_at DESC").toArray();
    };

    let notes = loadMatchingNotes();
    await this.ensureFresh(notes.map((n) => n.id));
    notes = loadMatchingNotes();

    const verifiedClaims: Array<{
      note_id: string;
      path: string;
      namespace: string | null;
      text: string;
      cites: string[];
      oracle?: ClaimNodeReport["oracle"];
      checked_at: number;
    }> = [];
    const assumptions: Array<{ note_id: string; path: string; text: string }> = [];
    const driftedNotes: Array<{ id: string; path: string; verdict: string; checked_at: number }> = [];
    const uncheckedNoteIds: string[] = [];

    for (const note of notes) {
      const latest = this.sql
        .exec<CheckRow>(
          "SELECT * FROM checks WHERE note_id = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
          note.id,
        )
        .toArray()[0];

      if (!latest) {
        uncheckedNoteIds.push(note.id);
        continue;
      }

      if (latest.verdict !== "true") {
        driftedNotes.push({
          id: note.id,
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
        const matchesScope =
          (!uri && !prefix) ||
          (uri ? cites.includes(uri) : false) ||
          (prefix ? cites.some((c) => c.startsWith(prefix)) : false);
        if (matchesScope) {
          verifiedClaims.push({
            note_id: note.id,
            path: note.path,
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
          assumptions.push({ note_id: note.id, path: note.path, text });
        }
      }
    }

    return Response.json({
      ...(uri ? { uri } : {}),
      ...(prefix ? { prefix } : {}),
      claims: verifiedClaims,
      assumptions,
      drifted_notes: driftedNotes,
      unchecked_note_ids: uncheckedNoteIds,
    });
  }

  private async handleGetNotes(url: URL): Promise<Response> {
    const uri = url.searchParams.get("uri");
    const prefix = url.searchParams.get("prefix");

    const loadRows = (): NoteRow[] => {
      if (uri) {
        return this.sql
          .exec<NoteRow>(
            `SELECT n.* FROM notes n
             INNER JOIN edges e ON e.note_id = n.id
             WHERE e.witness_uri = ?
             ORDER BY n.updated_at DESC`,
            uri,
          )
          .toArray();
      }
      if (prefix) {
        const likePattern = `${prefix}%`;
        return this.sql
          .exec<NoteRow>(
            `SELECT DISTINCT n.* FROM notes n
             INNER JOIN edges e ON e.note_id = n.id
             WHERE e.witness_uri LIKE ? OR e.witness_prefix LIKE ?
             ORDER BY n.updated_at DESC`,
            likePattern,
            likePattern,
          )
          .toArray();
      }
      return this.sql.exec<NoteRow>("SELECT * FROM notes ORDER BY updated_at DESC").toArray();
    };

    let rows = loadRows();
    if (url.searchParams.get("repair") !== "false") {
      await this.ensureFresh(rows.map((r) => r.id));
      rows = loadRows();
    }

    const notes = rows.map((row) => {
      const latest = this.sql
        .exec<CheckRow>(
          "SELECT * FROM checks WHERE note_id = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
          row.id,
        )
        .toArray()[0];
      const verdict = row.dirty === 1 ? "dirty" : (latest?.verdict ?? "unchecked");
      return {
        ...row,
        dirty: row.dirty === 1,
        verdict,
        drifted: verdict !== "true" && verdict !== "unchecked" && verdict !== "dirty",
        verified_claims: latest?.verified_claims ?? null,
        checked_at: latest?.checked_at ?? null,
      };
    });

    return Response.json({ notes });
  }

  private async handleGetNoteById(noteId: string, url: URL): Promise<Response> {
    let note = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE id = ?", noteId)
      .toArray()[0];
    if (!note) {
      return Response.json({ error: `note ${noteId} not found` }, { status: 404 });
    }

    await this.ensureFresh([noteId]);
    note = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE id = ?", noteId)
      .toArray()[0];
    if (!note) {
      return Response.json({ error: `note ${noteId} not found` }, { status: 404 });
    }

    const edges = this.sql
      .exec<{ witness_uri: string }>(
        "SELECT witness_uri FROM edges WHERE note_id = ? ORDER BY witness_uri ASC",
        noteId,
      )
      .toArray()
      .map((r) => r.witness_uri);

    const latestRow = this.sql
      .exec<CheckRow>(
        "SELECT * FROM checks WHERE note_id = ? ORDER BY checked_at DESC, rowid DESC LIMIT 1",
        noteId,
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

  private handleDeleteNote(noteId: string): Response {
    const existing = this.sql
      .exec<{ id: string; namespace: string | null }>(
        "SELECT id, namespace FROM notes WHERE id = ?",
        noteId,
      )
      .toArray()[0];
    if (!existing) {
      return Response.json({ error: `note ${noteId} not found` }, { status: 404 });
    }
    // Immutable R2 blobs are intentionally retained for historical checks auditability.
    this.sql.exec("DELETE FROM edges WHERE note_id = ?", noteId);
    this.sql.exec("DELETE FROM notes WHERE id = ?", noteId);
    const dirtiedNoteIds = existing.namespace ? this.dirtyDependentNotes(noteId) : [];
    return Response.json({
      deleted: true,
      id: noteId,
      ...(dirtiedNoteIds.length > 0 ? { dirtied_dependent_note_ids: dirtiedNoteIds } : {}),
    });
  }

  private handleGetNoteChecks(noteId: string, url: URL): Response {
    const limitParam = Number(url.searchParams.get("limit") ?? 50);
    const limit = Number.isFinite(limitParam) ? Math.min(Math.max(Math.trunc(limitParam), 1), 200) : 50;
    const includeReport = (url.searchParams.get("include") ?? "")
      .split(",")
      .map((s) => s.trim())
      .includes("report");

    const rows = this.sql
      .exec<CheckRow>(
        "SELECT * FROM checks WHERE note_id = ? ORDER BY checked_at DESC, rowid DESC LIMIT ?",
        noteId,
        limit,
      )
      .toArray();

    const checks = rows.map((row) => ({
      id: row.id,
      note_id: row.note_id,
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

    return Response.json({ note_id: noteId, checks });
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
      note_id?: string;
      uris?: string[];
      ttl_ms?: number;
    };
    const ttlMs =
      typeof body.ttl_ms === "number" && Number.isFinite(body.ttl_ms) && body.ttl_ms >= 0
        ? body.ttl_ms
        : DEFAULT_URL_WITNESS_TTL_MS;
    const cutoff = Date.now() - ttlMs;

    let candidates: WitnessRow[];
    if (body.note_id) {
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT w.* FROM witnesses w
           INNER JOIN edges e ON e.witness_uri = w.uri
           WHERE e.note_id = ? AND w.uri LIKE 'https://%' AND w.checked_at <= ?`,
          body.note_id,
          cutoff,
        )
        .toArray();
    } else if (Array.isArray(body.uris) && body.uris.length > 0) {
      const unique = [...new Set(body.uris)];
      const placeholders = unique.map(() => "?").join(", ");
      candidates = this.sql
        .exec<WitnessRow>(
          `SELECT * FROM witnesses
           WHERE uri IN (${placeholders}) AND uri LIKE 'https://%' AND checked_at <= ?`,
          ...unique,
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

    const dirtiedNoteIds = changed ? this.dirtyNotesForWitness(body.uri) : [];
    this.releaseUrlRefresh(body.uri);

    return Response.json({
      uri: body.uri,
      r2_key: body.r2_key,
      etag,
      last_modified: lastModified,
      content_sha256: body.content_sha256,
      byte_length: byteLength,
      checked_at: checkedAt,
      deduplicated: body.deduplicated ?? false,
      changed,
      dirtied_note_ids: dirtiedNoteIds,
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
           INNER JOIN edges e ON e.note_id = n.id
           WHERE e.witness_uri = ?
           ORDER BY n.updated_at DESC`,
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
    const dirtiedNoteIds = this.dirtyNotesForWitness(uri);
    return Response.json({ deleted: true, uri, dirtied_note_ids: dirtiedNoteIds });
  }
}
