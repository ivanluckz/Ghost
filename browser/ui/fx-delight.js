// Little moments of delight in the main window; the looks are in fx-delight.css. Everything
// here is skipped while motion is reduced (fx-motion.js's .gp-rm), and draws on a layer of its
// own above the chrome. The page is a native view above the window's own UI, so effects
// stay in the chrome around it (toolbar, tab strip, sidebar).
//   - Bookmarking: the star pops and throws a ring of sparks.
//   - Address bar: Enter sends a light sweeping along the pill.
//   - Downloads: a glowing orb arcs from the address bar into the downloads button,
//     which catches it.
//   - Toolbar buttons: a soft ring spreads from each press.
//   - A finished task: the sidebar ghost hops, a halo spreads around it, and the last
//     reply catches a shine.
//   - Connecting a provider or adding an extension: the confirmation (or the puzzle button)
//     snaps in with a burst of accent confetti.
//   - Tabs: a light glides from the old active tab to the new one; a closed tab leaves a puff
//     of smoke; a page that finishes loading pops its icon.
//   - Approvals: approving bursts in the success colour, denying lets the row sink in a grey puff.
//   - Screenshots flash like a camera; zoom changes pop the zoom chip; the ad blocker's shield
//     pings as it blocks more; opening the sidebar materialises the ghost with a light down its
//     edge; sending a prompt draws a streak from the composer up to your message.
(() => {
  const ipc = window.api;
  const $ = (s) => document.querySelector(s);
  const body = document.body;
  const still = () => window.gpMotion?.still() ?? body.classList.contains("gp-rm");

  const layer = document.createElement("div");
  layer.className = "fx-delight";
  layer.setAttribute("aria-hidden", "true");
  body.append(layer);

  const center = (node) => { const r = node.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, r }; };
  const visible = (node) => node && !node.hidden && node.getClientRects().length > 0;

  function spawn(cls, x, y, vars = {}) {
    const n = document.createElement("i");
    n.className = cls;
    n.style.left = `${x}px`;
    n.style.top = `${y}px`;
    for (const [k, v] of Object.entries(vars)) n.style.setProperty(k, v);
    layer.append(n);
    const done = () => n.remove();
    n.addEventListener("animationend", done, { once: true });
    setTimeout(done, 2400); // in case the animation never runs (hidden window)
    return n;
  }

  // Restarts a one-shot class animation on an element.
  function replay(node, cls) {
    if (!node) return;
    node.classList.remove(cls);
    void node.offsetWidth;
    node.classList.add(cls);
    const off = () => node.classList.remove(cls);
    node.addEventListener("animationend", off, { once: true });
    setTimeout(off, 1600);
  }

  // A ring of sparks thrown from (x, y); `kind` picks the shape (spark | confetti).
  function burst(x, y, { count = 10, spread = 26, kind = "spark", glints = 0, tone = "" } = {}) {
    if (still()) return;
    for (let i = 0; i < glints; i++) {
      const a = Math.random() * Math.PI * 2;
      const d = spread * (0.35 + Math.random() * 0.5);
      spawn(`fx-glint${tone ? ` ${tone}` : ""}`, x + Math.cos(a) * d, y + Math.sin(a) * d,
        { "--d": `${Math.round(520 + Math.random() * 300)}ms`, "--delay": `${Math.round(Math.random() * 160)}ms`, "--s": (0.6 + Math.random() * 0.8).toFixed(2) });
    }
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.5;
      const d = spread * (0.7 + Math.random() * 0.6);
      spawn(`fx-${kind} t${i % 3}${tone ? ` ${tone}` : ""}`, x, y, {
        "--dx": `${(Math.cos(a) * d).toFixed(1)}px`, "--dy": `${(Math.sin(a) * d + (kind === "confetti" ? 10 : 0)).toFixed(1)}px`,
        "--s": (0.6 + Math.random() * 0.7).toFixed(2), "--r": `${Math.round(Math.random() * 540 - 270)}deg`,
        "--d": `${Math.round(480 + Math.random() * 260)}ms`,
      });
    }
  }

  // ---------- Bookmarking: the star pops and sparks (only when the same page becomes bookmarked) ----------
  let lastTab = null;
  ipc?.on("tabs", ({ list }) => {
    const t = list?.find((x) => x.active);
    const now = t ? { id: t.id, url: t.url, on: !!t.bookmarked } : null;
    if (now && lastTab && now.id === lastTab.id && now.url === lastTab.url && now.on && !lastTab.on && !still()) {
      const star = $("#star");
      if (visible(star)) {
        replay(star, "fx-pop");
        const c = center(star);
        burst(c.x, c.y, { count: 12, spread: 24, glints: 4 });
        spawn("fx-ring", c.x, c.y, { "--size": "34px" });
      }
    }
    lastTab = now;
  });

  // ---------- Address bar: a light sweeps along the pill on Enter ----------
  $("#omni")?.addEventListener("submit", () => {
    if (!still() && $("#address")?.value.trim()) replay($("#omni"), "fx-warp");
  });

  // ---------- Downloads: an orb arcs from the address bar into the button ----------
  const dl = $("#dl");
  let dlCount = null;
  ipc?.on("downloads", ({ count }) => {
    const grew = dlCount != null && count > dlCount;
    dlCount = count;
    if (!grew || still()) return;
    // The button appears with this same update: measure once it's laid out.
    requestAnimationFrame(() => {
      const from = $("#omni");
      if (!visible(dl) || !from) return;
      const a = center(from), b = center(dl);
      const path = { "--dx": `${(b.x - a.x).toFixed(1)}px`, "--dy": `${(b.y - a.y).toFixed(1)}px` };
      // A comet: fading copies follow the head along the same arc.
      for (let i = 4; i >= 1; i--) spawn("fx-orb fx-tail", a.x, a.y, { ...path, "--delay": `${i * 34}ms`, "--o": (0.85 - i * 0.15).toFixed(2), "--ts": (1 - i * 0.14).toFixed(2) });
      const orb = spawn("fx-orb", a.x, a.y, path);
      orb.addEventListener("animationend", () => { replay(dl, "fx-catch"); spawn("fx-ring", b.x, b.y, { "--size": "36px" }); }, { once: true });
    });
  });

  // ---------- Toolbar and title-bar buttons: a ring spreads from each press ----------
  document.addEventListener("pointerdown", (e) => {
    if (still() || e.button !== 0) return;
    const btn = e.target.closest?.(".gp-ibtn, .gp-chip, .gp-send, .gp-btn, .gp-ctx, .gp-omni-chip");
    if (!btn || btn.disabled) return;
    // A ripple that starts under the pointer and fills the button, clipped to its shape.
    const r = btn.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const reach = Math.hypot(Math.max(px, r.width - px), Math.max(py, r.height - py));
    spawn("fx-ripple", r.left, r.top, { "--w": `${r.width}px`, "--h": `${r.height}px`, "--px": `${px}px`, "--py": `${py}px`,
      "--rmax": `${Math.ceil(reach)}px`, "--br": getComputedStyle(btn).borderRadius || "10px" });
  }, true);

  // ---------- A finished task: the ghost hops, a halo spreads, the last reply shines ----------
  const mark = $("#sb-mark");
  ipc?.on("agent:event", (e) => {
    if (still() || !e) return;
    if (e.type === "result" && e.subtype === "success") {
      if (visible(mark)) {
        replay(mark, "fx-hop");
        const c = center(mark);
        spawn("fx-halo", c.x, c.y, { "--size": "44px" });
        burst(c.x, c.y, { count: 8, spread: 22 });
      }
      // A band of light sweeps down the conversation.
      const log = $("#log");
      if (visible(log)) { const r = log.getBoundingClientRect(); spawn("fx-bloom", r.left, r.top, { "--w": `${r.width}px`, "--h": `${r.height}px` }); }
      // After the typewriter in fx-agent.js has caught up.
      setTimeout(() => replay([...document.querySelectorAll("#log .gp-msg-agent")].at(-1), "fx-shine"), 700);
    }
    // An approval answered: a success burst, or a grey puff as the denied row sinks.
    if (e.type === "answered" && typeof e.value === "boolean") {
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll("#log .gp-resolved")].at(-1);
        if (!visible(row)) return;
        const c = center(row);
        if (e.value) {
          replay(row, "fx-snap");
          spawn("fx-ring ok", c.r.left + 22, c.y, { "--size": "40px" });
          burst(c.r.left + 22, c.y, { count: 14, spread: 46, kind: "confetti", tone: "ok", glints: 3 });
        } else {
          replay(row, "fx-sink");
          puff(c.r.left + 22, c.y, 5);
        }
      });
    }
    // A provider just connected: the confirmation row snaps in with confetti.
    if (e.type === "setup-done") {
      requestAnimationFrame(() => {
        const row = [...document.querySelectorAll("#log [data-resolved]")].at(-1);
        if (!visible(row)) return;
        replay(row, "fx-snap");
        const c = center(row);
        burst(c.x, c.y, { count: 16, spread: 60, kind: "confetti", glints: 4 });
      });
    }
  });

  // A soft puff of smoke: a few grey blobs drifting up and apart.
  function puff(x, y, count = 6) {
    if (still()) return;
    for (let i = 0; i < count; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.2;
      const d = 10 + Math.random() * 14;
      spawn("fx-puff", x + (Math.random() - 0.5) * 10, y + (Math.random() - 0.5) * 6, {
        "--dx": `${(Math.cos(a) * d).toFixed(1)}px`, "--dy": `${(Math.sin(a) * d - 6).toFixed(1)}px`,
        "--size": `${Math.round(10 + Math.random() * 10)}px`, "--d": `${Math.round(520 + Math.random() * 260)}ms`, "--delay": `${i * 18}ms`,
      });
    }
  }

  // ---------- Tabs: the glider, the closing puff, the icon pop ----------
  const tabsEl = $("#tabs");
  const liveTabs = () => [...(tabsEl?.querySelectorAll(".gp-tab:not(.is-leaving)") ?? [])];
  let activeRect = null, activeTabId = null;
  const loading = new Map(); // tab id -> was loading
  ipc?.on("tabs", ({ list }) => {
    if (!list) return;
    const idx = list.findIndex((t) => t.active);
    const id = list[idx]?.id ?? null;
    requestAnimationFrame(() => {
      const nodes = liveTabs();
      const node = nodes[idx];
      const rect = node?.getBoundingClientRect();
      const moved = id !== activeTabId && activeRect && rect && list.some((t) => t.id === activeTabId);
      if (moved && !still() && visible(node)) {
        // From the old tab's place to the new one's, stretching on the way.
        spawn("fx-glider", activeRect.left, activeRect.top, {
          "--w0": `${activeRect.width}px`, "--h0": `${activeRect.height}px`, "--w1": `${rect.width}px`, "--h1": `${rect.height}px`,
          "--dx": `${(rect.left - activeRect.left).toFixed(1)}px`, "--dy": `${(rect.top - activeRect.top).toFixed(1)}px`,
        });
      }
      if (rect?.width) { activeRect = rect; activeTabId = id; }
      // A page that just finished loading pops its icon.
      list.forEach((t, i) => {
        const was = loading.get(t.id);
        loading.set(t.id, !!t.loading);
        if (was && !t.loading && !still()) replay(nodes[i]?.querySelector(".gp-fav"), "fx-fav-pop");
      });
      for (const k of loading.keys()) if (!list.some((t) => t.id === k)) loading.delete(k);
    });
  });
  // A tab closing leaves a puff where it was (app.js marks it .is-leaving first).
  if (tabsEl) new MutationObserver((records) => {
    for (const r of records) {
      const n = r.target;
      if (r.attributeName !== "class" || !n.classList?.contains("gp-tab") || !n.classList.contains("is-leaving") || (r.oldValue ?? "").includes("is-leaving")) continue;
      if (!visible(n)) continue;
      const c = center(n);
      puff(c.x, c.y, 6);
    }
  }).observe(tabsEl, { subtree: true, attributes: true, attributeFilter: ["class"], attributeOldValue: true });

  // ---------- Screenshots: a camera flash, and a shutter ring over the page's frame ----------
  ipc?.on("screenshot:done", () => {
    if (still()) return;
    spawn("fx-flash", 0, 0);
    const page = $("#page");
    if (visible(page)) { const r = page.getBoundingClientRect(); spawn("fx-shutter", r.left, r.top, { "--w": `${r.width}px`, "--h": `${r.height}px` }); }
  });

  // ---------- Zoom chip pops; the ad blocker's shield pings as the count rises ----------
  const zoom = $("#zoom");
  let zoomText = zoom?.textContent;
  if (zoom) new MutationObserver(() => {
    if (zoom.textContent === zoomText) return; // the toolbar rewrites it on every update
    zoomText = zoom.textContent;
    if (!still() && visible(zoom)) replay(zoom, "fx-chip-pop");
  })
    .observe(zoom, { childList: true, characterData: true, subtree: true });
  const shieldN = $("#shield-n");
  let shieldLast = 0, shieldAt = 0;
  if (shieldN) new MutationObserver(() => {
    const n = Number(shieldN.textContent) || 0;
    const shield = $("#shield");
    if (n > shieldLast && performance.now() - shieldAt > 1500 && !still() && visible(shield)) {
      shieldAt = performance.now();
      replay(shield, "fx-chip-pop");
      const c = center(shield);
      spawn("fx-ring", c.x, c.y, { "--size": "26px" });
    }
    shieldLast = n;
  }).observe(shieldN, { childList: true, characterData: true, subtree: true });

  // ---------- Opening the sidebar: the ghost materialises, a light runs down the edge ----------
  let sbClosed = body.classList.contains("sb-closed");
  new MutationObserver(() => {
    const closed = body.classList.contains("sb-closed");
    if (sbClosed && !closed && !still()) {
      setTimeout(() => {
        replay(mark, "fx-materialize");
        const sb = $("#sb");
        if (visible(sb)) { const r = sb.getBoundingClientRect(); spawn("fx-edge", r.left, r.top, { "--h": `${r.height}px` }); }
      }, 120);
    }
    sbClosed = closed;
  }).observe(body, { attributes: true, attributeFilter: ["class"] });

  // ---------- Sending a prompt: a streak from the composer up to the new message ----------
  const logEl = $("#log");
  if (logEl) new MutationObserver((records) => {
    if (still() || logEl.classList.contains("replaying")) return;
    for (const r of records) for (const n of r.addedNodes) {
      if (!(n instanceof HTMLElement) || !n.classList.contains("gp-msg-user")) continue;
      requestAnimationFrame(() => {
        const comp = $("#composer");
        if (!visible(comp) || !visible(n)) return;
        const a = comp.getBoundingClientRect(), b = n.getBoundingClientRect();
        const h = a.top - b.bottom;
        if (h > 8) spawn("fx-streak", b.left + b.width / 2, b.bottom, { "--h": `${h}px` });
        replay(n, "fx-land");
      });
    }
  }).observe(logEl, { childList: true });

  // ---------- Switching model or provider: the chip flips over to the new one ----------
  let lastModel = null;
  ipc?.on("agent:model", ({ label } = {}) => {
    if (lastModel != null && label !== lastModel && !still()) replay($("#model"), "fx-flip");
    lastModel = label;
  });

  // ---------- An extension was added: the puzzle button snaps in ----------
  ipc?.on("ext:added", () => {
    if (still()) return;
    setTimeout(() => {
      const b = $("#ext-btn");
      if (!visible(b)) return;
      replay(b, "fx-snap");
      const c = center(b);
      burst(c.x, c.y, { count: 12, spread: 30, kind: "confetti" });
    }, 120);
  });
})();
