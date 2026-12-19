import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "./jev";
import { getEngineInfo, inspectBrief, WasmCheckSession } from "./wasm";

function witnessPrefixOf(uri: string): string {
  const idx = uri.lastIndexOf("/");
  return idx > 0 ? uri.slice(0, idx) : "";
}

function assertContentAddressedKey(r2Key: string, sha256: string): void {
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error("`content_sha256` must be a 64-character lowercase hex SHA-256 digest");
  }
  if (r2Key !== `sha256/${sha256}`) {
    throw new Error("`r2_key` must match `sha256/<content_sha256>`");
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
  updated_at: number;
};

type WitnessRow = {
  uri: string;
  r2_key: string;
  etag: string | null;
  content_sha256: string;
  byte_length: number;
  content_type: string;
  updated_at: number;
};

export class GroundedDomainDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;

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
        content_sha256 TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        content_type TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS checks (
        id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL,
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
        digest TEXT PRIMARY KEY,
        answer_json TEXT NOT NULL,
        model TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    try {
      if (request.method === "GET" && path === "/status") {
        return this.handleStatus();
      }
      if (request.method === "POST" && path === "/notes/commit") {
        return await this.handleCommitNote(request);
      }
      if (request.method === "GET" && path === "/notes") {
        return this.handleGetNotes(url);
      }
      if (request.method === "POST" && path === "/witnesses/commit") {
        return await this.handleCommitWitness(request);
      }
      if (request.method === "POST" && path === "/check") {
        return await this.handleCheck(request);
      }
      return Response.json({ error: "not found" }, { status: 404 });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return Response.json({ error: message }, { status: 400 });
    }
  }

  private handleStatus(): Response {
    const count = (table: string): number => {
      const row = this.sql.exec(`SELECT COUNT(*) AS n FROM ${table}`).one();
      return Number(row.n ?? 0);
    };
    return Response.json({
      engine: getEngineInfo(),
      counts: {
        notes: count("notes"),
        edges: count("edges"),
        witnesses: count("witnesses"),
        checks: count("checks"),
        oracle_cache: count("oracle_cache"),
      },
    });
  }

  private async loadAllNamespaces(
    excludeId?: string,
  ): Promise<Array<{ path: string; source: string; is_markdown: boolean }>> {
    const rows = this.sql
      .exec<NoteRow>("SELECT * FROM notes WHERE namespace IS NOT NULL")
      .toArray();
    const loaded: Array<{ path: string; source: string; is_markdown: boolean }> = [];
    for (const row of rows) {
      if (excludeId && row.id === excludeId) continue;
      const obj = await this.env.BLOBS.get(row.r2_key);
      if (!obj) continue;
      loaded.push({
        path: row.path,
        source: await obj.text(),
        is_markdown: row.is_markdown === 1,
      });
    }
    return loaded;
  }

  /**
   * Commit a note whose raw brief blob has already been stored content-addressed in R2.
   * GroundedDomainDO never accepts raw upload bytes or calls BLOBS.put.
   */
  private async handleCommitNote(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      id?: string;
      path?: string;
      r2_key?: string;
      content_sha256?: string;
      is_markdown?: boolean;
      deduplicated?: boolean;
    };
    if (!body.id || !body.r2_key || !body.content_sha256) {
      return Response.json(
        { error: "`id`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    assertContentAddressedKey(body.r2_key, body.content_sha256);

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

    const now = Date.now();
    this.sql.exec(
      `INSERT INTO notes (id, path, namespace, r2_key, content_sha256, is_markdown, claim_count, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         path = excluded.path,
         namespace = excluded.namespace,
         r2_key = excluded.r2_key,
         content_sha256 = excluded.content_sha256,
         is_markdown = excluded.is_markdown,
         claim_count = excluded.claim_count,
         updated_at = excluded.updated_at`,
      body.id,
      notePath,
      inspection.namespace,
      body.r2_key,
      body.content_sha256,
      isMarkdown ? 1 : 0,
      inspection.claim_count,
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

    return Response.json({
      id: body.id,
      path: notePath,
      r2_key: body.r2_key,
      content_sha256: body.content_sha256,
      deduplicated: body.deduplicated ?? false,
      inspection,
    });
  }

  private handleGetNotes(url: URL): Response {
    const uri = url.searchParams.get("uri");
    const prefix = url.searchParams.get("prefix");

    let rows: NoteRow[];
    if (uri) {
      rows = this.sql
        .exec<NoteRow>(
          `SELECT n.* FROM notes n
           INNER JOIN edges e ON e.note_id = n.id
           WHERE e.witness_uri = ?
           ORDER BY n.updated_at DESC`,
          uri,
        )
        .toArray();
    } else if (prefix) {
      const likePattern = `${prefix}%`;
      rows = this.sql
        .exec<NoteRow>(
          `SELECT DISTINCT n.* FROM notes n
           INNER JOIN edges e ON e.note_id = n.id
           WHERE e.witness_uri LIKE ? OR e.witness_prefix LIKE ?
           ORDER BY n.updated_at DESC`,
          likePattern,
          likePattern,
        )
        .toArray();
    } else {
      rows = this.sql.exec<NoteRow>("SELECT * FROM notes ORDER BY updated_at DESC").toArray();
    }

    return Response.json({ notes: rows });
  }

  /**
   * Commit witness metadata for a blob already stored content-addressed in R2.
   * Verifies presence via BLOBS.head without streaming witness bytes through the DO.
   */
  private async handleCommitWitness(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      uri?: string;
      r2_key?: string;
      content_sha256?: string;
      byte_length?: number;
      content_type?: string;
      etag?: string | null;
      deduplicated?: boolean;
    };
    if (!body.uri || !body.r2_key || !body.content_sha256) {
      return Response.json(
        { error: "`uri`, `r2_key`, and `content_sha256` are required" },
        { status: 400 },
      );
    }
    assertContentAddressedKey(body.r2_key, body.content_sha256);

    const head = await this.env.BLOBS.head(body.r2_key);
    if (!head) {
      return Response.json({ error: `blob ${body.r2_key} not found in BLOBS` }, { status: 404 });
    }

    const byteLength = body.byte_length ?? head.size;
    const contentType =
      body.content_type ?? head.httpMetadata?.contentType ?? "application/octet-stream";
    const etag = body.etag ?? head.httpEtag ?? null;
    const now = Date.now();

    this.sql.exec(
      `INSERT INTO witnesses (uri, r2_key, etag, content_sha256, byte_length, content_type, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(uri) DO UPDATE SET
         r2_key = excluded.r2_key,
         etag = excluded.etag,
         content_sha256 = excluded.content_sha256,
         byte_length = excluded.byte_length,
         content_type = excluded.content_type,
         updated_at = excluded.updated_at`,
      body.uri,
      body.r2_key,
      etag,
      body.content_sha256,
      byteLength,
      contentType,
      now,
    );

    return Response.json({
      uri: body.uri,
      r2_key: body.r2_key,
      etag,
      content_sha256: body.content_sha256,
      byte_length: byteLength,
      deduplicated: body.deduplicated ?? false,
    });
  }

  private async handleCheck(request: Request): Promise<Response> {
    const body = (await request.json().catch(() => ({}))) as {
      note_ids?: string[];
      witness_uri?: string;
      model?: string;
    };

    let notes: NoteRow[];
    if (body.note_ids && body.note_ids.length > 0) {
      const placeholders = body.note_ids.map(() => "?").join(", ");
      notes = this.sql
        .exec<NoteRow>(`SELECT * FROM notes WHERE id IN (${placeholders})`, ...body.note_ids)
        .toArray();
    } else if (body.witness_uri) {
      notes = this.sql
        .exec<NoteRow>(
          `SELECT n.* FROM notes n
           INNER JOIN edges e ON e.note_id = n.id
           WHERE e.witness_uri = ?`,
          body.witness_uri,
        )
        .toArray();
    } else {
      notes = this.sql.exec<NoteRow>("SELECT * FROM notes").toArray();
    }

    if (notes.length === 0) {
      return Response.json({ briefs: [], cache_hits: 0, batches_run: 0 });
    }

    const started = Date.now();
    const session = new WasmCheckSession();
    try {
      // Load all namespaces for linking.
      const namespaces = await this.loadAllNamespaces();
      for (const ns of namespaces) {
        session.addNamespace(ns.path, ns.source, ns.is_markdown);
      }

      // Collect all cited witness URIs for target notes and load them from R2.
      const noteIds = notes.map((n) => n.id);
      const placeholders = noteIds.map(() => "?").join(", ");
      const edgeRows = this.sql
        .exec<{ witness_uri: string }>(
          `SELECT DISTINCT witness_uri FROM edges WHERE note_id IN (${placeholders})`,
          ...noteIds,
        )
        .toArray();

      for (const { witness_uri } of edgeRows) {
        const wRows = this.sql
          .exec<WitnessRow>("SELECT * FROM witnesses WHERE uri = ?", witness_uri)
          .toArray();
        const w = wRows[0];
        if (!w) continue;
        const obj = await this.env.BLOBS.get(w.r2_key);
        if (!obj) continue;
        session.addWitness(witness_uri, new Uint8Array(await obj.arrayBuffer()));
      }

      // Submit every note into the shared CachingOracle<JevBatcher>.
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

      // Resolve DO SQLite oracle_cache hits before draining Jev batches.
      const pending = session.pendingDigests();
      let cacheHits = 0;
      for (const digest of pending) {
        const cached = this.sql
          .exec<{ answer_json: string }>("SELECT answer_json FROM oracle_cache WHERE digest = ?", digest)
          .toArray();
        if (cached[0]) {
          cacheHits += session.resolveCached(digest, cached[0].answer_json);
        }
      }

      // Drain remaining uncached questions into same-state batches and run in parallel.
      const batches = session.drainBatches();
      const modelId = body.model ?? WORKERS_AI_JEV_MODEL;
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
              `INSERT OR REPLACE INTO oracle_cache (digest, answer_json, model, created_at)
               VALUES (?, ?, ?, ?)`,
              entry.digest,
              JSON.stringify(entry.answer),
              modelId,
              now,
            );
          }
        } else {
          session.failBatch(item.batch.index, item.error);
        }
      }

      const settled = session.settle(Date.now() - started);

      // Persist drift history per note in `checks`.
      for (const brief of settled.briefs) {
        const verifiedClaims = brief.report.claims.filter((c) => c.value === "true").length;
        this.sql.exec(
          `INSERT INTO checks (id, note_id, verdict, verified_claims, total_claims, report_json, input_tokens, requests, duration_ms, checked_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          crypto.randomUUID(),
          brief.id,
          brief.report.verdict,
          verifiedClaims,
          brief.report.claims.length,
          JSON.stringify(brief.report),
          settled.usage.input_tokens,
          settled.usage.requests,
          brief.report.duration_ms,
          now,
        );
      }

      return Response.json({
        cache_hits: cacheHits,
        batches_run: batches.length,
        ...settled,
      });
    } finally {
      session.free();
    }
  }
}
