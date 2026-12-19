/* tslint:disable */
/* eslint-disable */
export const memory: WebAssembly.Memory;
export const __wbg_checksession_free: (a: number, b: number) => void;
export const checksession_accept_response: (a: number, b: number, c: number, d: number) => [number, number, number, number];
export const checksession_add_namespace: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number];
export const checksession_add_witness: (a: number, b: number, c: number, d: number, e: number) => void;
export const checksession_add_witness_text: (a: number, b: number, c: number, d: number, e: number) => void;
export const checksession_drain_batches: (a: number) => [number, number];
export const checksession_fail_batch: (a: number, b: number, c: number, d: number) => [number, number];
export const checksession_new: (a: number, b: number) => number;
export const checksession_pending_digests: (a: number) => [number, number];
export const checksession_resolve_cached: (a: number, b: number, c: number, d: number, e: number) => [number, number, number];
export const checksession_settle: (a: number, b: number) => [number, number, number, number];
export const checksession_submit_brief: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number, j: number, k: number) => [number, number, number, number];
export const engine_info: () => [number, number];
export const inspect_brief: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => [number, number, number, number];
export const __wbindgen_externrefs: WebAssembly.Table;
export const __wbindgen_malloc: (a: number, b: number) => number;
export const __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
export const __wbindgen_free: (a: number, b: number, c: number) => void;
export const __externref_table_dealloc: (a: number) => void;
export const __wbindgen_start: () => void;
