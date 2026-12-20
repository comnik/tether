export const UI_STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f6f5f1;
  --bg-subtle: #eeece6;
  --surface: #ffffff;
  --surface-hover: #f9f8f5;
  --sidebar-bg: #f1efe9;
  --border: #e4e1d8;
  --border-strong: #d1cdc1;
  --fg: #1c1b18;
  --fg-soft: #3d3a34;
  --muted: #706b60;
  --accent: #2563eb;
  --accent-soft: rgba(37, 99, 235, 0.10);
  --accent-border: rgba(37, 99, 235, 0.28);
  --ok: #15803d;
  --ok-bg: #e6f6ec;
  --ok-border: #bbf0cf;
  --bad: #b91c1c;
  --bad-bg: #fdecec;
  --bad-border: #f8c6c6;
  --unk: #a16207;
  --unk-bg: #fef6d8;
  --unk-border: #f5df94;
  --code-bg: #f5f3ee;
  --shadow-pane: 0 1px 3px rgba(20, 18, 14, 0.04), 0 8px 24px rgba(20, 18, 14, 0.05);
  --shadow-modal: 0 18px 48px rgba(0, 0, 0, 0.18);
  --radius-sm: 6px;
  --radius-md: 10px;
  --radius-lg: 14px;
  --font-sans: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
  --font-serif: "Iowan Old Style", "Palatino Linotype", Georgia, serif;
  --font-mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --bg: #111215;
    --bg-subtle: #181a1f;
    --surface: #16181d;
    --surface-hover: #1d2027;
    --sidebar-bg: #121418;
    --border: #252831;
    --border-strong: #353947;
    --fg: #eceae4;
    --fg-soft: #c9c6be;
    --muted: #8b8d98;
    --accent: #60a5fa;
    --accent-soft: rgba(96, 165, 250, 0.13);
    --accent-border: rgba(96, 165, 250, 0.34);
    --ok: #4ade80;
    --ok-bg: rgba(34, 197, 94, 0.12);
    --ok-border: rgba(74, 222, 128, 0.25);
    --bad: #f87171;
    --bad-bg: rgba(239, 68, 68, 0.13);
    --bad-border: rgba(248, 113, 113, 0.28);
    --unk: #fbbf24;
    --unk-bg: rgba(245, 158, 11, 0.13);
    --unk-border: rgba(251, 191, 36, 0.28);
    --code-bg: #1c1f26;
    --shadow-pane: 0 2px 6px rgba(0, 0, 0, 0.25), 0 12px 30px rgba(0, 0, 0, 0.30);
    --shadow-modal: 0 24px 64px rgba(0, 0, 0, 0.55);
  }
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #111215;
  --bg-subtle: #181a1f;
  --surface: #16181d;
  --surface-hover: #1d2027;
  --sidebar-bg: #121418;
  --border: #252831;
  --border-strong: #353947;
  --fg: #eceae4;
  --fg-soft: #c9c6be;
  --muted: #8b8d98;
  --accent: #60a5fa;
  --accent-soft: rgba(96, 165, 250, 0.13);
  --accent-border: rgba(96, 165, 250, 0.34);
  --ok: #4ade80;
  --ok-bg: rgba(34, 197, 94, 0.12);
  --ok-border: rgba(74, 222, 128, 0.25);
  --bad: #f87171;
  --bad-bg: rgba(239, 68, 68, 0.13);
  --bad-border: rgba(248, 113, 113, 0.28);
  --unk: #fbbf24;
  --unk-bg: rgba(245, 158, 11, 0.13);
  --unk-border: rgba(251, 191, 36, 0.28);
  --code-bg: #1c1f26;
  --shadow-pane: 0 2px 6px rgba(0, 0, 0, 0.25), 0 12px 30px rgba(0, 0, 0, 0.30);
  --shadow-modal: 0 24px 64px rgba(0, 0, 0, 0.55);
}

