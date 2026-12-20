import { describe, expect, it } from "vitest";
import { extractCitedUrls, isFetchableUrl, resolveFetchTarget } from "../src/fetch-witness";

describe("isFetchableUrl (SSRF guardrails)", () => {
  it("allows public https URLs", () => {
    expect(isFetchableUrl("https://github.com/comnik/tether/blob/main/README.md")).toBe(true);
    expect(isFetchableUrl("https://example.com/spec.txt")).toBe(true);
  });

  it("blocks non-https schemes, loopback, private IPv4/IPv6, and local domains", () => {
    for (const blocked of [
      "http://example.com/doc.txt",
      "file:///etc/passwd",
      "src/server.ts",
      "https://localhost/secret",
      "https://sub.localhost/secret",
      "https://printer.local/status",
      "https://tether.internal/notes",
      "https://127.0.0.1/admin",
      "https://10.0.0.1/meta",
      "https://169.254.169.254/latest/meta-data/",
      "https://172.16.0.5/internal",
      "https://192.168.1.1/router",
      "https://100.64.0.1/cgnat",
      "https://[::1]/loopback",
      "https://[fe80::1]/link-local",
      "https://[fd00::1]/ula",
    ]) {
      expect(isFetchableUrl(blocked), `expected blocked: ${blocked}`).toBe(false);
    }
  });
});

describe("resolveFetchTarget", () => {
  it("rewrites GitHub blob URLs to raw.githubusercontent.com", () => {
    expect(resolveFetchTarget("https://github.com/comnik/tether/blob/main/src/index.ts")).toEqual({
      fetchUrl: "https://raw.githubusercontent.com/comnik/tether/main/src/index.ts",
      isGitHub: true,
    });
  });

  it("marks raw.githubusercontent.com and api.github.com as GitHub while leaving other URLs untouched", () => {
    expect(resolveFetchTarget("https://raw.githubusercontent.com/org/repo/main/README.md")).toEqual({
      fetchUrl: "https://raw.githubusercontent.com/org/repo/main/README.md",
      isGitHub: true,
    });
    expect(resolveFetchTarget("https://example.com/docs/spec.md")).toEqual({
      fetchUrl: "https://example.com/docs/spec.md",
      isGitHub: false,
    });
  });
});

describe("extractCitedUrls", () => {
  it("extracts unique safe https URLs from (witness ...) forms and ignores local paths or blocked hosts", () => {
    const brief = `
(claim "A" (witness "src/local.ts" "https://example.com/a.txt"))
(claim "B" (witness "https://example.com/a.txt" "https://github.com/org/repo/blob/main/README.md"))
(claim "C" (witness "https://127.0.0.1/internal" "http://insecure.example.com/x"))
`;
    expect(extractCitedUrls(brief)).toEqual([
      "https://example.com/a.txt",
      "https://github.com/org/repo/blob/main/README.md",
    ]);
  });
});
