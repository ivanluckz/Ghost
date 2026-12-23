// Page tools, a session preload for every tab's main frame (electron/page-tools.js). In the page's
// isolated world, drawn in a closed shadow root so pages can't see or restyle it:
//   a toolbar over selected text: Summarize, Explain, Ask, and Find cheaper when the selection has a
//   price in it.
// Only what you select or click is sent to the main process, which decides what to do with it.
const { ipcRenderer } = require("electron");

if (window.top === window && /^(https?|file):/.test(location.protocol)) {
  const shadowMode = (() => { try { return ipcRenderer.sendSync("pagetools:mode") === "open" ? "open" : "closed"; } catch { return "closed"; } })();
  // The browser's look right now: { day, solid } (electron/page-tools.js).
  const look = () => { try { return ipcRenderer.sendSync("pagetools:look") ?? {}; } catch { return {}; } };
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
      /* A piece of the browser's glass over the page: real frost, the rim and light of ui/liquid-glass.css written out,
         since a website can load nothing of the app's (and no lens: that needs a picture its policy may forbid). The glass
         is a plate of its own behind the words, so it can spring open out of the selection without squeezing them. */
      .bar { --ink: #f6f0f1; --hot: rgba(255,238,241,.15); --lip: rgba(255,238,241,.24); --ring: #ff7d90; --hi: rgba(255,238,241,.88); --mid: rgba(255,238,241,.3); --lo: rgba(255,238,241,.09); --far: rgba(255,238,241,.63);
        --body: linear-gradient(180deg, rgba(255,238,241,.1), rgba(255,238,241,.025) 44%, rgba(255,238,241,.05)), rgba(23,11,14,.68); --frost: blur(14px) saturate(1.3) brightness(.86);
        --edge: inset 0 1.5px 2px -.5px rgba(255,238,241,.3), inset 0 -2px 3px -1px rgba(255,238,241,.13), inset 0 0 16px rgba(255,238,241,.05), 0 0 0 .5px rgba(0,0,0,.42), 0 2px 6px rgba(0,0,0,.28), 0 14px 30px -12px rgba(0,0,0,.6);
        position: fixed; pointer-events: auto; color: var(--ink); border-radius: 17px; isolation: isolate; display: flex; align-items: center; gap: 2px; padding: 5px; }
      .bar.day { --ink: #1b0b0f; --hot: rgba(255,255,255,.72); --lip: #fff; --ring: #c40c2b; --hi: #fff; --mid: rgba(255,255,255,.82); --lo: rgba(90,10,30,.14); --far: rgba(255,255,255,.72);
        --body: linear-gradient(180deg, rgba(255,255,255,.62), rgba(255,255,255,.3) 42%, rgba(255,255,255,.42)), rgba(251,248,248,.6); --frost: blur(14px) saturate(1.3) brightness(1.04);
        --edge: inset 0 1.5px 2px -.5px #fff, inset 0 -2px 3px -1px rgba(255,255,255,.7), inset 0 0 16px rgba(255,255,255,.34), 0 0 0 .5px rgba(90,10,30,.2), 0 2px 6px rgba(90,10,30,.1), 0 14px 30px -12px rgba(90,10,30,.4); }
      .bar.solid { --frost: none; --body: linear-gradient(180deg, rgba(255,238,241,.07), rgba(255,238,241,.02) 44%, rgba(255,238,241,.035)), #170b0e; }
      .bar.day.solid { --body: linear-gradient(180deg, rgba(255,255,255,.8), rgba(255,255,255,.35)), #fbf8f8; }
      .glass { position: absolute; inset: 0; z-index: -1; border-radius: inherit; pointer-events: none; transform-origin: var(--from, 50% 100%);
        background: var(--body); backdrop-filter: var(--frost); box-shadow: var(--edge);
        animation: open .42s linear(0, .037, .127, .245, .371, .494, .607, .706, .788, .855, .907, .946, .975, .995, 1.008, 1.015, 1.019, 1.02, 1.019, 1.017, 1.015, 1.013, 1.01, 1.008, 1) backwards; }
      .glass::before { content: ""; position: absolute; inset: 0; padding: 1.2px; border-radius: inherit;
        background: linear-gradient(to bottom right, var(--hi), var(--mid) 16%, var(--lo) 40%, var(--lo) 62%, var(--mid) 84%, var(--far));
        mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
      .bar > button { animation: ink .2s ease-out .08s backwards; }
      @keyframes open { from { transform: scale(.34, .5); } }
      @keyframes ink { from { opacity: 0; } }
      .bar button { all: unset; cursor: pointer; display: flex; align-items: center; gap: 6px; padding: 7px 10px; border-radius: 12px; white-space: nowrap; transition: background .16s, scale .3s; }
      .bar button:hover { background: var(--hot); box-shadow: inset 0 1px 0 var(--lip); }
      .bar button:active { scale: .95; transition-duration: .1s; }
      .bar button:focus-visible { outline: 2px solid var(--ring); }
      .bar .ghost { width: 14px; height: 14px; }
      @media (prefers-reduced-motion: reduce) { .glass, .bar > button { animation: none; } .bar button:active { scale: none; } }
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
    const above = rect.top - h - 10 > 8;
    node.style.top = `${above ? rect.top - h - 10 : Math.min(innerHeight - h - 8, rect.bottom + 10)}px`;
    node.style.setProperty("--from", `${Math.round(Math.min(Math.max(rect.left + rect.width / 2 - parseFloat(node.style.left), 0), w))}px ${above ? "100%" : "0"}`); // the glass comes out of the selection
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
    const { day, solid } = look();
    bar = el("div", { className: `bar${day ? " day" : ""}${solid ? " solid" : ""}` }, el("i", { className: "glass" }),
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
