import { describe, expect, it } from "vitest";
import {
  allocateWitnessZipPath,
  buildTetherExportZip,
  makeExportFilename,
  sortBriefsForReplay,
} from "../src/export";
import { buildZip, crc32 } from "../src/zip";

/**
 * Independent PKZIP STORE reader used in tests to validate local headers,
 * central directory entries, EOCD record, UTF-8 names, and CRC-32 checksums.
 */
function parseStoreZip(bytes: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dec = new TextDecoder();

  const eocdOffset = bytes.byteLength - 22;
  expect(view.getUint32(eocdOffset, true)).toBe(0x06054b50);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);
  expect(cdOffset + cdSize).toBe(eocdOffset);

  const files = new Map<string, Uint8Array>();
  let pos = cdOffset;
  for (let i = 0; i < entryCount; i++) {
    expect(view.getUint32(pos, true)).toBe(0x02014b50);
    const method = view.getUint16(pos + 10, true);
    expect(method).toBe(0);
    const expectedCrc = view.getUint32(pos + 16, true);
    const compSize = view.getUint32(pos + 20, true);
    const uncompSize = view.getUint32(pos + 24, true);
    expect(compSize).toBe(uncompSize);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    const localOffset = view.getUint32(pos + 42, true);

    const cdName = dec.decode(bytes.subarray(pos + 46, pos + 46 + nameLen));
    pos += 46 + nameLen + extraLen + commentLen;

    expect(view.getUint32(localOffset, true)).toBe(0x04034b50);
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const localName = dec.decode(bytes.subarray(localOffset + 30, localOffset + 30 + localNameLen));
    expect(localName).toBe(cdName);

    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const payload = bytes.slice(dataStart, dataStart + uncompSize);
    expect(crc32(payload)).toBe(expectedCrc);
    files.set(cdName, payload);
  }
  expect(pos).toBe(eocdOffset);
  return files;
}

describe("buildZip", () => {
  it("computes standard IEEE CRC-32", () => {
    const bytes = new TextEncoder().encode("123456789");
    expect(crc32(bytes)).toBe(0xcbf43926);
  });

  it("produces a valid PKZIP archive preserving UTF-8 text and binary payloads", () => {
    const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff]);
    const zipBytes = buildZip([
      { name: "hello.txt", data: "Hello, tether ⊩!\n" },
      { name: "nested/image.png", data: pngHeader },
    ]);

    const parsed = parseStoreZip(zipBytes);
    expect([...parsed.keys()]).toEqual(["hello.txt", "nested/image.png"]);
    expect(new TextDecoder().decode(parsed.get("hello.txt"))).toBe("Hello, tether ⊩!\n");
    expect(parsed.get("nested/image.png")).toEqual(pngHeader);
  });
});

