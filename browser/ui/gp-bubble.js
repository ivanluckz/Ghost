/* Soap-bubble glass for any Ghost-Prime page (Settings → Appearance → Glass style).
   While <body> or <html> has .glass-bubble, every panel matching the page's targets gets a soap
   film. Each panel holds a canvas (.gp-soap-canvas, behind its content), and one shared WebGL
   context draws the films (ui/vendor/soap-bubble, a port of ReactDrops' Bubble UI under its
   component license; see that folder). The renderer is loaded on first use, so with Liquid glass
   chosen nothing extra runs.
   Targets: a selector in data-bubble-targets on <html> or <body> if the page has one, else the
   default list below, plus anything marked [data-bubble]. [data-no-bubble] opts out. */
(() => {
  const DEFAULT_TARGETS = [
    // new tab · ghost:// pages · palette and tab preview · island panel · link peek · mini window
    ".nt-glass", ".card", ".search", ".pal", ".pv", ".ip", ".pk-card", ".mn-bar",
    // lock screen · ghost chat · panels · voice input · watch-along · show me · game sidekick · suggestions
    ".lk-card", "#panel", ".wpa", ".vi-pill", ".vi-card", ".wa-card", ".sm-pill", ".sm-ask", ".sk-ask", "#list.list",
    "[data-bubble]",
  ].join(", ");
  const targets = () => `${document.documentElement.dataset.bubbleTargets || document.body?.dataset.bubbleTargets || DEFAULT_TARGETS}, [data-bubble]`;
  const base = new URL("vendor/soap-bubble/", document.currentScript?.src || location.href).href;
  const MAX = 24; // films at once: more than this and the page stays on frosted glass for the rest

  // The look: the Bubble UI panel defaults, with a clear middle so text stays easy to read.
  const LOOK = {
    glass: 0.95, iridescence: 1.6, filmScale: 4.85, oilCoverage: 0.85, oilEdge: 22, oilEdgeFade: 2.33,
    clearCenter: 0.42, thickness: 480, drainage: 0.35, swirl: 0.5, refraction: 0.15, dispersion: 1,
    reflectivity: 1.3, mirage: 0.7, reach: 2, bevel: 14, wobble: 0.4,
    windowLength: 1.3, windowMargin: 0.85, windowBend: 0.75, windowSize: 0.75, windowWidth: 0.8,
    windowGradient: 0.96, windowHead: 0.7, windowTail: 0.6, windowIntensity: 0.85, windowTwin: false,
    glintSize: 1.65, glintIntensity: 0, glintDistance: -0.45, glintHeight: 0.65, maxDpr: 1.5,
  };

  let mod = null, loading = null, on = false, mo = null;
  const live = new Map(); // host → { canvas, renderer, off }
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const wanted = () => document.body?.classList.contains("glass-bubble") || document.documentElement.classList.contains("glass-bubble");
  const isDay = () => document.body?.classList.contains("theme-day") || document.documentElement.classList.contains("theme-day");
  const still = () => reduced.matches || document.body?.classList.contains("gp-rm") || document.documentElement.classList.contains("gp-rm");

  function load() {
    loading ||= import(`${base}soap-bubble-renderer.js`).then((m) => (mod = m)).catch((e) => { console.warn("[bubble] engine failed to load:", e?.message); return null; });
    return loading;
  }
  function tuning(host) {
    const r = parseFloat(getComputedStyle(host).borderTopLeftRadius) || 16;
    return mod.normalizeSoapBubble({
      ...LOOK, radius: Math.min(r, 9999), environment: isDay() ? "soft" : "studio",
      paused: still(), ...(host.dataset.bubbleTint ? { tint: host.dataset.bubbleTint } : {}),
    });
  }
  function attach(host) {
    if (live.has(host) || live.size >= MAX || host.closest("[data-no-bubble]")) return;
    if (getComputedStyle(host).position === "static") host.style.position = "relative";
    const canvas = document.createElement("canvas");
    canvas.className = "gp-soap-canvas";
    canvas.setAttribute("aria-hidden", "true");
    host.prepend(canvas);
    host.classList.add("gp-soap");
    let renderer = null;
    try {
      renderer = mod.createSoapBubbleRenderer(canvas, host, tuning(host), () => host.setAttribute("data-soap-ready", ""));
    } catch (e) { console.warn("[bubble]", e?.message); }
    if (!renderer) { canvas.remove(); host.classList.remove("gp-soap"); return; }
    renderer.setLightTheme(isDay());
    // The pointer in bubble radii from the centre, y up: the film swirls and tilts toward it.
    const local = (e) => {
      const b = host.getBoundingClientRect();
      const rad = Math.max(1, Math.min(b.width, b.height) / 2);
      return [(e.clientX - b.left - b.width / 2) / rad, -(e.clientY - b.top - b.height / 2) / rad];
    };
    const typing = (e) => e.target?.matches?.("input, textarea, select, [contenteditable]");
    const on = {
      pointermove: (e) => renderer.pointer(...local(e), true),
      pointerenter: (e) => renderer.pointer(...local(e), true),
      pointerleave: (e) => { renderer.pointer(...local(e), false); renderer.press(false); },
      pointerdown: (e) => { if (!typing(e)) renderer.press(true); },
      pointerup: () => renderer.press(false),
      pointercancel: () => renderer.press(false),
    };
    for (const [t, f] of Object.entries(on)) host.addEventListener(t, f, { passive: true });
    live.set(host, { canvas, renderer, off: () => { for (const [t, f] of Object.entries(on)) host.removeEventListener(t, f); } });
  }
  function detach(host) {
    const it = live.get(host);
    if (!it) return;
    it.off();
    try { it.renderer.dispose(); } catch {}
    it.canvas.remove();
    host.classList.remove("gp-soap");
    host.removeAttribute("data-soap-ready");
    live.delete(host);
  }
  function scan() {
    if (!on || !mod) return;
    const sel = targets();
    for (const host of live.keys()) if (!host.isConnected || !host.matches(sel)) detach(host);
    for (const host of document.querySelectorAll(sel)) attach(host);
  }
  // Night/Day or reduced motion changed: every film relights.
  function relook() {
    for (const [host, it] of live) { it.renderer.setLightTheme(isDay()); it.renderer.update(tuning(host)); }
  }
  let queued = false;
  const later = () => { if (queued) return; queued = true; requestAnimationFrame(() => { queued = false; sync(); }); };

  async function sync() {
    const want = wanted() && !window.__gpNoBubble;
    if (want && !on) {
      on = true;
      if (!(await load())) { on = false; return; }
      if (!wanted()) { on = false; return; }
      scan();
    } else if (!want && on) {
      on = false;
      for (const host of [...live.keys()]) detach(host);
    } else if (on) {
      scan();
    }
  }
  let lastLook = "";
  function watch() {
    mo = new MutationObserver((records) => {
      const look = `${wanted()}|${isDay()}|${still()}`;
      if (look !== lastLook) { const relight = on && lastLook && look.split("|")[0] === lastLook.split("|")[0]; lastLook = look; if (relight) relook(); }
      if (records.some((r) => r.type === "childList" || r.target === document.body || r.target === document.documentElement || r.attributeName === "class")) later();
    });
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"], childList: true, subtree: true });
    lastLook = `${wanted()}|${isDay()}|${still()}`;
    reduced.addEventListener?.("change", relook);
    sync();
  }
  // The main window hears the setting from main.js (fx:settings); new tabs read .lq in their URL hash.
  window.api?.on?.("fx:settings", (s) => document.body.classList.toggle("glass-bubble", s?.glass !== "liquid"));
  if (/^file:.*newtab\.html$/.test(location.href.split(/[?#]/)[0])) document.documentElement.classList.toggle("glass-bubble", !/\.lq\b/.test(location.hash));
  if (document.body) watch(); else document.addEventListener("DOMContentLoaded", watch, { once: true });

  window.gpBubble = { sync, get on() { return on; }, get count() { return live.size; } };
})();
