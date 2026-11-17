// Auto-hide (ui/fx-compact.css): the bars, the tab panel and the sidebar fold away to thin edge strips.
// Hovering a strip (or using the part: Ctrl+L, typing, an approval waiting) brings it back; leaving it
// puts it away after a moment. On by default with vertical tabs; Settings → Appearance "Auto-hide the
// bars and sidebar" (main.js sends "ui:autohide"). Uses app.js's globals: $, ipc, body.
(() => {
  const PARTS = {
    top: { panels: () => [document.querySelector(".gp-tabs"), document.querySelector(".gp-toolbar")] },
    left: { panels: () => [document.getElementById("vtabs")] },
    right: { panels: () => [document.querySelector(".gp-sbslot")] },
  };
  const LEAVE_MS = 650;
  const timers = {};
  let on = false;

  for (const side of Object.keys(PARTS)) {
    const hot = document.createElement("div");
    hot.className = `ah-hot ah-hot-${side}`;
    hot.setAttribute("aria-hidden", "true");
    hot.addEventListener("mouseenter", () => reveal(side));
    document.body.append(hot);
  }
  const shown = (side) => body.classList.contains(`ah-${side}`);
  function reveal(side) {
    if (!on) return;
    clearTimeout(timers[side]);
    body.classList.add(`ah-${side}`);
  }
  // Stays out while the pointer is on it, focus is inside it, or (sidebar) the agent needs the user.
  const busy = (side) => {
    const panels = PARTS[side].panels().filter(Boolean);
    if (panels.some((p) => p.matches(":hover") || (p.contains(document.activeElement) && document.hasFocus()))) return true;
    if (side === "top" && document.querySelector(".gp-omni-pop:not([hidden]), #omni-pop:not([hidden])")) return true;
    if (side === "right" && document.querySelector("#log .gp-approve:not([data-resolved]), #log .gp-ask:not([data-resolved])")) return true;
    return false;
  };
  function hideSoon(side) {
    clearTimeout(timers[side]);
    timers[side] = setTimeout(() => { if (on && !busy(side)) body.classList.remove(`ah-${side}`); else if (on && shown(side)) hideSoon(side); }, LEAVE_MS);
  }
  for (const [side, part] of Object.entries(PARTS)) {
    for (const p of part.panels()) {
      if (!p) continue;
      p.addEventListener("mouseleave", () => hideSoon(side));
      p.addEventListener("mouseenter", () => clearTimeout(timers[side]));
      p.addEventListener("focusin", () => reveal(side));
      p.addEventListener("focusout", () => hideSoon(side));
    }
  }
  // The pointer anywhere else (or onto the web page, which the UI sees as leaving its document): the
  // part goes away after a moment. Panels only get mouseleave if the pointer went into them first.
  const near = (side, x, y) => PARTS[side].panels().filter(Boolean).some((p) => { const r = p.getBoundingClientRect(); return r.width && x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8; });
  document.addEventListener("pointermove", (e) => { if (!on) return; for (const side of Object.keys(PARTS)) if (shown(side) && !near(side, e.clientX, e.clientY)) hideSoon(side); }, { passive: true });
  document.documentElement.addEventListener("mouseleave", () => { if (on) for (const side of Object.keys(PARTS)) if (shown(side)) hideSoon(side); });

  // Ctrl+L / F6 / a typed key from the palette: the address bar comes out.
  ipc.on("ui:focus-address", () => { reveal("top"); setTimeout(() => hideSoon("top"), 2000); });
  // The agent asks for an approval or a question: the sidebar comes out and stays until answered.
  ipc.on("agent:event", (e) => { if (on && (e?.type === "approval" || e?.type === "ask") && !body.classList.contains("sb-closed")) { reveal("right"); hideSoon("right"); } });

  function set(v) {
    on = !!v;
    body.classList.toggle("ah", on);
    if (!on) for (const side of Object.keys(PARTS)) body.classList.remove(`ah-${side}`);
    try { localStorage.setItem("gp-autohide", on ? "1" : "0"); } catch {}
  }
  ipc.on("ui:autohide", set);
  // The floating now-playing pill (electron/now-playing.js) replaces the title-bar island.
  ipc.on("ui:np-float", (v) => body.classList.toggle("np-float", !!v));
  try { if (localStorage.getItem("gp-autohide") === "1") set(true); } catch {}
  window.gpAutoHide = { set, reveal, get on() { return on; } }; // tests
})();
