import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "./jev";
import { getEngineInfo, inspectBrief, WasmCheckSession } from "./wasm";

async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function witnessPrefixOf(uri: string): string {
  const idx = uri.lastIndexOf("/");
  return idx > 0 ? uri.slice(0, idx) : "";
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
      if (request.method === "PUT" && path === "/notes") {
        return await this.handlePutNote(request);
      }
      if (request.method === "GET" && path === "/notes") {
        return this.handleGetNotes(url);
      }
      if (request.method === "PUT" && path === "/witnesses") {
        return await this.handlePutWitness(request);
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

  private async loadAllNamespaces(excludeId?: string): Promise<Array<{ path: string; source: string; is_markdown: boolean }>> {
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

  private async handlePutNote(request: Request): Promise<Response> {
    const body = (await request.json()) as {
      id: string;
      path?: string;
      source: string;
      is_markdown?: boolean;
    };
    if (!body.id || typeof body.source !== "string") {
      return Response.json({ error: "`id` and `source` are required" }, { status: 400 });
    }
    const notePath = body.path ?? body.id;
    const isMarkdown = body.is_markdown ?? notePath.endsWith(".md");
    const namespaces = await this.loadAllNamespaces(body.id);
    const inspection = inspectBrief(body.source, {
      isMarkdown,
      path: notePath,
      namespaces,
    });

    const sha = await sha256Hex(body.source);
    const r2Key = `sha256/${sha}`;
    await this.env.BLOBS.put(r2Key, body.source, {
      httpMetadata: { contentType: isMarkdown ? "text/markdown" : "text/plain" },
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
      r2Key,
      sha,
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
      r2_key: r2Key,
      content_sha256: sha,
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

  private async handlePutWitness(request: Request): Promise<Response> {
    const contentType = request.headers.get("content-type") ?? "application/octet-stream";
    let uri: string;
    let bytes: Uint8Array;
    let etag: string | null = null;
    let mime = contentType;

    if (contentType.includes("application/json")) {
      const body = (await request.json()) as {
        uri: string;
        content?: string;
        content_base64?: string;
        etag?: string;
        content_type?: string;
      };
      if (!body.uri) {
        return Response.json({ error: "`uri` is required" }, { status: 400 });
      }
      uri = body.uri;
      etag = body.etag ?? null;
      mime = body.content_type ?? "text/plain; charset=utf-8";
      if (typeof body.content_base64 === "string") {
        const bin = atob(body.content_base64);
        bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      } else if (typeof body.content === "string") {
        bytes = new TextEncoder().encode(body.content);
      } else {
        return Response.json(
          { error: "either `content` or `content_base64` is required" },
          { status: 400 },
        );
      }
    } else {
      const url = new URL(request.url);
      const qUri = url.searchParams.get("uri");
      if (!qUri) {
        return Response.json({ error: "`uri` query param is required for binary upload" }, { status: 400 });
      }
      uri = qUri;
      etag = request.headers.get("etag");
      bytes = new Uint8Array(await request.arrayBuffer());
    }

    const sha = await sha256Hex(bytes);
    const r2Key = `sha256/${sha}`;
    await this.env.BLOBS.put(r2Key, bytes, { httpMetadata: { contentType: mime } });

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
      uri,
      r2Key,
      etag,
      sha,
      bytes.byteLength,
      mime,
      now,
    );

    return Response.json({
      uri,
      r2_key: r2Key,
      etag,
      content_sha256: sha,
      byte_length: bytes.byteLength,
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
