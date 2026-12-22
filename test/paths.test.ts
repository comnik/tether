import { describe, expect, it } from "vitest";
import { decodeUrlBriefPath, normalizeBriefPath, normalizeDirPrefix } from "../src/paths";

describe("normalizeBriefPath", () => {
  it("normalizes leading and repeated slashes for extensionless brief paths", () => {
    expect(normalizeBriefPath("/architecture//auth/oauth")).toBe("architecture/auth/oauth");
    expect(normalizeBriefPath("  release/notes  ")).toBe("release/notes");
    expect(normalizeBriefPath("releases/v2.0")).toBe("releases/v2.0");
  });

  it("rejects empty, trailing slash, traversal, control chars, /checks, and .brief/.md extensions", () => {
    for (const bad of [
      "",
      "   ",
      "/",
      "architecture/",
      "../escape",
      "a/../b",
      "./local",
      "a/./b",
      "bad\x00path",
      "checks",
      "foo/checks",
      "release/notes.brief",
      "release/notes.BRIEF",
      "release/notes.md",
      "release/notes.markdown",
    ]) {
      expect(() => normalizeBriefPath(bad), `expected reject for ${JSON.stringify(bad)}`).toThrow();
    }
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

describe("decodeUrlBriefPath", () => {
  it("decodes both multi-segment and percent-encoded paths", () => {
    expect(decodeUrlBriefPath("architecture/auth/oauth")).toBe("architecture/auth/oauth");
    expect(decodeUrlBriefPath("architecture%2Fauth%2Foauth")).toBe("architecture/auth/oauth");
    expect(decodeUrlBriefPath("release/my%20notes")).toBe("release/my notes");
  });
});
