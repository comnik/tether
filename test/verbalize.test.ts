import { describe, expect, it } from "vitest";
import { verbalizeBriefReader, verbalizeBriefWitness } from "../src/verbalize";
import type { ClaimNodeReport } from "../src/wasm";

describe("verbalizeBriefWitness & verbalizeBriefReader", () => {
  const sampleReport: { claims: ClaimNodeReport[]; assumptions: string[] } = {
    assumptions: ["Internal refactors are excluded from release notes"],
    claims: [
      {
        assumed: true,
        text: "Internal refactors are excluded from release notes",
        value: "true",
      },
      {
        text: "FrontTarget is replaced by OAuth",
        expanded: "the legacy auth module is replaced by OAuth",
        value: "true",
        cites: ["git/v2.diff"],
      },
      {
        text: "detail",
        value: "true",
        children: [
          { text: "v2 adds OAuth", value: "true", cites: ["git/v2.diff"] },
          {
            text: "Sessions must migrate",
            value: "true",
            children: [
              {
                text: "and",
                value: "true",
                children: [
                  { text: "v2 adds OAuth", value: "true" },
                  { text: "Legacy cookies are rejected", value: "true", cites: ["git/v2.diff"] },
                ],
              },
            ],
          },
        ],
      },
      {
        text: "not",
        value: "true",
        children: [
          {
            text: "v2 changes billing API",
            value: "false",
            cites: ["git/v2.diff"],
            failure: { kind: "contradicted", label: "contradicted" },
          },
        ],
      },
      {
        text: "or",
        value: "true",
        children: [
          { text: "Queue accepts request", value: "true", cites: ["src/q.ts"] },
          { text: "Queue drops request", value: "false", cites: ["src/q.ts"] },
        ],
      },
    ],
  };

  it("renders a clean, metadata-free witness view using expanded terms and unwrapped detail", () => {
    const md = verbalizeBriefWitness({
      path: "release/notes",
      report: sampleReport,
      inheritedAssumptions: [{ text: "External SLA < 10s", from_brief: "ops/sla" }],
    });

    expect(md).toContain("# release/notes");
    expect(md).toContain("## Verified Claims");
    expect(md).toContain("- the legacy auth module is replaced by OAuth");
    expect(md).not.toContain("FrontTarget");
    expect(md).toContain("- v2 adds OAuth");
    expect(md).toContain("- Sessions must migrate");
    expect(md).toContain("- Legacy cookies are rejected");
    expect(md).toContain("- It is not the case that: v2 changes billing API");
    expect(md).toContain("- Queue accepts request");
    expect(md).not.toContain("Queue drops request");
    expect(md).not.toContain("- detail");
    expect(md).not.toContain("git/v2.diff");
    expect(md).toContain("## Assumptions");
    expect(md).toContain("- Internal refactors are excluded from release notes");
    expect(md).toContain("- External SLA < 10s");
  });

  it("omits drifted claims from witness view while showing stale banner and drifted claims in reader view", () => {
    const driftedReport: { claims: ClaimNodeReport[]; assumptions: string[] } = {
      assumptions: ["Internal refactors are excluded"],
      claims: [
        { text: "v2 adds OAuth", value: "true", cites: ["git/v2.diff"] },
        {
          text: "v2 drops legacy auth",
          value: "false",
          cites: ["git/v2.diff"],
          failure: { kind: "contradicted", label: "contradicted" },
        },
      ],
    };

    const witnessMd = verbalizeBriefWitness({
      path: "release/notes",
      report: driftedReport,
    });
    expect(witnessMd).toContain("- v2 adds OAuth");
    expect(witnessMd).not.toContain("v2 drops legacy auth");
    expect(witnessMd).not.toContain("STALE");
    expect(witnessMd).toContain("- Internal refactors are excluded");

    const readerMd = verbalizeBriefReader({
      path: "release/notes",
      verdict: "false",
      report: driftedReport,
      inheritedAssumptions: [{ text: "External SLA < 10s", from_brief: "ops/sla" }],
      citingBriefs: ["blog/post"],
    });
    expect(readerMd).toContain("STALE — Verification failed (`false`)");
    expect(readerMd).toContain("1 of 2 claims failed verification");
    expect(readerMd).toContain("## Verified Claims\n- v2 adds OAuth (`git/v2.diff`)");
    expect(readerMd).toContain(
      "## Drifted Claims\n- ~~v2 drops legacy auth~~ — `false` (contradicted; `git/v2.diff`)",
    );
    expect(readerMd).toContain("## Inherited Assumptions\n- External SLA < 10s (via `ops/sla`)");
    expect(readerMd).toContain("## Referenced By\n- `blog/post`");
  });

  it("handles briefs with zero remaining verified claims or assumptions gracefully", () => {
    const witnessMd = verbalizeBriefWitness({
      path: "empty/brief",
      report: {
        claims: [{ text: "Broken claim", value: "false", cites: ["a.txt"] }],
        assumptions: [],
      },
    });
    expect(witnessMd).toBe("# empty/brief\n\nNo currently verified claims.\n");
  });
});
