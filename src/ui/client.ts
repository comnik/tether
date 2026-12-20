export const UI_CLIENT_SCRIPT = `
(() => {
  const INITIAL_SPACE = document.body.dataset.initialSpace || "demo";

  const state = {
    space: INITIAL_SPACE,
    token: sessionStorage.getItem("tether_token") || "",
    authEnabled: false,
    authLocked: false,
    engineModel: "",
    sidebarCollapsed: window.innerWidth < 820,
    singleMode: false,
    status: null,
    notes: [],
    witnesses: [],
    about: null,
    noteCache: new Map(),
    witnessCache: new Map(),
    checksCache: new Map(),
    blobUrls: new Map(),
    panes: [],
    focusedPaneId: null,
    witnessFilter: "",
    overviewFilter: "",
    overviewOnlyDrifted: false,
    cmdOpen: false,
    cmdQuery: "",
    cmdIndex: 0,
  };

  let nextPaneId = 1;
  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    })[c]);
  }

  function safeHref(url) {
    const raw = String(url ?? "").trim();
    if (/^https?:\\/\\//i.test(raw) || raw.startsWith("#")) return raw;
    return "#";
  }

  function encodeNotePath(p) {
    return String(p).split("/").map(encodeURIComponent).join("/");
  }

  function shortUri(uri) {
    const s = String(uri || "");
    if (s.length <= 54) return s;
    try {
      const u = new URL(s);
      const parts = u.pathname.split("/").filter(Boolean);
      const tail = parts.slice(-3).join("/");
      return u.host + "/…/" + tail;
    } catch {
      return "…" + s.slice(-50);
    }
  }

  function basename(p) {
    const s = String(p || "");
    const idx = s.lastIndexOf("/");
    return idx >= 0 ? s.slice(idx + 1) : s;
  }

  function fmtBytes(n) {
    if (!Number.isFinite(n)) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / (1024 * 1024)).toFixed(2) + " MB";
  }

  function relTime(ms) {
    if (!ms) return "never";
    const diff = Date.now() - Number(ms);
    if (diff < 5000) return "just now";
    if (diff < 60000) return Math.floor(diff / 1000) + "s ago";
    if (diff < 3600000) return Math.floor(diff / 60000) + "m ago";
    if (diff < 86400000) return Math.floor(diff / 3600000) + "h ago";
    return Math.floor(diff / 86400000) + "d ago";
  }

  let toastTimer = null;
  function toast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2000);
  }

  async function copyText(text, label = "Copied") {
    try {
      await navigator.clipboard.writeText(text);
      toast(label);
    } catch {
      toast("Copy failed");
    }
  }

  /* ── Theme ──────────────────────────────────────────────────────────── */

  function applyTheme(mode) {
    const root = document.documentElement;
    if (mode === "light" || mode === "dark") {
      root.setAttribute("data-theme", mode);
    } else {
      root.removeAttribute("data-theme");
    }
    const btn = $("btn-theme");
    if (btn) {
      btn.textContent = mode === "dark" ? "☾ Dark" : mode === "light" ? "☀ Light" : "◐ Auto";
    }
  }

  function cycleTheme() {
    const cur = localStorage.getItem("tether_theme") || "auto";
    const next = cur === "auto" ? "light" : cur === "light" ? "dark" : "auto";
    localStorage.setItem("tether_theme", next);
    applyTheme(next);
  }

  /* ── API Layer ──────────────────────────────────────────────────────── */

  async function apiJson(path, opts = {}) {
    const headers = new Headers(opts.headers || {});
    if (state.token) headers.set("authorization", "Bearer " + state.token);
    const res = await fetch(path, { ...opts, headers });
    if (res.status === 401) {
      state.authLocked = true;
      renderAll();
      throw new Error("Unauthorized (401): enter AUTH_TOKEN to unlock.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "HTTP " + res.status);
    return data;
  }

  async function apiBlob(path) {
    const headers = new Headers();
    if (state.token) headers.set("authorization", "Bearer " + state.token);
    const res = await fetch(path, { headers });
    if (res.status === 401) {
      state.authLocked = true;
      renderAll();
      throw new Error("Unauthorized (401)");
    }
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || "HTTP " + res.status);
    }
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    const sha256 = res.headers.get("x-content-sha256") || "";
    const etag = res.headers.get("etag") || "";
    const blob = await res.blob();
    return { blob, contentType, sha256, etag };
  }

  /* ── Hash Routing (Federated Wiki Reading Trail) ────────────────────── */

  function encodeHash(panes) {
    if (!panes.length) return "";
    if (panes.length === 1 && panes[0].kind === "overview") return "";
    return "#" + panes.map((p) => p.kind + ":" + encodeURIComponent(p.key || "")).join("|");
  }

  function parseHash(raw) {
    const clean = (raw || "").replace(/^#/, "").trim();
    if (!clean) return [{ kind: "overview", key: "" }];
    const items = clean.split("|").map((seg) => {
      const idx = seg.indexOf(":");
      if (idx < 0) return null;
      const kind = seg.slice(0, idx);
      const key = decodeURIComponent(seg.slice(idx + 1));
      if (kind !== "overview" && kind !== "note" && kind !== "witness") return null;
      return { kind, key };
    }).filter(Boolean);
    return items.length ? items : [{ kind: "overview", key: "" }];
  }

  function syncUrl() {
    const targetPath = "/ui/" + encodeURIComponent(state.space);
    const targetHash = encodeHash(state.panes);
    const full = targetPath + targetHash;
    if (location.pathname + location.hash !== full) {
      history.replaceState(null, "", full);
    }
  }

  /* ── Pane Management ────────────────────────────────────────────────── */

  function makePane(kind, key) {
    return {
      id: "pane-" + nextPaneId++,
      kind,
      key: key || "",
      tab: kind === "note" ? "wiki" : kind === "witness" ? "split" : "all",
      loading: false,
      error: null,
    };
  }

  function cleanupUnusedBlobUrls() {
    const activeWitnessKeys = new Set(
      state.panes.filter((p) => p.kind === "witness").map((p) => p.key)
    );
    for (const [k, url] of state.blobUrls.entries()) {
      if (!activeWitnessKeys.has(k)) {
        URL.revokeObjectURL(url);
        state.blobUrls.delete(k);
      }
    }
  }

  function scrollToPane(paneId, pulse = false) {
    requestAnimationFrame(() => {
      const el = document.querySelector('[data-pane-id="' + paneId + '"]');
      if (!el) return;
      el.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
      if (pulse) {
        el.classList.remove("pulse");
        void el.offsetWidth;
        el.classList.add("pulse");
        setTimeout(() => el.classList.remove("pulse"), 900);
      }
    });
  }

  function openPane(kind, key, opts = {}) {
    const { fromPaneIndex = -1, append = false, replaceAll = false } = opts;
    const existing = state.panes.find((p) => p.kind === kind && p.key === (key || ""));
    if (existing && !replaceAll) {
      state.focusedPaneId = existing.id;
      renderLineup();
      renderSidebar();
      renderTrail();
      scrollToPane(existing.id, true);
      return;
    }

    const pane = makePane(kind, key);
    if (replaceAll || state.singleMode) {
      state.panes = [pane];
    } else if (append) {
      state.panes = [...state.panes, pane];
    } else if (fromPaneIndex >= 0) {
      // Federated Wiki behavior: open to the right of the pane where the link was clicked
      state.panes = [...state.panes.slice(0, fromPaneIndex + 1), pane];
    } else {
      state.panes = [pane];
    }
    state.focusedPaneId = pane.id;
    cleanupUnusedBlobUrls();
    syncUrl();
    renderAll();
    ensurePaneData(pane);
    scrollToPane(pane.id, false);
  }

  function closePane(paneId) {
    state.panes = state.panes.filter((p) => p.id !== paneId);
    if (state.panes.length === 0) {
      state.panes = [makePane("overview", "")];
    }
    if (!state.panes.some((p) => p.id === state.focusedPaneId)) {
      state.focusedPaneId = state.panes[state.panes.length - 1].id;
    }
    cleanupUnusedBlobUrls();
    syncUrl();
    renderAll();
  }

  async function ensurePaneData(pane, force = false) {
    if (pane.kind === "overview") return;
    const sp = encodeURIComponent(state.space);

    if (pane.kind === "note") {
      if (!force && state.noteCache.has(pane.key)) return;
      pane.loading = true;
      pane.error = null;
      renderPane(pane);
      try {
        const detail = await apiJson(
          "/domains/" + sp + "/notes/" + encodeNotePath(pane.key) + "?include=source,report"
        );
        state.noteCache.set(pane.key, detail);
        // Sync updated verdict into sidebar notes list
        const idx = state.notes.findIndex((n) => n.path === pane.key);
        if (idx >= 0 && detail.note) {
          state.notes[idx] = {
            ...state.notes[idx],
            verdict: detail.note.verdict,
            drifted: detail.note.drifted,
            dirty: detail.note.dirty,
            verified_claims: detail.latest_check?.verified_claims ?? state.notes[idx].verified_claims,
            checked_at: detail.latest_check?.checked_at ?? state.notes[idx].checked_at,
          };
          renderSidebar();
        }
      } catch (e) {
        pane.error = e.message || String(e);
      } finally {
        pane.loading = false;
        renderPane(pane);
        renderTrail();
      }
      return;
    }

    if (pane.kind === "witness") {
      if (!force && state.witnessCache.has(pane.key)) return;
      pane.loading = true;
      pane.error = null;
      renderPane(pane);
      try {
        const qUri = encodeURIComponent(pane.key);
        const [aboutData, notesData, blobResult] = await Promise.all([
          apiJson("/domains/" + sp + "/about?uri=" + qUri),
          apiJson("/domains/" + sp + "/notes?witness_uri=" + qUri + "&repair=false"),
          apiBlob("/domains/" + sp + "/witnesses?uri=" + qUri + "&include=blob").catch((err) => ({
            missing: true,
            error: err.message,
          })),
        ]);

        let textPreview = null;
        let imageUrl = null;
        let isBinary = false;
        let truncated = false;

        if (!blobResult.missing && blobResult.blob) {
          const ct = blobResult.contentType || "";
          if (ct.startsWith("image/")) {
            if (state.blobUrls.has(pane.key)) URL.revokeObjectURL(state.blobUrls.get(pane.key));
            imageUrl = URL.createObjectURL(blobResult.blob);
            state.blobUrls.set(pane.key, imageUrl);
          } else if (
            ct.startsWith("text/") ||
            ct.includes("json") ||
            ct.includes("xml") ||
            ct.includes("javascript") ||
            ct.includes("typescript") ||
            ct.includes("yaml") ||
            ct.includes("toml") ||
            blobResult.blob.size < 256 * 1024
          ) {
            const rawText = await blobResult.blob.text();
            if (rawText.length > 200000) {
              textPreview = rawText.slice(0, 200000);
              truncated = true;
            } else {
              textPreview = rawText;
            }
          } else {
            isBinary = true;
          }
        }

        const meta = state.witnesses.find((w) => w.uri === pane.key) || null;
        state.witnessCache.set(pane.key, {
          meta,
          about: aboutData,
          citingNotes: notesData.notes || [],
          blobMissing: Boolean(blobResult.missing),
          blobError: blobResult.error || null,
          contentType: blobResult.contentType || meta?.content_type || "",
          sha256: blobResult.sha256 || meta?.content_sha256 || "",
          etag: blobResult.etag || meta?.etag || "",
          byteLength: blobResult.blob ? blobResult.blob.size : meta?.byte_length ?? 0,
          textPreview,
          imageUrl,
          isBinary,
          truncated,
        });
      } catch (e) {
        pane.error = e.message || String(e);
      } finally {
        pane.loading = false;
        renderPane(pane);
      }
    }
  }

  async function ensureNoteChecks(pane, force = false) {
    if (!force && state.checksCache.has(pane.key)) return;
    try {
      const sp = encodeURIComponent(state.space);
      const data = await apiJson(
        "/domains/" + sp + "/notes/" + encodeNotePath(pane.key) + "/checks?limit=50"
      );
      state.checksCache.set(pane.key, data.checks || []);
      renderPane(pane);
    } catch (e) {
      state.checksCache.set(pane.key, { error: e.message || String(e) });
      renderPane(pane);
    }
  }

  /* ── Space Loader ───────────────────────────────────────────────────── */

  async function loadSpace(spaceName, preservePanes = false) {
    const clean = (spaceName || "demo").trim() || "demo";
    const changed = clean !== state.space;
    state.space = clean;
    $("space-input").value = clean;

    if (changed) {
      state.noteCache.clear();
      state.witnessCache.clear();
      state.checksCache.clear();
      for (const url of state.blobUrls.values()) URL.revokeObjectURL(url);
      state.blobUrls.clear();
    }

    if (!preservePanes || changed) {
      const parsed = changed ? [{ kind: "overview", key: "" }] : parseHash(location.hash);
      state.panes = parsed.map((p) => makePane(p.kind, p.key));
      state.focusedPaneId = state.panes[state.panes.length - 1]?.id || null;
      syncUrl();
    }

    const sp = encodeURIComponent(state.space);
    try {
      state.authLocked = false;
      // Load fast metadata first, then live about claims
      const [status, notesData, witnessesData, aboutData] = await Promise.all([
        apiJson("/domains/" + sp + "/status?repair=false"),
        apiJson("/domains/" + sp + "/notes?repair=false"),
        apiJson("/domains/" + sp + "/witnesses"),
        apiJson("/domains/" + sp + "/about"),
      ]);
      state.status = status;
      state.notes = notesData.notes || [];
      state.witnesses = witnessesData.witnesses || [];
      state.about = aboutData;
      // Refresh status counts after about's lazy repair completed
      apiJson("/domains/" + sp + "/status?repair=false").then((freshStatus) => {
        state.status = freshStatus;
        renderOverviewIfOpen();
      }).catch(() => {});
      apiJson("/domains/" + sp + "/notes?repair=false").then((freshNotes) => {
        state.notes = freshNotes.notes || [];
        renderSidebar();
        renderOverviewIfOpen();
      }).catch(() => {});

      renderAll();
      for (const pane of state.panes) {
        ensurePaneData(pane, true);
      }
    } catch (e) {
      if (!state.authLocked) {
        toast(e.message || "Failed to load space");
      }
      renderAll();
    }
  }

  function renderOverviewIfOpen() {
    for (const p of state.panes) {
      if (p.kind === "overview") renderPane(p);
    }
  }

  /* ── Safe Lightweight Markdown + Inline Brief Renderer ──────────────── */

  function renderInlineMd(text) {
    let s = esc(text);
    // Inline code first (protect with placeholder)
    const codes = [];
    s = s.replace(/\`([^\`]+)\`/g, (_, code) => {
      const idx = codes.length;
      codes.push("<code>" + code + "</code>");
      return "\\u0000C" + idx + "\\u0000";
    });
    // Links [label](url)
    s = s.replace(/\\[([^\\]]+)\\]\\(([^)]+)\\)/g, (_, label, url) => {
      const href = safeHref(url);
      const ext = href.startsWith("http") ? ' target="_blank" rel="noopener noreferrer"' : "";
      return '<a href="' + esc(href) + '"' + ext + ">" + label + "</a>";
    });
    // Bold & italic
    s = s.replace(/\\*\\*([^*]+)\\*\\*/g, "<strong>$1</strong>");
    s = s.replace(/\\*([^*]+)\\*/g, "<em>$1</em>");
    // Restore inline code
    s = s.replace(/\\u0000C(\\d+)\\u0000/g, (_, idx) => codes[Number(idx)] || "");
    return s;
  }

  function renderMarkdown(md) {
    // Strip HTML comments wrapping brief fences so prose stays super readable
    const cleaned = String(md || "").replace(/<!--\\s*\`\`\`brief[\\s\\S]*?\`\`\`\\s*-->/g, "");
    const lines = cleaned.replace(/\\r\\n/g, "\\n").split("\\n");
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code blocks
      const fence = line.match(/^\`\`\`([a-zA-Z0-9_-]*)/);
      if (fence) {
        const lang = fence[1] || "";
        const buf = [];
        i++;
        while (i < lines.length && !lines[i].startsWith("\`\`\`")) {
          buf.push(lines[i]);
          i++;
        }
        i++;
        if (lang === "brief") {
          // Brief fences are rendered interactively in the Verified Claims section
          continue;
        }
        out.push("<pre><code>" + esc(buf.join("\\n")) + "</code></pre>");
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      // Headings
      const h = line.match(/^(#{1,4})\\s+(.+)$/);
      if (h) {
        const lvl = h[1].length;
        out.push("<h" + lvl + ">" + renderInlineMd(h[2].trim()) + "</h" + lvl + ">");
        i++;
        continue;
      }

      // Horizontal rule
      if (/^([-*_])\\1{2,}\\s*$/.test(line.trim())) {
        out.push("<hr />");
        i++;
        continue;
      }

      // Blockquote
      if (line.startsWith(">")) {
        const buf = [];
        while (i < lines.length && lines[i].startsWith(">")) {
          buf.push(lines[i].replace(/^>\\s?/, ""));
          i++;
        }
        out.push("<blockquote>" + buf.map(renderInlineMd).join("<br />") + "</blockquote>");
        continue;
      }

      // Table
      if (line.includes("|") && i + 1 < lines.length && /^\\s*\\|?[\\s:-]+\\|[\\s|:-]+$/.test(lines[i + 1])) {
        const splitRow = (r) => r.trim().replace(/^\\|/, "").replace(/\\|$/, "").split("|").map((c) => c.trim());
        const headers = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].includes("|") && lines[i].trim()) {
          rows.push(splitRow(lines[i]));
          i++;
        }
        out.push(
          "<table><thead><tr>" +
          headers.map((c) => "<th>" + renderInlineMd(c) + "</th>").join("") +
          "</tr></thead><tbody>" +
          rows.map((r) => "<tr>" + r.map((c) => "<td>" + renderInlineMd(c) + "</td>").join("") + "</tr>").join("") +
          "</tbody></table>"
        );
        continue;
      }

      // Unordered list
      if (/^\\s*[-*+]\\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\\s*[-*+]\\s+/.test(lines[i])) {
          items.push("<li>" + renderInlineMd(lines[i].replace(/^\\s*[-*+]\\s+/, "")) + "</li>");
          i++;
        }
        out.push("<ul>" + items.join("") + "</ul>");
        continue;
      }

      // Ordered list
      if (/^\\s*\\d+\\.\\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\\s*\\d+\\.\\s+/.test(lines[i])) {
          items.push("<li>" + renderInlineMd(lines[i].replace(/^\\s*\\d+\\.\\s+/, "")) + "</li>");
          i++;
        }
        out.push("<ol>" + items.join("") + "</ol>");
        continue;
      }

      // Paragraph
      const p = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^(#{1,4}\\s|\`\`\`|>|\\s*[-*+]\\s|\\s*\\d+\\.\\s)/.test(lines[i])
      ) {
        p.push(lines[i]);
        i++;
      }
      out.push("<p>" + renderInlineMd(p.join(" ")) + "</p>");
    }
    return out.join("");
  }

  function extractMarkdownTitle(md, fallbackPath) {
    const m = String(md || "").match(/^#\\s+(.+)$/m);
    return m ? m[1].trim() : basename(fallbackPath);
  }

  /* ── Syntax-tinted Line-Numbered Source Renderer ────────────────────── */

  function tintBriefLine(line) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith(";")) {
      return '<span class="tok-com">' + esc(line) + "</span>";
    }
    let s = esc(line);
    s = s.replace(/&quot;((?:\\\\.|[^&]|&(?!quot;))*)&quot;/g, '<span class="tok-str">&quot;$1&quot;</span>');
    s = s.replace(/\\((ns|name|claim|witness|assume|detail|and|or|not|implies|let|def|import)\\b/g, '(<span class="tok-kw">$1</span>');
    return s;
  }

  function renderCodeBlock(text, opts = {}) {
    const { isBrief = false, label = "source", copyPayload = text } = opts;
    const lines = String(text ?? "").replace(/\\r\\n/g, "\\n").split("\\n");
    const copyId = "cp-" + Math.random().toString(36).slice(2, 9);
    const body = lines.map((line, i) => (
      '<div class="code-line"><span class="code-ln">' + (i + 1) +
      '</span><span class="code-txt">' + (isBrief ? tintBriefLine(line) : esc(line)) + "</span></div>"
    )).join("");
    return (
      '<div class="code-shell">' +
        '<div class="code-toolbar">' +
          '<span class="mono">' + esc(label) + " · " + lines.length + " lines</span>" +
          '<button class="btn-outline" data-copy-id="' + copyId + '" style="padding:2px 8px;font-size:11.5px">Copy</button>' +
        "</div>" +
        '<div class="code-lines">' + body + "</div>" +
        '<textarea class="hidden" id="' + copyId + '">' + esc(copyPayload) + "</textarea>" +
      "</div>"
    );
  }

  /* ── Status Badges ──────────────────────────────────────────────────── */

  function verdictClass(v) {
    if (v === "true") return "ok";
    if (v === "false") return "bad";
    if (v === "dirty") return "dirty";
    if (v === "unknown") return "unk";
    return "";
  }

  function verdictPill(v, extra = "") {
    const label =
      v === "true" ? "✓ Verified" :
      v === "false" ? "✗ Drifted" :
      v === "unknown" ? "? Unknown" :
      v === "dirty" ? "◌ Dirty" :
      "○ Unchecked";
    const cls = v === "true" ? "ok" : v === "false" ? "bad" : (v === "unknown" || v === "dirty") ? "unk" : "";
    return '<span class="pill ' + cls + '">' + label + (extra ? " " + esc(extra) : "") + "</span>";
  }

  /* ── Roam-style Recursive Proof Tree Renderer ───────────────────────── */

  function renderClaimNode(node, paneIndex, depth = 0) {
    const children = [];
    if (Array.isArray(node.children)) children.push(...node.children);
    if (node.implication) children.push(node.implication);
    const hasChildren = children.length > 0;
    const startCollapsed = depth >= 1 && node.value === "true" && hasChildren;

    const iconCls = node.assumed ? "assumed" : node.value === "true" ? "ok" : node.value === "false" ? "bad" : "unk";
    const iconChar = node.assumed ? "A" : node.value === "true" ? "✓" : node.value === "false" ? "✗" : "?";

    const cites = (node.cites || []).map((uri) => (
      '<button class="wiki-chip witness-chip" data-open-kind="witness" data-open-key="' + esc(uri) +
      '" data-from-pane="' + paneIndex + '" title="' + esc(uri) + '">◈ ' + esc(shortUri(uri)) + "</button>"
    )).join("");

    const conf = node.oracle && typeof node.oracle.confidence === "number"
      ? '<span class="conf-chip" title="Oracle choice: ' + esc(node.oracle.choice || "") +
        (node.oracle.probabilities ? " " + esc(JSON.stringify(node.oracle.probabilities)) : "") +
        '">' + Math.round(node.oracle.confidence * 100) + "%</span>"
      : "";

    const assumedBadge = node.assumed ? '<span class="pill unk">assumed</span>' : "";

    const failureHtml = node.failure
      ? '<div class="claim-failure">' + esc(node.failure.kind || "failure") + ": " + esc(node.failure.label || "") +
        (node.failure.path ? " (" + esc(node.failure.path) + ")" : "") + "</div>"
      : "";

    const childrenHtml = hasChildren
      ? '<div class="claim-children">' + children.map((c) => renderClaimNode(c, paneIndex, depth + 1)).join("") + "</div>"
      : "";

    return (
      '<div class="claim-node' + (startCollapsed ? " collapsed" : "") + '">' +
        '<div class="claim-row">' +
          '<button class="claim-toggle' + (hasChildren ? "" : " leaf") + '" data-toggle-claim title="' +
          (hasChildren ? "Toggle proof subtree" : "Leaf claim") + '">' +
          (hasChildren ? (startCollapsed ? "▸" : "▾") : "•") + "</button>" +
          '<span class="claim-status-icon ' + iconCls + '">' + iconChar + "</span>" +
          '<div class="claim-body">' +
            '<div class="claim-text">' + esc(node.text || node.expanded || "") + "</div>" +
            ((cites || conf || assumedBadge) ? '<div class="claim-meta">' + assumedBadge + cites + conf + "</div>" : "") +
            failureHtml +
          "</div>" +
        "</div>" +
        childrenHtml +
      "</div>"
    );
  }

  /* ── Render Overview Pane ───────────────────────────────────────────── */

  function renderOverviewBody(paneIndex) {
    const c = state.status?.counts || {};
    const v = state.status?.verdicts || {};
    const about = state.about || { claims: [], assumptions: [], drifted_notes: [] };
    const drifted = about.drifted_notes || [];
    const q = state.overviewFilter.trim().toLowerCase();

    const filteredClaims = (about.claims || []).filter((cl) => {
      if (!q) return true;
      return (
        cl.text.toLowerCase().includes(q) ||
        cl.note_path.toLowerCase().includes(q) ||
        (cl.cites || []).some((u) => u.toLowerCase().includes(q))
      );
    });

    const filteredAssumptions = (about.assumptions || []).filter((a) => {
      if (!q) return true;
      return a.text.toLowerCase().includes(q) || a.note_path.toLowerCase().includes(q);
    });

    const mcpUrl = location.origin + "/domains/" + encodeURIComponent(state.space) + "/mcp";

    const emptyOnboarding = state.notes.length === 0
      ? '<div class="callout">' +
          '<div class="callout-title">Space "' + esc(state.space) + '" is empty</div>' +
          '<p style="margin:0 0 10px;color:var(--fg-soft)">Point any MCP-capable agent at this space-pinned endpoint to start publishing verified notes:</p>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
            '<code class="mono" style="padding:5px 8px;background:var(--surface);border:1px solid var(--border);border-radius:6px">' + esc(mcpUrl) + "</code>" +
            '<button class="btn-outline" data-copy-raw="' + esc(mcpUrl) + '">Copy MCP URL</button>' +
          "</div>" +
        "</div>"
      : '<div class="section-heading"><span>Pages (' + state.notes.length + ')</span></div>' +
        '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:14px">' +
        state.notes.map((n) => (
          '<button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(n.path) +
          '" data-from-pane="' + paneIndex + '"><span class="dot ' + verdictClass(n.verdict) + '"></span> ' +
          esc(n.path) + "</button>"
        )).join("") +
        "</div>";

    const driftedBlock = drifted.length > 0
      ? '<div class="callout danger">' +
          '<div class="callout-title">✗ Drifted Notes (' + drifted.length + ")</div>" +
          '<div style="display:flex;flex-direction:column;gap:6px">' +
          drifted.map((d) => (
            '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px">' +
              '<button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(d.path) +
              '" data-from-pane="' + paneIndex + '">▤ ' + esc(d.path) + "</button>" +
              verdictPill(d.verdict) +
            "</div>"
          )).join("") +
          "</div></div>"
      : "";

    return (
      '<div class="doc-header">' +
        '<h1 class="doc-title">⊩ ' + esc(state.space) + "</h1>" +
        '<div class="doc-meta">' +
          '<span>Grounded wiki space</span>' +
          (state.engineModel ? '<span>·</span><span class="mono">' + esc(state.engineModel) + "</span>" : "") +
          '<span>·</span><button class="wiki-chip witness-chip" data-copy-raw="' + esc(mcpUrl) + '">Copy MCP URL</button>' +
        "</div>" +
      "</div>" +
      '<div class="kpi-grid">' +
        '<div class="kpi-card"><div class="kpi-val ok">' + (v.true ?? 0) + '</div><div class="kpi-lbl">Verified notes</div></div>' +
        '<div class="kpi-card"><div class="kpi-val' + ((v.false ?? 0) > 0 ? " bad" : "") + '">' + (v.false ?? 0) + '</div><div class="kpi-lbl">Drifted</div></div>' +
        '<div class="kpi-card"><div class="kpi-val' + (((v.unknown ?? 0) + (v.dirty ?? 0)) > 0 ? " unk" : "") + '">' + ((v.unknown ?? 0) + (v.dirty ?? 0)) + '</div><div class="kpi-lbl">Unknown / Dirty</div></div>' +
        '<div class="kpi-card"><div class="kpi-val">' + (c.witnesses ?? 0) + '</div><div class="kpi-lbl">Witnesses</div></div>' +
        '<div class="kpi-card"><div class="kpi-val">' + (c.edges ?? 0) + '</div><div class="kpi-lbl">Links</div></div>' +
        '<div class="kpi-card"><div class="kpi-val">' + (c.oracle_cache ?? 0) + '</div><div class="kpi-lbl">Cached claims</div></div>' +
      "</div>" +
      emptyOnboarding +
      driftedBlock +
      '<div class="filter-bar">' +
        '<input id="overview-filter" placeholder="Filter verified claims, notes, or witness URIs…" value="' + esc(state.overviewFilter) + '" />' +
      "</div>" +
      '<div class="section-heading"><span>Verified Claims (' + filteredClaims.length + ')</span><span class="muted" style="font-weight:400;text-transform:none;letter-spacing:0">Click any note or witness to stack beside →</span></div>' +
      (filteredClaims.length === 0
        ? '<div class="muted" style="padding:10px 0">No verified claims match this filter.</div>'
        : filteredClaims.map((cl) => (
            '<div class="ref-card">' +
              '<div style="display:flex;align-items:flex-start;gap:8px">' +
                '<span class="claim-status-icon ok" style="margin-top:2px">✓</span>' +
                '<div style="flex:1;min-width:0">' +
                  '<div class="claim-text">' + esc(cl.text) + "</div>" +
                  '<div class="claim-meta">' +
                    '<button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(cl.note_path) +
                    '" data-from-pane="' + paneIndex + '">▤ ' + esc(cl.note_path) + "</button>" +
                    (cl.cites || []).map((u) => (
                      '<button class="wiki-chip witness-chip" data-open-kind="witness" data-open-key="' + esc(u) +
                      '" data-from-pane="' + paneIndex + '" title="' + esc(u) + '">◈ ' + esc(shortUri(u)) + "</button>"
                    )).join("") +
                    (cl.oracle ? '<span class="conf-chip">' + Math.round(Number(cl.oracle.confidence) * 100) + "%</span>" : "") +
                  "</div>" +
                "</div>" +
              "</div>" +
            "</div>"
          )).join("")) +
      (filteredAssumptions.length > 0
        ? '<div class="callout warn" style="margin-top:18px">' +
            '<div class="callout-title">Explicit Assumptions (' + filteredAssumptions.length + ")</div>" +
            filteredAssumptions.map((a) => (
              '<div style="margin:6px 0;font-size:13.5px">' +
                '<div>' + esc(a.text) + "</div>" +
                '<div style="margin-top:3px"><button class="wiki-chip" data-open-kind="note" data-open-key="' +
                esc(a.note_path) + '" data-from-pane="' + paneIndex + '">▤ ' + esc(a.note_path) + "</button></div>" +
              "</div>"
            )).join("") +
          "</div>"
        : "")
    );
  }

  /* ── Render Note Pane ───────────────────────────────────────────────── */

  function findRelatedNotes(notePath, edges) {
    if (!edges.length || !state.about?.claims) return [];
    const edgeSet = new Set(edges);
    const counts = new Map();
    for (const cl of state.about.claims) {
      if (cl.note_path === notePath) continue;
      let overlap = 0;
      for (const u of cl.cites || []) {
        if (edgeSet.has(u)) overlap++;
      }
      if (overlap > 0) {
        counts.set(cl.note_path, (counts.get(cl.note_path) || 0) + overlap);
      }
    }
    return [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([path]) => state.notes.find((n) => n.path === path) || { path, verdict: "true" });
  }

  function renderNoteBody(pane, paneIndex) {
    if (pane.loading) {
      return '<div class="skeleton"><span class="spinner"></span><span>Fetching &amp; verifying note live…</span></div>';
    }
    if (pane.error) {
      return '<div class="callout danger"><div class="callout-title">Error</div><div>' + esc(pane.error) + "</div></div>";
    }
    const detail = state.noteCache.get(pane.key);
    if (!detail) {
      return '<div class="skeleton"><span class="spinner"></span><span>Loading…</span></div>';
    }

    const note = detail.note || {};
    const check = detail.latest_check;
    const report = check?.report || null;
    const edges = detail.edges || [];
    const isMd = Boolean(note.is_markdown || pane.key.endsWith(".md"));
    const title = isMd ? extractMarkdownTitle(detail.source, pane.key) : basename(pane.key);
    const allClaims = report?.claims || [];
    const claims = allClaims.filter((c) => !c.assumed);
    const assumptions = report?.assumptions?.length
      ? report.assumptions
      : allClaims.filter((c) => c.assumed).map((c) => c.text || c.expanded || "");
    const scoreStr = check ? check.verified_claims + "/" + check.total_claims : "";

    const headerHtml =
      '<div class="doc-header">' +
        '<h1 class="doc-title">' + esc(title) + "</h1>" +
        '<div class="doc-meta">' +
          verdictPill(note.verdict || "unchecked", scoreStr) +
          '<span class="mono">' + esc(pane.key) + "</span>" +
          (note.namespace ? '<span class="pill accent mono">ns ' + esc(note.namespace) + "</span>" : "") +
          (note.content_sha256 ? '<span class="mono">sha ' + esc(note.content_sha256.slice(0, 8)) + "</span>" : "") +
          (check ? '<span>checked ' + esc(relTime(check.checked_at)) + " · " + check.duration_ms + "ms</span>" : "") +
        "</div>" +
        '<div class="seg-tabs">' +
          '<button class="seg-tab' + (pane.tab === "wiki" ? " active" : "") + '" data-pane-tab="wiki" data-pane-id="' + pane.id + '">Wiki</button>' +
          '<button class="seg-tab' + (pane.tab === "proof" ? " active" : "") + '" data-pane-tab="proof" data-pane-id="' + pane.id + '">Proof Tree (' + claims.length + ")</button>" +
          '<button class="seg-tab' + (pane.tab === "source" ? " active" : "") + '" data-pane-tab="source" data-pane-id="' + pane.id + '">Source</button>' +
          '<button class="seg-tab' + (pane.tab === "history" ? " active" : "") + '" data-pane-tab="history" data-pane-id="' + pane.id + '">History</button>' +
        "</div>" +
      "</div>";

    let contentHtml = "";

    if (pane.tab === "source") {
      contentHtml = renderCodeBlock(detail.source || "", {
        isBrief: !isMd,
        label: pane.key,
      });
    } else if (pane.tab === "history") {
      const hist = state.checksCache.get(pane.key);
      if (!hist) {
        ensureNoteChecks(pane);
        contentHtml = '<div class="skeleton"><span class="spinner"></span><span>Loading check history…</span></div>';
      } else if (hist.error) {
        contentHtml = '<div class="callout danger">' + esc(hist.error) + "</div>";
      } else if (hist.length === 0) {
        contentHtml = '<div class="muted">No checks recorded yet.</div>';
      } else {
        contentHtml =
          '<div class="history-list">' +
          hist.map((h) => (
            '<div class="history-item">' +
              '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
                verdictPill(h.verdict, h.verified_claims + "/" + h.total_claims) +
                '<span class="mono muted">sha ' + esc((h.note_sha256 || "").slice(0, 8)) + "</span>" +
              "</div>" +
              '<div class="muted mono">' +
                esc(new Date(h.checked_at).toLocaleString()) + " · " + h.duration_ms + "ms" +
              "</div>" +
            "</div>"
          )).join("") +
          "</div>";
      }
    } else if (pane.tab === "proof") {
      contentHtml =
        '<div class="section-heading">' +
          '<span>Proof Outliner (' + claims.length + " top-level claims)</span>" +
          '<span style="display:flex;gap:4px">' +
            '<button class="btn-outline" data-expand-all="' + pane.id + '" style="padding:2px 7px;font-size:11px">Expand all</button>' +
            '<button class="btn-outline" data-collapse-all="' + pane.id + '" style="padding:2px 7px;font-size:11px">Collapse</button>' +
          "</span>" +
        "</div>" +
        (claims.length === 0
          ? '<div class="muted">No checked claims in this note.</div>'
          : '<div class="outliner">' + claims.map((c) => renderClaimNode(c, paneIndex, 0)).join("") + "</div>") +
        (assumptions.length > 0
          ? '<div class="callout warn" style="margin-top:16px">' +
              '<div class="callout-title">Explicit Assumptions (' + assumptions.length + ")</div>" +
              '<ul style="margin:0;padding-left:18px">' +
              assumptions.map((a) => '<li style="margin:4px 0">' + esc(a) + "</li>").join("") +
              "</ul>" +
            "</div>"
          : "");
    } else {
      // Wiki default tab
      const parts = [];
      if (isMd && detail.source) {
        parts.push('<div class="prose">' + renderMarkdown(detail.source) + "</div>");
      }
      if (assumptions.length > 0) {
        parts.push(
          '<div class="callout warn">' +
            '<div class="callout-title">Explicit Assumptions (' + assumptions.length + ")</div>" +
            '<ul style="margin:0;padding-left:18px">' +
            assumptions.map((a) => '<li style="margin:4px 0">' + esc(a) + "</li>").join("") +
            "</ul>" +
          "</div>"
        );
      }
      if (claims.length > 0) {
        parts.push(
          '<div class="section-heading">' +
            '<span>Verified Claims &amp; Proofs (' + claims.length + ")</span>" +
            '<span style="display:flex;gap:4px">' +
              '<button class="btn-outline" data-expand-all="' + pane.id + '" style="padding:2px 7px;font-size:11px">Expand all</button>' +
              '<button class="btn-outline" data-collapse-all="' + pane.id + '" style="padding:2px 7px;font-size:11px">Collapse</button>' +
            "</span>" +
          "</div>" +
          '<div class="outliner">' + claims.map((c) => renderClaimNode(c, paneIndex, 0)).join("") + "</div>"
        );
      }

      // Roam-style Linked References Footer
      const related = findRelatedNotes(pane.key, edges);
      const witnessMetaMap = new Map(state.witnesses.map((w) => [w.uri, w]));
      parts.push(
        '<div class="backlinks-box">' +
          '<div class="section-heading" style="margin-top:0"><span>Cited Witnesses (' + edges.length + ")</span></div>" +
          (edges.length === 0
            ? '<div class="muted" style="font-size:13px">No external witnesses cited.</div>'
            : edges.map((uri) => {
                const wm = witnessMetaMap.get(uri);
                return (
                  '<div class="ref-card">' +
                    '<div class="ref-card-head">' +
                      '<button class="wiki-chip witness-chip" data-open-kind="witness" data-open-key="' + esc(uri) +
                      '" data-from-pane="' + paneIndex + '" title="' + esc(uri) + '">◈ ' + esc(uri) + "</button>" +
                      (wm ? '<span class="muted mono">' + esc(fmtBytes(wm.byte_length)) + "</span>" : '<span class="pill unk">unfetched</span>') +
                    "</div>" +
                    (wm ? '<div class="muted mono">' + esc(wm.content_type) + " · checked " + esc(relTime(wm.checked_at)) + "</div>" : "") +
                  "</div>"
                );
              }).join("")) +
          (related.length > 0
            ? '<div class="section-heading"><span>Related Notes (Shared Witnesses)</span></div>' +
              '<div style="display:flex;flex-wrap:wrap;gap:6px">' +
              related.map((rn) => (
                '<button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(rn.path) +
                '" data-from-pane="' + paneIndex + '"><span class="dot ' + verdictClass(rn.verdict) + '"></span> ' +
                esc(rn.path) + "</button>"
              )).join("") +
              "</div>"
            : "") +
        "</div>"
      );

      contentHtml = parts.join("");
    }

    return headerHtml + contentHtml;
  }

  /* ── Render Witness Pane ────────────────────────────────────────────── */

  function renderWitnessBody(pane, paneIndex) {
    if (pane.loading) {
      return '<div class="skeleton"><span class="spinner"></span><span>Loading witness &amp; backlinks…</span></div>';
    }
    if (pane.error) {
      return '<div class="callout danger"><div class="callout-title">Error</div><div>' + esc(pane.error) + "</div></div>";
    }
    const w = state.witnessCache.get(pane.key);
    if (!w) {
      return '<div class="skeleton"><span class="spinner"></span><span>Loading…</span></div>';
    }

    const isUrl = pane.key.startsWith("https://") || pane.key.startsWith("http://");
    const claims = w.about?.claims || [];
    const assumptions = w.about?.assumptions || [];
    const drifted = w.about?.drifted_notes || [];
    const citingNotes = w.citingNotes || [];

    const headerHtml =
      '<div class="doc-header">' +
        '<h1 class="doc-title" style="font-size:21px">' + esc(basename(pane.key) || pane.key) + "</h1>" +
        '<div class="doc-meta">' +
          '<span class="mono" style="word-break:break-all">' + esc(pane.key) + "</span>" +
          (isUrl ? '<a href="' + esc(safeHref(pane.key)) + '" target="_blank" rel="noopener noreferrer" class="pill accent">Open source ↗</a>' : "") +
        "</div>" +
        '<div class="doc-meta" style="margin-top:6px">' +
          (w.contentType ? '<span class="pill mono">' + esc(w.contentType) + "</span>" : "") +
          (w.byteLength ? '<span class="mono">' + esc(fmtBytes(w.byteLength)) + "</span>" : "") +
          (w.sha256 ? '<span class="mono">sha ' + esc(w.sha256.slice(0, 8)) + "</span>" : "") +
          (w.meta?.checked_at ? '<span>checked ' + esc(relTime(w.meta.checked_at)) + (isUrl ? " (5m TTL)" : "") + "</span>" : "") +
        "</div>" +
        '<div class="seg-tabs">' +
          '<button class="seg-tab' + (pane.tab === "split" ? " active" : "") + '" data-pane-tab="split" data-pane-id="' + pane.id + '">Backlinks &amp; Source</button>' +
          '<button class="seg-tab' + (pane.tab === "source" ? " active" : "") + '" data-pane-tab="source" data-pane-id="' + pane.id + '">Source Only</button>' +
          '<button class="seg-tab' + (pane.tab === "claims" ? " active" : "") + '" data-pane-tab="claims" data-pane-id="' + pane.id + '">Claims (' + claims.length + ")</button>" +
        "</div>" +
      "</div>";

    const backlinksHtml =
      '<div class="section-heading" style="margin-top:0"><span>Linked References (' + citingNotes.length + " notes · " + claims.length + " verified claims)</span></div>" +
      (citingNotes.length > 0
        ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px">' +
          citingNotes.map((n) => (
            '<button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(n.path) +
            '" data-from-pane="' + paneIndex + '"><span class="dot ' + verdictClass(n.verdict) + '"></span> ' +
            esc(n.path) + "</button>"
          )).join("") +
          "</div>"
        : '<div class="muted" style="margin-bottom:10px;font-size:13px">No notes currently cite this witness.</div>') +
      (drifted.length > 0
        ? '<div class="callout danger"><div class="callout-title">Drifted citing notes (' + drifted.length + ")</div>" +
          drifted.map((d) => (
            '<div style="margin:4px 0"><button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(d.path) +
            '" data-from-pane="' + paneIndex + '">▤ ' + esc(d.path) + "</button> " + verdictPill(d.verdict) + "</div>"
          )).join("") + "</div>"
        : "") +
      claims.map((cl) => (
        '<div class="ref-card">' +
          '<div style="display:flex;align-items:flex-start;gap:8px">' +
            '<span class="claim-status-icon ok" style="margin-top:2px">✓</span>' +
            '<div style="flex:1;min-width:0">' +
              '<div class="claim-text">' + esc(cl.text) + "</div>" +
              '<div class="claim-meta">' +
                '<button class="wiki-chip" data-open-kind="note" data-open-key="' + esc(cl.note_path) +
                '" data-from-pane="' + paneIndex + '">▤ ' + esc(cl.note_path) + "</button>" +
                (cl.oracle ? '<span class="conf-chip">' + Math.round(Number(cl.oracle.confidence) * 100) + "%</span>" : "") +
              "</div>" +
            "</div>" +
          "</div>" +
        "</div>"
      )).join("") +
      (assumptions.length > 0
        ? '<div class="callout warn"><div class="callout-title">Assumptions (' + assumptions.length + ")</div>" +
          assumptions.map((a) => '<div style="margin:4px 0;font-size:13px">' + esc(a.text) + ' <span class="muted mono">(' + esc(a.note_path) + ")</span></div>").join("") +
          "</div>"
        : "");

    let sourceHtml = "";
    if (w.blobMissing) {
      sourceHtml = '<div class="callout warn"><div class="callout-title">Witness blob not stored in R2</div><div>' + esc(w.blobError || "Not ingested yet.") + "</div></div>";
    } else if (w.imageUrl) {
      sourceHtml = '<div class="image-stage"><img src="' + esc(w.imageUrl) + '" alt="' + esc(pane.key) + '" /></div>';
    } else if (w.textPreview !== null) {
      sourceHtml =
        (w.truncated ? '<div class="callout warn">Showing first 200 KB of ' + esc(fmtBytes(w.byteLength)) + ".</div>" : "") +
        renderCodeBlock(w.textPreview, { label: basename(pane.key) || "witness" });
    } else {
      sourceHtml = '<div class="callout">Binary witness (' + esc(w.contentType) + ", " + esc(fmtBytes(w.byteLength)) + ").</div>";
    }

    if (pane.tab === "claims") return headerHtml + backlinksHtml;
    if (pane.tab === "source") return headerHtml + sourceHtml;
    return headerHtml + backlinksHtml + '<div class="section-heading"><span>Live Witness Content</span></div>' + sourceHtml;
  }

  /* ── Render Single Pane Shell ───────────────────────────────────────── */

  function paneTitle(pane) {
    if (pane.kind === "overview") return "Overview";
    if (pane.kind === "note") return basename(pane.key);
    return basename(pane.key) || shortUri(pane.key);
  }

  function renderPaneHtml(pane, index) {
    const bodyHtml =
      pane.kind === "overview" ? renderOverviewBody(index) :
      pane.kind === "note" ? renderNoteBody(pane, index) :
      renderWitnessBody(pane, index);

    const kindLabel = pane.kind === "overview" ? "SPACE" : pane.kind === "note" ? "NOTE" : "WITNESS";
    const crumb = pane.kind === "overview" ? state.space : pane.key;

    return (
      '<article class="pane" data-pane-id="' + pane.id + '">' +
        '<div class="pane-head">' +
          '<div class="pane-head-left">' +
            '<span class="pane-kind ' + pane.kind + '">' + kindLabel + "</span>" +
            '<span class="pane-crumb mono" title="' + esc(crumb) + '">' + esc(crumb) + "</span>" +
          "</div>" +
          '<div class="pane-head-actions">' +
            (pane.kind !== "overview" ? '<button class="icon-btn" data-refresh-pane="' + pane.id + '" title="Refresh live">↻</button>' : "") +
            '<button class="icon-btn" data-copy-pane-link="' + pane.id + '" title="Copy link to trail">⎘</button>' +
            (state.panes.length > 1 ? '<button class="icon-btn" data-close-pane="' + pane.id + '" title="Close pane">×</button>' : "") +
          "</div>" +
        "</div>" +
        '<div class="pane-body">' + bodyHtml + "</div>" +
      "</article>"
    );
  }

  function renderPane(pane) {
    const idx = state.panes.findIndex((p) => p.id === pane.id);
    if (idx < 0) return;
    const existing = document.querySelector('[data-pane-id="' + pane.id + '"]');
    if (!existing) {
      renderLineup();
      return;
    }
    const scrollTop = existing.querySelector(".pane-body")?.scrollTop || 0;
    const tmp = document.createElement("div");
    tmp.innerHTML = renderPaneHtml(pane, idx);
    const fresh = tmp.firstElementChild;
    existing.replaceWith(fresh);
    const body = fresh.querySelector(".pane-body");
    if (body && scrollTop) body.scrollTop = scrollTop;
    bindPaneEvents(fresh);
  }

  function renderLineup() {
    const lineup = $("lineup");
    lineup.classList.toggle("single-mode", state.singleMode);

    if (state.authLocked) {
      lineup.innerHTML =
        '<div class="center-card">' +
          '<h2>⊩ Unlock tether</h2>' +
          '<p>This tether instance requires a bearer <code>AUTH_TOKEN</code>. It is stored only in this browser tab\\'s <code>sessionStorage</code>.</p>' +
          '<form class="auth-form" id="auth-gate-form">' +
            '<input id="auth-gate-input" type="password" placeholder="Bearer AUTH_TOKEN" value="' + esc(state.token) + '" autofocus />' +
            '<button type="submit" class="btn-primary">Unlock</button>' +
          "</form>" +
        "</div>";
      const form = $("auth-gate-form");
      if (form) {
        form.addEventListener("submit", (e) => {
          e.preventDefault();
          const val = ($("auth-gate-input")?.value || "").trim();
          state.token = val;
          sessionStorage.setItem("tether_token", val);
          loadSpace(state.space, true);
        });
      }
      return;
    }

    lineup.innerHTML = state.panes.map((p, idx) => renderPaneHtml(p, idx)).join("");
    lineup.querySelectorAll(".pane").forEach(bindPaneEvents);
  }

  function bindPaneEvents(paneEl) {
    paneEl.querySelectorAll("[data-open-kind]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const kind = btn.getAttribute("data-open-kind");
        const key = btn.getAttribute("data-open-key") || "";
        const fromIdx = Number(btn.getAttribute("data-from-pane") ?? -1);
        openPane(kind, key, {
          fromPaneIndex: fromIdx,
          append: e.shiftKey || e.metaKey || e.ctrlKey,
        });
      });
    });

    paneEl.querySelectorAll("[data-pane-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-pane-id");
        const tab = btn.getAttribute("data-pane-tab");
        const pane = state.panes.find((p) => p.id === pid);
        if (!pane) return;
        pane.tab = tab;
        renderPane(pane);
      });
    });

    paneEl.querySelectorAll("[data-toggle-claim]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (btn.classList.contains("leaf")) return;
        const node = btn.closest(".claim-node");
        if (!node) return;
        const collapsed = node.classList.toggle("collapsed");
        btn.textContent = collapsed ? "▸" : "▾";
      });
    });

    paneEl.querySelectorAll("[data-expand-all]").forEach((btn) => {
      btn.addEventListener("click", () => {
        paneEl.querySelectorAll(".claim-node").forEach((n) => {
          n.classList.remove("collapsed");
          const t = n.querySelector(":scope > .claim-row > .claim-toggle:not(.leaf)");
          if (t) t.textContent = "▾";
        });
      });
    });

    paneEl.querySelectorAll("[data-collapse-all]").forEach((btn) => {
      btn.addEventListener("click", () => {
        paneEl.querySelectorAll(".claim-node").forEach((n) => {
          if (n.querySelector(":scope > .claim-children")) {
            n.classList.add("collapsed");
            const t = n.querySelector(":scope > .claim-row > .claim-toggle:not(.leaf)");
            if (t) t.textContent = "▸";
          }
        });
      });
    });

    paneEl.querySelectorAll("[data-close-pane]").forEach((btn) => {
      btn.addEventListener("click", () => closePane(btn.getAttribute("data-close-pane")));
    });

    paneEl.querySelectorAll("[data-refresh-pane]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pane = state.panes.find((p) => p.id === btn.getAttribute("data-refresh-pane"));
        if (pane) ensurePaneData(pane, true);
      });
    });

    paneEl.querySelectorAll("[data-copy-pane-link]").forEach((btn) => {
      btn.addEventListener("click", () => copyText(location.href, "Copied wiki link"));
    });

    paneEl.querySelectorAll("[data-copy-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const ta = document.getElementById(btn.getAttribute("data-copy-id"));
        if (ta) copyText(ta.value, "Copied source");
      });
    });

    paneEl.querySelectorAll("[data-copy-raw]").forEach((btn) => {
      btn.addEventListener("click", () => copyText(btn.getAttribute("data-copy-raw"), "Copied"));
    });

    const ovFilter = paneEl.querySelector("#overview-filter");
    if (ovFilter) {
      ovFilter.addEventListener("input", (e) => {
        state.overviewFilter = e.target.value;
        const pane = state.panes.find((p) => p.kind === "overview");
        if (pane) {
          const pos = e.target.selectionStart;
          renderPane(pane);
          const nextInput = document.getElementById("overview-filter");
          if (nextInput) {
            nextInput.focus();
            nextInput.setSelectionRange(pos, pos);
          }
        }
      });
    }
  }

  /* ── Render Sidebar (Notion Page Tree + Witnesses) ──────────────────── */

  function buildNoteTree(notes) {
    const root = { dirs: new Map(), files: [] };
    for (const n of notes) {
      const parts = n.path.split("/");
      let node = root;
      for (let i = 0; i < parts.length - 1; i++) {
        const seg = parts[i];
        if (!node.dirs.has(seg)) node.dirs.set(seg, { dirs: new Map(), files: [] });
        node = node.dirs.get(seg);
      }
      node.files.push(n);
    }
    return root;
  }

  function renderSidebarTree(node) {
    const openKeys = new Set(state.panes.filter((p) => p.kind === "note").map((p) => p.key));
    let html = "";
    const dirs = [...node.dirs.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [dir, child] of dirs) {
      html +=
        '<details class="tree-folder" open>' +
          '<summary><span class="tree-chevron">▸</span><span class="nav-label">' + esc(dir) + "</span></summary>" +
          '<div class="tree-children">' + renderSidebarTree(child) + "</div>" +
        "</details>";
    }
    for (const n of node.files) {
      const active = openKeys.has(n.path);
      const name = basename(n.path);
      html +=
        '<div class="nav-item' + (active ? " active" : "") + '" data-side-kind="note" data-side-key="' + esc(n.path) + '" role="button" tabindex="0">' +
          '<span class="dot ' + verdictClass(n.verdict) + '" title="' + esc(n.verdict || "unchecked") + '"></span>' +
          '<span class="nav-label" title="' + esc(n.path) + '">' + esc(name) + "</span>" +
          '<span class="nav-meta">' + (n.claim_count ?? 0) + "</span>" +
          '<button class="nav-split-btn" data-side-split="note" data-side-key="' + esc(n.path) + '" title="Open side-by-side">+</button>' +
        "</div>";
    }
    return html;
  }

  function renderSidebar() {
    $("sidebar").classList.toggle("collapsed", state.sidebarCollapsed);

    const overviewOpen = state.panes.some((p) => p.kind === "overview");
    const driftedCount = state.notes.filter((n) => n.drifted || n.verdict === "false").length;

    const wf = state.witnessFilter.trim().toLowerCase();
    const visibleWitnesses = state.witnesses.filter((w) => !wf || w.uri.toLowerCase().includes(wf));
    const openWitnessKeys = new Set(state.panes.filter((p) => p.kind === "witness").map((p) => p.key));

    const navEl = $("sidebar-nav");
    navEl.innerHTML =
      '<div class="nav-section">' +
        '<div class="nav-item' + (overviewOpen ? " active" : "") + '" data-side-kind="overview" data-side-key="" role="button" tabindex="0">' +
          '<span>⌂</span><span class="nav-label">Space Overview</span>' +
          (driftedCount > 0 ? '<span class="pill bad" style="padding:0 6px;font-size:10.5px">' + driftedCount + "</span>" : "") +
        "</div>" +
      "</div>" +
      '<div class="nav-section">' +
        '<div class="nav-section-head"><span>Pages (' + state.notes.length + ")</span></div>" +
        (state.notes.length === 0
          ? '<div class="muted" style="padding:4px 10px;font-size:12.5px">No notes yet</div>'
          : renderSidebarTree(buildNoteTree(state.notes))) +
      "</div>" +
      '<div class="nav-section">' +
        '<div class="nav-section-head"><span>Witnesses (' + state.witnesses.length + ")</span></div>" +
        (state.witnesses.length > 5
          ? '<input class="witness-filter-input" id="witness-filter" placeholder="Filter witnesses…" value="' + esc(state.witnessFilter) + '" />'
          : "") +
        (visibleWitnesses.length === 0
          ? '<div class="muted" style="padding:4px 10px;font-size:12.5px">No witnesses</div>'
          : visibleWitnesses.map((w) => {
              const active = openWitnessKeys.has(w.uri);
              const icon = w.content_type?.startsWith("image/") ? "▣" : w.uri.startsWith("https://") ? "🌐" : "◈";
              return (
                '<div class="nav-item' + (active ? " active" : "") + '" data-side-kind="witness" data-side-key="' + esc(w.uri) + '" role="button" tabindex="0">' +
                  '<span style="font-size:11px;opacity:0.75">' + icon + "</span>" +
                  '<span class="nav-label mono" style="font-size:12px" title="' + esc(w.uri) + '">' + esc(shortUri(w.uri)) + "</span>" +
                  '<button class="nav-split-btn" data-side-split="witness" data-side-key="' + esc(w.uri) + '" title="Open side-by-side">+</button>' +
                "</div>"
              );
            }).join("")) +
      "</div>";

    navEl.querySelectorAll("[data-side-split]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        openPane(btn.getAttribute("data-side-split"), btn.getAttribute("data-side-key") || "", { append: true });
      });
    });

    navEl.querySelectorAll("[data-side-kind]").forEach((row) => {
      const activate = (e) => {
        const kind = row.getAttribute("data-side-kind");
        const key = row.getAttribute("data-side-key") || "";
        openPane(kind, key, {
          append: e.shiftKey || e.metaKey || e.ctrlKey,
          replaceAll: !(e.shiftKey || e.metaKey || e.ctrlKey),
        });
        if (window.innerWidth < 820) {
          state.sidebarCollapsed = true;
          renderSidebar();
        }
      };
      row.addEventListener("click", activate);
      row.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") activate(e); });
    });

    const wfEl = $("witness-filter");
    if (wfEl) {
      wfEl.addEventListener("input", (e) => {
        state.witnessFilter = e.target.value;
        const pos = e.target.selectionStart;
        renderSidebar();
        const next = $("witness-filter");
        if (next) {
          next.focus();
          next.setSelectionRange(pos, pos);
        }
      });
    }

    const authBtn = $("btn-auth");
    if (authBtn) {
      authBtn.classList.toggle("hidden", !state.authEnabled && !state.token);
      authBtn.textContent = state.token ? "🔓 Auth" : "🔒 Unlock";
    }
  }

  /* ── Top Reading Trail Bar ──────────────────────────────────────────── */

  function renderTrail() {
    const trail = $("trail-list");
    trail.innerHTML = state.panes.map((p, idx) => {
      const sep = idx > 0 ? '<span class="trail-sep">›</span>' : "";
      const focused = p.id === state.focusedPaneId;
      const icon = p.kind === "overview" ? "⌂" : p.kind === "note" ? "▤" : "◈";
      return (
        sep +
        '<button class="trail-chip' + (focused ? " focused" : "") + '" data-focus-pane="' + p.id + '" title="' + esc(p.key || "Overview") + '">' +
          '<span>' + icon + " " + esc(paneTitle(p)) + "</span>" +
        "</button>"
      );
    }).join("");

    trail.querySelectorAll("[data-focus-pane]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.getAttribute("data-focus-pane");
        state.focusedPaneId = pid;
        renderTrail();
        scrollToPane(pid, true);
      });
    });

    const modeBtn = $("btn-layout");
    if (modeBtn) {
      modeBtn.textContent = state.singleMode ? "◫ Stack" : "▭ Focus";
      modeBtn.title = state.singleMode ? "Switch to Federated Wiki multi-pane lineup" : "Switch to single-pane focus mode";
    }
    const closeOthersBtn = $("btn-close-others");
    if (closeOthersBtn) {
      closeOthersBtn.classList.toggle("hidden", state.panes.length <= 1);
    }
  }

  function renderAll() {
    renderSidebar();
    renderTrail();
    renderLineup();
  }

  /* ── Command Palette (⌘K) ───────────────────────────────────────────── */

  function getCmdItems(query) {
    const q = query.trim().toLowerCase();
    const groups = [];

    const noteItems = state.notes
      .filter((n) => !q || n.path.toLowerCase().includes(q) || (n.namespace || "").toLowerCase().includes(q))
      .slice(0, 12)
      .map((n) => ({
        kind: "note",
        key: n.path,
        title: n.path,
        badge: n.verdict || "unchecked",
        icon: "▤",
      }));
    if (noteItems.length) groups.push({ label: "Pages", items: noteItems });

    const witnessItems = state.witnesses
      .filter((w) => !q || w.uri.toLowerCase().includes(q))
      .slice(0, 10)
      .map((w) => ({
        kind: "witness",
        key: w.uri,
        title: w.uri,
        badge: fmtBytes(w.byte_length),
        icon: "◈",
      }));
    if (witnessItems.length) groups.push({ label: "Witnesses", items: witnessItems });

    const claimItems = (state.about?.claims || [])
      .filter((cl) => q && (cl.text.toLowerCase().includes(q) || cl.note_path.toLowerCase().includes(q)))
      .slice(0, 8)
      .map((cl) => ({
        kind: "note",
        key: cl.note_path,
        title: cl.text,
        badge: basename(cl.note_path),
        icon: "✓",
      }));
    if (claimItems.length) groups.push({ label: "Verified Claims", items: claimItems });

    const actions = [
      { kind: "action", key: "overview", title: "Go to Space Overview", badge: state.space, icon: "⌂" },
      { kind: "action", key: "reload", title: "Reload space data", badge: "↻", icon: "↻" },
      { kind: "action", key: "theme", title: "Cycle theme (Auto / Light / Dark)", badge: "◐", icon: "◐" },
    ].filter((a) => !q || a.title.toLowerCase().includes(q));
    if (actions.length) groups.push({ label: "Actions", items: actions });

    return groups;
  }

  function openCmd() {
    state.cmdOpen = true;
    state.cmdQuery = "";
    state.cmdIndex = 0;
    $("cmd-backdrop").classList.remove("hidden");
    const inp = $("cmd-input");
    inp.value = "";
    renderCmdResults();
    inp.focus();
  }

  function closeCmd() {
    state.cmdOpen = false;
    $("cmd-backdrop").classList.add("hidden");
  }

  function executeCmdItem(item, append = false) {
    closeCmd();
    if (!item) return;
    if (item.kind === "action") {
      if (item.key === "overview") openPane("overview", "", { replaceAll: !append, append });
      if (item.key === "reload") loadSpace(state.space, true);
      if (item.key === "theme") cycleTheme();
      return;
    }
    openPane(item.kind, item.key, { append, replaceAll: !append });
  }

  function renderCmdResults() {
    const groups = getCmdItems(state.cmdQuery);
    const flat = groups.flatMap((g) => g.items);
    if (state.cmdIndex >= flat.length) state.cmdIndex = Math.max(0, flat.length - 1);

    const el = $("cmd-results");
    if (flat.length === 0) {
      el.innerHTML = '<div class="muted" style="padding:18px;text-align:center">No matches for "' + esc(state.cmdQuery) + '"</div>';
      return;
    }

    let running = 0;
    el.innerHTML = groups.map((g) => (
      '<div class="cmd-group-label">' + esc(g.label) + "</div>" +
      g.items.map((it) => {
        const idx = running++;
        return (
          '<button class="cmd-item' + (idx === state.cmdIndex ? " selected" : "") + '" data-cmd-idx="' + idx + '">' +
            '<span class="cmd-item-main"><span>' + it.icon + '</span><span class="cmd-item-title">' + esc(it.title) + "</span></span>" +
            '<span class="muted mono" style="font-size:11px">' + esc(it.badge || "") + "</span>" +
          "</button>"
        );
      }).join("")
    )).join("");

    el.querySelectorAll("[data-cmd-idx]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        const idx = Number(btn.getAttribute("data-cmd-idx"));
        executeCmdItem(flat[idx], e.shiftKey || e.metaKey || e.ctrlKey);
      });
    });
  }

  /* ── Global Wiring & Keyboard Shortcuts ─────────────────────────────── */

  $("btn-toggle-sidebar").addEventListener("click", () => {
    state.sidebarCollapsed = !state.sidebarCollapsed;
    renderSidebar();
  });

  $("btn-quick-find").addEventListener("click", openCmd);
  $("btn-theme").addEventListener("click", cycleTheme);
  $("btn-refresh-space").addEventListener("click", () => loadSpace(state.space, true));
  $("btn-layout").addEventListener("click", () => {
    state.singleMode = !state.singleMode;
    if (state.singleMode && state.panes.length > 1) {
      const keep = state.panes.find((p) => p.id === state.focusedPaneId) || state.panes[state.panes.length - 1];
      state.panes = [keep];
      syncUrl();
    }
    renderAll();
  });

  $("btn-close-others").addEventListener("click", () => {
    const keep = state.panes.find((p) => p.id === state.focusedPaneId) || state.panes[state.panes.length - 1];
    if (keep) {
      state.panes = [keep];
      cleanupUnusedBlobUrls();
      syncUrl();
      renderAll();
    }
  });

  $("btn-auth").addEventListener("click", () => {
    state.authLocked = !state.authLocked;
    renderLineup();
  });

  $("space-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const next = $("space-input").value.trim();
    if (next) loadSpace(next, false);
  });

  $("cmd-backdrop").addEventListener("click", (e) => {
    if (e.target === $("cmd-backdrop")) closeCmd();
  });

  $("cmd-input").addEventListener("input", (e) => {
    state.cmdQuery = e.target.value;
    state.cmdIndex = 0;
    renderCmdResults();
  });

  $("cmd-input").addEventListener("keydown", (e) => {
    const flat = getCmdItems(state.cmdQuery).flatMap((g) => g.items);
    if (e.key === "Escape") { closeCmd(); return; }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      state.cmdIndex = (state.cmdIndex + 1) % Math.max(1, flat.length);
      renderCmdResults();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      state.cmdIndex = (state.cmdIndex - 1 + Math.max(1, flat.length)) % Math.max(1, flat.length);
      renderCmdResults();
    } else if (e.key === "Enter") {
      e.preventDefault();
      executeCmdItem(flat[state.cmdIndex], e.shiftKey || e.metaKey || e.ctrlKey);
    }
  });

  document.addEventListener("keydown", (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      state.cmdOpen ? closeCmd() : openCmd();
      return;
    }
    if (e.key === "Escape" && state.cmdOpen) {
      closeCmd();
      return;
    }
    const tag = document.activeElement?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.key === "/") {
      e.preventDefault();
      openCmd();
    } else if (e.key === "[") {
      state.sidebarCollapsed = !state.sidebarCollapsed;
      renderSidebar();
    }
  });

  window.addEventListener("hashchange", () => {
    const parsed = parseHash(location.hash);
    state.panes = parsed.map((p) => makePane(p.kind, p.key));
    state.focusedPaneId = state.panes[state.panes.length - 1]?.id || null;
    renderAll();
    for (const p of state.panes) ensurePaneData(p);
  });

  /* ── Boot ───────────────────────────────────────────────────────────── */

  applyTheme(localStorage.getItem("tether_theme") || "auto");
  state.panes = parseHash(location.hash).map((p) => makePane(p.kind, p.key));
  state.focusedPaneId = state.panes[state.panes.length - 1]?.id || null;
  renderAll();

  fetch("/health")
    .then((r) => r.json())
    .then((h) => {
      state.authEnabled = Boolean(h.auth_enabled);
      state.engineModel = h.engine?.default_model || "";
      if (state.authEnabled && !state.token) {
        state.authLocked = true;
        renderAll();
      } else {
        loadSpace(state.space, true);
      }
    })
    .catch(() => loadSpace(state.space, true));
})();
`;
