import { describe, expect, it } from "vitest";
import { putContentAddressedBlob, sha256Hex, spaceHashHex } from "../src/blobs";

function createFakeBucket() {
  const store = new Map<string, { bytes: Uint8Array; contentType?: string }>();
  let putCount = 0;
  const bucket = {
    async head(key: string) {
      return store.has(key) ? { key } : null;
    },
    async put(key: string, value: Uint8Array, opts?: { httpMetadata?: { contentType?: string } }) {
      putCount += 1;
      store.set(key, { bytes: value, contentType: opts?.httpMetadata?.contentType });
      return { key };
    },
  } as unknown as R2Bucket;
  return { bucket, store, getPutCount: () => putCount };
}

describe("putContentAddressedBlob", () => {
  it("writes under spaces/<space_sha256>/sha256/<content_sha256> and deduplicates on repeat writes", async () => {
    const { bucket, getPutCount } = createFakeBucket();
    const payload = new TextEncoder().encode("hello tether");
    const expectedSpaceHash = await spaceHashHex("demo-space");
    const expectedContentHash = await sha256Hex(payload);

    const first = await putContentAddressedBlob(bucket, "demo-space", payload, "text/plain");
    expect(first).toEqual({
      r2_key: `spaces/${expectedSpaceHash}/sha256/${expectedContentHash}`,
      space_hash: expectedSpaceHash,
      content_sha256: expectedContentHash,
      byte_length: payload.byteLength,
      deduplicated: false,
    });
    expect(getPutCount()).toBe(1);

    const second = await putContentAddressedBlob(bucket, "demo-space", payload, "text/plain");
    expect(second.deduplicated).toBe(true);
    expect(second.r2_key).toBe(first.r2_key);
    expect(getPutCount()).toBe(1);

    // A different space writes to its own isolated prefix.
    const otherSpace = await putContentAddressedBlob(bucket, "other-space", payload, "text/plain");
    expect(otherSpace.deduplicated).toBe(false);
    expect(otherSpace.r2_key).not.toBe(first.r2_key);
    expect(otherSpace.content_sha256).toBe(first.content_sha256);
    expect(getPutCount()).toBe(2);
  });
});
