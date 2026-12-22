export const UI_STYLES = `
:root {
  color-scheme: light dark;
  --ground: #fcf7ff;
  --ground-hover: #f2ebf7;
  --ground-active: #eae0f2;
  --surface: #ffffff;
  --dark-band: #0b151b;
  --ink: #29353c;
  --ink-soft: #646d72;
  --accent: #117af3;
  --accent-hover: #0067de;
  --accent-press: #0058bf;
  --accent-soft: rgba(17, 122, 243, 0.09);
  --link: #146dc7;
  --highlight: rgba(255, 220, 116, 0.5);
  --highlight-strong: rgba(255, 220, 116, 0.72);
  --line: rgba(0, 0, 0, 0.075);
  --line-strong: rgba(41, 53, 60, 0.16);
  --ok: #137a31;
  --ok-dot: #1db847;
  --ok-bg: rgba(29, 184, 71, 0.10);
  --bad: #c41e1e;
  --bad-dot: #e42828;
  --bad-bg: rgba(228, 40, 40, 0.09);
  --unk: #8a5a00;
  --unk-dot: #e5a910;
  --unk-bg: rgba(255, 220, 116, 0.34);
  --code-bg: #faf6fd;
  --shadow-sheet:
    0 0 0 1px rgba(0, 0, 0, 0.03),
    0 6px 28px -12px rgba(0, 0, 0, 0.14),
    0 18px 44px -24px rgba(0, 0, 0, 0.20);
  --shadow-sheet-lift:
    0 0 0 1px rgba(17, 122, 243, 0.22),
    0 10px 36px -14px rgba(0, 0, 0, 0.20),
    0 24px 52px -28px rgba(0, 0, 0, 0.26);
  --shadow-btn: 0 4px 16px -6px rgba(0, 0, 0, 0.18), 0 8px 18px -10px rgba(0, 0, 0, 0.14);
  --shadow-pill:
    0 0 0 1px rgba(0, 0, 0, 0.0625),
    0 4px 18px -8px rgba(0, 0, 0, 0.09),
    0 10px 22px -14px rgba(0, 0, 0, 0.08);
  --shadow-modal:
    0 0 0 1px rgba(0, 0, 0, 0.08),
    0 20px 56px -16px rgba(11, 21, 27, 0.34);
  --font-sans: "DM Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  --ease: cubic-bezier(0.2, 0.9, 0.25, 1);
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
    --ground: #0b151b;
    --ground-hover: #13212a;
    --ground-active: #1a2c38;
    --surface: #111e26;
    --ink: #eef2f5;
    --ink-soft: #93a3ae;
    --accent: #3e9af6;
    --accent-hover: #58a9f8;
    --accent-press: #2383e6;
    --accent-soft: rgba(62, 154, 246, 0.14);
    --link: #68b5ff;
    --highlight: rgba(255, 220, 116, 0.22);
    --highlight-strong: rgba(255, 220, 116, 0.34);
    --line: rgba(255, 255, 255, 0.09);
    --line-strong: rgba(255, 255, 255, 0.18);
    --ok: #4ade80;
    --ok-dot: #1db847;
    --ok-bg: rgba(29, 184, 71, 0.15);
    --bad: #ff7b7b;
    --bad-dot: #e42828;
    --bad-bg: rgba(228, 40, 40, 0.16);
    --unk: #ffdc74;
    --unk-dot: #ffdc74;
    --unk-bg: rgba(255, 220, 116, 0.16);
    --code-bg: #0d1820;
    --shadow-sheet:
      0 0 0 1px rgba(255, 255, 255, 0.06),
      0 10px 32px -12px rgba(0, 0, 0, 0.50),
      0 22px 48px -24px rgba(0, 0, 0, 0.60);
    --shadow-sheet-lift:
      0 0 0 1px rgba(62, 154, 246, 0.40),
      0 14px 40px -14px rgba(0, 0, 0, 0.60);
    --shadow-btn: 0 4px 16px -6px rgba(0, 0, 0, 0.45);
    --shadow-pill:
      0 0 0 1px rgba(255, 255, 255, 0.10),
      0 6px 20px -10px rgba(0, 0, 0, 0.45);
    --shadow-modal:
      0 0 0 1px rgba(255, 255, 255, 0.12),
      0 24px 64px rgba(0, 0, 0, 0.72);
  }
}

:root[data-theme="dark"] {
  color-scheme: dark;
  --ground: #0b151b;
  --ground-hover: #13212a;
  --ground-active: #1a2c38;
  --surface: #111e26;
  --ink: #eef2f5;
  --ink-soft: #93a3ae;
  --accent: #3e9af6;
  --accent-hover: #58a9f8;
  --accent-press: #2383e6;
  --accent-soft: rgba(62, 154, 246, 0.14);
  --link: #68b5ff;
  --highlight: rgba(255, 220, 116, 0.22);
  --highlight-strong: rgba(255, 220, 116, 0.34);
  --line: rgba(255, 255, 255, 0.09);
  --line-strong: rgba(255, 255, 255, 0.18);
  --ok: #4ade80;
  --ok-dot: #1db847;
  --ok-bg: rgba(29, 184, 71, 0.15);
  --bad: #ff7b7b;
  --bad-dot: #e42828;
  --bad-bg: rgba(228, 40, 40, 0.16);
  --unk: #ffdc74;
  --unk-dot: #ffdc74;
  --unk-bg: rgba(255, 220, 116, 0.16);
  --code-bg: #0d1820;
  --shadow-sheet:
    0 0 0 1px rgba(255, 255, 255, 0.06),
    0 10px 32px -12px rgba(0, 0, 0, 0.50),
    0 22px 48px -24px rgba(0, 0, 0, 0.60);
  --shadow-sheet-lift:
    0 0 0 1px rgba(62, 154, 246, 0.40),
    0 14px 40px -14px rgba(0, 0, 0, 0.60);
  --shadow-btn: 0 4px 16px -6px rgba(0, 0, 0, 0.45);
  --shadow-pill:
    0 0 0 1px rgba(255, 255, 255, 0.10),
    0 6px 20px -10px rgba(0, 0, 0, 0.45);
  --shadow-modal:
    0 0 0 1px rgba(255, 255, 255, 0.12),
    0 24px 64px rgba(0, 0, 0, 0.72);
}

:root[data-theme="light"] {
  color-scheme: light;
}

* { box-sizing: border-box; }
html, body { height: 100%; margin: 0; }
body {
  font: 400 15px/1.55 var(--font-sans);
  letter-spacing: -0.014em;
  background: var(--ground);
  color: var(--ink);
  overflow: hidden;
  -webkit-font-smoothing: antialiased;
}

button, input {
  font: inherit;
  letter-spacing: -0.014em;
  color: inherit;
}

button {
  background: transparent;
  border: 0;
  border-radius: 0;
  cursor: pointer;
  padding: 6px 10px;
  transition: background-color 150ms ease, color 150ms ease, transform 150ms ease;
}
button:hover:not(:disabled) { background: var(--ground-hover); }
button:active:not(:disabled) { transform: scale(0.985); }
button:focus-visible, input:focus-visible, a:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
button:disabled { opacity: 0.45; cursor: default; }

button.btn-subtle {
  background: var(--ground);
  color: var(--ink);
  font-weight: 500;
  border: 1px solid var(--line);
}
button.btn-subtle:hover:not(:disabled) {
  background: var(--ground-hover);
  border-color: var(--line-strong);
}

button.btn-primary {
  background: var(--accent);
  color: #ffffff;
  font-weight: 500;
  padding: 10px 16px;
  box-shadow: var(--shadow-btn);
}
button.btn-primary:hover:not(:disabled) { background: var(--accent-hover); }
button.btn-primary:active:not(:disabled) { background: var(--accent-press); transform: scale(0.98); }

a {
  color: var(--link);
  text-decoration: underline;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 0.1em;
  transition: color 150ms ease, text-decoration-color 150ms ease;
}
a:hover {
  color: var(--ink);
  text-decoration-color: var(--ink);
}

mark {
  background: var(--highlight);
  color: inherit;
  font-weight: 500;
  padding: 1px 3px;
  box-decoration-break: clone;
  -webkit-box-decoration-break: clone;
}

.mono { font-family: var(--font-mono); font-size: 12.5px; letter-spacing: -0.01em; }
.margin-note {
  font-family: var(--font-mono);
  font-style: italic;
  font-weight: 500;
  font-size: 12.5px;
  letter-spacing: -0.01em;
  color: var(--ink-soft);
}
.muted { color: var(--ink-soft); }
.hidden { display: none !important; }

/* ── App Shell ──────────────────────────────────────────────────────────── */

.app {
  display: flex;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: var(--ground);
}

/* ── Editorial Left Sidebar ─────────────────────────────────────────────── */

.sidebar {
  width: 284px;
  min-width: 284px;
  background: var(--ground);
  border-right: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  height: 100%;
  transition: width 200ms var(--ease), min-width 200ms var(--ease), opacity 160ms ease;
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
  padding: 16px 14px 12px;
  border-bottom: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 10px;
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
  gap: 8px;
  font-weight: 800;
  font-size: 18px;
  letter-spacing: -0.026em;
  color: var(--ink);
  padding: 2px 2px;
}
.brand-glyph {
  font-size: 19px;
  color: var(--accent);
  line-height: 1;
}

.tether-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--surface);
  border: 1px solid var(--line);
  padding: 6px 10px;
  box-shadow: 0 2px 10px -6px rgba(0, 0, 0, 0.12);
}
.tether-bar:focus-within {
  border-color: var(--accent);
}
.tether-prefix {
  font-family: var(--font-mono);
  font-style: italic;
  font-weight: 500;
  color: var(--ink-soft);
  font-size: 11.5px;
  user-select: none;
}
.tether-input {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  outline: none;
  font-weight: 600;
  font-size: 14px;
  padding: 1px 0;
}

.quick-find-btn {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  background: var(--surface);
  border: 1px solid var(--line);
  padding: 7px 10px;
  color: var(--ink-soft);
  font-size: 13.5px;
  box-shadow: 0 2px 10px -6px rgba(0, 0, 0, 0.10);
}
.quick-find-btn:hover {
  background: var(--surface);
  border-color: var(--line-strong);
  color: var(--ink);
}
.kbd {
  font-family: var(--font-mono);
  font-size: 11px;
  padding: 1px 5px;
  border: 1px solid var(--line-strong);
  background: var(--ground);
  color: var(--ink-soft);
}

.sidebar-scroll {
  flex: 1;
  overflow-y: auto;
  padding: 12px 10px 18px;
}

.nav-section {
  margin-bottom: 18px;
}
.nav-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 8px 6px;
  font-size: 13px;
  font-weight: 800;
  letter-spacing: -0.02em;
  color: var(--ink);
  user-select: none;
}
.nav-section-count {
  font-family: var(--font-mono);
  font-style: italic;
  font-weight: 500;
  font-size: 12px;
  color: var(--ink-soft);
}

.nav-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  font-size: 13.5px;
  color: var(--ink);
  text-align: left;
  cursor: pointer;
  border-left: 2px solid transparent;
  transition: background-color 150ms ease, border-color 150ms ease, color 150ms ease;
}
.nav-item:hover {
  background: var(--ground-hover);
}
.nav-item.active {
  background: var(--surface);
  border-left-color: var(--accent);
  font-weight: 600;
  box-shadow: 0 2px 12px -8px rgba(0, 0, 0, 0.16);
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
  font-size: 11.5px;
  color: var(--ink-soft);
  flex-shrink: 0;
}
.nav-item .nav-split-btn {
  opacity: 0;
  padding: 1px 6px;
  font-size: 13px;
  line-height: 1.2;
  color: var(--link);
  flex-shrink: 0;
}
.nav-item:hover .nav-split-btn,
.nav-item:focus-within .nav-split-btn {
  opacity: 1;
}
.nav-item .nav-split-btn:hover {
  background: var(--accent);
  color: #ffffff;
}

.tree-folder > summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 8px;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--ink);
  user-select: none;
}
.tree-folder > summary::-webkit-details-marker { display: none; }
.tree-folder > summary:hover { background: var(--ground-hover); }
.tree-chevron {
  display: inline-block;
  width: 12px;
  font-size: 10px;
  color: var(--ink-soft);
  transition: transform 140ms ease;
  text-align: center;
}
.tree-folder[open] > summary .tree-chevron { transform: rotate(90deg); }
.tree-children {
  padding-left: 11px;
  margin-left: 11px;
  border-left: 1px solid var(--line-strong);
}

.witness-filter-input {
  width: calc(100% - 12px);
  margin: 2px 6px 8px;
  padding: 6px 9px;
  font-size: 12.5px;
  border: 1px solid var(--line);
  background: var(--surface);
  outline: none;
}
.witness-filter-input:focus { border-color: var(--accent); }

.sidebar-foot {
  padding: 10px 12px;
  border-top: 1px solid var(--line);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 12.5px;
  color: var(--ink-soft);
}

/* ── Status Dots & Basecamp 42px Metric Pills ───────────────────────────── */

.dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  flex-shrink: 0;
  display: inline-block;
  background: var(--ink-soft);
}
.dot.ok { background: var(--ok-dot); }
.dot.bad { background: var(--bad-dot); }
.dot.unk { background: var(--unk-dot); }
.dot.dirty { background: var(--unk-dot); box-shadow: 0 0 0 2.5px var(--highlight); }

/* 42px pills reserved strictly for metric & live verdict badges */
.metric-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin: 18px 0 22px;
}
.metric-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  background: var(--surface);
  color: var(--ink);
  border-radius: 42px;
  padding: 9px 16px;
  font-size: 14px;
  line-height: 1;
  letter-spacing: -0.014em;
  box-shadow: var(--shadow-pill);
}
.metric-pill strong {
  font-weight: 700;
  font-variant-numeric: tabular-nums;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 42px;
  padding: 5px 12px;
  font-size: 12.5px;
  font-weight: 600;
  line-height: 1.1;
  letter-spacing: -0.014em;
  background: var(--surface);
  color: var(--ink);
  box-shadow: var(--shadow-pill);
  white-space: nowrap;
}
.badge.ok { color: var(--ok); background: var(--ok-bg); box-shadow: inset 0 0 0 1px rgba(29, 184, 71, 0.25); }
.badge.bad { color: var(--bad); background: var(--bad-bg); box-shadow: inset 0 0 0 1px rgba(228, 40, 40, 0.25); }
.badge.unk { color: var(--unk); background: var(--unk-bg); box-shadow: inset 0 0 0 1px rgba(229, 169, 16, 0.35); }

/* ── Main Workspace & Top Trail Bar ─────────────────────────────────────── */

.workspace {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--ground);
}

.topbar {
  height: 48px;
  min-height: 48px;
  padding: 0 16px;
  border-bottom: 1px solid var(--line);
  background: var(--ground);
  display: flex;
  align-items: center;
  gap: 10px;
}

.trail-list {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  scrollbar-width: none;
}
.trail-list::-webkit-scrollbar { display: none; }

.trail-sep {
  color: var(--ink-soft);
  font-size: 13px;
  user-select: none;
}
.trail-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 6px;
  font-size: 14px;
  font-weight: 500;
  color: var(--link);
  text-decoration: underline;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 0.1em;
  white-space: nowrap;
  max-width: 240px;
}
.trail-link span {
  overflow: hidden;
  text-overflow: ellipsis;
}
.trail-link:hover {
  color: var(--ink);
  text-decoration-color: var(--ink);
  background: transparent;
}
.trail-link.focused {
  color: var(--ink);
  font-weight: 700;
  text-decoration-color: var(--ink);
}

.topbar-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

/* ── Federated Wiki Horizontal Sheet Lineup ─────────────────────────────── */

.lineup {
  flex: 1;
  display: flex;
  flex-direction: row;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 20px 24px 24px;
  gap: 22px;
  align-items: stretch;
  scroll-behavior: smooth;
}

.lineup.single-mode {
  justify-content: center;
}

.pane {
  width: 700px;
  min-width: 580px;
  max-width: 780px;
  flex: 0 0 auto;
  background: var(--surface);
  border-radius: 0;
  box-shadow: var(--shadow-sheet);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  transition: box-shadow 320ms var(--ease), transform 320ms var(--ease);
}
.lineup.single-mode .pane {
  width: min(860px, 100%);
  max-width: 860px;
  min-width: 0;
  flex: 1 1 auto;
}
.pane.pulse {
  box-shadow: var(--shadow-sheet-lift);
  transform: translateY(-2px);
}

.pane-head {
  padding: 12px 20px;
  border-bottom: 1px solid var(--line);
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
  gap: 10px;
  min-width: 0;
}
.pane-kind {
  font-family: var(--font-mono);
  font-style: italic;
  font-weight: 500;
  font-size: 12px;
  color: var(--ink-soft);
  flex-shrink: 0;
}
.pane-kind.brief { color: var(--accent); }
.pane-kind.witness { color: var(--ok); }
.pane-head-meta {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ink-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pane-head-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.icon-btn {
  padding: 5px 8px;
  font-size: 14px;
  color: var(--ink-soft);
  line-height: 1;
}
.icon-btn:hover { color: var(--ink); background: var(--ground-hover); }

.pane-body {
  flex: 1;
  overflow-y: auto;
  padding: 30px 36px 44px;
}

/* ── Editorial Typography (Basecamp Sheet) ──────────────────────────────── */

.doc-header {
  margin-bottom: 22px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--line);
}
.doc-header:has(.seg-tabs) {
  padding-bottom: 0;
  border-bottom: none;
}
.doc-eyebrow {
  margin: 0 0 4px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  color: var(--ink-muted);
  word-break: break-word;
}
.doc-title {
  margin: 0 0 12px;
  font-size: 30px;
  font-weight: 800;
  letter-spacing: -0.026em;
  line-height: 1.15;
  color: var(--ink);
  word-break: break-word;
}
.doc-subtitle {
  margin: 0 0 12px;
  font-size: 17px;
  line-height: 1.4;
  letter-spacing: -0.014em;
  color: var(--ink-soft);
}
.doc-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 13px;
  color: var(--ink-soft);
}

.seg-tabs {
  display: inline-flex;
  border-bottom: 1px solid var(--line);
  gap: 18px;
  margin-top: 18px;
  width: 100%;
}
.seg-tab {
  padding: 8px 2px 10px;
  font-size: 14.5px;
  font-weight: 500;
  color: var(--link);
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  text-decoration: none;
}
.seg-tab:hover {
  background: transparent;
  color: var(--ink);
}
.seg-tab.active {
  color: var(--ink);
  font-weight: 700;
  border-bottom-color: var(--ink);
}

/* ── Markdown Prose ─────────────────────────────────────────────────────── */

.prose {
  font-size: 16.5px;
  line-height: 1.62;
  letter-spacing: -0.014em;
  color: var(--ink);
}
.prose > :first-child { margin-top: 0; }
.prose h1, .prose h2, .prose h3, .prose h4 {
  color: var(--ink);
  font-weight: 800;
  letter-spacing: -0.024em;
  margin: 1.5em 0 0.55em;
  line-height: 1.2;
}
.prose h1 { font-size: 26px; }
.prose h2 { font-size: 21px; padding-bottom: 6px; border-bottom: 1px solid var(--line); }
.prose h3 { font-size: 17px; }
.prose p { margin: 0.8em 0; }
.prose ul, .prose ol { padding-left: 22px; margin: 0.8em 0; }
.prose li { margin: 0.65em 0; }
.prose li ul, .prose li ol { margin: 0.4em 0; }
.prose blockquote {
  margin: 1.1em 0;
  padding: 10px 16px;
  border-left: 3px solid var(--ink);
  background: var(--ground);
  font-style: italic;
  color: var(--ink);
}
.prose code {
  font-family: var(--font-mono);
  font-size: 13px;
  padding: 1px 5px;
  background: var(--code-bg);
  border: 1px solid var(--line);
  color: var(--ink);
}
.prose pre {
  margin: 1em 0;
  padding: 14px 16px;
  background: var(--code-bg);
  border: 1px solid var(--line);
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 13px;
  line-height: 1.55;
}
.prose pre code { padding: 0; background: transparent; border: 0; }
.prose table {
  width: 100%;
  border-collapse: collapse;
  margin: 1.1em 0;
  font-size: 14px;
}
.prose th, .prose td {
  text-align: left;
  padding: 8px 10px;
  border-bottom: 1px solid var(--line);
}
.prose th { font-weight: 700; color: var(--ink); background: var(--ground); }
.prose hr { border: none; border-top: 1px solid var(--line); margin: 1.6em 0; }

/* ── Section Headings & Wavy Editorial Divider ──────────────────────────── */

.section-heading {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  margin: 26px 0 12px;
  font-size: 17px;
  font-weight: 800;
  letter-spacing: -0.022em;
  color: var(--ink);
}
.section-heading:first-child { margin-top: 0; }

.wavy-divider {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  margin: 30px 0 22px;
  color: var(--ink-soft);
  opacity: 0.55;
}
.wavy-divider svg { width: 112px; height: 10px; }
.wavy-glyph { font-size: 15px; line-height: 1; font-weight: 700; }

/* ── Roam-style Collapsible Proof Outliner ──────────────────────────────── */

.outliner {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.claim-node { position: relative; }
.claim-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 0;
  border-bottom: 1px solid var(--line);
}

.claim-toggle {
  width: 18px;
  height: 22px;
  padding: 0;
  margin-top: 1px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-soft);
  font-size: 11px;
  flex-shrink: 0;
}
.claim-toggle:hover { background: var(--ground-hover); color: var(--ink); }
.claim-gutter {
  width: 18px;
  flex-shrink: 0;
}

.claim-status-icon {
  width: 20px;
  height: 20px;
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
.claim-status-icon.assumed { background: var(--highlight); color: var(--ink); }

.claim-body {
  flex: 1;
  min-width: 0;
}
.claim-text {
  font-size: 15px;
  line-height: 1.5;
  color: var(--ink);
  word-break: break-word;
}
.claim-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 10px;
  margin-top: 6px;
}

.claim-failure {
  margin-top: 8px;
  padding: 8px 12px;
  background: var(--bad-bg);
  border-left: 3px solid var(--bad-dot);
  color: var(--bad);
  font-size: 12.5px;
  font-family: var(--font-mono);
}

.claim-children {
  margin-left: 18px;
  padding-left: 14px;
  border-left: 1.5px solid var(--line-strong);
}
.claim-node.collapsed > .claim-children { display: none; }

/* ── Basecamp Underlined Interactive Links ──────────────────────────────── */

.wiki-link {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 0;
  background: transparent;
  color: var(--link);
  font-weight: 600;
  font-size: 13.5px;
  text-decoration: underline;
  text-decoration-thickness: 1.5px;
  text-underline-offset: 0.1em;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  transition: color 150ms ease, text-decoration-color 150ms ease;
}
.wiki-link:hover {
  background: transparent;
  color: var(--ink);
  text-decoration-color: var(--ink);
}
.wiki-link.witness-link {
  font-family: var(--font-mono);
  font-weight: 500;
  font-size: 12.5px;
}

.conf-note {
  font-family: var(--font-mono);
  font-style: italic;
  font-size: 12px;
  color: var(--ink-soft);
}

/* ── Callouts, Assumptions & Reference Rows ─────────────────────────────── */

.callout {
  padding: 16px 18px;
  border: 1px solid var(--line);
  background: var(--ground);
  margin: 16px 0;
}
.callout.assumptions {
  background: var(--ground);
  border-left: 3px solid #e5b724;
}
.callout.danger {
  background: var(--bad-bg);
  border-left: 3px solid var(--bad-dot);
}
.callout-title {
  font-size: 14px;
  font-weight: 800;
  letter-spacing: -0.018em;
  margin-bottom: 8px;
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ink);
}
.callout.danger .callout-title { color: var(--bad); }

.assumption-list {
  margin: 4px 0 0;
  padding: 0;
  list-style: none;
  counter-reset: assumption;
}
.assumption-list li {
  counter-increment: assumption;
  position: relative;
  padding: 7px 0 7px 38px;
  border-bottom: 1px solid var(--line);
  font-size: 14.5px;
  line-height: 1.54;
  color: var(--ink);
}
.assumption-list li:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.assumption-list li::before {
  content: counter(assumption, lower-roman) ".";
  position: absolute;
  left: 0;
  top: 7px;
  width: 28px;
  text-align: right;
  font-family: var(--font-mono);
  font-style: italic;
  font-weight: 500;
  font-size: 12.5px;
  line-height: 22px;
  color: var(--unk);
  user-select: none;
}

.ref-row {
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
}
.ref-row:last-child { border-bottom: 0; }
.ref-row-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

/* ── Code / Witness Viewer ──────────────────────────────────────────────── */

.code-shell {
  border: 1px solid var(--line);
  overflow: hidden;
  background: var(--code-bg);
  margin-top: 12px;
}
.code-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  border-bottom: 1px solid var(--line);
  background: var(--ground);
  font-size: 12.5px;
  color: var(--ink-soft);
}
.code-lines {
  margin: 0;
  padding: 12px 0;
  overflow-x: auto;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.58;
  tab-size: 2;
}
.code-line {
  display: flex;
  padding: 0 16px 0 0;
}
.code-line:hover { background: var(--accent-soft); }
.code-ln {
  width: 46px;
  min-width: 46px;
  text-align: right;
  padding-right: 14px;
  color: var(--ink-soft);
  opacity: 0.55;
  user-select: none;
  flex-shrink: 0;
}
.code-txt {
  white-space: pre;
  flex: 1;
}

.tok-kw { color: var(--accent); font-weight: 600; }
.tok-str { color: var(--ok); }
.tok-com { color: var(--ink-soft); font-style: italic; }

.image-stage {
  margin-top: 14px;
  padding: 20px;
  border: 1px solid var(--line);
  background: var(--dark-band);
  display: flex;
  justify-content: center;
  align-items: center;
}
.image-stage img {
  max-width: 100%;
  max-height: 460px;
  box-shadow: 0 10px 30px rgba(0, 0, 0, 0.45);
}

/* ── Filter Bar ─────────────────────────────────────────────────────────── */

.filter-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0 18px;
}
.filter-bar input {
  flex: 1;
  padding: 9px 12px;
  border: 1px solid var(--line-strong);
  background: var(--ground);
  outline: none;
  font-size: 14px;
}
.filter-bar input:focus {
  border-color: var(--accent);
  background: var(--surface);
}

/* ── History Timeline ───────────────────────────────────────────────────── */

.history-list {
  display: flex;
  flex-direction: column;
}
.history-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
  font-size: 13px;
}

/* ── Midnight Live Status Band (Overview Empty / MCP Card) ──────────────── */

.midnight-band {
  background: var(--dark-band);
  color: #ffffff;
  padding: 18px 20px;
  margin: 18px 0;
}
.midnight-band strong {
  display: block;
  font-size: 16px;
  font-weight: 800;
  letter-spacing: -0.02em;
  margin-bottom: 4px;
}
.midnight-band p {
  margin: 0 0 12px;
  font-size: 13.5px;
  color: rgba(255, 255, 255, 0.75);
}
.midnight-code {
  display: inline-block;
  padding: 7px 10px;
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.16);
  color: #ffffff;
  font-family: var(--font-mono);
  font-size: 12.5px;
  word-break: break-all;
}

/* ── Auth Gate & Loading ────────────────────────────────────────────────── */

.center-card {
  margin: auto;
  width: min(460px, 100%);
  background: var(--surface);
  padding: 32px 34px;
  box-shadow: var(--shadow-sheet);
}
.center-card h2 {
  margin: 0 0 8px;
  font-size: 26px;
  font-weight: 800;
  letter-spacing: -0.026em;
}
.center-card p {
  margin: 0 0 18px;
  color: var(--ink-soft);
  font-size: 15px;
  line-height: 1.5;
}
.auth-form {
  display: flex;
  gap: 10px;
}
.auth-form input {
  flex: 1;
  padding: 10px 12px;
  border: 1px solid var(--line-strong);
  background: var(--ground);
  outline: none;
}
.auth-form input:focus { border-color: var(--accent); background: var(--surface); }

.skeleton {
  padding: 32px 0;
  color: var(--ink-soft);
  display: flex;
  align-items: center;
  gap: 10px;
  font-family: var(--font-mono);
  font-style: italic;
  font-size: 13px;
}
.spinner {
  width: 15px;
  height: 15px;
  border: 2px solid var(--line-strong);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.7s linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }

/* ── Command Palette (⌘K) ───────────────────────────────────────────────── */

.modal-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(11, 21, 27, 0.45);
  backdrop-filter: blur(2px);
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 12vh;
  z-index: 100;
}
.cmd-dialog {
  width: min(620px, calc(100vw - 32px));
  background: var(--surface);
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
  padding: 14px 18px;
  border-bottom: 1px solid var(--line);
}
.cmd-input {
  flex: 1;
  border: none;
  background: transparent;
  outline: none;
  font-size: 16px;
}
.cmd-results {
  overflow-y: auto;
  padding: 8px;
}
.cmd-group-label {
  font-family: var(--font-mono);
  font-style: italic;
  font-weight: 500;
  font-size: 12px;
  color: var(--ink-soft);
  padding: 8px 10px 4px;
}
.cmd-item {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  text-align: left;
  font-size: 14px;
  border-left: 2px solid transparent;
}
.cmd-item.selected, .cmd-item:hover {
  background: var(--ground);
  border-left-color: var(--accent);
  color: var(--ink);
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
  padding: 9px 16px;
  border-top: 1px solid var(--line);
  background: var(--ground);
  font-family: var(--font-mono);
  font-style: italic;
  font-size: 11.5px;
  color: var(--ink-soft);
  display: flex;
  justify-content: space-between;
  gap: 12px;
}

/* ── Toast ──────────────────────────────────────────────────────────────── */

.toast {
  position: fixed;
  bottom: 20px;
  right: 20px;
  padding: 10px 16px;
  background: var(--dark-band);
  color: #ffffff;
  font-size: 13px;
  font-weight: 500;
  box-shadow: var(--shadow-modal);
  z-index: 120;
  opacity: 0;
  transform: translateY(8px);
  transition: opacity 160ms ease, transform 160ms ease;
  pointer-events: none;
}
.toast.show { opacity: 1; transform: translateY(0); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { transition: none !important; animation: none !important; }
}

@media (max-width: 820px) {
  .sidebar {
    position: fixed;
    left: 0;
    top: 0;
    bottom: 0;
    box-shadow: var(--shadow-modal);
  }
  .lineup { padding: 12px; gap: 12px; }
  .pane { width: calc(100vw - 24px); min-width: calc(100vw - 24px); }
  .pane-body { padding: 20px 20px 32px; }
  .doc-title { font-size: 26px; }
}
`;
