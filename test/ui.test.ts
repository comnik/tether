import { describe, expect, it } from "vitest";
import { renderWebUi } from "../src/ui";
import { UI_CLIENT_SCRIPT } from "../src/ui/client";

describe("renderWebUi", () => {
  it("serves sanitized HTML with valid inline client script", async () => {
    const resp = renderWebUi("bots");
    expect(resp.status).toBe(200);
    expect(resp.headers.get("content-type")).toBe("text/html; charset=utf-8");

    const html = await resp.text();
    expect(html).toContain('data-initial-tether="bots"');
    expect(html).toContain("<title>⊩ tether · bots</title>");
    expect(html).toContain('id="lineup"');
    expect(html).toContain('id="btn-export-tether"');
    expect(html).toContain('id="cmd-backdrop"');

    // Verify emitted inline JS parses with zero syntax errors.
    expect(() => new Function(UI_CLIENT_SCRIPT)).not.toThrow();
  });

  it("strips unsafe characters from initialTether", async () => {
    const resp = renderWebUi('bad"><script>alert(1)</script>');
    const html = await resp.text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain('data-initial-tether="badscriptalert1script"');
  });
});
