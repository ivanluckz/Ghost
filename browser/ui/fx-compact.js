// Auto-hide (ui/fx-compact.css): the bars, the tab panel and the sidebar slide away and the page keeps
// the whole window. Pointing at an edge slides that part back in OVER the page; it never resizes it.
//
// Pages are native views drawn above the window's UI, so nothing can simply float over one. Like tab
// peek (ui/fx-peek.js): main.js takes a still of the page, this script shows it exactly where the page
// is, and only then is the live page hidden and the part slides in over the still. When the last part
// has slid out, the live page comes back under the still and the still goes. Clicking a tab shows it
// live at once. Ctrl+Shift+F, the pin button in the address bar, or Settings: show all (no auto-hide).
// Uses app.js's globals: $, ipc, body.
(() => {
  const PARTS = {
    top: { panels: () => [document.querySelector(".gp-tabs"), document.querySelector(".gp-toolbar")] },
    left: { panels: () => [document.getElementById("vtabs")] },
    right: { panels: () => [document.querySelector(".gp-sbslot")] },
  };
  const LEAVE_MS = 550;
  const INTENT_MS = 160;
  const SLIDE_MS = 240; // matches the CSS transition
  const timers = {};
  let on = false;
  let state = "closed"; // closed | asking | open | closing
  let want = new Set(); // parts asked for while the still is on its way
  let seq = 0, closeTimer = null, activeId = null, activeAtOpen = null;
  let pointer = { x: -1, y: -1 };
  const still = () => window.gpMotion?.still?.() ?? body.classList.contains("gp-rm");
  const frames = (n, fn) => (n ? requestAnimationFrame(() => frames(n - 1, fn)) : fn());

  for (const side of Object.keys(PARTS)) {
    const hot = document.createElement("div");
    hot.className = `ah-hot ah-hot-${side}`;
    hot.setAttribute("aria-hidden", "true");
    // Hover intent: brushing the edge on the way to a scrollbar doesn't freeze the page.
    let t = null;
    hot.addEventListener("mouseenter", () => { clearTimeout(t); t = setTimeout(() => reveal(side), INTENT_MS); });
    hot.addEventListener("mouseleave", () => clearTimeout(t));
    document.body.append(hot);
  }
  const shotsLayer = document.createElement("div");
  shotsLayer.className = "ah-shots";
  shotsLayer.setAttribute("aria-hidden", "true");
  const topBg = document.createElement("div"); // glass behind the title bar and address bar
  topBg.className = "ah-topbg";
  topBg.dataset.lg = "sheet";
  topBg.setAttribute("aria-hidden", "true");
  document.body.append(shotsLayer, topBg);

  const shown = (side) => body.classList.contains(`ah-${side}`);
  const anyShown = () => Object.keys(PARTS).some(shown);

  function reveal(side) {
    if (!on) return;
    clearTimeout(timers[side]); timers[side] = null;
    if (side === "left" && !body.classList.contains("tabs-vertical")) return;
    if (side === "right" && body.classList.contains("sb-closed")) return;
    if (state === "open") { body.classList.add(`ah-${side}`); return; }
    if (state === "closing") { clearTimeout(closeTimer); state = "open"; body.classList.add(`ah-${side}`); return; }
    want.add(side);
    if (state === "asking") return;
    state = "asking";
    activeAtOpen = activeId;
    seq++;
    ipc.send("ah:cover", true);
  }
  ipc.on("ah:cover-shots", ({ seq: s, shots } = {}) => {
    if (state !== "asking") return;
    if (!shots) { // full screen and the like: nothing to slide over
      state = "closed"; want.clear(); ipc.send("ah:cover", false); return;
    }
    shotsLayer.replaceChildren(...shots.filter((x) => x.src).map(({ rect, src }) => {
      const img = new Image();
      img.src = src; img.alt = "";
      Object.assign(img.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.width}px`, height: `${rect.height}px` });
      return img;
    }));
    Promise.all([...shotsLayer.querySelectorAll("img")].map((i) => i.decode().catch(() => {}))).then(() => frames(2, () => {
      if (state !== "asking") return;
      ipc.send("ah:cover-ready", s);
      state = "open";
      for (const side of want) body.classList.add(`ah-${side}`);
      want.clear();
      for (const side of Object.keys(PARTS)) if (shown(side)) hideSoon(side); // stays while the pointer is on it
    }));
  });

  // The last part slid out: the live page comes back under the still, then the still goes.
  function closeAll(now = false) {
    clearTimeout(closeTimer);
    for (const side of Object.keys(PARTS)) { clearTimeout(timers[side]); body.classList.remove(`ah-${side}`); }
    want.clear();
    if (state === "closed") return;
    if (state === "asking" || now) { state = "closed"; ipc.send("ah:cover", false); frames(2, () => { if (state === "closed") shotsLayer.replaceChildren(); }); return; }
    state = "closing";
    closeTimer = setTimeout(() => {
      if (state !== "closing") return;
      state = "closed";
      ipc.send("ah:cover", false);
      if (!typing()) ipc.send("ah:focus-page");
      frames(3, () => { if (state === "closed") shotsLayer.replaceChildren(); });
    }, still() ? 0 : SLIDE_MS);
  }

  // A click on the still of the page (outside the parts): everything goes at once and the click is
  // sent on to the live page, so it is never lost. The page also gets the keyboard back.
  const inPart = (el) => !!el?.closest?.(".gp-tabs, .gp-toolbar, #vtabs, .gp-sbslot, .ah-topbg, .ah-hot, .gp-menu, .gp-omni-pop, #omni-pop, .gp-wpstrip, .gp-wppanel");
  const onStill = (x, y) => [...shotsLayer.querySelectorAll("img")].some((i) => { const r = i.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; });
  document.addEventListener("pointerdown", (e) => {
    if (!on || state === "closed" || inPart(e.target) || !onStill(e.clientX, e.clientY)) return;
    e.preventDefault(); e.stopPropagation();
    closeAll(true);
    ipc.send("ah:click", { x: e.clientX, y: e.clientY, button: ["left", "middle", "right"][e.button] ?? "left" });
  }, true);
  const typing = () => { const a = document.activeElement; return !!a && a !== document.body && (a.matches("input, textarea, [contenteditable=''], [contenteditable='true']") || inPart(a)); };

  // Stays out while the pointer is on it, focus is inside it, or (sidebar) the agent needs the user.
  // By pointer position, not :hover: hiding the page view makes Chromium think the pointer left.
  // On a part means on the place where it is when it's out. It may still be on its way there: asked for where it is now,
  // it would count as left until its first frame is drawn. On a slow computer that takes longer than LEAVE_MS, and it
  // closed again, opened again, and so on.
  const place = (p) => { const r = p.getBoundingClientRect(), t = new DOMMatrixReadOnly(getComputedStyle(p).transform); return new DOMRect(r.x - t.e, r.y - t.f, r.width, r.height); };
  // The strip that brings it out counts as well where the pointer can't go any further: thrown against the edge of a
  // maximised window it rests at 0, beside the panel and not on it.
  let full = false;
  ipc.on("win:state", (w) => { full = !!w.fullscreen; });
  const flush = () => full || body.classList.contains("is-maximized");
  const atEdge = (side, x, y) => flush() && x >= 0 && y >= 0 && (side === "top" ? y < 8 : side === "left" ? x < 8 : x >= innerWidth - 8);
  const near = (side, x = pointer.x, y = pointer.y) => atEdge(side, x, y) || PARTS[side].panels().filter(Boolean).some((p) => {
    const r = place(p);
    return r.width && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8;
  });
  const busy = (side) => {
    const panels = PARTS[side].panels().filter(Boolean);
    if (near(side)) return true;
    if (panels.some((p) => p.contains(document.activeElement) && document.activeElement !== document.body && document.hasFocus())) return true;
    if (side === "top" && document.querySelector(".gp-omni-pop:not([hidden]), #omni-pop:not([hidden])")) return true;
    if (side === "top" && document.querySelector(".gp-toolbar .gp-menu:not([hidden]), .gp-tabs .gp-menu:not([hidden])")) return true;
    if (side === "right" && document.querySelector("#log .gp-approve:not([data-resolved]), #log .gp-ask:not([data-resolved])")) return true;
    return false;
  };
  function hideSoon(side) {
    clearTimeout(timers[side]);
    timers[side] = setTimeout(() => {
      timers[side] = null;
      if (!on || !shown(side)) return;
      if (busy(side)) return hideSoon(side);
      body.classList.remove(`ah-${side}`);
      if (!anyShown()) closeAll();
    }, LEAVE_MS);
  }
  for (const [side, part] of Object.entries(PARTS)) {
    for (const p of part.panels()) {
      if (!p) continue;
      p.addEventListener("focusin", () => reveal(side));
      p.addEventListener("focusout", () => { if (shown(side)) hideSoon(side); });
    }
  }
  document.addEventListener("pointermove", (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (!on) return;
    // Away from a part: its timer starts once (moving on doesn't restart it); back on it: cancelled.
    for (const side of Object.keys(PARTS)) {
      if (!shown(side)) continue;
      if (near(side)) { clearTimeout(timers[side]); timers[side] = null; } else if (!timers[side]) hideSoon(side);
    }
  }, { passive: true, capture: true });

  // Ctrl+L / F6 / a typed key from the palette: the address bar slides in.
  ipc.on("ui:focus-address", () => { reveal("top"); setTimeout(() => { if (shown("top")) hideSoon("top"); }, 2000); });
  // The agent asks for an approval or a question: the sidebar slides in and stays until answered.
  ipc.on("agent:event", (e) => { if (on && (e?.type === "approval" || e?.type === "ask") && !body.classList.contains("sb-closed")) reveal("right"); });
  // Picking or opening a tab shows it live at once (the still would be the old page).
  ipc.on("tabs", ({ list } = {}) => {
    activeId = list?.find((t) => t.active)?.id ?? null;
    if (state !== "closed" && activeAtOpen != null && activeId !== activeAtOpen) closeAll(true);
  });
  ipc.on("ah:end", () => closeAll(true));
  addEventListener("resize", () => closeAll(true));

  function set(v) {
    on = !!v;
    if (!on) closeAll(true);
    body.classList.toggle("ah", on);
    const pin = document.getElementById("ah-pin");
    if (pin) {
      const label = on ? "Show all the bars (Ctrl+Shift+F)" : "Auto-hide the bars (Ctrl+Shift+F)";
      pin.setAttribute("aria-label", label); pin.title = label; pin.setAttribute("aria-pressed", String(!on));
    }
    try { localStorage.setItem("gp-autohide", on ? "1" : "0"); } catch {}
  }
  document.getElementById("ah-pin")?.addEventListener("click", () => ipc.send("autohide:set", !on));
  ipc.on("ui:autohide", set);
  // The floating now-playing pill (electron/now-playing.js) replaces the title-bar island.
  ipc.on("ui:np-float", (v) => body.classList.toggle("np-float", !!v));
  try { if (localStorage.getItem("gp-autohide") === "1") set(true); } catch {}
  window.gpAutoHide = { set, reveal, get on() { return on; }, get state() { return state; } }; // tests
})();
