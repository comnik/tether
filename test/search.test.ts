import { describe, expect, it } from "vitest";
import { buildFts5Query, extractSearchEntries, filterWitnessLines } from "../src/search";

describe("buildFts5Query", () => {
  it("quotes plain tokens and preserves phrases and prefix wildcards", () => {
    expect(buildFts5Query("custom database kernel")).toBe('"custom" "database" "kernel"');
    expect(buildFts5Query('"custom database" invar*')).toBe('"custom database" "invar"*');
  });

  it("preserves valid OR / NOT operators and strips dangling ones", () => {
    expect(buildFts5Query("kernel OR trajectory NOT static")).toBe('"kernel" OR "trajectory" NOT "static"');
    expect(buildFts5Query("OR kernel NOT")).toBe('"kernel"');
  });

  it("safely quotes paths and hyphenated identifiers without breaking FTS5", () => {
    expect(buildFts5Query("sovereign-iam src/domain-do.ts")).toBe('"sovereign-iam" "src/domain-do.ts"');
    expect(buildFts5Query("!!! --- ???")).toBe("");
  });
});

describe("extractSearchEntries", () => {
  it("indexes verified claims (unwrapping detail/not) and deduplicated explicit assumptions", () => {
    const entries = extractSearchEntries(
      "worldview/beliefs",
      "worldview.beliefs",
      {
        claims: [
          { text: "Claim A is verified", value: "true", cites: ["memo.md"] },
          { text: "Claim B drifted", value: "false", cites: ["memo.md"] },
          {
            text: "detail",
            value: "true",
            children: [{ text: "Detail leaf holds", value: "true", cites: ["src/a.ts"] }],
          },
          {
            text: "not",
            value: "true",
            children: [{ text: "Backend calls Frontend", value: "false", cites: ["src/be.ts"] }],
          },
          { text: "Open assumption 1", value: "true", assumed: true },
        ],
        assumptions: ["Open assumption 1", "Open assumption 2"],
      },
      12345,
    );

    expect(entries.map((e) => [e.brief_path, e.kind, e.text])).toEqual([
      ["worldview/beliefs", "claim", "Claim A is verified"],
      ["worldview/beliefs", "claim", "Detail leaf holds"],
      ["worldview/beliefs", "claim", "It is not the case that: Backend calls Frontend"],
      ["worldview/beliefs", "assumption", "Open assumption 1"],
      ["worldview/beliefs", "assumption", "Open assumption 2"],
    ]);
  });
});

describe("filterWitnessLines", () => {
  it("extracts matching lines with context and line numbers", () => {
    const doc = ["line one", "alpha kernel", "line three", "line four", "line five", "beta pushback"].join(
      "\n",
    );
    const res = filterWitnessLines(doc, "kernel pushback", 1);
    expect(res.matched_lines).toBe(2);
    expect(res.total_lines).toBe(6);
    expect(res.excerpt).toContain("2: alpha kernel");
    expect(res.excerpt).toContain("6: beta pushback");
    expect(res.excerpt).toContain("---");
  });
});