:root[data-theme="light"] {
  color-scheme: light;
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  font: 14px/1.55 var(--font-sans);
  background: var(--bg);
  color: var(--fg);
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

button, input {
  font: inherit;
  color: inherit;
}
button {
  background: transparent;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  cursor: pointer;
  padding: 5px 9px;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
button:hover:not(:disabled) { background: var(--surface-hover); }
button:disabled { opacity: 0.45; cursor: default; }
button.btn-outline {
  border-color: var(--border);
  background: var(--surface);
}
button.btn-outline:hover:not(:disabled) {
  border-color: var(--border-strong);
  background: var(--surface-hover);
}
button.btn-primary {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
  font-weight: 500;
}
button.btn-primary:hover:not(:disabled) { filter: brightness(1.06); background: var(--accent); }

a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }

.mono { font-family: var(--font-mono); font-size: 12px; }
.muted { color: var(--muted); }
.hidden { display: none !important; }

/* ── App Shell ──────────────────────────────────────────────────────────── */

.app {
  display: flex;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
}

/* ── Notion-style Left Sidebar ──────────────────────────────────────────── */

.sidebar {
  width: 276px;
  min-width: 276px;
  background: var(--sidebar-bg);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  height: 100%;
  transition: width 0.18s ease, min-width 0.18s ease, opacity 0.18s ease;
  z-index: 20;
}
.sidebar.collapsed {
  width: 0;
  min-width: 0;
  border-right: none;
  opacity: 0;
  pointer-events: none;
  overflow: hidden;
}

.sidebar-head {
  padding: 12px 12px 10px;
  border-bottom: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.brand-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.brand-mark {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 700;
  font-size: 15px;
  letter-spacing: -0.02em;
  color: var(--fg);
  padding: 2px 4px;
}
.brand-glyph {
  font-size: 17px;
  color: var(--accent);
  line-height: 1;
}

.space-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 4px 6px 4px 9px;
}
.space-bar:focus-within {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}
.space-prefix {
  color: var(--muted);
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  font-weight: 600;
  user-select: none;
}
.space-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  outline: none;
  font-weight: 600;
  font-size: 13px;
  padding: 2px 0;
}

.quick-find-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  padding: 6px 9px;
  color: var(--muted);
  font-size: 13px;
}
.quick-find-btn:hover {
  border-color: var(--border-strong);
  color: var(--fg);
}
.kbd {
  font-family: var(--font-mono);
  font-size: 10.5px;
  padding: 1px 5px;
  border-radius: 4px;
  border: 1px solid var(--border);
  background: var(--bg);
  color: var(--muted);
}

.sidebar-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 10px 8px 16px;
}

.nav-section {
  margin-bottom: 14px;
}
.nav-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 4px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
  user-select: none;
}
.nav-section-head button {
  padding: 1px 5px;
  font-size: 11px;
  color: var(--muted);
}

.nav-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 5px 8px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--fg-soft);
  text-align: left;
  position: relative;
}
.nav-item:hover {
  background: var(--bg-subtle);
  color: var(--fg);
}
.nav-item.active {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 500;
}
.nav-item .nav-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.nav-item .nav-meta {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
  flex-shrink: 0;
}
.nav-item .nav-split-btn {
  opacity: 0;
  padding: 1px 5px;
  font-size: 12px;
  line-height: 1.2;
  color: var(--muted);
  border-radius: 4px;
  flex-shrink: 0;
}
.nav-item:hover .nav-split-btn,
.nav-item:focus-within .nav-split-btn {
  opacity: 1;
}
.nav-item .nav-split-btn:hover {
  background: var(--surface);
  color: var(--accent);
}

.tree-folder > summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border-radius: var(--radius-sm);
  font-size: 13px;
  color: var(--fg-soft);
  user-select: none;
}
.tree-folder > summary::-webkit-details-marker { display: none; }
.tree-folder > summary:hover { background: var(--bg-subtle); color: var(--fg); }
.tree-chevron {
  display: inline-block;
  width: 12px;
  font-size: 10px;
  color: var(--muted);
  transition: transform 0.12s ease;
  text-align: center;
}
.tree-folder[open] > summary .tree-chevron { transform: rotate(90deg); }
.tree-children {
  padding-left: 12px;
  margin-left: 10px;
  border-left: 1px solid var(--border);
}

