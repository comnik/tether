/**
 * Pure DAG helpers for brief-to-brief witness citations.
 *
 * `briefEdges` maps each brief path `B` to the set/list of other brief paths
 * that `B` directly cites in `(witness "<other-brief>")`.
 */

export type BriefEdgeMap = ReadonlyMap<string, readonly string[]>;

/**
 * Return the cycle path (e.g. `["a", "b", "a"]`) if adding/updating `briefPath`
 * with `directBriefTargets` would introduce a cycle, or `null` if acyclic.
 */
export function findBriefCycle(
  briefPath: string,
  directBriefTargets: readonly string[],
  existingBriefEdges: BriefEdgeMap,
): string[] | null {
  for (const target of directBriefTargets) {
    if (target === briefPath) {
      return [briefPath, briefPath];
    }
  }

  // DFS from each direct target following existing brief->brief edges to see if we reach `briefPath`.
  const visited = new Set<string>();
  const trail: string[] = [briefPath];

  const dfs = (current: string): string[] | null => {
    if (current === briefPath) {
      return [...trail, briefPath];
    }
    if (visited.has(current)) return null;
    visited.add(current);
    trail.push(current);
    for (const next of existingBriefEdges.get(current) ?? []) {
      const cycle = dfs(next);
      if (cycle) return cycle;
    }
    trail.pop();
    return null;
  };

  for (const target of directBriefTargets) {
    const cycle = dfs(target);
    if (cycle) return cycle;
  }
  return null;
}

/**
 * Collect all upstream briefs transitively cited by `startBriefPaths`
 * (optionally including `startBriefPaths` themselves).
 */
export function collectUpstreamBriefs(
  startBriefPaths: readonly string[],
  briefEdges: BriefEdgeMap,
  includeStart = true,
): string[] {
  const visited = new Set<string>();
  const queue = [...startBriefPaths];
  const result: string[] = [];

  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (visited.has(cur)) continue;
    visited.add(cur);
    if (includeStart || !startBriefPaths.includes(cur)) {
      result.push(cur);
    }
    for (const upstream of briefEdges.get(cur) ?? []) {
      if (!visited.has(upstream)) {
        queue.push(upstream);
      }
    }
  }
  return result;
}

/**
 * Collect all downstream briefs that transitively cite `targetUri` (whether
 * `targetUri` is a raw witness URI or a brief path).
 */
export function collectDownstreamBriefs(
  targetUri: string,
  directCitersOf: (uri: string) => readonly string[],
): string[] {
  const visited = new Set<string>();
  const queue = [...directCitersOf(targetUri)];

  while (queue.length > 0) {
    const briefPath = queue.shift()!;
    if (visited.has(briefPath)) continue;
    visited.add(briefPath);
    for (const next of directCitersOf(briefPath)) {
      if (!visited.has(next)) {
        queue.push(next);
      }
    }
  }

  return [...visited].sort();
}

/**
 * Return the subset of `dirtyPaths` whose upstream cited briefs are NOT in
 * `dirtyPaths` (i.e. ready to be repaired in the current topological wave).
 * If a malformed cycle ever exists in stored state, falls back to returning
 * all `dirtyPaths` so repair still terminates cleanly.
 */
export function selectReadyDirtyBriefs(dirtyPaths: readonly string[], briefEdges: BriefEdgeMap): string[] {
  const dirtySet = new Set(dirtyPaths);
  const ready = dirtyPaths.filter((p) => {
    const upstream = briefEdges.get(p) ?? [];
    return upstream.every((u) => !dirtySet.has(u));
  });
  return ready.length > 0 ? ready : [...dirtyPaths];
}

/**
 * Topologically order briefs so every cited upstream brief comes BEFORE any
 * downstream brief citing it (ties broken by `namespace` / `has_requires` /
 * alphabetical path).
 */
export function orderBriefsTopologically<
  T extends {
    path: string;
    namespace?: string | null;
    has_requires?: number | boolean;
    edges?: readonly string[];
  },
>(briefs: readonly T[]): T[] {
  const byPath = new Map(briefs.map((b) => [b.path, b]));
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const b of briefs) {
    inDegree.set(b.path, 0);
    dependents.set(b.path, []);
  }

  for (const b of briefs) {
    const seenDeps = new Set<string>();
    for (const edge of b.edges ?? []) {
      if (edge !== b.path && byPath.has(edge) && !seenDeps.has(edge)) {
        seenDeps.add(edge);
        inDegree.set(b.path, (inDegree.get(b.path) ?? 0) + 1);
        dependents.get(edge)!.push(b.path);
      }
    }
  }

  const compareTie = (aPath: string, bPath: string): number => {
    const a = byPath.get(aPath)!;
    const b = byPath.get(bPath)!;
    const aReq = a.has_requires ? 1 : 0;
    const bReq = b.has_requires ? 1 : 0;
    if (aReq !== bReq) return aReq - bReq;
    const aNs = a.namespace ? 0 : 1;
    const bNs = b.namespace ? 0 : 1;
    if (aNs !== bNs) return aNs - bNs;
    return aPath.localeCompare(bPath);
  };

  const ready = [...byPath.keys()].filter((p) => (inDegree.get(p) ?? 0) === 0).sort(compareTie);
  const ordered: T[] = [];

  while (ready.length > 0) {
    const cur = ready.shift()!;
    ordered.push(byPath.get(cur)!);
    for (const dep of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(dep) ?? 1) - 1;
      inDegree.set(dep, nextDeg);
      if (nextDeg === 0) {
        ready.push(dep);
        ready.sort(compareTie);
      }
    }
  }

  // Fallback for any cyclic entries.
  if (ordered.length < briefs.length) {
    const seen = new Set(ordered.map((b) => b.path));
    const remaining = briefs.filter((b) => !seen.has(b.path)).sort((a, b) => compareTie(a.path, b.path));
    ordered.push(...remaining);
  }

  return ordered;
}
