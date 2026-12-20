import { describe, expect, it, vi } from "vitest";
import { runJevBatch, WORKERS_AI_JEV_MODEL } from "../src/jev";
import type { JevBatchDto } from "../src/wasm";

function makeBatch(overrides?: Partial<JevBatchDto>): JevBatchDto {
  return {
    index: 0,
    has_images: false,
    headers: [],
    body: {
      model: "jev-1.16.0",
      state: { files: { "config.txt": "port = 8787" } },
      questions: { q0: "Does config set port 8787?" },
    },
    questions: [{ key: "q0", kind: "choice", digest: "abc" }],
    ...overrides,
  };
}

describe("runJevBatch", () => {
  it("strips body.model by default, uses default gateway, and unwraps Cloudflare's Completed envelope", async () => {
    const run = vi.fn(async () => ({
      state: "Completed",
      result: { model: "jev-1.14.0", answers: { q0: { choice: "entailed" } } },
    }));
    const ai = { run } as unknown as Ai;

    const out = await runJevBatch(ai, makeBatch());
    expect(out.modelId).toBe(WORKERS_AI_JEV_MODEL);
    expect(out.resolvedModel).toBe("jev-1.14.0");
    expect(out.response).toEqual({ model: "jev-1.14.0", answers: { q0: { choice: "entailed" } } });

    expect(run).toHaveBeenCalledTimes(1);
    const [modelArg, inputArg, optsArg] = run.mock.calls[0] as unknown[];
    expect(modelArg).toBe("typesafe/jev-1.14.0");
    expect(inputArg).toEqual({
      state: { files: { "config.txt": "port = 8787" } },
      questions: { q0: "Does config set port 8787?" },
    });
    expect(optsArg).toEqual({ gateway: { id: "default" } });
  });

  it("forwards non-empty batch headers via extraHeaders", async () => {
    const run = vi.fn(async () => ({ state: "Completed", result: { answers: {} } }));
    const ai = { run } as unknown as Ai;

    await runJevBatch(
      ai,
      makeBatch({
        has_images: true,
        headers: [["TypeSafe-Danger-Zone-Images", "1"]],
      }),
    );

    const [, , optsArg] = run.mock.calls[0] as unknown[];
    expect(optsArg).toEqual({
      gateway: { id: "default" },
      extraHeaders: { "TypeSafe-Danger-Zone-Images": "1" },
    });
  });

  it("throws when Cloudflare returns a non-Completed envelope state", async () => {
    const run = vi.fn(async () => ({ state: "Failed", error: "upstream error" }));
    const ai = { run } as unknown as Ai;

    await expect(runJevBatch(ai, makeBatch())).rejects.toThrow(/Unexpected Workers AI Jev state: Failed/);
  });
});
