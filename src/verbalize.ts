import type { ClaimNodeReport } from "./wasm";

export interface InheritedAssumption {
  text: string;
  from_brief: string;
}

export interface VerbalizedPremise {
  text: string;
  expanded: string;
  value: "true" | "false" | "unknown";
  cites: string[];
  failure?: ClaimNodeReport["failure"];
}

export interface VerbalizedStatement {
  text: string;
  expanded: string;
  value: "true" | "false" | "unknown";
  cites: string[];
  failure?: ClaimNodeReport["failure"];
  oracle?: ClaimNodeReport["oracle"];
  premises: VerbalizedPremise[];
}

export interface ExtractedReportStatements {
  verified: VerbalizedStatement[];
  drifted: VerbalizedStatement[];
  assumptions: string[];
}

function collectCites(node: ClaimNodeReport): string[] {
  const out = new Set<string>();
  const walk = (n: ClaimNodeReport) => {
    for (const c of n.cites ?? []) {
      if (c) out.add(c);
    }
    for (const child of n.children ?? []) {
      walk(child);
    }
  };
  walk(node);
  return [...out];
}

function nodeText(node: ClaimNodeReport): string {
  return (node.text || node.expanded || "").trim();
}

function nodeExpanded(node: ClaimNodeReport): string {
  return (node.expanded || node.text || "").trim();
}

function describeNodeText(node: ClaimNodeReport, useExpanded: boolean): string {
  const raw = node.text?.trim() ?? "";
  const children = node.children ?? [];
  if (raw === "not" && children.length === 1) {
    return `It is not the case that: ${describeNodeText(children[0], useExpanded)}`;
  }
  if (raw === "or" && children.length > 0) {
    return `Either ${children.map((c) => describeNodeText(c, useExpanded)).join(" or ")}`;
  }
  if (raw === "implies" && children.length === 2) {
    return `If ${describeNodeText(children[0], useExpanded)}, then ${describeNodeText(children[1], useExpanded)}`;
  }
  if (raw === "and" && children.length > 0) {
    return children.map((c) => describeNodeText(c, useExpanded)).join(" and ");
  }
  return useExpanded ? nodeExpanded(node) : nodeText(node);
}

function extractPremises(node: ClaimNodeReport): VerbalizedPremise[] {
  const premises: VerbalizedPremise[] = [];
  const seen = new Set<string>();

  const walk = (n: ClaimNodeReport) => {
    if (n.assumed) return;
    const raw = n.text?.trim() ?? "";
    if (raw === "and" || raw === "detail") {
      for (const child of n.children ?? []) walk(child);
      return;
    }
    if (raw === "not" && n.children?.length === 1) {
      const text = describeNodeText(n, false);
      const expanded = describeNodeText(n, true);
      if (text && !seen.has(text)) {
        seen.add(text);
        premises.push({
          text,
          expanded,
          value: n.value,
          cites: collectCites(n),
          ...(n.failure ? { failure: n.failure } : {}),
        });
      }
      return;
    }
    if (raw === "or" && n.children?.length) {
      if (n.value === "true") {
        const trueBranches = n.children.filter((c) => c.value === "true");
        if (trueBranches.length > 0) {
          for (const branch of trueBranches) walk(branch);
          return;
        }
      }
      const text = describeNodeText(n, false);
      const expanded = describeNodeText(n, true);
      if (text && !seen.has(text)) {
        seen.add(text);
        premises.push({
          text,
          expanded,
          value: n.value,
          cites: collectCites(n),
          ...(n.failure ? { failure: n.failure } : {}),
        });
      }
      return;
    }
    const text = nodeText(n);
    const expanded = nodeExpanded(n);
    if (!text || seen.has(text)) return;
    seen.add(text);
    premises.push({
      text,
      expanded,
      value: n.value,
      cites: n.cites && n.cites.length > 0 ? [...n.cites] : collectCites(n),
      ...(n.failure ? { failure: n.failure } : {}),
    });
  };

  for (const child of node.children ?? []) {
    walk(child);
  }
  return premises;
}

export function extractReportAssumptions(
  report: { claims?: ClaimNodeReport[]; assumptions?: string[] } | null | undefined,
): string[] {
  if (!report) return [];
  const out: string[] = [];
  const seen = new Set<string>();

  const add = (raw: string | undefined) => {
    const t = (raw ?? "").trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    out.push(t);
  };

  const walk = (nodes: ClaimNodeReport[]) => {
    for (const n of nodes) {
      if (n.assumed) {
        add(nodeText(n));
        continue;
      }
      if (n.children?.length) {
        walk(n.children);
      }
    }
  };

  walk(report.claims ?? []);
  for (const a of report.assumptions ?? []) {
    add(a);
  }
  return out;
}

/**
 * Walk a settled `BriefCheckReport` and extract verified statements, drifted
 * statements, and explicit assumptions — unwrapping `detail`, `and`, `not`,
 * `or`, and `implies` cleanly so structural wrappers never leak as prose.
 */