.witness-filter-input {
  width: calc(100% - 12px);
  margin: 2px 6px 6px;
  padding: 4px 8px;
  font-size: 12px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--surface);
  outline: none;
}
.witness-filter-input:focus { border-color: var(--accent); }

.sidebar-foot {
  padding: 8px 10px;
  border-top: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11.5px;
  color: var(--muted);
}

/* ── Status Dots & Pills ────────────────────────────────────────────────── */

.dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
  background: var(--muted);
}
.dot.ok { background: var(--ok); }
.dot.bad { background: var(--bad); }
.dot.unk { background: var(--unk); }
.dot.dirty { background: var(--unk); box-shadow: 0 0 0 2px var(--unk-bg); }

.pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11.5px;
  font-weight: 600;
  border: 1px solid var(--border);
  background: var(--bg-subtle);
  color: var(--fg-soft);
  white-space: nowrap;
}
.pill.ok { color: var(--ok); background: var(--ok-bg); border-color: var(--ok-border); }
.pill.bad { color: var(--bad); background: var(--bad-bg); border-color: var(--bad-border); }
.pill.unk { color: var(--unk); background: var(--unk-bg); border-color: var(--unk-border); }
.pill.accent { color: var(--accent); background: var(--accent-soft); border-color: var(--accent-border); }

/* ── Main Workspace & Top Trail Bar ─────────────────────────────────────── */

.workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
}

.topbar {
  height: 44px;
  min-height: 44px;
  padding: 0 12px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
  gap: 8px;
}

.trail-list {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 4px;
  overflow-x: auto;
  scrollbar-width: none;
}
.trail-list::-webkit-scrollbar { display: none; }

.trail-sep {
  color: var(--muted);
  font-size: 12px;
  user-select: none;
}
.trail-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  color: var(--fg-soft);
  white-space: nowrap;
  max-width: 220px;
}
.trail-chip span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.trail-chip:hover { background: var(--bg-subtle); color: var(--fg); }
.trail-chip.focused {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 500;
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}

/* ── Federated Wiki Horizontal Pane Lineup ──────────────────────────────── */

.lineup {
  flex: 1;
  display: flex;
  flex-direction: row;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 16px;
  gap: 16px;
  align-items: stretch;
  scroll-behavior: smooth;
}

.lineup.single-mode {
  justify-content: center;
}

.pane {
  width: 680px;
  min-width: 560px;
  max-width: 780px;
  flex: 0 0 auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-pane);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: border-color 0.2s ease, box-shadow 0.2s ease;
}
.lineup.single-mode .pane {
  width: min(840px, 100%);
  max-width: 840px;
  min-width: 0;
  flex: 1 1 auto;
}
.pane.pulse {
  border-color: var(--accent);
  box-shadow: 0 0 0 3px var(--accent-soft), var(--shadow-pane);
}

.pane-head {
  padding: 10px 16px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-shrink: 0;
}
.pane-head-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.pane-kind {
  font-family: var(--font-mono);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.07em;
  text-transform: uppercase;
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-subtle);
  color: var(--muted);
  flex-shrink: 0;
}
.pane-kind.note { color: var(--accent); background: var(--accent-soft); }
.pane-kind.witness { color: var(--ok); background: var(--ok-bg); }
.pane-crumb {
  font-size: 12.5px;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pane-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.icon-btn {
  padding: 4px 7px;
  font-size: 13px;
  color: var(--muted);
  line-height: 1;
}
.icon-btn:hover { color: var(--fg); background: var(--bg-subtle); }

.pane-body {
  flex: 1;
  overflow-y: auto;
  padding: 24px 28px 36px;
}

/* ── Document Typography (Notion feel) ──────────────────────────────────── */

.doc-header {
  margin-bottom: 20px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--border);
}
.doc-title {
  margin: 0 0 8px;
  font-size: 25px;
  font-weight: 700;
  letter-spacing: -0.025em;
  line-height: 1.25;
  word-break: break-word;
}
.doc-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--muted);
}

