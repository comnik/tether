import type { JevBatchDto } from "./wasm";

export const WORKERS_AI_JEV_MODEL = "typesafe/jev-1.14.0";
export const DEFAULT_AI_GATEWAY_ID = "default";

export interface JevRunOptions {
  /** Workers AI model id. Defaults to "typesafe/jev-1.14.0". */
  model?: string;
  /**
   * Whether to strip the `model` field from `JevBatch.body` before calling `ai.run`.
   * Defaults to `true` because Workers AI / AI Gateway rejects `model` inside the input object (7003).
   */
  stripBodyModel?: boolean;
  /** AI Gateway id to route through (enables BYOK keys & logging). Defaults to "default". */
  gatewayId?: string | null;
}

export interface JevRunResult {
  modelId: string;
  resolvedModel: string | null;
  elapsedMs: number;
  /** Unwrapped System One payload `{ model, answers, usage }` suitable for `JevBatch::parse_response`. */
  response: unknown;
  /** Raw response returned by `ai.run` (including Cloudflare's `{ state, result }` envelope if present). */
  rawResponse: unknown;
}

function unwrapWorkersAiResponse(raw: unknown): { payload: unknown; resolvedModel: string | null } {
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("state" in obj && obj.state !== "Completed") {
      throw new Error(`Unexpected Workers AI Jev state: ${String(obj.state)}`);
    }
    if (obj.result && typeof obj.result === "object") {
      const inner = obj.result as Record<string, unknown>;
      return {
        payload: inner,
        resolvedModel: typeof inner.model === "string" ? inner.model : null,
      };
    }
    return {
      payload: obj,
      resolvedModel: typeof obj.model === "string" ? obj.model : null,
    };
  }
  return { payload: raw, resolvedModel: null };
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
  const stripBodyModel = options?.stripBodyModel ?? true;
  const gatewayId = options?.gatewayId === undefined ? DEFAULT_AI_GATEWAY_ID : options.gatewayId;
  const payload: Record<string, unknown> = { ...batch.body };
  if (stripBodyModel) {
    delete payload.model;
  }

  const extraHeaders: Record<string, string> = {};
  for (const [k, v] of batch.headers) {
    extraHeaders[k] = v;
  }

  const runOptions: Record<string, unknown> = {};
  if (gatewayId) {
    runOptions.gateway = { id: gatewayId };
  }
  if (Object.keys(extraHeaders).length > 0) {
    runOptions.extraHeaders = extraHeaders;
  }

  const started = Date.now();
  // `typesafe/jev` is a partner model not yet in older @cloudflare/workers-types unions.
  const rawResponse = await (ai.run as (model: string, input: unknown, opts?: unknown) => Promise<unknown>)(
    modelId,
    payload,
    Object.keys(runOptions).length > 0 ? runOptions : undefined,
  );
  const { payload: response, resolvedModel } = unwrapWorkersAiResponse(rawResponse);
  return {
    modelId,
    resolvedModel,
    elapsedMs: Date.now() - started,
    response,
    rawResponse,
  };
}
