import { describe, expect, it } from "vitest";
import {
  collectDownstreamBriefs,
  collectUpstreamBriefs,
  findBriefCycle,
  orderBriefsTopologically,
  selectReadyDirtyBriefs,
} from "../src/graph";

describe("brief dependency graph helpers", () => {
  it("detects self-citations and multi-hop cycles while allowing diamond DAGs", () => {
    const existing = new Map<string, string[]>([
      ["blog/post", ["release/notes"]],
      ["release/notes", ["arch/auth"]],
    ]);

    expect(findBriefCycle("a", ["a"], existing)).toEqual(["a", "a"]);
    expect(findBriefCycle("arch/auth", ["blog/post"], existing)).toEqual([
      "arch/auth",
      "blog/post",
      "release/notes",
      "arch/auth",
    ]);

    // Diamond DAG: announcement -> blog/post & release/notes -> arch/auth is acyclic.
    expect(findBriefCycle("announcement", ["blog/post", "release/notes"], existing)).toBeNull();
  });

  it("collects upstream and downstream transitive closures", () => {
    const edges = new Map<string, string[]>([
      ["tweet", ["blog/post"]],
      ["blog/post", ["release/notes", "pricing/summary"]],
      ["release/notes", ["arch/auth"]],
    ]);

    expect(collectUpstreamBriefs(["tweet"], edges, true)).toEqual([
      "tweet",
      "blog/post",
      "release/notes",
      "pricing/summary",
      "arch/auth",
    ]);
    expect(collectUpstreamBriefs(["tweet"], edges, false)).toEqual([
      "blog/post",
      "release/notes",
      "pricing/summary",
      "arch/auth",
    ]);

    const rev = new Map<string, string[]>([
      ["git/v2.diff", ["release/notes"]],
      ["release/notes", ["blog/post"]],
      ["blog/post", ["tweet"]],
    ]);
    expect(collectDownstreamBriefs("git/v2.diff", (u) => rev.get(u) ?? [])).toEqual([
      "blog/post",
      "release/notes",
      "tweet",
    ]);
  });

  it("selects topological waves of ready dirty briefs", () => {
    const edges = new Map<string, string[]>([
      ["tweet", ["blog/post"]],
      ["blog/post", ["release/notes", "pricing"]],
      ["release/notes", ["arch"]],
    ]);

    // Wave 1: arch & pricing have no dirty upstream dependencies.
    expect(selectReadyDirtyBriefs(["tweet", "blog/post", "release/notes", "pricing", "arch"], edges)).toEqual(
      ["pricing", "arch"],
    );
    // Wave 2: after arch & pricing are clean, release/notes becomes ready.
    expect(selectReadyDirtyBriefs(["tweet", "blog/post", "release/notes"], edges)).toEqual(["release/notes"]);
    // Wave 3: blog/post becomes ready.
    expect(selectReadyDirtyBriefs(["tweet", "blog/post"], edges)).toEqual(["blog/post"]);
  });

  it("topologically orders briefs with upstream cited briefs before downstream briefs", () => {
    const ordered = orderBriefsTopologically([
      { path: "tweet", edges: ["blog/post"] },
      { path: "blog/post", edges: ["release/notes", "pricing"] },
      { path: "pricing", edges: ["prices.json"] },
      { path: "release/notes", edges: ["git/v2.diff"] },
    ]);
    const idx = (p: string) => ordered.findIndex((b) => b.path === p);
    expect(idx("release/notes")).toBeLessThan(idx("blog/post"));
    expect(idx("pricing")).toBeLessThan(idx("blog/post"));
    expect(idx("blog/post")).toBeLessThan(idx("tweet"));
  });
});
