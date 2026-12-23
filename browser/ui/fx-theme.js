// Look-and-feel for the main window: accent colour, the Night/Day cross-fade,
// tab FLIP animation and focus mode. Loaded after app.js, which calls
// window.gpFx.theme() and window.gpFx.flip() when they exist.
(() => {
  const ipc = window.api;
  const body = document.body;
  const root = document.documentElement;
  const ACCENTS = ["sage", "crimson", "violet", "cyan", "mint", "amber", "rose", "custom"];
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const still = () => reduced.matches || body.classList.contains("gp-rm");

  // ---------- Accent ----------
  // A name, or { name, vars } from main: "custom" (Match wallpaper) carries its --gpa-* tokens,
  // which fx-accent.css maps onto the kit's accent tokens for Night and Day.
  function setAccent(look) {
    const { name, vars } = typeof look === "string" ? { name: look, vars: null } : look ?? {};
    for (const k of [...body.style]) if (k.startsWith("--gpa-")) body.style.removeProperty(k);
    for (const [k, v] of Object.entries(vars ?? {})) if (k.startsWith("--gpa-")) body.style.setProperty(k, v);
    for (const a of ACCENTS) body.classList.toggle(`accent-${a}`, a === name && a !== "crimson");
  }
  ipc.on("ui:accent", setAccent);

  // ---------- Browser colours (electron/browser-colours.js, ui/gradient-theme.js) ----------
  // { cls, vars, anim }: the gradient's classes and --gpg-*/--gpf-* tokens, which fx-accent.css maps
  // onto the kit. anim (a tab switch, not an edit) lets the registered colours glide.
  function setGradient(look) {
    body.classList.toggle("gp-grad-anim", !!look?.anim && !still());
    for (const k of [...body.style]) if (k.startsWith("--gpg-") || k.startsWith("--gpf-")) body.style.removeProperty(k);
    for (const c of [...body.classList]) if (c === "gp-grad" || c === "gp-follow" || c.startsWith("gpf-")) body.classList.remove(c);
    for (const [k, v] of Object.entries(look?.vars ?? {})) if (/^--gp[gf]-/.test(k)) body.style.setProperty(k, v);
    for (const c of look?.cls ?? []) if (/^(gp-grad|gp-follow|gpf-[a-z]+)$/.test(c)) body.classList.add(c);
  }
  ipc.on("ui:gradient", setGradient);
  ipc.invoke?.("gradient:get").then(setGradient).catch(() => {});

  // ---------- Night/Day: a soft circle spreading from where the menu was clicked ----------
  let origin = null;
  ipc.on("ui:theme-origin", (p) => { origin = p; });
  const applyTheme = (theme) => body.classList.toggle("theme-day", theme === "day");
  function theme(next) {
    const at = origin;
    origin = null;
    const changed = body.classList.contains("theme-day") !== (next === "day");
    if (!changed || !at || still() || !document.startViewTransition || document.hidden) return applyTheme(next);
    const x = Math.max(0, Math.min(innerWidth, at.x));
    const y = Math.max(0, Math.min(innerHeight, at.y));
    // Far enough to cover the farthest corner, plus the soft edge.
    const r = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y)) + 160;
    root.style.setProperty("--fx-x", `${x}px`);
    root.style.setProperty("--fx-y", `${y}px`);
    root.style.setProperty("--fx-rmax", `${r}px`);
    root.classList.add("fx-vt");
    const vt = document.startViewTransition(() => applyTheme(next));
    vt.finished.finally(() => root.classList.remove("fx-vt"));
  }

  // ---------- Tabs: FLIP so reordering glides ----------
  // app.js calls flip() before it changes the tab list and the returned
  // function after; tabs that moved animate from where they were.
  function flip() {
    const list = document.getElementById("tabs");
    if (!list || still()) return () => {};
    const first = new Map();
    for (const node of list.children) { // not the active tab's glass: it glides by itself (ui/fx-glass.css)
      if (!node.matches(".is-leaving, .gp-tab-glass")) first.set(node, node.getBoundingClientRect());
    }
    return () => {
      for (const [node, a] of first) {
        if (!node.isConnected || node.classList.contains("is-leaving")) continue;
        const b = node.getBoundingClientRect();
        const dx = a.left - b.left;
        const dy = a.top - b.top;
        if (Math.abs(dx) < 1 && Math.abs(dy) < 1) continue;
        node.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
          { duration: window.gpMotion?.ms("--gp-d-flip") || 200, easing: window.gpMotion?.ease("--gp-ease-out") ?? "cubic-bezier(.22, 1, .36, 1)", composite: "add" });
      }
    };
  }

  // ---------- Focus mode ----------
  const hot = Object.assign(document.createElement("div"), { className: "fx-focus-hot" });
  hot.setAttribute("aria-hidden", "true");
  body.append(hot);
  const address = document.getElementById("address");
  let hideTimer = null;
  const reveal = () => { clearTimeout(hideTimer); body.classList.add("focus-reveal"); };
  const hideSoon = () => {
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (document.activeElement !== address) body.classList.remove("focus-reveal");
    }, 700);
  };
  function setFocusMode(on) {
    body.classList.toggle("focus-mode", on);
    body.classList.remove("focus-reveal");
  }
  ipc.on("ui:focus-mode", setFocusMode);
  hot.addEventListener("mouseenter", reveal);
  document.addEventListener("mousemove", (e) => {
    if (!body.classList.contains("focus-mode")) return;
    if (e.clientY <= (body.classList.contains("focus-reveal") ? 56 : 12)) reveal();
    else hideSoon();
  });
  // Moving onto the page (a separate native view) leaves this document.
  root.addEventListener("mouseleave", () => { if (body.classList.contains("focus-mode")) hideSoon(); });
  address.addEventListener("focus", () => { if (body.classList.contains("focus-mode")) reveal(); });
  address.addEventListener("blur", () => { if (body.classList.contains("focus-mode")) hideSoon(); });
  // Esc in the UI leaves focus mode (main handles Esc typed into a page); the
  // address bar keeps Esc for itself.
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && body.classList.contains("focus-mode") && document.activeElement !== address) ipc.send("focus-mode:set", false);
  });

  window.gpFx = { theme, flip, setAccent, setGradient };
})();
