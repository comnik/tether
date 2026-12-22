import { UI_CLIENT_SCRIPT } from "./ui/client";
import { UI_STYLES } from "./ui/styles";

export function renderWebUi(initialTether = "demo"): Response {
  const safeTether = initialTether.replace(/[^a-zA-Z0-9._-]/g, "") || "demo";
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>⊩ tether · ${safeTether}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,400;0,9..40,500;0,9..40,600;0,9..40,800;0,9..40,900;1,9..40,400;1,9..40,500&family=IBM+Plex+Mono:ital,wght@0,400;0,500;1,400;1,500&display=swap" />
  <style>${UI_STYLES}</style>
</head>
<body data-initial-tether="${safeTether}">
  <div class="app">
    <aside class="sidebar" id="sidebar">
      <div class="sidebar-head">
        <div class="brand-row">
          <div class="brand-mark">
            <span class="brand-glyph">⊩</span>
            <span>tether</span>
          </div>
          <button class="icon-btn" id="btn-refresh-tether" title="Reload tether">↻</button>
        </div>

        <form class="tether-bar" id="tether-form">
          <span class="tether-prefix">tether</span>
          <input class="tether-input" id="tether-input" value="${safeTether}" placeholder="tether" aria-label="Tether name" />
        </form>

        <button class="quick-find-btn" id="btn-quick-find" type="button">
          <span>Quick jump…</span>
          <span class="kbd">⌘K</span>
        </button>
      </div>

      <nav class="sidebar-scroll" id="sidebar-nav" aria-label="Tether navigation"></nav>

      <div class="sidebar-foot">
        <button id="btn-theme" type="button" title="Switch color theme">◐ Auto</button>
        <button id="btn-auth" type="button" class="hidden" title="Configure AUTH_TOKEN">Unlock</button>
      </div>
    </aside>

    <div class="workspace">
      <header class="topbar">
        <button class="icon-btn" id="btn-toggle-sidebar" title="Toggle sidebar ([)">☰</button>
        <div class="trail-list" id="trail-list" aria-label="Open wiki sheets"></div>
        <div class="topbar-actions">
          <button class="btn-subtle hidden" id="btn-close-others" title="Close other sheets" style="padding:4px 10px;font-size:13px">Close others</button>
          <button class="btn-subtle" id="btn-export-tether" title="Export all witnesses and briefs as a replayable .zip" style="padding:4px 10px;font-size:13px">Export .zip</button>
          <button class="btn-subtle" id="btn-layout" title="Toggle Focus / Stack view" style="padding:4px 10px;font-size:13px">Focus view</button>
        </div>
      </header>

      <main class="lineup" id="lineup"></main>
    </div>
  </div>

  <div class="modal-backdrop hidden" id="cmd-backdrop" role="dialog" aria-modal="true" aria-label="Quick jump">
    <div class="cmd-dialog">
      <div class="cmd-input-wrap">
        <span class="muted">⌕</span>
        <input class="cmd-input" id="cmd-input" placeholder="Search briefs, witnesses, claims, or actions…" autocomplete="off" />
        <span class="kbd">ESC</span>
      </div>
      <div class="cmd-results" id="cmd-results"></div>
      <div class="cmd-foot">
        <span>↑↓ navigate · ↵ open · ⇧↵ stack beside</span>
        <span>[ toggle sidebar</span>
      </div>
    </div>
  </div>

  <div class="toast" id="toast" role="status" aria-live="polite"></div>

  <script>${UI_CLIENT_SCRIPT}</script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
