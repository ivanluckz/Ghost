// Boosts' "Make this page…" panel, a session preload for every tab's main frame (electron/boosts.js).
// Opened from Ctrl+K or the page's right-click menu, drawn in a closed shadow root in the page's
// isolated world. You say what you want; the main process has the AI write the boost and shows it
// live on the page; Keep saves it for the site, Discard takes it away.
const { ipcRenderer } = require("electron");

if (window.top === window && /^https?:$/.test(location.protocol)) {
  const shadowMode = (() => { try { return ipcRenderer.sendSync("boosts:mode") === "open" ? "open" : "closed"; } catch { return "closed"; } })();
  let host = null, root, input, make, status, result, nameEl, codeEl, list, busy = false, pending = false;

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
      * { box-sizing: border-box; font: 500 12.5px/1.35 "Segoe UI", system-ui, sans-serif; color: #fff; }
      .panel { position: fixed; top: 14px; right: 14px; width: 360px; padding: 12px; border-radius: 16px;
        background: linear-gradient(160deg, rgba(40,10,18,.94), rgba(16,6,10,.96)); backdrop-filter: blur(16px) saturate(1.6);
        box-shadow: inset 0 1px 0 rgba(255,255,255,.18), inset 0 0 0 1px rgba(255,80,100,.28), 0 14px 40px rgba(0,0,0,.5);
        animation: in .18s cubic-bezier(.2,.9,.3,1.2) both; }
      @keyframes in { from { opacity: 0; transform: translateY(-6px) scale(.97); } }
      header { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
      header b { font-weight: 650; font-size: 13.5px; }
      header small { color: rgba(255,255,255,.55); flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .ghost { width: 16px; height: 16px; flex: none; }
      button { all: unset; cursor: pointer; padding: 7px 12px; border-radius: 10px; background: rgba(255,255,255,.1); white-space: nowrap; }
      button:hover { background: rgba(255,255,255,.16); }
      button.primary { background: linear-gradient(135deg, #ff4d6a, #d6143a); }
      button[disabled] { opacity: .5; cursor: default; }
      .x { padding: 2px 8px; font-size: 15px; background: none; }
      form { display: flex; gap: 6px; }
      input { all: unset; flex: 1; min-width: 0; padding: 8px 10px; border-radius: 10px; background: rgba(255,255,255,.08); box-shadow: inset 0 0 0 1px rgba(255,255,255,.12); }
      input:focus { box-shadow: inset 0 0 0 1px rgba(255,90,110,.7); }
      .status { margin: 8px 2px 0; color: rgba(255,255,255,.7); display: flex; align-items: center; gap: 8px; }
      .status:empty { display: none; }
      .status.err { color: #ff9aa8; }
      .result { margin-top: 10px; padding: 10px; border-radius: 12px; background: rgba(255,255,255,.06); }
      .result[hidden], .list[hidden] { display: none; }
      .result .name { font-weight: 650; }
      .result small, .foot { display: block; margin-top: 3px; color: rgba(255,255,255,.55); }
      .row { display: flex; gap: 6px; justify-content: flex-end; margin-top: 10px; }
      .foot { margin-top: 10px; }
      .foot a { color: #ff8a9c; cursor: pointer; text-decoration: none; }
      .spin { width: 12px; height: 12px; border-radius: 50%; border: 2px solid rgba(255,255,255,.25); border-top-color: #ff6a80; animation: spin .8s linear infinite; }
      @keyframes spin { to { transform: rotate(360deg); } }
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
    const panel = el("div", { className: "panel" },
      el("header", {}, ghost(), el("b", { textContent: "Boost" }), el("small", { textContent: location.hostname.replace(/^www\./, "") }),
        el("button", { className: "x", title: "Close", textContent: "×", onclick: close })),
      form, status, result, list);
    // Keys typed here belong to the panel, not the page's shortcuts.
    panel.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape") close(); });
    root.append(panel);
    document.documentElement.appendChild(host);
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
    host?.remove();
    host = null;
  }

  ipcRenderer.on("boosts:open", () => {
    if (!host || !host.isConnected) build();
    refreshList();
    setTimeout(() => input.focus(), 0);
  });
}
