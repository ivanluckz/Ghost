// "Add web panel" dialog (electron/panels.js PanelAddDialog): a URL field, the
// current tab, and a few popular sites. Picking one adds and opens the panel.
(() => {
  const bridge = window.panelAdd;
  const $ = (s) => document.querySelector(s);
  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter(Boolean)); return n; };
  const input = $("#url");
  const err = $("#err");
  const icons = new Map(); // url -> <span> holding the icon

  const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
  function tile(url, favicon, label) {
    const box = el("span", { className: "wpa-ic" });
    let hue = 0;
    for (const c of hostOf(url)) hue = (hue * 31 + c.charCodeAt(0)) % 360;
    const letter = el("span", { className: "fav fav-letter", textContent: (label || hostOf(url) || "?")[0].toUpperCase() });
    letter.style.setProperty("--fav-h", hue);
    box.append(letter);
    if (favicon) setIcon(box, favicon);
    icons.set(url, box);
    return box;
  }
  function setIcon(box, src) {
    const img = el("img", { src, alt: "" });
    img.onload = () => box.replaceChildren(img);
  }

  const pick = (url, title) => bridge.send("panelAdd:pick", { url, title });

  function render({ suggestions = [], current }) {
    icons.clear();
    const cur = $("#current");
    cur.hidden = !current;
    cur.replaceChildren();
    if (current) {
      const b = el("button", { className: "wpa-cur", type: "button" }, tile(current.url, current.favicon, current.title),
        el("span", { className: "wpa-cur-txt" }, el("b", { textContent: "This tab" }), el("span", { textContent: current.title || hostOf(current.url) })),
        el("span", { className: "wpa-cur-host", textContent: hostOf(current.url) }));
      b.onclick = () => pick(current.url, current.title);
      cur.append(b);
    }
    $("#sugg").replaceChildren(...suggestions.map((s) => {
      const b = el("button", { className: `wpa-sug${s.pinned ? " is-pinned" : ""}`, type: "button", role: "listitem", title: s.pinned ? `${s.title} is already a panel: open it` : `Add ${s.title}` },
        tile(s.url, null, s.title), el("span", { className: "wpa-sug-t", textContent: s.title }));
      b.onclick = () => pick(s.url, s.title);
      return b;
    }));
  }

  const field = window.GpOverlay.field(input);
  bridge.on("panelAdd:open", (data) => {
    window.applyLook?.(data.look);
    err.hidden = true;
    field.open();
    render(data);
    $("#scroll").scrollTop = 0;
    window.GpOverlay.open($("#card"), { from: { x: innerWidth / 2, y: 68 }, list: $("#scroll") }); // out of the address bar
    document.body.classList.add("is-open");
    input.focus();
  });
  // Main hides the view once the sheet has gone back into the bar.
  bridge.on("panelAdd:hide", () => { window.GpOverlay.shut($("#card")); field.shut(); document.body.classList.remove("is-open"); });
  bridge.on("panelAdd:icon", ({ url, icon }) => { const box = icons.get(url); if (box) setIcon(box, icon); });
  bridge.on("panelAdd:error", (msg) => { err.textContent = msg; err.hidden = false; input.focus(); });

  $("#card").addEventListener("submit", (e) => {
    e.preventDefault();
    if (input.value.trim()) pick(input.value.trim(), "");
  });
  input.addEventListener("input", () => { err.hidden = true; });
  $("#dim").addEventListener("mousedown", () => bridge.send("panelAdd:close"));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") bridge.send("panelAdd:close"); });
})();
