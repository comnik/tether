import type { Env } from "./env";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "./jev";
import { getEngineInfo, WasmCheckSession } from "./wasm";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out[4] = type.charCodeAt(0);
  out[5] = type.charCodeAt(1);
  out[6] = type.charCodeAt(2);
  out[7] = type.charCodeAt(3);
  out.set(data, 8);
  const crcInput = out.subarray(4, 8 + data.length);
  view.setUint32(8 + data.length, crc32(crcInput), false);
  return out;
}

/**
 * Generates a valid, decodable solid-color RGB PNG at `width x height`
 * using Web Streams `CompressionStream("deflate")` (standard zlib framing).
 */
async function solidRgbPng(
  width: number,
  height: number,
  r: number,
  g: number,
  b: number,
): Promise<Uint8Array> {
  const rowBytes = 1 + width * 3;
  const raw = new Uint8Array(rowBytes * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * rowBytes;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
    }
  }

  const cs = new CompressionStream("deflate");
  const writer = cs.writable.getWriter();
  await writer.write(raw);
  await writer.close();
  const compressed = new Uint8Array(await new Response(cs.readable).arrayBuffer());

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, width, false);
  ihdrView.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const c1 = pngChunk("IHDR", ihdr);
  const c2 = pngChunk("IDAT", compressed);
  const c3 = pngChunk("IEND", new Uint8Array(0));

  const out = new Uint8Array(sig.length + c1.length + c2.length + c3.length);
  let offset = 0;
  for (const part of [sig, c1, c2, c3]) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export interface SmokeOptions {
  model?: string;
  stripBodyModel?: boolean;
  includeImage?: boolean;
}

export async function runJevSmokeTest(env: Env, options?: SmokeOptions): Promise<Response> {
  const model = options?.model ?? WORKERS_AI_JEV_MODEL;
  const includeImage = options?.includeImage ?? true;
  const engine = getEngineInfo();
  const started = Date.now();

  const textSession = new WasmCheckSession();
  const textDiagnostics: Record<string, unknown> = {};
  try {
    textSession.addWitnessText(
      "src/server.ts",
      [
        "export const PORT = 8787;",
        "export function health() {",
        '  return { ok: true, service: "tether" };',
        "}",
      ].join("\n"),
    );

    const briefA = [
      '(claim "The server defines PORT as 8787" (witness "src/server.ts"))',
      '(claim "The health function returns ok true" (witness "src/server.ts"))',
    ].join("\n");
    const briefB = [
      // Duplicate claim across briefs to verify CachingOracle deduplication
      '(claim "The server defines PORT as 8787" (witness "src/server.ts"))',
      // Contradicted claim over the same witness to verify batching + False verdict
      '(claim "The server defines PORT as 3000" (witness "src/server.ts"))',
    ].join("\n");

    const subA = textSession.submitBrief({ id: "brief-a", path: "a.brief", source: briefA });
    const subB = textSession.submitBrief({ id: "brief-b", path: "b.brief", source: briefB });
    const pendingBeforeDrain = textSession.pendingDigests();
    const batches = textSession.drainBatches();

    const batchRuns = [];
    for (const batch of batches) {
      const run = await runJevBatch(env.AI, batch, {
        model,
        stripBodyModel: options?.stripBodyModel,
      });
      const accepted = textSession.acceptResponse(batch.index, run.response);
      batchRuns.push({
        batch_index: batch.index,
        question_count: batch.questions.length,
        has_images: batch.has_images,
        headers: batch.headers,
        sent_body: batch.body,
        workers_ai_model_id: run.modelId,
        resolved_model: run.resolvedModel,
        elapsed_ms: run.elapsedMs,
        raw_response: run.rawResponse,
        parse_result: accepted,
      });
    }

    let settled: unknown = null;
    let settleError: string | null = null;
    try {
      settled = textSession.settle(Date.now() - started);
    } catch (err) {
      settleError = err instanceof Error ? err.message : String(err);
    }
    textDiagnostics.submitted = [subA, subB];
    textDiagnostics.unique_pending_digests = pendingBeforeDrain.length;
    textDiagnostics.batch_count = batches.length;
    textDiagnostics.batches = batchRuns;
    textDiagnostics.settled = settled;
    if (settleError) {
      textDiagnostics.settle_error = settleError;
    }
  } finally {
    textSession.free();
  }

  let imageDiagnostics: Record<string, unknown> | null = null;
  if (includeImage) {
    const imgStarted = Date.now();
    const imgSession = new WasmCheckSession();
    try {
      const redPng = await solidRgbPng(280, 280, 220, 20, 20);
      imgSession.addWitness("swatch.png", redPng);
      const imgBrief = [
        '(claim "The image is solid red" (witness "swatch.png"))',
        '(claim "The image is solid blue" (witness "swatch.png"))',
      ].join("\n");
      const sub = imgSession.submitBrief({ id: "img-brief", path: "img.brief", source: imgBrief });
      const batches = imgSession.drainBatches();
      const batchRuns = [];
      for (const batch of batches) {
        try {
          const run = await runJevBatch(env.AI, batch, {
            model,
            stripBodyModel: options?.stripBodyModel,
          });
          const accepted = imgSession.acceptResponse(batch.index, run.response);
          batchRuns.push({
            batch_index: batch.index,
            question_count: batch.questions.length,
            has_images: batch.has_images,
            headers: batch.headers,
            asset_keys: batch.body.assets ? Object.keys(batch.body.assets) : [],
            asset_base64_lengths: batch.body.assets
              ? Object.fromEntries(
                  Object.entries(batch.body.assets).map(([k, v]) => [k, v.data_base64.length]),
                )
              : {},
            workers_ai_model_id: run.modelId,
            resolved_model: run.resolvedModel,
            elapsed_ms: run.elapsedMs,
            raw_response: run.rawResponse,
            parse_result: accepted,
          });
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          imgSession.failBatch(batch.index, message);
          batchRuns.push({
            batch_index: batch.index,
            has_images: batch.has_images,
            headers: batch.headers,
            asset_keys: batch.body.assets ? Object.keys(batch.body.assets) : [],
            error: message,
          });
        }
      }
      let settled: unknown = null;
      let settleError: string | null = null;
      try {
        settled = imgSession.settle(Date.now() - imgStarted);
      } catch (err) {
        settleError = err instanceof Error ? err.message : String(err);
      }
      imageDiagnostics = {
        png_bytes: redPng.byteLength,
        submitted: sub,
        batch_count: batches.length,
        batches: batchRuns,
        settled,
        ...(settleError ? { settle_error: settleError } : {}),
      };
    } catch (err) {
      imageDiagnostics = {
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      imgSession.free();
    }
  }

  return Response.json({
    engine,
    workers_ai_model: model,
    text_smoke: textDiagnostics,
    image_smoke: imageDiagnostics,
  });
}
