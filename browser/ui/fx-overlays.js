// Tab hover previews and the split-view divider (electron/overlays.js). Loaded after
// app.js and reuses its globals: $, el, ipc, body, icon, tabEls, tabList, pageRect.
(() => {
  // ---------- Tab previews ----------
  const strip = $("#tabs"); // the same list moves between the top strip and the vertical panel
  const SHOW_MS = 400;
  let hoverId = null;
  let shownId = null;
  let showTimer = null;
  let hideTimer = null;

  const idOf = (node) => { for (const [id, n] of tabEls) if (n === node) return id; return null; };

  function show(id, node) {
    if (!node.isConnected || node.classList.contains("is-leaving")) return;
    const r = node.getBoundingClientRect();
    shownId = id;
    ipc.send("preview:show", { id, rect: { x: r.x, y: r.y, width: r.width, height: r.height }, vertical: body.classList.contains("tabs-vertical") });
  }

  function hide(now = false) {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    hoverId = null;
    if (!shownId) return;
    const go = () => { shownId = null; ipc.send("preview:hide"); };
    // A short grace lets the pointer cross the gap to the next tab without a flicker.
    if (now) go(); else hideTimer = setTimeout(go, 90);
  }

  strip.addEventListener("mouseover", (e) => {
    const node = e.target.closest(".gp-tab");
    const id = node && idOf(node);
    if (!id) return hide();
    if (id === hoverId) return;
    hoverId = id;
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    // Once a card is up, moving along the strip switches it right away (like Chrome).
    showTimer = setTimeout(() => show(id, node), shownId ? 40 : SHOW_MS);
  });
  strip.addEventListener("mouseleave", () => hide());
  for (const ev of ["mousedown", "contextmenu", "wheel", "dragstart"]) strip.addEventListener(ev, () => hide(true), { passive: true });
  window.addEventListener("blur", () => hide(true));
  ipc.on("tabs", () => {
    // The hovered tab closed or the strip re-laid out under the pointer.
    if (shownId && !tabEls.get(shownId)?.isConnected) hide(true);
    // The card replaces the native tooltip, which would draw on top of it.
    for (const node of tabEls.values()) {
      if (!node.title) continue;
      node.setAttribute("aria-description", node.title);
      node.removeAttribute("title");
    }
  });

  // ---------- Split view ----------
  const divider = el("div", { className: "gp-split-div", role: "separator", ariaLabel: "Resize split view", ariaOrientation: "vertical" },
    el("i", { className: "gp-split-grip" }));
  const exit = el("button", { className: "gp-split-x", type: "button", title: "Close split view (Ctrl+Shift+\\)", ariaLabel: "Close split view" }, icon("x"));
  exit.dataset.lg = divider.firstElementChild.dataset.lg = "chip"; // glass (ui/liquid-glass.css)
  divider.append(exit);
  const ring = el("div", { className: "gp-split-ring", ariaHidden: "true" });
  document.body.append(ring, divider);
  let split = { on: false };

  function place(node, r) {
    Object.assign(node.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  }

  function renderSplit() {
    body.classList.toggle("is-split", !!split.on);
    const btn = $("#split-btn");
    if (btn) { btn.classList.toggle("is-on", !!split.on); btn.setAttribute("aria-pressed", String(!!split.on)); }
    // Tabs in a pair get a subtle mark, wherever the strip is.
    for (const t of tabList) tabEls.get(t.id)?.classList.toggle("is-split", !!t.split);
    if (!split.on) return;
    const [a, b] = split.rects;
    place(divider, { x: a.x + a.width, y: a.y, width: b.x - a.x - a.width, height: a.height });
    divider.setAttribute("aria-valuenow", String(Math.round(split.ratio * 100)));
    const f = split.rects[split.focused] ?? a;
    place(ring, { x: f.x - 3, y: f.y - 3, width: f.width + 6, height: f.height + 6 });
  }

  ipc.on("split:state", (s) => { split = s; renderSplit(); });
  ipc.on("tabs", renderSplit);

  // Dragging: the views follow the pointer, so it stays over the divider gap.
  let dragging = false;
  let frame = 0;
  let lastX = 0;
  divider.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest(".gp-split-x")) return;
    e.preventDefault();
    dragging = true;
    divider.setPointerCapture(e.pointerId);
    body.classList.add("is-split-dragging");
  });
  divider.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    lastX = e.clientX;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const r = pageRect.getBoundingClientRect();
      const gap = split.gap ?? 16;
      ipc.send("split:ratio", (lastX - r.left - gap / 2) / Math.max(1, r.width - gap));
    });
  });
  const stop = () => { dragging = false; body.classList.remove("is-split-dragging"); };
  divider.addEventListener("pointerup", stop);
  divider.addEventListener("lostpointercapture", stop);
  // Keyboard: arrows nudge the divider, Home/End go to the limits.
  divider.tabIndex = 0;
  divider.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -0.05, ArrowRight: 0.05 }[e.key];
    if (step) { e.preventDefault(); ipc.send("split:ratio", split.ratio + step); }
    if (e.key === "Home" || e.key === "End") { e.preventDefault(); ipc.send("split:ratio", e.key === "Home" ? 0.25 : 0.75); }
  });
  divider.addEventListener("dblclick", (e) => { if (!e.target.closest(".gp-split-x")) ipc.send("split:ratio", 0.5); });
  exit.onclick = () => ipc.send("split:exit");
  $("#split-btn")?.addEventListener("click", () => ipc.send("split:toggle"));
})();