export function extractReportStatements(
  report: { claims?: ClaimNodeReport[]; assumptions?: string[] } | null | undefined,
): ExtractedReportStatements {
  const assumptions = extractReportAssumptions(report);
  if (!report) {
    return { verified: [], drifted: [], assumptions };
  }

  const verified: VerbalizedStatement[] = [];
  const drifted: VerbalizedStatement[] = [];
  const seenVerified = new Set<string>();
  const seenDrifted = new Set<string>();

  const pushStatement = (stmt: VerbalizedStatement) => {
    if (!stmt.text) return;
    if (stmt.value === "true") {
      if (!seenVerified.has(stmt.text)) {
        seenVerified.add(stmt.text);
        verified.push(stmt);
      }
    } else if (!seenDrifted.has(stmt.text)) {
      seenDrifted.add(stmt.text);
      drifted.push(stmt);
    }
  };

  const visit = (node: ClaimNodeReport) => {
    if (node.assumed) return;
    const raw = node.text?.trim() ?? "";

    // Unwrap `detail` and `and` blocks into all contained claims.
    if (raw === "detail" || raw === "and") {
      for (const child of node.children ?? []) {
        visit(child);
      }
      return;
    }

    if (raw === "not" && node.children?.length === 1) {
      const inner = node.children[0];
      pushStatement({
        text: describeNodeText(node, false),
        expanded: describeNodeText(node, true),
        value: node.value,
        cites: collectCites(inner),
        ...(node.value !== "true" ? { failure: node.failure ?? inner.failure } : {}),
        ...(inner.oracle ? { oracle: inner.oracle } : {}),
        premises: [],
      });
      return;
    }

    if (raw === "or" && node.children?.length) {
      if (node.value === "true") {
        const trueBranches = node.children.filter((c) => c.value === "true");
        if (trueBranches.length > 0) {
          for (const branch of trueBranches) visit(branch);
          return;
        }
      }
      pushStatement({
        text: describeNodeText(node, false),
        expanded: describeNodeText(node, true),
        value: node.value,
        cites: collectCites(node),
        ...(node.failure ? { failure: node.failure } : {}),
        premises: extractPremises(node),
      });
      return;
    }

    if (raw === "implies" && node.children?.length === 2) {
      pushStatement({
        text: describeNodeText(node, false),
        expanded: describeNodeText(node, true),
        value: node.value,
        cites: collectCites(node),
        ...(node.failure ? { failure: node.failure } : {}),
        premises: extractPremises(node),
      });
      return;
    }

    const text = nodeText(node);
    const expanded = nodeExpanded(node);
    if (!text) return;
    const cites = node.cites && node.cites.length > 0 ? [...node.cites] : collectCites(node);
    pushStatement({
      text,
      expanded,
      value: node.value,
      cites,
      ...(node.failure ? { failure: node.failure } : {}),
      ...(node.oracle ? { oracle: node.oracle } : {}),
      premises: extractPremises(node),
    });
  };

  for (const node of report.claims ?? []) {
    visit(node);
  }

  return { verified, drifted, assumptions };
}

function formatCitesInline(cites: string[]): string {
  if (cites.length === 0) return "";
  return ` (${cites.map((c) => `\`${c}\``).join(", ")})`;
}

function formatFailureDetail(stmt: VerbalizedStatement): string {
  const parts: string[] = [];
  if (stmt.failure?.label) {
    parts.push(stmt.failure.label);
  } else if (stmt.premises.some((p) => p.value !== "true")) {
    parts.push("supporting claim failed");
  }
  if (stmt.cites.length > 0) {
    parts.push(stmt.cites.map((c) => `\`${c}\``).join(", "));
  }
  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
}

/**
 * Deterministic, metadata-free Markdown projection fed into `MemoryUniverse`
 * when another brief cites this brief as a `(witness "<brief-path>")`.
 *
 * Design invariants:
 * - Partial drift: only currently verified (`value === "true"`) statements are
 *   emitted; drifted/false/unknown claims are deterministically omitted.
 * - Term expansions (`expanded`) are used inline so Jev sees full semantics.
 * - Assumptions (own + inherited) are included so Jev can evaluate dependent
 *   claims while tether rolls them up into the citing brief's metadata.
 * - Zero volatile metadata (no timestamps, confidence scores, backlinks, or
 *   failure banners) so unchanged verified claims hit `oracle_cache`.
 */