.seg-tabs {
  display: inline-flex;
  background: var(--bg-subtle);
  padding: 3px;
  border-radius: var(--radius-sm);
  gap: 2px;
  margin-top: 14px;
}
.seg-tab {
  padding: 4px 11px;
  font-size: 12.5px;
  font-weight: 500;
  color: var(--muted);
  border-radius: 5px;
}
.seg-tab:hover { color: var(--fg); background: transparent; }
.seg-tab.active {
  background: var(--surface);
  color: var(--fg);
  box-shadow: 0 1px 2px rgba(0,0,0,0.08);
}

/* ── Markdown Prose ─────────────────────────────────────────────────────── */

.prose {
  font-size: 14.5px;
  line-height: 1.68;
  color: var(--fg-soft);
}
.prose h1, .prose h2, .prose h3, .prose h4 {
  color: var(--fg);
  margin: 1.4em 0 0.55em;
  letter-spacing: -0.02em;
  line-height: 1.3;
}
.prose h1 { font-size: 22px; }
.prose h2 { font-size: 18px; padding-bottom: 5px; border-bottom: 1px solid var(--border); }
.prose h3 { font-size: 15.5px; }
.prose p { margin: 0.7em 0; }
.prose ul, .prose ol { padding-left: 22px; margin: 0.6em 0; }
.prose li { margin: 0.3em 0; }
.prose blockquote {
  margin: 0.9em 0;
  padding: 8px 14px;
  border-left: 3px solid var(--border-strong);
  background: var(--bg);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  color: var(--muted);
}
.prose code {
  font-family: var(--font-mono);
  font-size: 12.5px;
  padding: 1.5px 5px;
  border-radius: 4px;
  background: var(--code-bg);
  color: var(--fg);
}
.prose pre {
  margin: 0.9em 0;
  padding: 12px 14px;
  border-radius: var(--radius-md);
  background: var(--code-bg);
  border: 1px solid var(--border);
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.55;
}
.prose pre code { padding: 0; background: transparent; }
.prose table {
  width: 100%;
  border-collapse: collapse;
  margin: 1em 0;
  font-size: 13px;
}
.prose th, .prose td {
  text-align: left;
  padding: 7px 10px;
  border-bottom: 1px solid var(--border);
}
.prose th { font-weight: 600; color: var(--fg); background: var(--bg); }
.prose hr { border: none; border-top: 1px solid var(--border); margin: 1.4em 0; }

/* ── Roam-style Collapsible Proof Outliner ──────────────────────────────── */

.section-heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 22px 0 10px;
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
}
.section-heading:first-child { margin-top: 0; }

.outliner {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.claim-node {
  position: relative;
}
.claim-row {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 6px 8px;
  border-radius: var(--radius-sm);
  transition: background 0.1s ease;
}
.claim-row:hover { background: var(--bg); }

.claim-toggle {
  width: 18px;
  height: 20px;
  padding: 0;
  margin-top: 1px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--muted);
  font-size: 10px;
  flex-shrink: 0;
  border-radius: 4px;
}
.claim-toggle:hover { background: var(--bg-subtle); color: var(--fg); }
.claim-toggle.leaf { cursor: default; opacity: 0.45; }
.claim-toggle.leaf:hover { background: transparent; }

.claim-status-icon {
  width: 18px;
  height: 18px;
  margin-top: 2px;
  border-radius: 50%;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 700;
  flex-shrink: 0;
}
.claim-status-icon.ok { background: var(--ok-bg); color: var(--ok); }
.claim-status-icon.bad { background: var(--bad-bg); color: var(--bad); }
.claim-status-icon.unk { background: var(--unk-bg); color: var(--unk); }
.claim-status-icon.assumed { background: var(--unk-bg); color: var(--unk); border: 1px dashed var(--unk-border); }