describe("tether export", () => {
  it("allocates clean relative paths and sanitizes URL / colliding URIs", () => {
    const used = new Set<string>();
    expect(allocateWitnessZipPath("src/server.ts", used)).toBe("witnesses/src/server.ts");
    expect(allocateWitnessZipPath("https://github.com/comnik/tether/blob/main/src/index.ts", used)).toBe(
      "witnesses/_urls/github.com/comnik/tether/blob/main/src/index.ts",
    );
    expect(
      allocateWitnessZipPath("https://github.com/comnik/tether/blob/main/src/index.ts?raw=1", used),
    ).toBe("witnesses/_urls/github.com/comnik/tether/blob/main/src/index.ts_2");
    expect(allocateWitnessZipPath("../escape.txt", used)).toBe("witnesses/_urls/.._escape.txt");
  });

  it("orders upstream cited briefs before downstream briefs for replay", () => {
    const ordered = sortBriefsForReplay([
      { path: "blog/post", namespace: null, has_requires: 0, edges: ["release/notes"] },
      { path: "announcement/tweet", namespace: null, has_requires: 0, edges: ["blog/post"] },
      { path: "release/notes", namespace: null, has_requires: 0, edges: ["git/v2.diff"] },
    ]);
    expect(ordered.map((b) => b.path)).toEqual(["release/notes", "blog/post", "announcement/tweet"]);
  });

  it("builds a complete replayable tether zip with manifest, witnesses, briefs, and missing_blobs", async () => {
    const blobs = new Map<string, Uint8Array>([
      ["tethers/s/sha256/w1", new TextEncoder().encode("diff --git a/a b/a\n+oauth\n")],
      ["tethers/s/sha256/w2", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
      ["tethers/s/sha256/b1", new TextEncoder().encode('(claim "v2 adds oauth" (witness "git/v2.diff"))\n')],
      [
        "tethers/s/sha256/b2",
        new TextEncoder().encode('(claim "post covers oauth" (witness "release/notes"))\n'),
      ],
    ]);

    const { zip, manifest } = await buildTetherExportZip({
      tether: "my-tether",
      now: new Date("2026-12-22T00:00:00.000Z"),
      witnesses: [
        {
          uri: "git/v2.diff",
          r2_key: "tethers/s/sha256/w1",
          etag: "v2",
          last_modified: null,
          content_sha256: "w1",
          byte_length: 25,
          content_type: "text/plain; charset=utf-8",
        },
        {
          uri: "https://example.com/screen.png",
          r2_key: "tethers/s/sha256/w2",
          etag: '"abc"',
          last_modified: null,
          content_sha256: "w2",
          byte_length: 4,
          content_type: "image/png",
        },
      ],
      briefs: [
        {
          path: "blog/post",
          namespace: null,
          r2_key: "tethers/s/sha256/b2",
          content_sha256: "b2",
          has_requires: 0,
          verdict: "true",
          edges: ["release/notes"],
        },
        {
          path: "release/notes",
          namespace: null,
          r2_key: "tethers/s/sha256/b1",
          content_sha256: "b1",
          has_requires: 0,
          verdict: "true",
          edges: ["git/v2.diff"],
        },
        {
          path: "missing/brief",
          namespace: null,
          r2_key: "tethers/s/sha256/missing",
          content_sha256: "missing",
          has_requires: 0,
          verdict: "unknown",
          edges: [],
        },
      ],
      readBlob: async (key) => blobs.get(key) ?? null,
    });

    expect(manifest.format).toBe("tether-export");
    expect(manifest.version).toBe(2);
    expect(manifest.tether).toBe("my-tether");
    expect(manifest.witnesses).toHaveLength(2);
    expect(manifest.witnesses[0].file).toBe("witnesses/git/v2.diff");
    expect(manifest.witnesses[1].is_url).toBe(true);
    expect(manifest.witnesses[1].file).toBe("witnesses/_urls/example.com/screen.png");
    expect(manifest.briefs.map((b) => b.path)).toEqual(["missing/brief", "release/notes", "blog/post"]);
    expect(manifest.briefs[1].file).toBe("briefs/release/notes.brief");
    expect(manifest.briefs[0].file).toBeNull();
    expect(manifest.missing_blobs).toEqual([
      { kind: "brief", id: "missing/brief", r2_key: "tethers/s/sha256/missing" },
    ]);

    const files = parseStoreZip(zip);
    const dec = new TextDecoder();
    expect([...files.keys()]).toEqual([
      "manifest.json",
      "REPLAY.md",
      "witnesses/git/v2.diff",
      "witnesses/_urls/example.com/screen.png",
      "briefs/release/notes.brief",
      "briefs/blog/post.brief",
    ]);
    const parsedManifest = JSON.parse(dec.decode(files.get("manifest.json"))) as { tether: string };
    expect(parsedManifest.tether).toBe("my-tether");
    expect(dec.decode(files.get("REPLAY.md"))).toContain('Replaying tether "my-tether"');
    expect(dec.decode(files.get("briefs/release/notes.brief"))).toContain("v2 adds oauth");
    expect(files.get("witnesses/_urls/example.com/screen.png")).toEqual(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    );
  });

  it("formats sanitized export filenames", () => {
    expect(makeExportFilename("my/weird tether!", new Date("2026-12-22T01:00:00Z"))).toBe(
      "tether-my-weird-tether-20261222.zip",
    );
  });
});
