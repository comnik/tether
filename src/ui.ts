export function renderWebUi(initialSpace = "demo"): Response {
  const safeSpace = initialSpace.replace(/[^a-zA-Z0-9._-]/g, "");
  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>⊩ tether</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #fafafa; --surface: #ffffff; --border: #e5e7eb;
      --fg: #111827; --muted: #6b7280; --accent: #2563eb;
      --ok: #15803d; --ok-bg: #dcfce7;
      --bad: #b91c1c; --bad-bg: #fee2e2;
      --unk: #a16207; --unk-bg: #fef9c3;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b0d12; --surface: #12161f; --border: #232a36;
        --fg: #f3f4f6; --muted: #9ca3af; --accent: #60a5fa;
        --ok: #4ade80; --ok-bg: #052e16;
        --bad: #f87171; --bad-bg: #450a0a;
        --unk: #facc15; --unk-bg: #422006;
      }
    }
    * { box-sizing: border-box; }
    body { margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: var(--bg); color: var(--fg); }
    header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 20px; border-bottom: 1px solid var(--border); background: var(--surface); }
    .brand { font-size: 16px; font-weight: 700; letter-spacing: -0.01em; display: flex; align-items: center; gap: 8px; }
    .controls { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
    input, button { font: inherit; padding: 6px 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--fg); }
    button { cursor: pointer; font-weight: 500; }
    button.primary { background: var(--accent); color: #fff; border-color: var(--accent); }
    button:disabled { opacity: 0.5; cursor: default; }
    main { max-width: 1080px; margin: 0 auto; padding: 20px; display: grid; gap: 16px; }
    .stats { display: flex; flex-wrap: wrap; gap: 8px; }
    .pill { padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 600; border: 1px solid var(--border); background: var(--surface); }
    .pill.ok { color: var(--ok); background: var(--ok-bg); border-color: transparent; }
    .pill.bad { color: var(--bad); background: var(--bad-bg); border-color: transparent; }
    .pill.unk { color: var(--unk); background: var(--unk-bg); border-color: transparent; }
    .tabs { display: flex; gap: 6px; border-bottom: 1px solid var(--border); padding-bottom: 8px; }
    .tab { border: none; background: transparent; color: var(--muted); padding: 6px 10px; border-radius: 6px; }
    .tab.active { background: var(--surface); color: var(--fg); border: 1px solid var(--border); }
    .card { background: var(--surface); border: 1px solid var(--border); border-radius: 8px; padding: 14px 16px; }
    .list { display: grid; gap: 10px; }
    .item { border: 1px solid var(--border); border-radius: 6px; padding: 10px 12px; background: var(--bg); }
    .item-head { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; align-items: baseline; }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; }
    .muted { color: var(--muted); }
    pre { margin: 8px 0 0; padding: 10px; border-radius: 6px; border: 1px solid var(--border); background: var(--surface); overflow-x: auto; font-size: 12px; }
    .error { color: var(--bad); background: var(--bad-bg); padding: 10px 12px; border-radius: 6px; }
    .hidden { display: none; }
  </style>
