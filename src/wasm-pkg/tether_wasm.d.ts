/* tslint:disable */
/* eslint-disable */

/**
 * Multi-brief, IO-free verification session backed by `CachingOracle<JevBatcher>`
 * and `MemoryUniverse`.
 */
export class CheckSession {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Feed a raw JSON response from `typesafe/jev` back into `JevBatcher`.
     * Returns newly resolved `{ digest, answer }` pairs suitable for writing into DO SQLite cache,
     * plus any per-question parse errors.
     */
    accept_response(batch_index: number, response_json: string): string;
    /**
     * Register a namespaced brief so subsequent `submit_brief` calls can `:require` it.
     */
    add_namespace(path: string, source: string, is_markdown: boolean): void;
    /**
     * Add raw witness bytes (text or PNG/JPEG image) under a witness path or URI.
     */
    add_witness(id: string, bytes: Uint8Array | number[]): void;
    /**
     * Add UTF-8 text witness under a witness path or URI.
     */
    add_witness_text(id: string, text: string): void;
    /**
     * Drain all unresolved questions into same-state `JevBatch` payloads (<=100 questions each).
     */
    drain_batches(): string;
    /**
     * Mark an entire drained batch as failed with a transport error.
     */
    fail_batch(batch_index: number, error: string): void;
    constructor(model?: string | null);
    /**
     * Return JSON array of hex-encoded SHA-256 digests currently pending in `JevBatcher`.
     * Call this before `drain_batches()` to look up cache hits in DO SQLite.
     */
    pending_digests(): string;
    /**
     * Resolve any pending tickets matching `digest_hex` using a cached `Answer` JSON object.
     * Returns the number of tickets resolved.
     */
    resolve_cached(digest_hex: string, answer_json: string): number;
    /**
     * Settle all submitted briefs into JSON reports matching `autoground::report::json`.
     */
    settle(elapsed_ms: number): string;
    /**
     * Parse, compile/link, and enqueue all oracle classifications for one brief.
     */
    submit_brief(id: string, path: string, source: string, is_markdown: boolean, bindings_json?: string | null, budget?: number | null): string;
}

/**
 * Engine metadata and constants compiled into the WASM core.
 */
export function engine_info(): string;

/**
 * Parse and compile (or link) a brief without running any oracle checks.
 * Returns JSON with namespace, requires, cited_witnesses, names, assumptions, and claim_count.
 */
export function inspect_brief(source: string, is_markdown: boolean, path: string, namespaces_json?: string | null, bindings_json?: string | null): string;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly __wbg_checksession_free: (a: number, b: number) => void;
    readonly checksession_accept_response: (a: number, b: number, c: number, d: number) => [number, number, number, number];
    readonly checksession_add_namespace: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
    readonly checksession_add_witness: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly checksession_add_witness_text: (a: number, b: number, c: number, d: number, e: number) => void;
    readonly checksession_drain_batches: (a: number) => [number, number];
    readonly checksession_fail_batch: (a: number, b: number, c: number, d: number) => [number, number];
    readonly checksession_new: (a: number, b: number) => number;
    readonly checksession_pending_digests: (a: number) => [number, number];
    readonly checksession_resolve_cached: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
    readonly checksession_settle: (a: number, b: number) => [number, number, number, number];
    readonly checksession_submit_brief: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
    readonly engine_info: () => [number, number];
    readonly inspect_brief: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
