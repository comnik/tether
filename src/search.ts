import type { ClaimNodeReport } from "./wasm";

export interface SearchDocInput {
  note_path: string;
  namespace: string;
  kind: "claim" | "assumption";
  text: string;
  cites: string[];
  checked_at: number;
}

/**
 * Safely convert a free-form user or agent search string into a syntactically
 * valid SQLite FTS5 `MATCH` expression.
 *
 * Preserves quoted phrases (`"database kernel"`), prefix wildcards (`invar*`),
 * and explicit uppercase `OR` / `NOT` operators while quoting tokens containing
 * punctuation (`/`, `-`, `.`, `:`, etc.) so arbitrary inputs never throw FTS5
 * syntax errors.
 */
export function buildFts5Query(raw: string): string {
  const tokens: Array<{ type: "term" | "or" | "not"; value: string }> = [];
  const regex = /"([^"]+)"|(\S+)/g;

  for (const match of raw.matchAll(regex)) {
    const phrase = match[1];
    const word = match[2];

    if (phrase !== undefined) {
      const cleaned = phrase.replace(/"/g, " ").trim();
      if (cleaned) {
        tokens.push({ type: "term", value: `"${cleaned}"` });
      }
      continue;
    }

    if (!word) continue;
    if (word === "OR") {
      tokens.push({ type: "or", value: "OR" });
      continue;
    }
    if (word === "NOT") {
      tokens.push({ type: "not", value: "NOT" });
      continue;
    }
    if (word === "AND") {
      continue;
    }

    const isPrefix = word.endsWith("*") && word.length > 1;
    const base = isPrefix ? word.slice(0, -1) : word;
    const escaped = base.replace(/"/g, "").trim();
    if (!escaped) continue;
    // Skip pure punctuation tokens that FTS5 unicode61 tokenizes to empty.
    if (!/[\p{L}\p{N}]/u.test(escaped)) continue;

    tokens.push({
      type: "term",
      value: isPrefix ? `"${escaped}"*` : `"${escaped}"`,
    });
  }

  // Normalize operator placement so FTS5 never receives leading/trailing/adjacent operators.
  const out: string[] = [];
  let prevWasTerm = false;

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.type === "term") {
      out.push(tok.value);
      prevWasTerm = true;
    } else if (tok.type === "or") {
      const next = tokens[i + 1];
      if (prevWasTerm && next?.type === "term") {
        out.push("OR");
        prevWasTerm = false;
      }
    } else if (tok.type === "not") {
      const next = tokens[i + 1];
      if (prevWasTerm && next?.type === "term") {
        out.push("NOT");
        prevWasTerm = false;
      }
    }
  }

  return out.join(" ");
}

/**
 * Extract indexable verified claims and explicit assumptions from a settled
 * brief check report. Drifted/false/unknown claims are intentionally excluded
 * so search results mirror tether's live-verified trust boundary.
 */
export function extractSearchEntries(
  notePath: string,
  namespace: string | null,
  report: { claims?: ClaimNodeReport[]; assumptions?: string[] },
  checkedAt: number,
): SearchDocInput[] {
  const ns = namespace ?? "";
  const entries: SearchDocInput[] = [];
  const seenAssumptions = new Set<string>();

  for (const claim of report.claims ?? []) {
    if (claim.assumed) {
      const text = (claim.text || claim.expanded || "").trim();
      if (text && !seenAssumptions.has(text)) {
        seenAssumptions.add(text);
        entries.push({
          note_path: notePath,
          namespace: ns,
          kind: "assumption",
          text,
          cites: [],
          checked_at: checkedAt,
        });
      }
      continue;
    }
    if (claim.value !== "true") continue;
    const text = (claim.text || claim.expanded || "").trim();
    if (!text) continue;
    entries.push({
      note_path: notePath,
      namespace: ns,
      kind: "claim",
      text,
      cites: claim.cites ?? [],
      checked_at: checkedAt,
    });
  }

  for (const raw of report.assumptions ?? []) {
    const text = raw.trim();
    if (!text || seenAssumptions.has(text)) continue;
    seenAssumptions.add(text);
    entries.push({
      note_path: notePath,
      namespace: ns,
      kind: "assumption",
      text,
      cites: [],
      checked_at: checkedAt,
    });
  }

  return entries;
}

/**
 * Filter a UTF-8 witness document down to lines matching a case-insensitive
 * keyword query with surrounding context lines (for large witness inspection
 * over MCP without dumping entire documents).
 */
export function filterWitnessLines(
  text: string,
  query: string,
  contextLines = 2,
  maxBlocks = 40,
): { matched_lines: number; total_lines: number; excerpt: string; truncated: boolean } {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const terms = query
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (terms.length === 0) {
    return { matched_lines: 0, total_lines: lines.length, excerpt: text, truncated: false };
  }

  const matchedIndices: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const lower = lines[i].toLowerCase();
    if (terms.some((t) => lower.includes(t))) {
      matchedIndices.push(i);
    }
  }

  if (matchedIndices.length === 0) {
    return { matched_lines: 0, total_lines: lines.length, excerpt: "", truncated: false };
  }

  // Merge overlapping context ranges.
  const ranges: Array<[number, number]> = [];
  for (const idx of matchedIndices) {
    const start = Math.max(0, idx - contextLines);
    const end = Math.min(lines.length - 1, idx + contextLines);
    const prev = ranges[ranges.length - 1];
    if (prev && start <= prev[1] + 1) {
      prev[1] = Math.max(prev[1], end);
    } else {
      ranges.push([start, end]);
    }
  }

  const truncated = ranges.length > maxBlocks;
  const visible = ranges.slice(0, maxBlocks);
  const blocks = visible.map(([start, end]) => {
    const out: string[] = [];
    for (let i = start; i <= end; i++) {
      out.push(`${i + 1}: ${lines[i]}`);
    }
    return out.join("\n");
  });

  return {
    matched_lines: matchedIndices.length,
    total_lines: lines.length,
    excerpt: blocks.join("\n---\n"),
    truncated,
  };
}
