// Dark mode for websites, applied per tab through the tab's debugger session
// (the same one identity.js uses), so the browser's own UI is unaffected.
//   "dark"  — sites see prefers-color-scheme: dark and use their own dark theme
//   "force" — also Chromium's auto-dark for sites that have no dark theme
//   "off"   — sites look as designed

export function applyDarkMode(wc, mode) {
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
    wc.debugger.sendCommand("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-color-scheme", value: mode === "off" ? "" : "dark" }],
    }).catch(() => {});
    // Omitting `enabled` clears the override.
    wc.debugger.sendCommand("Emulation.setAutoDarkModeOverride", mode === "force" ? { enabled: true } : {}).catch(() => {});
  } catch {
    // Another debugger owns this tab.
  }
}

// ---------- Ghost backdrop: our gradient behind websites ----------
// The gradient is painted on <html>; the big opaque surfaces sites put on top
// (body, page wrappers, wide panels) are made transparent so it shows through.
// Images, video, canvases and form controls keep their backgrounds. Pair with
// force-dark so text turns light enough to read on the dark gradient.
// It's the browser's own Night gradient (Browser colours: Ghost, Graphite, the other presets or
// your own), always Night because the pages under it are forced dark.

import "../ui/accent-palette.js"; // gradient-theme.js needs it first (both only set globals)
import "../ui/gradient-theme.js";

const GT = globalThis.gpGradientTheme;
const rgba = (hex, a) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${+a.toFixed(3)})`; };

// Today's red→black, exactly as it was before the backdrop followed the gradient.
const DEFAULT_GRADIENT = [
  "radial-gradient(120% 80% at 8% -12%, rgba(255, 26, 60, .30), transparent 55%)",
  "radial-gradient(90% 70% at 105% 112%, rgba(192, 0, 26, .34), transparent 60%)",
  "radial-gradient(60% 50% at 85% 0%, rgba(255, 77, 46, .12), transparent 60%)",
  "linear-gradient(165deg, #0f0b0d 0%, #070506 55%, #050505 100%)",
].join(", ");

/** The backdrop's CSS for a Night gradient (settings.gradient.night; missing = the default red→black). */
export function backdropCss(night) {
  let bg = DEFAULT_GRADIENT, base = "#050505";
  if (night && !GT.isDefault(night, "night")) {
    const [g0, g1, g2, b] = GT.canonical(night, "night");
    const k = Math.min(GT.cleanSpec(night, "night").glow, 1.2);
    base = b;
    // The same layout as the default: the main glow top left, the deep one bottom right, the second top right.
    bg = [
      `radial-gradient(120% 80% at 8% -12%, ${rgba(g0, 0.3 * k)}, transparent 55%)`,
      `radial-gradient(90% 70% at 105% 112%, ${rgba(g2, 0.34 * k)}, transparent 60%)`,
      `radial-gradient(60% 50% at 85% 0%, ${rgba(g1, 0.12 * k)}, transparent 60%)`,
      `linear-gradient(165deg, ${GT.mix(b, g0, 0.05)} 0%, ${GT.mix(b, g0, 0.015)} 55%, ${b} 100%)`,
    ].join(", ");
  }
  return `
html { background: ${bg} fixed !important; background-color: ${base} !important; min-height: 100% !important; }
body { background: transparent !important; }
`;
}
export const BACKDROP_CSS = backdropCss(null);

// Runs in the page. Clears large opaque backgrounds, re-checks as the page
// changes, and leaves an undo function behind for when the backdrop is turned off.
export const BACKDROP_SCRIPT = `(() => {
  if (window.__gpBackdrop) return;
  const SKIP = new Set(["IMG", "VIDEO", "CANVAS", "IFRAME", "SVG", "PICTURE", "INPUT", "TEXTAREA", "SELECT", "BUTTON", "OPTION", "PROGRESS", "METER"]);
  const cleared = new Set();
  const opaque = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return false; const p = m[1].split(",").map(parseFloat); return p.length < 4 || p[3] > 0.6; };
  function sweep() {
    const vw = innerWidth, vh = innerHeight;
    for (const el of document.querySelectorAll("body, body *")) {
      if (cleared.has(el) || SKIP.has(el.tagName.toUpperCase()) || el.closest("svg")) continue;
      const cs = getComputedStyle(el);
      if (cs.backgroundImage !== "none" || !opaque(cs.backgroundColor)) continue;
      const r = el.getBoundingClientRect();
      // Page-level surfaces: wide, or tall and fairly wide.
      if (el !== document.body && !(r.width >= vw * 0.6 || (r.height >= vh * 0.5 && r.width >= vw * 0.3))) continue;
      el.dataset.gpBg = el.style.getPropertyValue("background-color") + "|" + el.style.getPropertyPriority("background-color");
      el.style.setProperty("background-color", "transparent", "important");
      cleared.add(el);
    }
  }
  let timer = 0;
  const later = () => { clearTimeout(timer); timer = setTimeout(sweep, 300); };
  const mo = new MutationObserver(later);
  mo.observe(document.documentElement, { childList: true, subtree: true });
  addEventListener("resize", later);
  sweep();
  window.__gpBackdrop = () => {
    mo.disconnect();
    removeEventListener("resize", later);
    for (const el of cleared) {
      const [value, prio] = (el.dataset.gpBg ?? "|").split("|");
      if (value) el.style.setProperty("background-color", value, prio); else el.style.removeProperty("background-color");
      delete el.dataset.gpBg;
    }
    cleared.clear();
    delete window.__gpBackdrop;
  };
})();`;

/** Turns the backdrop on or off in a tab's current page; night: the gradient to paint (a new one replaces the old). */
export async function applyBackdrop(wc, on, night = null) {
  try {
    if (on) {
      const css = backdropCss(night);
      if (wc.__gpBackdropCss && wc.__gpBackdropCssText !== css) { await wc.removeInsertedCSS(wc.__gpBackdropCss).catch(() => {}); wc.__gpBackdropCss = null; }
      if (!wc.__gpBackdropCss) { wc.__gpBackdropCss = await wc.insertCSS(css, { cssOrigin: "user" }); wc.__gpBackdropCssText = css; }
      await wc.executeJavaScript(BACKDROP_SCRIPT, true);
    } else {
      if (wc.__gpBackdropCss) { await wc.removeInsertedCSS(wc.__gpBackdropCss); wc.__gpBackdropCss = null; wc.__gpBackdropCssText = null; }
      await wc.executeJavaScript("window.__gpBackdrop?.()", true);
    }
  } catch {
    // The page is gone or navigating; the next dom-ready reapplies.
  }
}
