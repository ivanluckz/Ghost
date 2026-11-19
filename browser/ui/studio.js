// ghost://studio's page (electron/studio.js serves it and answers its requests).
// Files tree, Monaco tabs, search, git, an xterm terminal, and "Ask Ghost" into the sidebar.
(() => {
  const B = window.STUDIO ?? {};
  const T = B.token;
  const $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
  if (B.theme === "day") document.documentElement.classList.add("theme-day");
  // The browser gradient (electron/browser-colours.js): its classes and tokens, mapped by fx-accent.css.
  for (const [k, v] of Object.entries(B.grad?.vars ?? {})) if (/^--gp[gf]-/.test(k)) document.documentElement.style.setProperty(k, v);
  for (const c of B.grad?.cls ?? []) if (/^(gp-grad|gp-follow|gpf-[a-z]+)$/.test(c)) document.documentElement.classList.add(c);

  // Every request: a POST to ghost://studio/<action> with the page's token.
  async function api(action, params = {}) {
    const body = new URLSearchParams({ t: T, ...Object.fromEntries(Object.entries(params).map(([k, v]) => [k, String(v ?? "")])) });
    const r = await fetch(`ghost://studio/${action}`, { method: "POST", body });
    const j = await r.json().catch(() => ({ error: "No answer from Studio." }));
    if (j.error) throw new Error(j.error);
    return j;
  }
  const status = (text, err = false) => { const s = $("#status-l"); s.textContent = text; s.className = err ? "err" : ""; };
  const fail = (e) => status(e.message ?? String(e), true);

  // ---------- Project ----------
  let project = { root: B.root, name: B.name, recent: B.recent ?? [] };
  function showProject() {
    $("#project-name").textContent = project.root ?? "Open a folder…";
    $("#project").title = project.root ? `${project.root} — click to open another folder` : "Open a project folder";
    $("#welcome").hidden = !!project.root;
    document.title = project.name ? `${project.name} · Studio` : "Studio";
    const rec = $("#recent");
    rec.replaceChildren(...(project.recent ?? []).filter((p) => p !== project.root).map((p) => el("li", { textContent: p, title: `Open ${p}`, onclick: () => openDir(p) })));
  }
  async function afterOpen(info) {
    if (!info || info.canceled) return;
    project = info;
    for (const p of [...open.keys()]) closeTab(p, true);
    for (const id of [...terms.keys()]) termKill(id);
    showProject();
    await loadTree();
    refreshGit();
    status(`Opened ${info.root}`);
  }
  // Opening a folder closes every editor tab: unsaved changes would be lost without a word, so ask first.
  const keepUnsaved = () => { const d = dirty(); return d.length > 0 && !confirm(`${d.length === 1 ? `${d[0]} has` : `${d.length} files have`} unsaved changes. Open another folder and drop them?`); };
  const pick = () => { if (keepUnsaved()) return; api("pick").then(afterOpen).catch(fail); };
  const openDir = (dir) => { if (keepUnsaved()) return; api("open", { dir }).then(afterOpen).catch(fail); };
  $("#project").onclick = pick;
  $("#welcome-open").onclick = pick;

  // ---------- Files tree ----------
  const expanded = new Set([""]);
  let gitMarks = new Map();
  async function renderDir(rel, ul) {
    let entries;
    try { ({ entries } = await api("list", { path: rel })); } catch (e) { fail(e); return; }
    ul.replaceChildren(...entries.map((e) => {
      const li = el("li", { role: "treeitem" });
      const row = el("div", { className: `st-row-item${e.heavy ? " is-heavy" : ""}`, title: e.path, tabIndex: -1 },
        el("span", { className: "ic", textContent: e.dir ? (expanded.has(e.path) ? "▾" : "▸") : "·" }), el("span", { textContent: e.name }));
      row.dataset.path = e.path;
      const mark = gitMarks.get(e.path);
      if (mark) row.append(el("span", { className: "gs", textContent: mark }));
      if (open.has(e.path)) row.classList.add("is-open");
      li.append(row);
      if (e.dir) {
        const sub = el("ul", { role: "group" });
        li.append(sub);
        if (expanded.has(e.path)) renderDir(e.path, sub);
        row.onclick = () => { if (expanded.has(e.path)) { expanded.delete(e.path); sub.replaceChildren(); } else { expanded.add(e.path); renderDir(e.path, sub); } row.firstChild.textContent = expanded.has(e.path) ? "▾" : "▸"; selectedDir = e.path; };
      } else {
        row.onclick = () => openFile(e.path);
      }
      row.oncontextmenu = (ev) => { ev.preventDefault(); menu(ev, e); };
      return li;
    }));
  }
  let selectedDir = "";
  const loadTree = () => (project.root ? renderDir("", $("#tree")) : ($("#tree").replaceChildren(), null));
  $("#refresh").onclick = () => { loadTree(); refreshGit(); };

  // A small name box (Electron pages have no window.prompt).
  function ask(label, value = "") {
    return new Promise((resolve) => {
      const d = el("dialog", { className: "st-dialog" });
      const input = el("input", { value, spellcheck: false, style: "width:100%;box-sizing:border-box;height:32px;margin:10px 0;padding:0 10px;border:0;border-radius:8px;background:var(--gp-glass-1);color:var(--gp-text-1);box-shadow:inset 0 0 0 1px var(--gp-line-2);font:13px var(--gp-mono)" });
      const form = el("form", { method: "dialog" }, el("h2", { textContent: label }), input,
        el("div", { className: "st-row" }, el("span", { className: "st-flex" }), el("button", { className: "st-btn", value: "cancel", textContent: "Cancel" }), el("button", { className: "st-btn pri", value: "ok", textContent: "OK" })));
      d.append(form);
      document.body.append(d);
      d.onclose = () => { resolve(d.returnValue === "ok" && input.value.trim() ? input.value.trim() : null); d.remove(); };
      d.showModal();
      input.focus(); input.select();
    });
  }
  function menu(ev, e) {
    document.querySelector(".st-menu")?.remove();
    const m = el("div", { className: "st-menu", style: `position:fixed;left:${ev.clientX}px;top:${ev.clientY}px;z-index:50;min-width:150px;padding:4px;border-radius:10px;background:var(--gp-glass-solid);box-shadow:inset 0 0 0 1px var(--gp-line-2),var(--gp-shadow-2)` });
    const item = (label, fn) => m.append(el("div", { className: "st-row-item", textContent: label, onclick: () => { m.remove(); fn(); } }));
    if (e.dir) { item("New file here", () => newItem(false, e.path)); item("New folder here", () => newItem(true, e.path)); }
    item("Rename…", async () => {
      const to = await ask(`Rename ${e.name}`, e.path);
      if (!to || to === e.path) return;
      try { await api("rename", { from: e.path, to }); if (open.has(e.path)) closeTab(e.path, true); loadTree(); refreshGit(); } catch (err) { fail(err); }
    });
    item("Move to trash", async () => {
      try { await api("delete", { path: e.path }); if (open.has(e.path)) closeTab(e.path, true); loadTree(); refreshGit(); status(`Moved ${e.path} to the trash`); } catch (err) { fail(err); }
    });
    item("Ask Ghost about it", () => askGhost(e.path));
    document.body.append(m);
    setTimeout(() => document.addEventListener("pointerdown", (x) => { if (!m.contains(x.target)) m.remove(); }, { once: true }), 0);
  }
  async function newItem(dir, base = selectedDir) {
    if (!project.root) return pick();
    const name = await ask(dir ? "New folder" : "New file", base ? `${base}/` : "");
    if (!name) return;
    try {
      const r = await api("create", { path: name, dir: dir ? 1 : 0 });
      const parent = r.path.split("/").slice(0, -1);
      for (let i = 1; i <= parent.length; i++) expanded.add(parent.slice(0, i).join("/"));
      await loadTree();
      if (!dir) openFile(r.path);
    } catch (e) { fail(e); }
  }
  $("#new-file").onclick = () => newItem(false);
  $("#new-folder").onclick = () => newItem(true);

  // ---------- Editor ----------
  let monaco = null, editor = null;
  const open = new Map(); // path → { model, saved (version id), mtime, tab }
  let current = null;
  const ready = new Promise((resolve) => {
    window.require.config({ paths: { vs: "ghost://studio/vs" } });
    window.require(["vs/editor/editor.main"], () => {
      monaco = window.monaco;
      const css = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
      monaco.editor.defineTheme("ghost", { base: B.theme === "day" ? "vs" : "vs-dark", inherit: true, rules: [],
        colors: { "editor.background": toHex(css("--gp-bg-0")) ?? (B.theme === "day" ? "#ffffff" : "#0d0d10"), "editorCursor.foreground": toHex(css("--gp-accent")) ?? "#ff3b47" } });
      editor = monaco.editor.create($("#editor"), { theme: "ghost", automaticLayout: true, fontFamily: css("--gp-mono") || "monospace", fontSize: 13, minimap: { enabled: true }, scrollBeyondLastLine: false, smoothScrolling: true, tabSize: 2, renderWhitespace: "selection", model: null });
      editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save());
      editor.onDidChangeCursorPosition((e) => { $("#status-r").textContent = current ? `${current} · Ln ${e.position.lineNumber}, Col ${e.position.column}` : ""; });
      resolve();
    }, (err) => { status(`The editor couldn't load: ${err?.message ?? err}`, true); });
  });
  function toHex(c) { // the kit's colours may be rgb()/oklch(); Monaco wants #rrggbb
    if (!c) return null;
    const x = el("i", { style: `color:${c}` }); document.body.append(x);
    const m = getComputedStyle(x).color.match(/\d+(\.\d+)?/g); x.remove();
    return m && m.length >= 3 ? `#${m.slice(0, 3).map((v) => Math.round(+v).toString(16).padStart(2, "0")).join("")}` : null;
  }

  async function openFile(path, line) {
    await ready;
    let f = open.get(path);
    if (!f) {
      let r;
      try { r = await api("read", { path }); } catch (e) { return fail(e); }
      if (r.binary || r.tooBig) return status(`${path} is ${r.binary ? "a binary file" : `too big to edit here (${Math.round(r.size / 1024)} kB)`}.`, true);
      const model = monaco.editor.createModel(r.text, undefined, monaco.Uri.from({ scheme: "file", path: `/${path}` }));
      const tab = el("button", { className: "st-tab", role: "tab", type: "button", title: path }, el("span", { textContent: path.split("/").pop() }));
      const x = el("i", { className: "x", textContent: "×", title: "Close" });
      x.onclick = (e) => { e.stopPropagation(); closeTab(path); };
      tab.append(x);
      tab.onclick = () => show(path);
      tab.onauxclick = (e) => { if (e.button === 1) closeTab(path); };
      $("#tabs").append(tab);
      f = { model, saved: model.getAlternativeVersionId(), mtime: r.mtime, tab };
      model.onDidChangeContent(() => tab.classList.toggle("is-dirty", model.getAlternativeVersionId() !== f.saved));
      open.set(path, f);
    }
    show(path);
    if (line) { editor.revealLineInCenter(line); editor.setPosition({ lineNumber: line, column: 1 }); }
    editor.focus();
  }
  const viewStates = new Map();
  function show(path) {
    const f = open.get(path);
    if (!f) return;
    if (current && open.has(current)) viewStates.set(current, editor.saveViewState());
    current = path;
    editor.setModel(f.model);
    if (viewStates.has(path)) editor.restoreViewState(viewStates.get(path));
    for (const [p, o] of open) o.tab.setAttribute("aria-selected", String(p === path));
    f.tab.scrollIntoView({ block: "nearest", inline: "nearest" });
    for (const r of document.querySelectorAll(".st-row-item")) r.classList.toggle("is-open", open.has(r.dataset.path));
    $("#status-r").textContent = path;
  }
  function closeTab(path, force = false) {
    const f = open.get(path);
    if (!f) return;
    if (!force && f.model.getAlternativeVersionId() !== f.saved && !f.confirmClose) {
      f.confirmClose = true; status(`${path} has unsaved changes: close it again to drop them, or Ctrl+S to save.`, true);
      setTimeout(() => (f.confirmClose = false), 4000);
      return;
    }
    f.tab.remove(); f.model.dispose(); open.delete(path); viewStates.delete(path);
    if (current === path) { current = null; const next = [...open.keys()].at(-1); if (next) show(next); else editor?.setModel(null); }
  }
  async function save() {
    if (!current) return;
    const f = open.get(current), path = current;
    try {
      const r = await api("write", { path, text: f.model.getValue() });
      f.saved = f.model.getAlternativeVersionId(); f.mtime = r.mtime;
      f.tab.classList.remove("is-dirty");
      status(`Saved ${path}`);
      refreshGit();
    } catch (e) { fail(e); }
  }
  // Coming back to the page: files changed outside (the agent, a terminal) reload unless edited here.
  async function recheck() {
    for (const [path, f] of open) {
      let r;
      try { r = await api("read", { path }); } catch { continue; }
      if (r.text == null || r.mtime === f.mtime) continue;
      if (f.model.getAlternativeVersionId() === f.saved) {
        f.model.pushEditOperations([], [{ range: f.model.getFullModelRange(), text: r.text }], () => null);
        f.saved = f.model.getAlternativeVersionId(); f.mtime = r.mtime; f.tab.classList.remove("is-dirty");
        status(`${path} changed on disk and was reloaded`);
      } else { f.mtime = r.mtime; status(`${path} changed on disk while you were editing it: saving keeps your version.`, true); }
    }
    if (project.root) { refreshGit(); }
  }
  window.addEventListener("focus", recheck);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) recheck(); });

  // ---------- Search ----------
  for (const b of document.querySelectorAll(".st-side-tabs button")) {
    b.onclick = () => {
      for (const x of document.querySelectorAll(".st-side-tabs button")) x.setAttribute("aria-selected", String(x === b));
      for (const p of ["files", "search", "git"]) $(`#pane-${p}`).hidden = p !== b.dataset.pane;
      if (b.dataset.pane === "search") $("#search-q").focus();
      if (b.dataset.pane === "git") refreshGit();
    };
  }
  $("#search-form").onsubmit = async (e) => {
    e.preventDefault();
    const q = $("#search-q").value.trim();
    if (!q) return;
    $("#search-note").textContent = "Searching…";
    try {
      const r = await api("search", { q });
      $("#search-note").textContent = r.hits.length ? `${r.hits.length}${r.truncated ? "+" : ""} matches in ${r.files} files` : `No matches in ${r.files} files`;
      $("#search-hits").replaceChildren(...r.hits.map((h) => el("li", { onclick: () => openFile(h.path, h.line) },
        el("span", { className: "p", textContent: `${h.path}:${h.line}` }), el("span", { className: "t", textContent: h.text.trim() }))));
    } catch (err) { $("#search-note").textContent = err.message; }
  };

  // ---------- Git ----------
  async function refreshGit() {
    if (!project.root) return;
    let g;
    try { g = await api("git"); } catch { return; }
    if (!g.repo) { $("#git-branch").textContent = "Not a git repository."; $("#git-files").replaceChildren(); gitMarks = new Map(); return; }
    $("#git-branch").textContent = `On ${g.branch} · ${g.files.length ? `${g.files.length} changed` : "nothing changed"}`;
    gitMarks = new Map(g.files.map((f) => [f.path, f.code]));
    $("#git-files").replaceChildren(...g.files.map((f) => el("li", { onclick: () => openFile(f.path), title: f.path },
      el("span", { className: "code", textContent: f.code }), el("span", { textContent: f.path }))));
    for (const r of document.querySelectorAll(".st-row-item")) {
      r.querySelector(".gs")?.remove();
      const m = gitMarks.get(r.dataset.path);
      if (m) r.append(el("span", { className: "gs", textContent: m }));
    }
  }

  // ---------- Terminal ----------
  const terms = new Map(); // id → { xterm, fit, since, alive }
  let activeTerm = null;
  async function termOpen() {
    if (!project.root) return status("Open a project first.", true);
    $("#term").hidden = false;
    $("#term-btn").setAttribute("aria-pressed", "true");
    if (activeTerm && terms.get(activeTerm)?.alive) { terms.get(activeTerm).xterm.focus(); return; }
    const box = $("#term-box");
    box.replaceChildren();
    const xterm = new window.Terminal({ fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--gp-mono").trim() || "monospace", fontSize: 13, cursorBlink: true, allowProposedApi: false,
      theme: { background: "#0b0b0d", foreground: "#e8e6e3", cursor: "#ff3b47", selectionBackground: "#ff3b4744" } });
    const fit = new window.FitAddon.FitAddon();
    xterm.loadAddon(fit);
    xterm.open(box);
    fit.fit();
    let r;
    try { r = await api("term-start", { cols: xterm.cols, rows: xterm.rows }); } catch (e) { xterm.write(`\r\n${e.message}\r\n`); return; }
    const t = { id: r.id, xterm, fit, since: 0, alive: true };
    terms.set(r.id, t);
    activeTerm = r.id;
    $("#term-note").textContent = project.name ?? "";
    let pending = "", timer = null;
    xterm.onData((d) => { pending += d; clearTimeout(timer); timer = setTimeout(() => { const data = pending; pending = ""; api("term-write", { id: t.id, data }).catch(() => {}); }, 8); });
    xterm.onResize(({ cols, rows }) => api("term-resize", { id: t.id, cols, rows }).catch(() => {}));
    (async function pump() {
      while (t.alive) {
        try {
          const o = await api("term-read", { id: t.id, since: t.since });
          if (o.data) xterm.write(o.data);
          t.since = o.seq;
          if (o.exited != null) { t.alive = false; break; }
        } catch { t.alive = false; break; }
      }
    })();
    xterm.focus();
  }
  function termKill(id) { const t = terms.get(id); if (!t) return; t.alive = false; api("term-kill", { id }).catch(() => {}); t.xterm.dispose(); terms.delete(id); if (activeTerm === id) activeTerm = null; }
  new ResizeObserver(() => { const t = terms.get(activeTerm); if (t && !$("#term").hidden) try { t.fit.fit(); } catch {} }).observe($("#term-box"));
  const termToggle = () => { if ($("#term").hidden) termOpen(); else { $("#term").hidden = true; $("#term-btn").setAttribute("aria-pressed", "false"); editor?.focus(); } };
  $("#term-btn").onclick = termToggle;
  $("#term-close").onclick = () => { if (activeTerm) termKill(activeTerm); $("#term").hidden = true; $("#term-btn").setAttribute("aria-pressed", "false"); };
  $("#term-new").onclick = () => { if (activeTerm) termKill(activeTerm); termOpen(); };

  // ---------- Ask Ghost ----------
  function askGhost(path = current) {
    if (!project.root) return status("Open a project first.", true);
    const sel = path === current && editor?.getSelection();
    const lines = sel && !sel.isEmpty() ? `${sel.startLineNumber}-${sel.endLineNumber}` : "";
    $("#ask-ctx").textContent = path ? `About ${path}${lines ? `, lines ${lines}` : ""} in ${project.name}` : `About the project ${project.name}`;
    const d = $("#ask");
    d.dataset.path = path ?? ""; d.dataset.sel = lines;
    $("#ask-q").value = "";
    d.showModal();
    $("#ask-q").focus();
  }
  $("#ask-btn").onclick = () => askGhost();
  $("#ask").onclose = async () => {
    const d = $("#ask");
    if (d.returnValue !== "go") return;
    const q = $("#ask-q").value.trim();
    if (!q) return;
    try { await api("ask", { q, path: d.dataset.path, sel: d.dataset.sel }); status("Asked Ghost-Prime: the answer is in the sidebar."); } catch (e) { fail(e); }
  };
  $("#ask-q").addEventListener("keydown", (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); $("#ask").close("go"); } });

  // ---------- Keys ----------
  document.addEventListener("keydown", (e) => {
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key === "s") { e.preventDefault(); save(); }
    else if (mod && e.key === "o" && !e.shiftKey) { e.preventDefault(); pick(); }
    else if (mod && e.key === "`") { e.preventDefault(); termToggle(); }
    else if (mod && e.key === "i" && !e.shiftKey) { e.preventDefault(); askGhost(); }
  }, true);

  showProject();
  if (project.root) { loadTree(); refreshGit(); }
  // The ghost CLI (electron/cli-setup.js): which files have unsaved changes, and "show this project and file".
  const dirty = () => [...open].filter(([, f]) => f.model.getAlternativeVersionId() !== f.saved).map(([p]) => p);
  async function sync({ file = null, line = null } = {}) {
    const info = await api("info").catch(() => null);
    if (info && info.root !== project.root) await afterOpen(info);
    if (file) openFile(file, line || undefined);
  }
  { const q = new URLSearchParams(location.search); if (q.get("file") && project.root) openFile(q.get("file"), Number(q.get("line")) || undefined); }
  window.__studio = { openFile, save, api, dirty, sync, get current() { return current; }, get open() { return [...open.keys()]; }, terms }; // tests, the CLI
})();
