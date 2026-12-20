import { describe, expect, it } from "vitest";
import { decodeUrlNotePath, normalizeDirPrefix, normalizeNotePath } from "../src/paths";

describe("normalizeNotePath", () => {
  it("normalizes leading and repeated slashes", () => {
    expect(normalizeNotePath("/architecture//auth/oauth.brief")).toBe("architecture/auth/oauth.brief");
    expect(normalizeNotePath("  README.md  ")).toBe("README.md");
  });

  it("rejects empty, trailing slash, traversal, control chars, and /checks paths", () => {
    for (const bad of [
      "",
      "   ",
      "/",
      "architecture/",
      "../escape.brief",
      "a/../b.brief",
      "./local.brief",
      "a/./b.brief",
      "bad\x00path.brief",
      "checks",
      "foo/checks",
    ]) {
      expect(() => normalizeNotePath(bad), `expected reject for ${JSON.stringify(bad)}`).toThrow();
    }
  });

  it("allows files containing checks with an extension", () => {
    expect(normalizeNotePath("api/checks.md")).toBe("api/checks.md");
  });
});

describe("normalizeDirPrefix", () => {
  it("normalizes optional directory prefixes with a single trailing slash", () => {
    expect(normalizeDirPrefix(undefined)).toBe("");
    expect(normalizeDirPrefix("")).toBe("");
    expect(normalizeDirPrefix("/")).toBe("");
    expect(normalizeDirPrefix("architecture")).toBe("architecture/");
    expect(normalizeDirPrefix("/architecture//auth/")).toBe("architecture/auth/");
  });

  it("rejects traversal segments", () => {
    expect(() => normalizeDirPrefix("a/../b")).toThrow();
    expect(() => normalizeDirPrefix("./a")).toThrow();
  });
});

describe("decodeUrlNotePath", () => {
  it("decodes both multi-segment and percent-encoded paths", () => {
    expect(decodeUrlNotePath("architecture/auth/oauth.brief")).toBe("architecture/auth/oauth.brief");
    expect(decodeUrlNotePath("architecture%2Fauth%2Foauth.brief")).toBe("architecture/auth/oauth.brief");
    expect(decodeUrlNotePath("notes/my%20doc.md")).toBe("notes/my doc.md");
  });
});
