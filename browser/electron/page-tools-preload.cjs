// Page tools, a session preload for every tab's main frame (electron/page-tools.js). In the page's
// isolated world, drawn in a closed shadow root so pages can't see or restyle it:
//   - a toolbar over selected text: Highlight, Note, Summarize, Explain, Translate, Ask, and
//     Find cheaper when the selection has a price in it
//   - your highlights, put back on the page when you return to it (click one to edit or remove it)
//   - translating the whole page in place, with a pill to show the original again
// Only what you select or click is sent to the main process, which decides what to do with it.
const { ipcRenderer } = require("electron");

if (window.top === window && /^(https?|file):/.test(location.protocol)) {
  const COLORS = { yellow: "#ffe066", green: "#8ce99a", pink: "#ffa8c5", blue: "#a5d8ff" };
  const shadowMode = (() => { try { return ipcRenderer.sendSync("pagetools:mode") === "open" ? "open" : "closed"; } catch { return "closed"; } })();
  let host, root, bar, bubble, pill;

  function ui() {
    if (root) return;
    host = document.createElement("gp-page-tools");
    host.style.cssText = "all: initial; position: fixed; inset: 0 auto auto 0; z-index: 2147483646; pointer-events: none;";
    // Closed, so pages can't reach in (tests open it: GP_TEST_OPEN_SHADOW, see page-tools.js).
    root = host.attachShadow({ mode: shadowMode });
    // A constructed sheet: pages' CSP can block <style> tags, not these.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { all: initial; }
      * { box-sizing: border-box; font: 500 12.5px/1.2 "Segoe UI", system-ui, sans-serif; }
      .bar, .bubble, .pill { position: fixed; pointer-events: auto; color: #fff; border-radius: 14px;
        background: linear-gradient(160deg, rgba(40,10,18,.92), rgba(16,6,10,.94)); backdrop-filter: blur(16px) saturate(1.6);
        box-shadow: inset 0 1px 0 rgba(255,255,255,.18), inset 0 0 0 1px rgba(255,80,100,.28), 0 12px 32px rgba(0,0,0,.45);
        animation: in .18s cubic-bezier(.2,.9,.3,1.2) both; }
      @keyframes in { from { opacity: 0; transform: translateY(6px) scale(.96); } }
      .bar { display: flex; align-items: center; gap: 2px; padding: 4px; }
      .bar button { all: unset; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 10px; white-space: nowrap; }
      .bar button:hover { background: rgba(255,255,255,.1); }
      .bar .sep { width: 1px; align-self: stretch; margin: 4px 2px; background: rgba(255,255,255,.14); }
      .dot { width: 14px; height: 14px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0,0,0,.2); }
      .bar .ghost { width: 14px; height: 14px; }
      .bubble { max-width: 380px; padding: 12px 14px; line-height: 1.45; font-size: 13px; }
      .bubble b { display: block; font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #ff8a9c; margin-bottom: 6px; }
      .bubble textarea { all: unset; display: block; width: 320px; min-height: 64px; padding: 8px 10px; border-radius: 10px; background: rgba(255,255,255,.08); white-space: pre-wrap; }
      .bubble .row { display: flex; gap: 6px; justify-content: flex-end; margin-top: 8px; }
      .bubble button { all: unset; cursor: pointer; padding: 6px 12px; border-radius: 9px; background: rgba(255,255,255,.1); }
      .bubble button.primary { background: linear-gradient(135deg, #ff4d6a, #d6143a); }
      .pill { left: 50%; bottom: 18px; transform: translateX(-50%); display: flex; align-items: center; gap: 10px; padding: 7px 8px 7px 14px; border-radius: 999px; }
      .pill button { all: unset; cursor: pointer; padding: 5px 11px; border-radius: 999px; background: rgba(255,255,255,.1); }
      .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(255,255,255,.25); border-top-color: #ff6a80; animation: spin .8s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
    `);
    root.adoptedStyleSheets = [sheet];
    document.documentElement.appendChild(host);
  }
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
  const close = (n) => { n?.remove(); return null; };
  const ghost = () => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 32 32"); s.classList.add("ghost");
    s.innerHTML = '<path fill="#ff4d6a" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"/><path fill="#fff" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/>'; return s; };
  const place = (node, rect, above = true) => {
    const w = node.offsetWidth, h = node.offsetHeight;
    node.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, rect.left + rect.width / 2 - w / 2))}px`;
    node.style.top = `${above && rect.top - h - 10 > 8 ? rect.top - h - 10 : Math.min(innerHeight - h - 8, rect.bottom + 10)}px`;
  };

  // ---------- Highlights ----------
  const marks = new Map(); // id -> [mark elements]
  function wrapRange(range, h) {
    // Wrap each text node inside the range separately, so markup across elements stays intact.
    const walker = document.createTreeWalker(range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (range.intersectsNode(walker.currentNode) && walker.currentNode.nodeValue.trim()) nodes.push(walker.currentNode);
    const made = [];
    for (let node of nodes) {
      let start = node === range.startContainer ? range.startOffset : 0;
      let end = node === range.endContainer ? range.endOffset : node.nodeValue.length;
      if (end <= start) continue;
      if (start > 0) { node = node.splitText(start); end -= start; }
      if (end < node.nodeValue.length) node.splitText(end);
      const m = document.createElement("mark");
      m.dataset.gpHl = h.id;
      m.style.cssText = `background:${COLORS[h.color] ?? COLORS.yellow};color:#111;border-radius:3px;padding:0 1px;box-shadow:0 0 0 1px rgba(0,0,0,.06);cursor:pointer;${h.note ? "border-bottom:2px dotted #c2255c;" : ""}`;
      m.title = h.note || "Highlight · click to edit";
      node.parentNode.insertBefore(m, node);
      m.appendChild(node);
      made.push(m);
    }
    marks.set(h.id, made);
  }
  function unwrap(id) {
    for (const m of marks.get(id) ?? []) { const p = m.parentNode; if (!p) continue; while (m.firstChild) p.insertBefore(m.firstChild, m); m.remove(); p.normalize(); }
    marks.delete(id);
  }
  // Finds a saved highlight's text again (using the words around it to pick the right one).
  function findText(h) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const nodes = []; let all = "";
    while (walker.nextNode()) { const n = walker.currentNode; if (n.parentElement?.closest("script,style,noscript,gp-page-tools")) continue; nodes.push([n, all.length]); all += n.nodeValue; }
    let at = -1, from = 0, best = -1, bestScore = -1;
    while ((at = all.indexOf(h.text, from)) >= 0) {
      const score = (h.prefix && all.slice(Math.max(0, at - h.prefix.length), at) === h.prefix ? 2 : 0) + (h.suffix && all.slice(at + h.text.length, at + h.text.length + h.suffix.length) === h.suffix ? 1 : 0);
      if (score > bestScore) { bestScore = score; best = at; }
      from = at + 1;
    }
    if (best < 0) return null;
    const pos = (i) => { for (let k = nodes.length - 1; k >= 0; k--) if (nodes[k][1] <= i) return [nodes[k][0], i - nodes[k][1]]; return null; };
    const [sn, so] = pos(best), [en, eo] = pos(best + h.text.length);
    const r = document.createRange(); r.setStart(sn, so); r.setEnd(en, eo);
    return r;
  }
  async function restore() {
    const list = await ipcRenderer.invoke("pagetools:highlights").catch(() => []);
    for (const h of list ?? []) { if (marks.has(h.id)) continue; const r = findText(h); if (r) wrapRange(r, h); }
  }

  async function addHighlight(range, color, note = "") {
    const text = range.toString();
    const before = document.createRange(); before.setStart(document.body, 0); before.setEnd(range.startContainer, range.startOffset);
    const after = document.createRange(); after.setStart(range.endContainer, range.endOffset); after.setEndAfter(document.body.lastChild ?? document.body);
    const h = await ipcRenderer.invoke("pagetools:highlight", { text, prefix: before.toString().slice(-40), suffix: after.toString().slice(0, 40), color, note, title: document.title });
    if (h) wrapRange(range, h);
    getSelection()?.removeAllRanges();
    return h;
  }

  // ---------- The selection toolbar ----------
  const PRICE = /[$€£¥₹]\s?\d|\d[\d.,]*\s?(?:[$€£¥₹]|usd|eur|gbp)\b/i;
  function showBar() {
    const sel = getSelection();
    const text = sel?.toString().trim() ?? "";
    if (!sel || sel.isCollapsed || text.length < 2 || sel.anchorNode?.parentElement?.closest("input,textarea,[contenteditable],gp-page-tools")) { bar = close(bar); return; }
    ui();
    bar = close(bar);
    bubble = close(bubble);
    const range = sel.getRangeAt(0).cloneRange();
    const rect = range.getBoundingClientRect();
    const btn = (label, onclick, ...pre) => el("button", { onclick: (e) => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted) onclick(); } }, ...pre, label);
    const act = (action) => { ipcRenderer.send("pagetools:act", { action, text: text.slice(0, 4000), title: document.title }); bar = close(bar); };
    bar = el("div", { className: "bar" },
      ...Object.entries(COLORS).slice(0, 3).map(([c, v]) => btn("", () => { addHighlight(range, c); bar = close(bar); }, el("span", { className: "dot", style: `background:${v}`, title: `Highlight (${c})` }))),
      btn("Note", () => noteBubble(range, rect)),
      el("span", { className: "sep" }),
      btn("Summarize", () => act("summarize"), ghost()),
      btn("Explain", () => act("explain")),
      btn("Translate", () => translateSelection(text, rect)),
      PRICE.test(text) ? btn("Find cheaper", () => act("cheaper")) : null,
      btn("Ask…", () => act("ask")));
    root.append(bar);
    place(bar, rect);
  }
  function noteBubble(range, rect) {
    bar = close(bar);
    const ta = el("textarea", { placeholder: "Add a note…" });
    bubble = el("div", { className: "bubble" }, el("b", { textContent: "Note" }), ta,
      el("div", { className: "row" }, el("button", { textContent: "Cancel", onclick: () => (bubble = close(bubble)) }),
        el("button", { className: "primary", textContent: "Save", onclick: async () => { await addHighlight(range, "pink", ta.value); bubble = close(bubble); } })));
    root.append(bubble);
    place(bubble, rect, false);
    setTimeout(() => ta.focus(), 30);
  }
  async function translateSelection(text, rect) {
    bar = close(bar);
    bubble = el("div", { className: "bubble" }, el("b", { textContent: "Translation" }), el("div", { className: "spin" }));
    root.append(bubble); place(bubble, rect, false);
    const r = await ipcRenderer.invoke("pagetools:translate-text", { text: text.slice(0, 4000) }).catch((e) => ({ error: e.message }));
    if (!bubble) return;
    bubble.replaceChildren(el("b", { textContent: r?.lang ? `Translation · ${r.lang}` : "Translation" }), el("div", { textContent: r?.text ?? r?.error ?? "Couldn't translate that." }));
    place(bubble, rect, false);
  }
  // Clicking a highlight: edit its note, recolour or remove it.
  function editBubble(id, rect) {
    ipcRenderer.invoke("pagetools:highlights").then((list) => {
      const h = (list ?? []).find((x) => x.id === id);
      if (!h) return;
      ui(); bar = close(bar); bubble = close(bubble);
      const ta = el("textarea", { value: h.note, placeholder: "Add a note…" });
      bubble = el("div", { className: "bubble" }, el("b", { textContent: "Highlight" }), ta,
        el("div", { className: "row" },
          el("button", { textContent: "Remove", onclick: async () => { await ipcRenderer.invoke("pagetools:highlight-remove", id); unwrap(id); bubble = close(bubble); } }),
          el("button", { className: "primary", textContent: "Save", onclick: async () => { await ipcRenderer.invoke("pagetools:highlight-update", { id, note: ta.value }); for (const m of marks.get(id) ?? []) m.title = ta.value || "Highlight"; bubble = close(bubble); } })));
      root.append(bubble); place(bubble, rect, false);
    });
  }

  document.addEventListener("mouseup", (e) => { if (e.composedPath().includes(host)) return; setTimeout(showBar, 10); }, true);
  document.addEventListener("keyup", (e) => { if (e.shiftKey && e.key.startsWith("Arrow")) showBar(); }, true);
  document.addEventListener("mousedown", (e) => { if (!e.composedPath().includes(host)) { bar = close(bar); bubble = close(bubble); } }, true);
  document.addEventListener("click", (e) => {
    const m = e.target instanceof Element && e.target.closest("mark[data-gp-hl]");
    if (m && getSelection().isCollapsed) { e.preventDefault(); editBubble(m.dataset.gpHl, m.getBoundingClientRect()); }
  }, true);
  addEventListener("scroll", () => { bar = close(bar); }, { passive: true, capture: true });
  ipcRenderer.on("pagetools:highlights-changed", () => restore());
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => setTimeout(restore, 600));
  else setTimeout(restore, 600);

  // ---------- Translate the page ----------
  const originals = new Map(); // text node -> original text
  let translating = false;
  function textNodes() {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (!/\p{L}{2}/u.test(n.nodeValue) || n.parentElement?.closest("script,style,noscript,code,pre,kbd,samp,textarea,svg,math,gp-page-tools,[translate=no],.notranslate")
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    while (walker.nextNode()) out.push(walker.currentNode);
    return out;
  }
  function showPill(children) {
    ui();
    pill = close(pill);
    pill = el("div", { className: "pill" }, ...children);
    root.append(pill);
  }
  async function translatePage(lang) {
    if (translating) return;
    translating = true;
    const nodes = textNodes().filter((n) => !originals.has(n));
    const status = el("span", { textContent: `Translating to ${lang}…` });
    showPill([el("span", { className: "spin" }), status]);
    // Batches of about 3,000 characters, a few at a time; each fills in as it arrives.
    const batches = []; let cur = [], size = 0;
    for (const n of nodes) { cur.push(n); size += n.nodeValue.length; if (size > 3000 || cur.length >= 80) { batches.push(cur); cur = []; size = 0; } }
    if (cur.length) batches.push(cur);
    let done = 0, failed = 0;
    const work = async (batch) => {
      const r = await ipcRenderer.invoke("pagetools:translate-batch", { texts: batch.map((n) => n.nodeValue), lang }).catch(() => null);
      if (!Array.isArray(r?.texts) || r.texts.length !== batch.length) { failed++; return; }
      batch.forEach((n, i) => { if (typeof r.texts[i] !== "string" || !r.texts[i].trim()) return; originals.set(n, n.nodeValue);
        const lead = n.nodeValue.match(/^\s*/)[0], trail = n.nodeValue.match(/\s*$/)[0]; n.nodeValue = lead + r.texts[i].trim() + trail; });
      done++;
      status.textContent = `Translating to ${lang}… ${Math.round((done / batches.length) * 100)}%`;
    };
    const queue = batches.slice();
    await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await work(queue.shift()); }));
    translating = false;
    showPill([el("span", { textContent: failed && !done ? "Couldn't translate this page." : `Translated to ${lang}${failed ? " (partly)" : ""}` }),
      el("button", { textContent: "Show original", onclick: showOriginal }),
      el("button", { textContent: "✕", title: "Hide", onclick: () => (pill = close(pill)) })]);
  }
  function showOriginal() {
    for (const [n, t] of originals) n.nodeValue = t;
    originals.clear();
    pill = close(pill);
  }
  ipcRenderer.on("pagetools:translate-page", (_e, { lang }) => translatePage(lang));
  ipcRenderer.on("pagetools:show-original", showOriginal);
}
