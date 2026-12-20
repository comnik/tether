export interface StoredBlob {
  r2_key: string;
  space_hash: string;
  content_sha256: string;
  byte_length: number;
  deduplicated: boolean;
}

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function spaceHashHex(space: string): Promise<string> {
  return sha256Hex(space);
}

/**
 * Hash bytes and write them content-addressed under a per-space prefix
 * (`spaces/<sha256(space)>/sha256/<digest>`) in R2 from the stateless edge Worker,
 * skipping the upload when the object already exists.
 */
export async function putContentAddressedBlob(
  bucket: R2Bucket,
  space: string,
  bytes: Uint8Array,
  contentType: string,
): Promise<StoredBlob> {
  const [spaceHash, sha] = await Promise.all([spaceHashHex(space), sha256Hex(bytes)]);
  const r2Key = `spaces/${spaceHash}/sha256/${sha}`;
  const existing = await bucket.head(r2Key);
  if (!existing) {
    await bucket.put(r2Key, bytes, { httpMetadata: { contentType } });
  }
  return {
    r2_key: r2Key,
    space_hash: spaceHash,
    content_sha256: sha,
    byte_length: bytes.byteLength,
    deduplicated: existing !== null,
  };
}