.claim-body {
  flex: 1;
  min-width: 0;
}
.claim-text {
  font-size: 14px;
  line-height: 1.5;
  color: var(--fg);
  word-break: break-word;
}
.claim-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
  margin-top: 5px;
}

.claim-failure {
  margin-top: 6px;
  padding: 6px 10px;
  border-radius: var(--radius-sm);
  background: var(--bad-bg);
  border: 1px solid var(--bad-border);
  color: var(--bad);
  font-size: 12px;
  font-family: var(--font-mono);
}

.claim-children {
  margin-left: 16px;
  padding-left: 14px;
  border-left: 1.5px solid var(--border);
  margin-top: 2px;
}
.claim-node.collapsed > .claim-children { display: none; }

/* ── Wiki Chips ([[witness]] / note links) ──────────────────────────────── */

.wiki-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1.5px 7px;
  border-radius: 5px;
  font-family: var(--font-mono);
  font-size: 11.5px;
  background: var(--accent-soft);
  color: var(--accent);
  border: 1px solid transparent;
  cursor: pointer;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.wiki-chip:hover {
  border-color: var(--accent-border);
  background: var(--accent-soft);
  text-decoration: none;
}
.wiki-chip.witness-chip {
  background: var(--bg-subtle);
  color: var(--fg-soft);
  border-color: var(--border);
}
.wiki-chip.witness-chip:hover {
  color: var(--accent);
  border-color: var(--accent-border);
  background: var(--accent-soft);
}
.conf-chip {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--muted);
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-subtle);
}

/* ── Callouts & Cards ───────────────────────────────────────────────────── */

.callout {
  padding: 12px 14px;
  border-radius: var(--radius-md);
  border: 1px solid var(--border);
  background: var(--bg);
  margin: 14px 0;
}
.callout.warn {
  background: var(--unk-bg);
  border-color: var(--unk-border);
}
.callout.danger {
  background: var(--bad-bg);
  border-color: var(--bad-border);
}
.callout-title {
  font-size: 12px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  margin-bottom: 6px;
  display: flex;
  align-items: center;
  gap: 6px;
}
.callout.warn .callout-title { color: var(--unk); }
.callout.danger .callout-title { color: var(--bad); }

/* ── Roam Linked References Footer ──────────────────────────────────────── */

.backlinks-box {
  margin-top: 26px;
  padding-top: 18px;
  border-top: 1px solid var(--border);
}

.ref-card {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg);
  margin-bottom: 8px;
  transition: border-color 0.12s ease;
}
.ref-card:hover { border-color: var(--border-strong); }
.ref-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}

/* ── Code / Witness Viewer ──────────────────────────────────────────────── */

.code-shell {
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  overflow: hidden;
  background: var(--code-bg);
  margin-top: 10px;
}
.code-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 12px;
  border-bottom: 1px solid var(--border);
  background: var(--bg);
  font-size: 12px;
  color: var(--muted);
}
.code-lines {
  margin: 0;
  padding: 12px 0;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.55;
  tab-size: 2;
}
.code-line {
  display: flex;
  padding: 0 14px 0 0;
}
.code-line:hover { background: var(--accent-soft); }
.code-ln {
  width: 44px;
  min-width: 44px;
  text-align: right;
  padding-right: 12px;
  color: var(--muted);
  opacity: 0.6;
  user-select: none;
  flex-shrink: 0;
}
.code-txt {
  white-space: pre;
  flex: 1;
}

.tok-kw { color: var(--accent); font-weight: 600; }
.tok-str { color: var(--ok); }
.tok-com { color: var(--muted); font-style: italic; }

.image-stage {
  margin-top: 12px;
  padding: 16px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background-color: var(--bg);
  background-image: linear-gradient(45deg, var(--bg-subtle) 25%, transparent 25%),
    linear-gradient(-45deg, var(--bg-subtle) 25%, transparent 25%),
    linear-gradient(45deg, transparent 75%, var(--bg-subtle) 75%),
    linear-gradient(-45deg, transparent 75%, var(--bg-subtle) 75%);
  background-size: 16px 16px;
  background-position: 0 0, 0 8px, 8px -8px, -8px 0;
  display: flex;
  justify-content: center;
  align-items: center;
}
.image-stage img {
  max-width: 100%;
  max-height: 460px;
  border-radius: 4px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.16);
}

