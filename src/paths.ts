/**
 * Normalize and validate a hierarchical extensionless brief path (e.g. `release/notes` or
 * `architecture/auth/oauth`). Strips leading slashes, collapses repeated slashes, and rejects
 * empty paths, trailing slashes, control characters, `.` / `..` segments, paths ending in
 * `/checks`, and `.brief` / `.md` / `.markdown` file extensions.
 */
export function normalizeBriefPath(raw: string): string {
  const trimmed = raw
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/");
  if (!trimmed) {
    throw new Error("`path` must be a non-empty relative path");
  }
  if (trimmed.endsWith("/")) {
    throw new Error("`path` must not end with `/`");
  }
  if (/[\x00-\x1f\x7f]/.test(trimmed)) {
    throw new Error("`path` must not contain control characters");
  }
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error("`path` must not contain empty, `.`, or `..` segments");
    }
  }
  if (trimmed === "checks" || trimmed.endsWith("/checks")) {
    throw new Error("`path` must not be `checks` or end with `/checks`");
  }
  if (/\.(brief|md|markdown)$/i.test(trimmed)) {
    throw new Error("brief paths must be extensionless (omit `.brief` / `.md`, e.g. `release/notes`)");
  }
  return trimmed;
}

/**
 * Normalize an optional directory prefix for `list_briefs(path_prefix=...)`.
 * Returns `""` for root or a normalized prefix ending in `/` (e.g. `"architecture/"`).
 */
export function normalizeDirPrefix(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw
    .trim()
    .replace(/^\/+/, "")
    .replace(/\/{2,}/g, "/")
    .replace(/\/+$/, "");
  if (!trimmed) return "";
  const segments = trimmed.split("/");
  for (const seg of segments) {
    if (!seg || seg === "." || seg === "..") {
      throw new Error("`path_prefix` must not contain empty, `.`, or `..` segments");
    }
  }
  return `${trimmed}/`;
}

/**
 * Decode a multi-segment URL brief path (supporting both raw `/` and `%2F`).
 */
export function decodeUrlBriefPath(rawSegmentPath: string): string {
  return rawSegmentPath
    .split("/")
    .map((seg) => decodeURIComponent(seg))
    .join("/");
}
