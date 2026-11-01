// Drop in the expanded island (electron/drop-ui.js islandState): the "To phone" and "Drop" tiles in
// Quick actions, and what came from the phone lately (rows in Live, with Open / Copy / Show in
// folder). Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const box = $("drop");
  if (!box) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const chip = (text, onclick, title = "") => el("button", { className: "ip-chip sm", type: "button", textContent: text, title, onclick });
  let sig = "", focus = null, last = null;

  // The two Quick actions tiles (island-panel.html): send this tab, and the Drop page.
  const send = $("drop-send"), page = $("drop-page");
  send.onclick = () => act("drop-send-tab");
  page.onclick = () => act("drop-page");

  function render(d) {
    last = d;
    send.hidden = page.hidden = !d;
    if (d) {
      page.querySelector("span").textContent = d.on && d.devices ? "Phones" : "Set up Drop";
      page.title = `${d.on ? (d.devices ? `${d.devices} phone${d.devices === 1 ? "" : "s"} paired` : "No phone paired yet") : "Drop is off"} · pairing and history (ghost://drop)`;
    }
    // Items that came from the phone lately: rows in the Live section.
    const incoming = d ? d.items.filter((x) => x.dir === "in").slice(0, 3) : [];
    box.hidden = !incoming.length;
    if (!incoming.length) { sig = ""; return; }
    const s = JSON.stringify([d.on, d.devices, incoming.map((x) => x.id), focus]);
    if (s === sig) return;
    sig = s;
    const head = el("div", { className: "ip-drop-head" }, el("p", { className: "ip-sub", textContent: "From your phone" }));
    const rows = incoming.map((x) => {
      const title = x.kind === "link" ? x.title || x.url : x.kind === "text" ? x.text : x.name;
      const btns = el("div", { className: "ip-drop-btns" },
        x.kind === "link" ? chip("Open", () => act("drop-open", x.id), "Open it in a new tab") : null,
        x.kind === "link" || x.kind === "text" ? chip("Copy", (e) => { act("drop-copy", x.id); e.target.textContent = "Copied"; }) : null,
        x.kind === "file" || x.kind === "image" ? chip("Show in folder", () => act("drop-show", x.id), "Show it in Downloads") : null);
      const row = el("div", { className: `ip-drop-item${`drop:${x.id}` === focus ? " is-focus" : ""}` },
        el("span", { className: "ip-ico", textContent: "↓" }),
        el("span", { className: "t" }, el("b", { textContent: title }), el("small", { textContent: `From ${x.device ?? "your phone"}` })), btns);
      row.dataset.id = x.id;
      return row;
    });
    box.replaceChildren(head, ...rows);
  }

  ov.on("island:state", (s) => {
    render(s?.drop);
    if (!box.hidden) $("quiet").hidden = true; // items from the phone are something to show
  });
  // Opened from an item popping in the pill.
  ov.on("island:focus-message", (id) => { if (String(id).startsWith("drop:")) { focus = id; sig = ""; render(last); } });
})();