</head>
<body>
  <header>
    <div class="brand"><span>⊩ tether</span><span class="muted mono" id="engine-meta"></span></div>
    <div class="controls">
      <input id="space-input" placeholder="space" value="${safeSpace}" aria-label="Space" />
      <input id="filter-input" placeholder="filter uri or prefix..." aria-label="Filter URI or prefix" />
      <input id="token-input" type="password" placeholder="Bearer AUTH_TOKEN" class="hidden" aria-label="Auth token" />
      <button id="btn-load" class="primary">Load</button>
    </div>
  </header>

  <main>
    <div id="error-box" class="error hidden"></div>
    <div id="stats" class="stats"></div>

    <div class="tabs">
      <button class="tab active" data-tab="about">Verified Claims &amp; Assumptions</button>
      <button class="tab" data-tab="notes">Notes &amp; Drift</button>
      <button class="tab" data-tab="witnesses">Witnesses</button>
    </div>

    <section id="panel-about" class="list"></section>
    <section id="panel-notes" class="list hidden"></section>
    <section id="panel-witnesses" class="list hidden"></section>
  </main>

  <script>
    const spaceEl = document.getElementById("space-input");
    const filterEl = document.getElementById("filter-input");
    const tokenEl = document.getElementById("token-input");
    const errEl = document.getElementById("error-box");
    const statsEl = document.getElementById("stats");
    const engineMetaEl = document.getElementById("engine-meta");
    const panels = {
      about: document.getElementById("panel-about"),
      notes: document.getElementById("panel-notes"),
      witnesses: document.getElementById("panel-witnesses"),
    };

    tokenEl.value = sessionStorage.getItem("tether_token") || "";
    tokenEl.addEventListener("change", () => {
      sessionStorage.setItem("tether_token", tokenEl.value.trim());
    });

    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }

    function showError(msg) {
      errEl.textContent = msg;
      errEl.classList.toggle("hidden", !msg);
    }

    async function api(path, opts = {}) {
      const headers = new Headers(opts.headers || {});
      const tok = tokenEl.value.trim();
      if (tok) headers.set("authorization", "Bearer " + tok);
      const res = await fetch(path, { ...opts, headers });
      if (res.status === 401) {
        tokenEl.classList.remove("hidden");
        throw new Error("Unauthorized (401): enter AUTH_TOKEN above and click Load.");
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
      return data;
    }

    function badge(v) {
      const cls = v === "true" ? "ok" : v === "false" ? "bad" : "unk";
      return '<span class="pill ' + cls + '">' + esc(v) + "</span>";
    }

    async function loadAll() {
      showError("");
      const space = encodeURIComponent(spaceEl.value.trim() || "demo");
      const filter = filterEl.value.trim();
      const q = filter ? (filter.includes("://") || filter.includes(".") ? "?uri=" : "?prefix=") + encodeURIComponent(filter) : "";
      try {
        const about = await api("/domains/" + space + "/about" + q);
        const [status, notes, witnesses] = await Promise.all([
          api("/domains/" + space + "/status"),
          api("/domains/" + space + "/notes" + q),
          api("/domains/" + space + "/witnesses" + (filter && !q.startsWith("?uri=") ? "?prefix=" + encodeURIComponent(filter) : "")),
        ]);

        const c = status.counts || {};
        const v = status.verdicts || {};
        statsEl.innerHTML = [
          '<span class="pill ok">true: ' + (v.true ?? 0) + "</span>",
          '<span class="pill bad">false: ' + (v.false ?? 0) + "</span>",
          '<span class="pill unk">unknown: ' + (v.unknown ?? 0) + "</span>",
          '<span class="pill">unchecked: ' + (v.unchecked ?? 0) + "</span>",
          '<span class="pill">notes: ' + (c.notes ?? 0) + "</span>",
          '<span class="pill">edges: ' + (c.edges ?? 0) + "</span>",
          '<span class="pill">witnesses: ' + (c.witnesses ?? 0) + "</span>",
          '<span class="pill">cache: ' + (c.oracle_cache ?? 0) + "</span>",
        ].join("");

        // About panel
        const aboutParts = [];
        if ((about.drifted_notes || []).length > 0) {
          aboutParts.push(
            '<div class="card"><strong>Drifted notes (' + about.drifted_notes.length + ')</strong><div class="list" style="margin-top:8px">' +
            about.drifted_notes.map((d) => '<div class="item"><div class="item-head"><span class="mono">' + esc(d.path) + "</span>" + badge(d.verdict) + "</div></div>").join("") +
            "</div></div>"
          );
        }
        aboutParts.push(
          '<div class="card"><strong>Verified claims (' + (about.claims || []).length + ')</strong><div class="list" style="margin-top:8px">' +
          ((about.claims || []).length === 0
            ? '<div class="muted">No currently-verified claims match this filter.</div>'
            : about.claims.map((cl) =>
                '<div class="item"><div class="item-head"><span>' + esc(cl.text) + "</span>" + badge("true") +
                '</div><div class="muted mono" style="margin-top:4px">note: ' + esc(cl.note_path) +
                (cl.cites?.length ? " · cites: " + esc(cl.cites.join(", ")) : "") +
                (cl.oracle ? " · conf " + Number(cl.oracle.confidence).toFixed(2) : "") +
                "</div></div>"
              ).join("")) +
          "</div></div>"
        );
        aboutParts.push(
          '<div class="card"><strong>Explicit assumptions (' + (about.assumptions || []).length + ')</strong><div class="list" style="margin-top:8px">' +
          ((about.assumptions || []).length === 0
            ? '<div class="muted">None.</div>'
            : about.assumptions.map((a) => '<div class="item"><div>' + esc(a.text) + '</div><div class="muted mono">from ' + esc(a.note_path) + "</div></div>").join("")) +
          "</div></div>"
        );
        panels.about.innerHTML = aboutParts.join("");

        // Notes panel (grouped into a directory tree by path)
        function renderNoteCard(n, idx) {
          const name = n.path.includes("/") ? n.path.slice(n.path.lastIndexOf("/") + 1) : n.path;
          return '<div class="card"><div class="item-head"><strong class="mono">' + esc(name) + '</strong><span>' + badge(n.verdict || "unchecked") + ' <span class="muted mono">' + n.claim_count + ' claims</span></span></div>' +
            '<div class="muted mono" style="margin-top:4px">' + esc(n.path) + (n.namespace ? " · ns " + esc(n.namespace) : "") + "</div>" +
            '<div style="margin-top:8px"><button data-inspect-note="' + esc(n.path) + '" data-inspect-idx="' + idx + '">Inspect source &amp; latest check</button></div>' +
            '<div id="note-detail-' + idx + '"></div></div>';
        }
        function buildTree(list) {
          const root = { dirs: new Map(), files: [] };
          list.forEach((n, idx) => {
            const parts = n.path.split("/");
            let node = root;
            for (let i = 0; i < parts.length - 1; i++) {
              const seg = parts[i];
              if (!node.dirs.has(seg)) node.dirs.set(seg, { dirs: new Map(), files: [] });
              node = node.dirs.get(seg);
            }
            node.files.push({ n, idx });
          });
          return root;
        }
        function renderTree(node, depth = 0) {
          let html = "";
          for (const [dir, child] of [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
            html += '<details open style="margin-left:' + (depth * 14) + 'px"><summary class="mono" style="cursor:pointer;font-weight:600;padding:4px 0">' + esc(dir) + '/</summary><div class="list" style="margin-top:6px">' + renderTree(child, depth + 1) + "</div></details>";
          }
          for (const { n, idx } of node.files) {
            html += '<div style="margin-left:' + (depth * 14) + 'px">' + renderNoteCard(n, idx) + "</div>";
          }
          return html;
        }
        panels.notes.innerHTML = (notes.notes || []).length === 0
          ? '<div class="card muted">No notes in this space yet.</div>'
          : renderTree(buildTree(notes.notes));

        panels.notes.querySelectorAll("[data-inspect-note]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const npath = btn.getAttribute("data-inspect-note");
            const idx = btn.getAttribute("data-inspect-idx");
            const box = document.getElementById("note-detail-" + idx);
            box.innerHTML = '<div class="muted" style="margin-top:8px">Loading...</div>';
            try {
              const encodedPath = npath.split("/").map(encodeURIComponent).join("/");
              const detail = await api("/domains/" + space + "/notes/" + encodedPath + "?include=source,report");
              box.innerHTML =
                '<div style="margin-top:8px">Edges: <span class="mono">' + esc((detail.edges || []).join(", ") || "none") + "</span> " +
                (detail.latest_check ? badge(detail.latest_check.verdict) : badge("unchecked")) + "</div>" +
                "<pre>" + esc(detail.source || "") + "</pre>" +
                (detail.latest_check?.report ? "<pre>" + esc(JSON.stringify(detail.latest_check.report, null, 2)) + "</pre>" : "");
            } catch (e) {
              box.innerHTML = '<div class="error" style="margin-top:8px">' + esc(e.message) + "</div>";
            }
          });
        });

        // Witnesses panel
        panels.witnesses.innerHTML = (witnesses.witnesses || []).length === 0
          ? '<div class="card muted">No witnesses stored in this space yet.</div>'
          : witnesses.witnesses.map((w) =>
              '<div class="card"><div class="item-head"><span class="mono">' + esc(w.uri) + '</span><span class="muted mono">' + w.byte_length + " B · " + esc(w.content_type) + "</span></div>" +
              '<div class="muted mono" style="margin-top:4px">' + esc(w.r2_key) + (w.etag ? " · etag " + esc(w.etag) : "") + "</div></div>"
            ).join("");
      } catch (e) {
        showError(e.message || String(e));
      }
    }

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.dataset.tab;
        document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === target));
        for (const [k, el] of Object.entries(panels)) el.classList.toggle("hidden", k !== target);
      });
    });

    document.getElementById("btn-load").addEventListener("click", loadAll);

    fetch("/health").then((r) => r.json()).then((h) => {
      engineMetaEl.textContent = h.engine?.default_model ? "core " + h.engine.default_model : "";
      if (h.auth_enabled) tokenEl.classList.remove("hidden");
      if (!h.auth_enabled || tokenEl.value.trim()) loadAll();
    }).catch(() => {});
  </script>
</body>
</html>`;

  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
