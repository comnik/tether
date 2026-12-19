import type { JevBatchDto } from "./wasm";

export const WORKERS_AI_JEV_MODEL = "typesafe/jev";

export interface JevRunOptions {
  /** Workers AI model id. Defaults to "typesafe/jev". */
  model?: string;
  /** Whether to strip the `model` field from `JevBatch.body` before calling `env.AI.run`. */
  stripBodyModel?: boolean;
}

export interface JevRunResult {
  modelId: string;
  elapsedMs: number;
  response: unknown;
}

/**
 * Execute a single `JevBatch` produced by `autoground`'s `JevBatcher`
 * against Cloudflare Workers AI (`typesafe/jev`).
 */
export async function runJevBatch(
  ai: Ai,
  batch: JevBatchDto,
  options?: JevRunOptions,
): Promise<JevRunResult> {
  const modelId = options?.model ?? WORKERS_AI_JEV_MODEL;
  const payload: Record<string, unknown> = { ...batch.body };
  if (options?.stripBodyModel) {
    delete payload.model;
  }

  const extraHeaders: Record<string, string> = {};
  for (const [k, v] of batch.headers) {
    extraHeaders[k] = v;
  }

  const started = Date.now();
  // `typesafe/jev` is a partner model not yet in older @cloudflare/workers-types unions.
  const runOptions =
    Object.keys(extraHeaders).length > 0 ? ({ extraHeaders } as Record<string, unknown>) : undefined;
  const response = await (ai.run as (model: string, input: unknown, opts?: unknown) => Promise<unknown>)(
    modelId,
    payload,
    runOptions,
  );
  return {
    modelId,
    elapsedMs: Date.now() - started,
    response,
  };
}
