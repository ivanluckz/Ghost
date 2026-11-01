// Motion helpers for the main window; the tokens and rules are in fx-motion.css.
// - .gp-rm on <body> when the system asks for reduced motion or the app's
//   "Reduce motion" setting is on (fx:settings from electron/main.js), which
//   every fx-*.js checks before animating.
// - Paused → resumed runs the colour slide in 400 ms instead of 640.
// - Consecutive sidebar blocks stagger in; info bars fade out before leaving.
// - window.gpMotion: { still(), ms(token), ease(token), toggleHeight(el, open) } for app.js.
(() => {
  const ipc = window.api;
  const body = document.body;
  const media = matchMedia("(prefers-reduced-motion: reduce)");
  let forced = false;
  const sync = () => body.classList.toggle("gp-rm", forced || media.matches);
  media.addEventListener("change", sync);
  ipc?.on("fx:settings", (s) => { forced = !!s?.reduceMotion; sync(); });
  sync();

  const still = () => body.classList.contains("gp-rm");
  const token = (name) => getComputedStyle(body).getPropertyValue(name).trim();
  const ms = (name) => { const v = token(name); return v.endsWith("ms") ? parseFloat(v) : (parseFloat(v) || 0) * 1000; };
  const ease = (name) => token(name) || "ease";

  // ---------- Sidebar close: the pane slides out first, then the page widens in one step ----------
  // The page's native view follows #page's rect, so its edge is held where it was
  // (inline "right") until the pane has gone, never animated per frame.
  const held = [".gp-pagewrap", ".gp-toolbar", ".gp-bars"].map((s) => document.querySelector(s)).filter(Boolean);
  let wasClosed = body.classList.contains("sb-closed");
  let holdTimer = null;
  const release = () => { clearTimeout(holdTimer); for (const n of held) n.style.removeProperty("right"); };

  // ---------- Resume: the paused palette slides back faster than it left ----------
  let wasPaused = body.classList.contains("is-paused");
  let resumeTimer = null;
  new MutationObserver(() => {
    const closed = body.classList.contains("sb-closed");
    if (closed !== wasClosed) {
      release();
      if (closed && !still() && !body.classList.contains("focus-mode")) {
        // By now styles are the closed layout; the open one gave up the pane's width plus a gutter.
        const pane = (parseFloat(token("--gp-sb-w")) || 0) + (parseFloat(token("--gp-gutter")) || 0);
        for (const n of held) n.style.right = `${parseFloat(getComputedStyle(n).right) + pane}px`;
        holdTimer = setTimeout(release, ms("--gp-d-sb-out"));
      }
      wasClosed = closed;
    }
    const paused = body.classList.contains("is-paused");
    if (wasPaused && !paused && !still()) {
      body.classList.add("gp-resuming");
      clearTimeout(resumeTimer);
      resumeTimer = setTimeout(() => body.classList.remove("gp-resuming"), ms("--gp-d-resume") + 80);
    }
    wasPaused = paused;
  }).observe(body, { attributes: true, attributeFilter: ["class"] });

  // ---------- Sidebar: blocks that arrive together enter one after another ----------
  // Each added block's entrance starts a stagger step later than the previous one,
  // capped at 120 ms; anything after a pause starts at once.
  const log = document.getElementById("log");
  let lastAt = 0;
  let lastDelay = 0;
  if (log) new MutationObserver((records) => {
    if (still() || log.classList.contains("replaying")) return;
    for (const r of records) for (const n of r.addedNodes) {
      if (!(n instanceof HTMLElement)) continue;
      const now = performance.now();
      const delay = now - lastAt < ms("--gp-d-3") ? Math.min(lastDelay + ms("--gp-stagger"), 120) : 0;
      lastAt = now;
      lastDelay = delay;
      if (!delay) continue;
      // Shift every animation on the block (an approval card also has its pulse).
      const delays = getComputedStyle(n).animationDelay.split(",").map((d) => `${parseFloat(d) * (d.trim().endsWith("ms") ? 1 : 1000) + delay}ms`);
      n.style.animationDelay = delays.join(", ");
    }
  }).observe(log, { childList: true });

  // ---------- Info bars: fade up and out, then leave (the page grows back in one step) ----------
  const bars = document.getElementById("bars");
  const removeNow = (node) => Element.prototype.remove.call(node);
  function leave(node) {
    if (still() || !node.isConnected) return removeNow(node);
    if (node.classList.contains("is-leaving")) return;
    node.classList.add("is-leaving");
    setTimeout(() => removeNow(node), ms("--gp-d-exit"));
  }
  // app.js removes bars with node.remove() from many places; routing that one
  // method through leave() gives every bar the exit without touching them all.
  if (bars) new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) {
      if (n instanceof HTMLElement && n.classList.contains("gp-bar")) n.remove = () => leave(n);
    }
  }).observe(bars, { childList: true });

  // ---------- Height fold (a finished step group into its summary) ----------
  function toggleHeight(el, open) {
    if (still() || !el.isConnected || el.hidden === !open) { el.hidden = !open; return; }
    const from = el.hidden ? 0 : el.getBoundingClientRect().height;
    el.hidden = false;
    const to = open ? el.getBoundingClientRect().height : 0;
    el.style.overflow = "hidden";
    const anim = el.animate([{ height: `${from}px`, opacity: from ? 1 : 0 }, { height: `${to}px`, opacity: open ? 1 : 0 }],
      { duration: ms("--gp-d-collapse"), easing: ease("--gp-ease-io") });
    const done = () => { el.style.overflow = ""; if (!open) el.hidden = true; };
    anim.onfinish = done;
    anim.oncancel = done;
  }

  window.gpMotion = { still, ms, ease, toggleHeight };
})();
