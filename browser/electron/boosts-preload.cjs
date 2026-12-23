// Boosts' "Make this page…" panel, a session preload for every tab's main frame (electron/boosts.js).
// Opened from Ctrl+K or the page's right-click menu, drawn in a closed shadow root in the page's
// isolated world. You say what you want; the main process has the AI write the boost and shows it
// live on the page; Keep saves it for the site, Discard takes it away.
const { ipcRenderer } = require("electron");

if (window.top === window && /^https?:$/.test(location.protocol)) {
  const shadowMode = (() => { try { return ipcRenderer.sendSync("boosts:mode") === "open" ? "open" : "closed"; } catch { return "closed"; } })();
  // The browser's look right now: { day, solid } (electron/page-tools.js).
  const look = () => { try { return ipcRenderer.sendSync("pagetools:look") ?? {}; } catch { return {}; } };
  let host = null, root, panel, input, make, status, result, nameEl, codeEl, list, busy = false, pending = false;

  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter(Boolean)); return e; };
  const ghost = () => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 32 32"); s.classList.add("ghost");
    s.innerHTML = '<path fill="#ff4d6a" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"/><path fill="#fff" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/>'; return s; };

  function build() {
    host = document.createElement("gp-boost");
    host.style.cssText = "all: initial; position: fixed; top: 0; right: 0; z-index: 2147483647;";
    root = host.attachShadow({ mode: shadowMode });
    // A constructed sheet: pages' CSP can block <style> tags, not these.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      :host { all: initial; }
      * { box-sizing: border-box; font: 500 12.5px/1.35 "Segoe UI", system-ui, sans-serif; color: var(--ink); }
      /* A sheet of the browser's glass over the page: real frost, the rim and light of ui/liquid-glass.css written out,
         since a website can load nothing of the app's (and no lens: that needs a picture its policy may forbid). The glass
         is a plate of its own behind the words, so it can spring open and change height without squeezing them. */
      .panel { --ink: #f6f0f1; --soft: #d2c7ca; --hint: #c4b8bb; --warm: #ffb0bb; --ring: #ff7d90; --spin: rgba(255,255,255,.25); --hi: rgba(255,238,241,.88); --mid: rgba(255,238,241,.3); --lo: rgba(255,238,241,.09); --far: rgba(255,238,241,.63);
        --body: linear-gradient(180deg, rgba(255,238,241,.1), rgba(255,238,241,.025) 44%, rgba(255,238,241,.05)), rgba(23,11,14,.8); --frost: blur(20px) saturate(1.3) brightness(.86);
        --edge: inset 0 1.5px 2px -.5px rgba(255,238,241,.3), inset 0 -2px 3px -1px rgba(255,238,241,.13), inset 0 0 16px rgba(255,238,241,.05), 0 0 0 .5px rgba(0,0,0,.42), 0 2px 6px rgba(0,0,0,.28), 0 24px 54px -20px rgba(0,0,0,.75);
        --tile: linear-gradient(180deg, rgba(255,238,241,.1), rgba(255,238,241,.045)); --tile-hot: linear-gradient(180deg, rgba(255,238,241,.18), rgba(255,238,241,.09)); --lip: inset 0 1px 0 rgba(255,238,241,.22), inset 0 0 0 1px rgba(255,238,241,.085);
        --well: rgba(8,2,4,.34); --dent: inset 0 1px 3px rgba(0,0,0,.24), inset 0 0 0 1px rgba(255,238,241,.085); --typing: inset 0 1px 3px rgba(0,0,0,.24), inset 0 0 0 1px rgba(255,70,95,.8), 0 0 0 3px rgba(255,26,60,.2);
        position: fixed; top: 14px; right: 14px; width: 360px; padding: 14px; border-radius: 26px; isolation: isolate; }
      .panel.day { --ink: #1b0b0f; --soft: #4d3c41; --hint: #4d3c41; --warm: #a80f2c; --ring: #c40c2b; --spin: rgba(90,10,30,.2); --hi: #fff; --mid: rgba(255,255,255,.82); --lo: rgba(90,10,30,.14); --far: rgba(255,255,255,.72);
        --body: linear-gradient(180deg, rgba(255,255,255,.62), rgba(255,255,255,.3) 42%, rgba(255,255,255,.42)), rgba(251,248,248,.62); --frost: blur(20px) saturate(1.3) brightness(1.04);
        --edge: inset 0 1.5px 2px -.5px #fff, inset 0 -2px 3px -1px rgba(255,255,255,.7), inset 0 0 16px rgba(255,255,255,.34), 0 0 0 .5px rgba(90,10,30,.2), 0 2px 6px rgba(90,10,30,.1), 0 24px 54px -20px rgba(90,10,30,.5);
        --tile: linear-gradient(180deg, rgba(255,255,255,.78), rgba(255,255,255,.46)); --tile-hot: linear-gradient(180deg, rgba(255,255,255,.96), rgba(255,255,255,.7)); --lip: inset 0 1px 0 #fff, inset 0 0 0 1px rgba(90,10,30,.08);
        --well: rgba(90,10,30,.07); --dent: inset 0 1px 2px rgba(90,10,30,.1), inset 0 0 0 1px rgba(90,10,30,.08); --typing: inset 0 1px 2px rgba(90,10,30,.1), inset 0 0 0 1px rgba(196,12,43,.6), 0 0 0 3px rgba(224,16,47,.14); }
      .panel.solid { --frost: none; --body: linear-gradient(180deg, rgba(255,238,241,.07), rgba(255,238,241,.02) 44%, rgba(255,238,241,.035)), #170b0e; }
      .panel.day.solid { --body: linear-gradient(180deg, rgba(255,255,255,.8), rgba(255,255,255,.35)), #fbf8f8; }
      .glass { position: absolute; inset: 0; z-index: -1; border-radius: inherit; pointer-events: none; transform-origin: 100% 0;
        background: var(--body); backdrop-filter: var(--frost); box-shadow: var(--edge);
        animation: open .42s linear(0, .037, .127, .245, .371, .494, .607, .706, .788, .855, .907, .946, .975, .995, 1.008, 1.015, 1.019, 1.02, 1.019, 1.017, 1.015, 1.013, 1.01, 1.008, 1) backwards; }
      .glass::before { content: ""; position: absolute; inset: 0; padding: 1.2px; border-radius: inherit;
        background: linear-gradient(to bottom right, var(--hi), var(--mid) 16%, var(--lo) 40%, var(--lo) 62%, var(--mid) 84%, var(--far));
        mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0); }
      .panel > :not(.glass) { animation: ink .2s ease-out .1s backwards; }
      .panel > form { animation-delay: .14s; } .panel > .foot { animation-delay: .2s; }
      @keyframes open { from { transform: scale(.4, .14); } }
      @keyframes ink { from { opacity: 0; } }
      .panel.out { pointer-events: none; }
      .panel.out > .glass { animation: shut .17s cubic-bezier(.45, 0, .8, .35) both; }
      .panel.out > :not(.glass) { animation: dry .07s linear both; }
      @keyframes shut { to { transform: scale(.3, 0); } }
      @keyframes dry { to { opacity: 0; } }
      header { display: flex; align-items: center; gap: 8px; margin: 0 0 11px 6px; }
      header b { font-weight: 650; font-size: 13.5px; }
      header small { color: var(--soft); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ghost { width: 16px; height: 16px; flex: none; }
      button { all: unset; cursor: pointer; padding: 8px 13px; border-radius: 12px; white-space: nowrap; transition: background .16s, scale .3s;
        background: var(--tile); box-shadow: var(--lip); }
      button:hover { background: var(--tile-hot); }
      button:active:not([disabled]) { scale: .95; transition-duration: .1s; }
      button:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
      button.primary { font-weight: 600; color: #fff; background: linear-gradient(180deg, rgba(255,255,255,.26), rgba(255,255,255,.02) 44%, rgba(255,255,255,.1)), linear-gradient(160deg, #d00a26, #b00018);
        box-shadow: inset 0 1.5px 1.5px -.5px rgba(255,255,255,.75), inset 0 0 0 1px rgba(255,255,255,.14), 0 6px 18px -6px rgba(255,26,60,.7); }
      button.primary:hover { box-shadow: inset 0 1.5px 1.5px -.5px #fff, inset 0 0 0 1px rgba(255,255,255,.32), 0 6px 20px -5px rgba(255,26,60,.85); }
      button[disabled] { opacity: .5; cursor: default; }
      .x { padding: 3px 9px; font-size: 15px; border-radius: 10px; }
      .x:not(:hover) { background: none; box-shadow: none; }
      form { display: flex; gap: 7px; }
      input { all: unset; flex: 1; min-width: 0; padding: 9px 12px; border-radius: 12px; background: var(--well); box-shadow: var(--dent); }
      input::placeholder { color: var(--hint); }
      input:placeholder-shown { text-overflow: ellipsis; }
      input:focus { box-shadow: var(--typing); }
      .status { margin: 10px 6px 0; color: var(--soft); display: flex; align-items: center; gap: 8px; }
      .status:empty { display: none; }
      .status.err, .status.err span { color: var(--warm); }
      .result { margin-top: 11px; padding: 12px; border-radius: 14px; background: var(--tile); box-shadow: var(--lip); }
      .result[hidden], .list[hidden] { display: none; }
      .result .name { font-weight: 650; }
      .result small, .foot { display: block; margin-top: 3px; color: var(--soft); }
      .row { display: flex; gap: 6px; justify-content: flex-end; margin-top: 10px; }
      .foot { margin: 11px 6px 1px; }
      .foot a { color: var(--warm); cursor: pointer; text-decoration: none; }
      .foot a:hover { text-decoration: underline; }
      .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid var(--spin); border-top-color: var(--ring); animation: spin .8s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion: reduce) { .panel > * { animation: none !important; } button:active:not([disabled]) { scale: none; } }
    `);
    root.adoptedStyleSheets = [sheet];
    input = el("input", { id: "gpb-input", placeholder: "Make this page… (hide Shorts, wider, serif font)", autocomplete: "off", spellcheck: false });
    make = el("button", { id: "gpb-make", className: "primary", type: "submit", textContent: "Make it" });
    status = el("p", { className: "status", id: "gpb-status" });
    nameEl = el("div", { className: "name", id: "gpb-name" });
    codeEl = el("small");
    result = el("div", { className: "result", id: "gpb-result", hidden: true }, nameEl, codeEl,
      el("small", { textContent: "Not quite? Say what to change and press Make it again." }),
      el("div", { className: "row" },
        el("button", { id: "gpb-discard", textContent: "Discard", onclick: discard }),
        el("button", { id: "gpb-keep", className: "primary", textContent: "Keep", onclick: keep })));
    list = el("small", { className: "foot", id: "gpb-list" });
    const form = el("form", { onsubmit: (e) => { e.preventDefault(); generate(); } }, input, make);
    const glass = el("i", { className: "glass" });
    const { day, solid } = look();
    panel = el("div", { className: `panel${day ? " day" : ""}${solid ? " solid" : ""}` }, glass,
      el("header", {}, ghost(), el("b", { textContent: "Boost" }), el("small", { textContent: location.hostname.replace(/^www\./, "") }),
        el("button", { className: "x", title: "Close", textContent: "×", onclick: close })),
      form, status, result, list);
    // Keys typed here belong to the panel, not the page's shortcuts.
    panel.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") close(); });
    root.append(panel);
    document.documentElement.appendChild(host);
    // The result comes and goes: the glass flows to the new height, it doesn't jump there.
    let tall = panel.offsetHeight;
    new ResizeObserver(() => {
      const was = tall;
      tall = panel.offsetHeight;
      if (Math.abs(was - tall) < 2 || !tall || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      glass.animate([{ transformOrigin: "50% 0", transform: `scaleY(${was / tall})` }, { transformOrigin: "50% 0", transform: "none" }], { duration: 340, easing: "cubic-bezier(.3, 1.25, .5, 1)" });
    }).observe(panel);
  }

  const setStatus = (text, { spin = false, err = false } = {}) => {
    status.className = `status${err ? " err" : ""}`;
    status.replaceChildren(...(spin ? [el("i", { className: "spin" })] : []), text ? el("span", { textContent: text }) : "");
    if (!text) status.replaceChildren();
  };

  async function refreshList() {
    const info = await ipcRenderer.invoke("boosts:info").catch(() => null);
    const n = info?.boosts?.length ?? 0;
    list.replaceChildren(document.createTextNode(n ? `${n} boost${n === 1 ? "" : "s"} on this site (${info.boosts.filter((b) => b.enabled).length} on) · ` : "No boosts on this site yet · "),
      el("a", { textContent: "Manage boosts", onclick: () => ipcRenderer.send("boosts:manage") }));
  }

  async function generate() {
    const request = input.value.trim();
    if (!request || busy) return;
    busy = true; make.disabled = true;
    setStatus(pending ? "Changing it…" : "Writing your boost…", { spin: true });
    const r = await ipcRenderer.invoke("boosts:generate", { request }).catch((err) => ({ error: err.message }));
    busy = false; make.disabled = false;
    if (!r || r.error) { setStatus(r?.error ?? "That didn't work.", { err: true }); return; }
    pending = true;
    setStatus("");
    nameEl.textContent = r.name;
    const lines = (s) => (s.trim() ? s.trim().split("\n").length : 0);
    codeEl.textContent = `Showing it now · ${[lines(r.css) && `CSS, ${lines(r.css)} line${lines(r.css) === 1 ? "" : "s"}`, lines(r.js) && `JavaScript, ${lines(r.js)} line${lines(r.js) === 1 ? "" : "s"}`].filter(Boolean).join(" · ")}`;
    result.hidden = false;
    input.value = "";
    input.placeholder = "Change it… (bigger, also hide the sidebar)";
  }

  async function keep() {
    const r = await ipcRenderer.invoke("boosts:keep", {}).catch(() => null);
    pending = false;
    result.hidden = true;
    setStatus(r ? `Kept “${r.name}”. It runs every time you open this site.` : "There's nothing to keep.");
    input.placeholder = "Make this page… (hide Shorts, wider, serif font)";
    refreshList();
  }

  function discard() {
    if (pending) ipcRenderer.invoke("boosts:discard").catch(() => {});
    pending = false;
    result.hidden = true;
    setStatus("Discarded.");
    input.placeholder = "Make this page… (hide Shorts, wider, serif font)";
  }

  function close() {
    if (pending) ipcRenderer.invoke("boosts:discard").catch(() => {});
    pending = false;
    const gone = host;
    host = null;
    if (!gone) return;
    panel.classList.add("out"); // it draws back into the corner first
    setTimeout(() => gone.remove(), 170);
  }

  ipcRenderer.on("boosts:open", () => {
    if (!host || !host.isConnected) build();
    refreshList();
    setTimeout(() => input.focus(), 0);
  });
}