/* ── Overview KPI Grid ──────────────────────────────────────────────────── */

.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(112px, 1fr));
  gap: 8px;
  margin: 14px 0 18px;
}
.kpi-card {
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg);
}
.kpi-val {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
}
.kpi-val.ok { color: var(--ok); }
.kpi-val.bad { color: var(--bad); }
.kpi-val.unk { color: var(--unk); }
.kpi-lbl {
  font-size: 11.5px;
  color: var(--muted);
  margin-top: 2px;
}

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 10px 0 14px;
}
.filter-bar input {
  flex: 1;
  padding: 7px 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg);
  outline: none;
}
.filter-bar input:focus {
  border-color: var(--accent);
  box-shadow: 0 0 0 2px var(--accent-soft);
}

/* ── Check History Timeline ─────────────────────────────────────────────── */

.history-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg);
  font-size: 12.5px;
}

/* ── Auth Gate & Empty States ───────────────────────────────────────────── */

.center-card {
  margin: auto;
  width: min(440px, 100%);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  padding: 26px;
  box-shadow: var(--shadow-pane);
}
.center-card h2 { margin: 0 0 8px; font-size: 19px; }
.center-card p { margin: 0 0 16px; color: var(--muted); font-size: 13.5px; }
.auth-form {
  display: flex;
  gap: 8px;
}
.auth-form input {
  flex: 1;
  padding: 8px 11px;
  border-radius: var(--radius-sm);
  border: 1px solid var(--border);
  background: var(--bg);
  outline: none;
}
.auth-form input:focus { border-color: var(--accent); }

.skeleton {
  padding: 28px 0;
  color: var(--muted);
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 13px;
}
.spinner {
  width: 15px;
  height: 15px;
  border: 2px solid var(--border-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* ── Command Palette (⌘K) ───────────────────────────────────────────────── */

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.42);
  backdrop-filter: blur(3px);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 12vh;
  z-index: 100;
}
.cmd-dialog {
  width: min(600px, calc(100vw - 32px));
  background: var(--surface);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-modal);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  max-height: 68vh;
}
.cmd-input-wrap {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border);
}
.cmd-input {
  flex: 1;
  border: none;
  background: transparent;
  outline: none;
  font-size: 15px;
}
.cmd-results {
  overflow-y: auto;
  padding: 8px;
}
.cmd-group-label {
  font-size: 10.5px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: var(--muted);
  padding: 6px 10px 4px;
}
.cmd-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: var(--radius-sm);
  text-align: left;
  font-size: 13.5px;
}
.cmd-item.selected, .cmd-item:hover {
  background: var(--accent-soft);
  color: var(--fg);
}
.cmd-item-main {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1;
}
.cmd-item-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmd-foot {
  padding: 7px 14px;
  border-top: 1px solid var(--border);
  background: var(--bg);
  font-size: 11.5px;
  color: var(--muted);
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

/* ── Toast ──────────────────────────────────────────────────────────────── */

.toast {
  position: fixed;
  bottom: 18px;
  right: 18px;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  background: var(--fg);
  color: var(--bg);
  font-size: 12.5px;
  font-weight: 500;
  box-shadow: var(--shadow-modal);
  z-index: 120;
  opacity: 0;
  transform: translateY(8px);
  transition: opacity 0.16s ease, transform 0.16s ease;
  pointer-events: none;
}
.toast.show { opacity: 1; transform: translateY(0); }

@media (max-width: 820px) {
  .sidebar {
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    box-shadow: var(--shadow-modal);
  }
  .lineup { padding: 10px; gap: 10px; }
  .pane { width: calc(100vw - 20px); min-width: calc(100vw - 20px); }
  .pane-body { padding: 16px 16px 28px; }
}
`;