export function verbalizeBriefWitness(params: {
  path: string;
  report: { claims?: ClaimNodeReport[]; assumptions?: string[] } | null | undefined;
  inheritedAssumptions?: readonly InheritedAssumption[];
}): string {
  const { verified, assumptions } = extractReportStatements(params.report);

  const claimLines: string[] = [];
  const seenClaims = new Set<string>();
  const addClaimLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed || seenClaims.has(trimmed)) return;
    seenClaims.add(trimmed);
    claimLines.push(trimmed);
  };

  for (const stmt of verified) {
    addClaimLine(stmt.expanded);
    for (const p of stmt.premises) {
      if (p.value === "true") {
        addClaimLine(p.expanded);
      }
    }
  }

  const allAssumptions: string[] = [];
  const seenAssumptions = new Set<string>();
  for (const a of assumptions) {
    const t = a.trim();
    if (t && !seenAssumptions.has(t)) {
      seenAssumptions.add(t);
      allAssumptions.push(t);
    }
  }
  for (const inh of params.inheritedAssumptions ?? []) {
    const t = inh.text.trim();
    if (t && !seenAssumptions.has(t)) {
      seenAssumptions.add(t);
      allAssumptions.push(t);
    }
  }

  const sections: string[] = [`# ${params.path}`];

  if (claimLines.length > 0) {
    sections.push(`## Verified Claims\n${claimLines.map((l) => `- ${l}`).join("\n")}`);
  }

  if (allAssumptions.length > 0) {
    sections.push(`## Assumptions\n${allAssumptions.map((a) => `- ${a}`).join("\n")}`);
  }

  if (claimLines.length === 0 && allAssumptions.length === 0) {
    sections.push("No currently verified claims.");
  }

  return `${sections.join("\n\n")}\n`;
}

/**
 * Full human- and agent-readable Markdown verbalization returned by `get_brief`
 * and rendered in the UI. Includes a prominent stale banner on drift, citations,
 * assumptions (own + inherited), and incoming `Referenced By` backlinks.
 */
export function verbalizeBriefReader(params: {
  path: string;
  verdict: string;
  report: { claims?: ClaimNodeReport[]; assumptions?: string[] } | null | undefined;
  inheritedAssumptions?: readonly InheritedAssumption[];
  citingBriefs?: readonly string[];
}): string {
  const { verified, drifted, assumptions } = extractReportStatements(params.report);
  const totalStatements = verified.length + drifted.length;
  const sections: string[] = [`# ${params.path}`];

  if (!params.report || params.verdict === "unchecked") {
    sections.push("> **UNCHECKED** — This brief has not been verified yet.");
  } else if (params.verdict === "dirty") {
    sections.push("> **PENDING RECHECK** — Upstream evidence changed; verification is pending.");
  } else if (params.verdict !== "true") {
    const failedCount = drifted.length;
    const summary =
      totalStatements > 0
        ? `${failedCount} of ${totalStatements} claim${totalStatements === 1 ? "" : "s"} failed verification against current witnesses.`
        : "Verification did not pass against current witnesses.";
    sections.push(
      [
        `> **STALE — Verification failed (\`${params.verdict}\`)**`,
        `> ${summary}`,
        "> Treat drifted claims below as invalid until this brief is updated.",
      ].join("\n"),
    );
  }

  if (verified.length > 0) {
    const topLevelTexts = new Set(verified.map((s) => s.text));
    const lines: string[] = [];
    for (const stmt of verified) {
      const hasInlineSubPremises = stmt.premises.length > 0;
      const directCites = hasInlineSubPremises ? [] : stmt.cites;
      lines.push(`- ${stmt.text}${formatCitesInline(directCites)}`);
      if (hasInlineSubPremises) {
        for (const p of stmt.premises) {
          // Skip repeating premises that are already shown as sibling top-level verified claims unless they add citations.
          if (topLevelTexts.has(p.text) && p.cites.length === 0) continue;
          lines.push(`  - ${p.text}${formatCitesInline(p.cites)}`);
        }
      }
    }
    sections.push(`## Verified Claims\n${lines.join("\n")}`);
  }

  if (drifted.length > 0) {
    const lines = drifted.map((stmt) => `- ~~${stmt.text}~~ — \`${stmt.value}\`${formatFailureDetail(stmt)}`);
    sections.push(`## Drifted Claims\n${lines.join("\n")}`);
  }

  if (assumptions.length > 0) {
    sections.push(`## Assumptions\n${assumptions.map((a) => `- ${a}`).join("\n")}`);
  }

  const ownSet = new Set(assumptions);
  const inherited = (params.inheritedAssumptions ?? []).filter(
    (inh) => inh.text.trim() && !ownSet.has(inh.text.trim()),
  );
  if (inherited.length > 0) {
    sections.push(
      `## Inherited Assumptions\n${inherited
        .map((inh) => `- ${inh.text} (via \`${inh.from_brief}\`)`)
        .join("\n")}`,
    );
  }

  const citing = [...new Set(params.citingBriefs ?? [])].sort();
  if (citing.length > 0) {
    sections.push(`## Referenced By\n${citing.map((p) => `- \`${p}\``).join("\n")}`);
  }

  return `${sections.join("\n\n")}\n`;
}
