// Page tools, a session preload for every tab's main frame (electron/page-tools.js). In the page's
// isolated world, drawn in a closed shadow root so pages can't see or restyle it:
//   a toolbar over selected text: Summarize, Explain, Ask, and Find cheaper when the selection has a
//   price in it.
// Only what you select or click is sent to the main process, which decides what to do with it.
const { ipcRenderer } = require("electron");

if (window.top === window && /^(https?|file):/.test(location.protocol)) {
  const shadowMode = (() => { try { return ipcRenderer.sendSync("pagetools:mode") === "open" ? "open" : "closed"; } catch { return "closed"; } })();
  let host, root, bar;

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
      .bar { position: fixed; pointer-events: auto; color: #fff; border-radius: 14px;
        background: linear-gradient(160deg, rgba(40,10,18,.92), rgba(16,6,10,.94)); backdrop-filter: blur(16px) saturate(1.6);
        box-shadow: inset 0 1px 0 rgba(255,255,255,.18), inset 0 0 0 1px rgba(255,80,100,.28), 0 12px 32px rgba(0,0,0,.45);
        animation: in .18s cubic-bezier(.2,.9,.3,1.2) both; }
      @keyframes in { from { opacity: 0; transform: translateY(6px) scale(.96); } }
      .bar { display: flex; align-items: center; gap: 2px; padding: 4px; }
      .bar button { all: unset; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 7px 9px; border-radius: 10px; white-space: nowrap; }
      .bar button:hover { background: rgba(255,255,255,.1); }
      .bar .ghost { width: 14px; height: 14px; }
    `);
    root.adoptedStyleSheets = [sheet];
    document.documentElement.appendChild(host);
  }
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
  const close = (n) => { n?.remove(); return null; };
  const ghost = () => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 32 32"); s.classList.add("ghost");
    s.innerHTML = '<path fill="#ff4d6a" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"/><path fill="#fff" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/>'; return s; };
  // Above the selection when there's room, else below it.
  const place = (node, rect) => {
    const w = node.offsetWidth, h = node.offsetHeight;
    node.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, rect.left + rect.width / 2 - w / 2))}px`;
    node.style.top = `${rect.top - h - 10 > 8 ? rect.top - h - 10 : Math.min(innerHeight - h - 8, rect.bottom + 10)}px`;
  };

  // ---------- The selection toolbar ----------
  const PRICE = /[$€£¥₹]\s?\d|\d[\d.,]*\s?(?:[$€£¥₹]|usd|eur|gbp)\b/i;
  function showBar() {
    const sel = getSelection();
    const text = sel?.toString().trim() ?? "";
    if (!sel || sel.isCollapsed || text.length < 2 || sel.anchorNode?.parentElement?.closest("input,textarea,[contenteditable],gp-page-tools")) { bar = close(bar); return; }
    ui();
    bar = close(bar);
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const btn = (label, onclick, ...pre) => el("button", { onclick: (e) => { e.preventDefault(); e.stopPropagation(); if (e.isTrusted) onclick(); } }, ...pre, label);
    const act = (action) => { ipcRenderer.send("pagetools:act", { action, text: text.slice(0, 4000), title: document.title }); bar = close(bar); };
    bar = el("div", { className: "bar" },
      btn("Summarize", () => act("summarize"), ghost()),
      btn("Explain", () => act("explain")),
      PRICE.test(text) ? btn("Find cheaper", () => act("cheaper")) : null,
      btn("Ask…", () => act("ask")));
    root.append(bar);
    place(bar, rect);
  }

  document.addEventListener("mouseup", (e) => { if (e.composedPath().includes(host)) return; setTimeout(showBar, 10); }, true);
  document.addEventListener("keyup", (e) => { if (e.shiftKey && e.key.startsWith("Arrow")) showBar(); }, true);
  document.addEventListener("mousedown", (e) => { if (!e.composedPath().includes(host)) bar = close(bar); }, true);
  addEventListener("scroll", () => { bar = close(bar); }, { passive: true, capture: true });
}
