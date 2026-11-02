/* The "Soap bubble" boost: soap-bubble films on a website's search boxes, text fields, buttons,
   menus and dialogs. Bundled with the engine by electron/bubble-bundle.js and run in an isolated
   world (electron/boosts.js), so the site's scripts and CSP can't reach it.
   The films don't touch the site's DOM or layout: they're canvases in one fixed layer over the page
   (a closed shadow root, pointer-events off) that follow their elements as the page scrolls and
   changes. Only elements on screen get one, at most MAX at a time. `__engine` comes from the bundle. */
window.__gpBubbleSite = true;
const MAX = 20;
const BLEED = 12;
const PICK = [
  "input[type=search]", "input[type=text]", "input[type=email]", "input[type=url]", "input:not([type])", "textarea",
  "[role=search]", "[role=searchbox]", "[role=combobox]", "button", "[role=button]", "a[class*=button i]", "a[class*=btn i]",
  "[role=dialog]", "[role=menu]", "[role=listbox]", "dialog[open]",
].join(", ");
const LOOK = {
  glass: 0.9, iridescence: 1.2, filmScale: 4.85, oilCoverage: 0.75, oilEdge: 14, oilEdgeFade: 2.33, clearCenter: 0.55,
  thickness: 480, drainage: 0.35, swirl: 0.5, refraction: 0.12, reflectivity: 1.3, mirage: 0.7, reach: 2, bevel: 10,
  wobble: 0.35, windowLength: 1.3, windowMargin: 0.85, windowBend: 0.75, windowSize: 0.75, windowWidth: 0.8,
  windowGradient: 0.96, windowHead: 0.7, windowTail: 0.6, windowIntensity: 0.85, windowTwin: false,
  glintSize: 1.65, glintIntensity: 0, glintDistance: -0.45, glintHeight: 0.65, maxDpr: 1.5,
};

const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
const layerHost = document.createElement("gp-bubble-layer");
layerHost.style.cssText = "all: initial; position: fixed; inset: 0; z-index: 2147483000; pointer-events: none; contain: strict;";
const shadow = layerHost.attachShadow({ mode: "closed" });
const style = document.createElement("style");
style.textContent = ":host { all: initial; } canvas { position: absolute; left: 0; top: 0; pointer-events: none; opacity: 0; transition: opacity .4s ease-out; } canvas.on { opacity: 1; }";
shadow.append(style);
const live = new Map(); // element → { canvas, renderer }

// Light or dark page, from the colour behind the content.
function lightPage() {
  for (const el of [document.body, document.documentElement]) {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(el ? getComputedStyle(el).backgroundColor : "");
    if (m && (m[4] == null || +m[4] > 0.5)) return (0.2126 * m[1] + 0.7152 * m[2] + 0.0722 * m[3]) / 255 > 0.5;
  }
  return !matchMedia("(prefers-color-scheme: dark)").matches;
}
let light = true;

function usable(el, b) {
  if (b.width < 28 || b.height < 20 || b.width > innerWidth * 0.9 || b.height > Math.min(420, innerHeight * 0.7)) return false;
  if (b.bottom < 0 || b.top > innerHeight || b.right < 0 || b.left > innerWidth) return false;
  if (el.closest("gp-page-tools, gp-boost, gp-bubble-layer")) return false;
  const cs = getComputedStyle(el);
  return cs.visibility !== "hidden" && cs.display !== "none" && +cs.opacity > 0.1;
}
function attach(el) {
  const canvas = document.createElement("canvas");
  shadow.append(canvas);
  let renderer = null;
  const r = parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0;
  try {
    renderer = __engine.createSoapBubbleRenderer(canvas, el, __engine.normalizeSoapBubble({
      ...LOOK, radius: Math.max(6, r), environment: light ? "soft" : "studio", paused: reduced,
    }), () => canvas.classList.add("on"));
  } catch {}
  if (!renderer) { canvas.remove(); return false; }
  renderer.setLightTheme(light);
  live.set(el, { canvas, renderer });
  place(el, live.get(el));
  return true;
}
function detach(el) {
  const it = live.get(el);
  if (!it) return;
  try { it.renderer.dispose(); } catch {}
  it.canvas.remove();
  live.delete(el);
}
function place(el, it) {
  const b = el.getBoundingClientRect();
  const w = b.width + BLEED * 2, h = b.height + BLEED * 2;
  const s = it.canvas.style;
  if (s.width !== `${w}px`) s.width = `${w}px`;
  if (s.height !== `${h}px`) s.height = `${h}px`;
  s.transform = `translate(${b.left - BLEED}px, ${b.top - BLEED}px)`;
}

// Which elements get films: the ones on screen, form fields first, then buttons, then the rest.
function pick() {
  queued = false;
  if (!document.documentElement.contains(layerHost)) document.documentElement.append(layerHost);
  light = lightPage();
  const rank = (el) => (el.matches("input, textarea, [role=search], [role=searchbox], [role=combobox]") ? 0 : el.matches("button, [role=button], a") ? 1 : 2);
  const found = [];
  for (const el of document.querySelectorAll(PICK)) {
    if (found.length > 200) break;
    const b = el.getBoundingClientRect();
    if (usable(el, b)) found.push([rank(el), b.top, el]);
  }
  // A button inside a picked search box doesn't get its own film.
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const keep = [];
  for (const [, , el] of found) {
    if (keep.length >= MAX) break;
    if (keep.some((k) => k.contains(el) || el.contains(k))) continue;
    keep.push(el);
  }
  const want = new Set(keep);
  for (const el of [...live.keys()]) if (!want.has(el) || !el.isConnected) detach(el);
  for (const el of keep) if (!live.has(el)) attach(el);
  follow();
}
let queued = false, timer = 0;
const later = (ms = 300) => { if (queued) return; queued = true; clearTimeout(timer); timer = setTimeout(pick, ms); };

// Films follow their elements: every frame while the page moves, then they rest.
let raf = 0, still = 0;
function follow() {
  if (raf) return;
  raf = requestAnimationFrame(function step() {
    raf = 0;
    let moved = false;
    for (const [el, it] of live) {
      const before = it.canvas.style.transform;
      place(el, it);
      if (it.canvas.style.transform !== before) moved = true;
    }
    still = moved ? 0 : still + 1;
    if (still < 30) raf = requestAnimationFrame(step);
  });
}
addEventListener("scroll", () => { still = 0; follow(); later(250); }, { passive: true, capture: true });
addEventListener("resize", () => later(150));
addEventListener("pointermove", (e) => {
  for (const [el, it] of live) {
    const b = el.getBoundingClientRect();
    const inside = e.clientX >= b.left && e.clientX <= b.right && e.clientY >= b.top && e.clientY <= b.bottom;
    const rad = Math.max(1, Math.min(b.width, b.height) / 2);
    it.renderer.pointer((e.clientX - b.left - b.width / 2) / rad, -(e.clientY - b.top - b.height / 2) / rad, inside);
  }
}, { passive: true });
addEventListener("pointerdown", (e) => { for (const [el, it] of live) if (el.contains(e.target)) it.renderer.press(true); }, { passive: true, capture: true });
addEventListener("pointerup", () => { for (const it of live.values()) it.renderer.press(false); }, { passive: true, capture: true });
new MutationObserver(() => later()).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "open", "hidden", "style"] });
document.addEventListener("visibilitychange", () => { if (!document.hidden) later(50); });
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => later(50), { once: true }); else later(50);
