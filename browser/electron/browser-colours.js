// Browser colours (ghost://appearance): the gradient behind the whole browser, editable per theme,
// and "Match the current tab", which tints it with the colour of the page you're on.
//
// The colour maths is ui/gradient-theme.js (shared with the new-tab page and the editor page). This
// module keeps settings.gradient, works out the active tab's colour, and pushes the look to:
//   the main window      send("ui:gradient", look)        → ui/fx-theme.js
//   overlays             main.js overlayLook().grad        → ui/overlay-look.js (palette, island panel, Show me…)
//   ghost:// pages       store.gradient (new pages) + window.__gpGrad (open ones, electron/internal.js)
//   new-tab pages        the URL hash (.g…) + window.__gpGrad (ui/newtab.js)
//   the accent           appearance.js accentLook() asks gradientAccent() first
//
// The tab's colour, cheapest first: the page's theme-color (Electron's did-change-theme-color, free),
// its favicon's dominant colour (already in memory as a data: URL), then once per site a 48px strip
// captured from the top of the page. Nothing runs on a timer: it's recomputed on tab switches,
// navigations, theme-color changes and favicon changes, and colours are cached per site.
import { nativeImage, ipcMain } from "electron";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "../ui/accent-palette.js";
import "../ui/gradient-theme.js";

const G = globalThis.gpGradientTheme;
const palette = globalThis.gpAccentPalette;

let api = null; // the one instance, for appearance.js and main.js
/** The accent the gradient suggests ({ name: "custom", vars, pointer, hexNight, hexDay }), or null. */
export const gradientAccent = () => api?.accent() ?? null;
/** The new-tab URL's ".g…" part ("" for the default gradient). */
export const gradientHash = (settings) => G.toHash(settings?.gradient);
/** The look for views outside the main window (overlays): follows the tab only in "everything". */
export const overlayGradient = () => api?.pageLook() ?? null;

/**
 * The strongest colour in an image: hue buckets weighted by chroma (greys and near-blacks don't vote),
 * or the plain average when nothing in it is colourful. → "#rrggbb" or null.
 */
export function dominantColour(img, width = 48) {
  if (!img || img.isEmpty()) return null;
  const small = img.getSize().width > width ? img.resize({ width, quality: "good" }) : img;
  const { width: w, height: h } = small.getSize();
  const px = small.toBitmap(); // BGRA
  const BINS = 24, weight = new Float64Array(BINS), sums = Array.from({ length: BINS }, () => [0, 0, 0]);
  const avg = [0, 0, 0];
  let n = 0;
  for (let i = 0; i + 3 < px.length && i < w * h * 4; i += 4) {
    if (px[i + 3] < 128) continue; // transparent corners of icons
    const rgb = [px[i + 2], px[i + 1], px[i]];
    avg[0] += rgb[0]; avg[1] += rgb[1]; avg[2] += rgb[2]; n++;
    const [L, a, b] = palette.rgbToOklab(rgb);
    const C = Math.hypot(a, b);
    if (C < 0.05 || L < 0.2 || L > 0.95) continue;
    const wgt = C * C;
    const bin = Math.floor((((Math.atan2(b, a) * 180) / Math.PI + 360) % 360) / (360 / BINS)) % BINS;
    weight[bin] += wgt;
    for (let k = 0; k < 3; k++) sums[bin][k] += rgb[k] * wgt;
  }
  if (!n) return null;
  let best = -1, bestW = 0;
  for (let i = 0; i < BINS; i++) if (weight[i] > bestW) { bestW = weight[i]; best = i; }
  if (best >= 0 && bestW > n * 0.0015) return palette.rgbToHex(sums[best].map((v) => v / weight[best]));
  return palette.rgbToHex(avg.map((v) => v / n));
}

/**
 * ctx: { settings, saveSettings, send, store, kit (internal.js internalKit), liveAccent(), accentNow() → { name, vars, hex },
 *        isNewTab(url), setTheme(theme), openInternal(name), backdrops() (repaints the Ghost backdrop in open tabs) }
 * The glide (anim) is skipped by the pages themselves when the system asks for reduced motion (.gp-rm, ui/fx-accent.css).
 */
export function setupBrowserColours(ctx) {
  const { settings, send, store, kit } = ctx;
  const conf = () => G.cleanSettings(settings.gradient);
  let tabs = null;
  const themeColours = new Map(); // webContents id → "#hex" | null (the page's theme-color)
  const captured = new Map(); // site + path → "#hex" | null (the top strip of the page, once per page, kept for the session)
  const favColours = new Map(); // favicon data URL key → "#hex" | null
  const stats = { captures: 0, pushes: 0, computes: 0 };
  let lastWeb = { colour: null, host: "" }; // the last web page shown: for "everything" on new-tab/ghost:// pages, and the editor
  let current = { colour: null, source: "off" };
  let winLook = G.look(settings.gradient), pageLookV = winLook;
  let sent = { win: "", page: "", accent: JSON.stringify(winLook.accent) };
  store.gradient = { cls: winLook.cls, vars: winLook.vars }; // ghost:// pages rendered before the first tab
  const memo = new Map();
  const lookOf = (colour, surface) => {
    const key = `${surface}|${colour}|${JSON.stringify(settings.gradient ?? null)}`;
    if (!memo.has(key)) { stats.computes++; if (memo.size > 60) memo.clear(); memo.set(key, G.look(settings.gradient, { colour, surface })); }
    return memo.get(key);
  };

  // ---------- The active tab's colour ----------
  const urlOf = (t) => { try { return t.asleep?.url || t.wc.getURL(); } catch { return ""; } };
  function favColour(t) {
    const src = typeof t.favicon === "string" && t.favicon.startsWith("data:image/") && !t.favicon.startsWith("data:image/svg") ? t.favicon : null;
    if (!src) return null;
    const key = `${src.length}|${src.slice(-64)}`;
    if (!favColours.has(key)) {
      let hex = null;
      try { hex = dominantColour(nativeImage.createFromDataURL(src), 32); } catch {}
      if (favColours.size > 300) favColours.clear();
      favColours.set(key, hex);
    }
    return favColours.get(key);
  }
  /** { colour, source, host, internal?, needsCapture? } for a tab, with the per-site rules applied. */
  function colourFor(t) {
    const url = urlOf(t);
    let u = null;
    try { u = new URL(url); } catch {}
    if (!u || !/^(https?|file):$/.test(u.protocol) || ctx.isNewTab?.(url)) return { colour: null, source: "internal", internal: true };
    const host = u.protocol === "file:" ? "file" : G.site(u.hostname);
    const f = conf().follow;
    const rule = f.sites[host];
    if (rule === "mine") return { colour: null, source: "site: my gradient", host };
    if (rule) return { colour: rule, source: "site: pinned", host };
    const key = `${host}${u.pathname}`;
    const options = [["theme-color", themeColours.get(t.wc?.id)], ["favicon", favColour(t)], ["page", captured.get(key)]];
    for (const [source, c] of options) if (c && (!f.ignoreNeutral || G.classify(c) === "ok")) return { colour: c, source, host };
    const neutral = options.find(([, c]) => c);
    return { colour: null, source: neutral ? `ignored (${G.classify(neutral[1])} ${neutral[0]})` : "no colour", host, needsCapture: !captured.has(key) && !options[0][1], key }; // a page that names its colour (even grey) isn't captured
  }
  function activeColour() {
    const f = conf().follow;
    const t = tabs?.active;
    const r = t ? colourFor(t) : { colour: null, source: "none", internal: true };
    if (!r.internal) lastWeb = { colour: r.colour, host: r.host, source: r.source };
    if (!f.on) return { ...r, colour: null, source: "off" };
    // "Everything": a new tab or ghost:// page keeps the colour of the page you came from.
    if (r.internal && f.scope === "everything") return { ...r, colour: lastWeb.colour, source: "kept from the last page" };
    return r;
  }

  // ---------- Pushing ----------
  function refresh({ anim = true, edited = false } = {}) {
    current = activeColour();
    winLook = lookOf(current.colour, "window");
    pageLookV = lookOf(current.colour, "page");
    const w = JSON.stringify(winLook), p = JSON.stringify(pageLookV), a = JSON.stringify(winLook.accent);
    if (w !== sent.win || edited) { sent.win = w; send("ui:gradient", { ...winLook, anim }); stats.pushes++; }
    store.gradient = { cls: pageLookV.cls, vars: pageLookV.vars };
    const accentChanged = a !== sent.accent;
    sent.accent = a;
    if (accentChanged || edited) ctx.liveAccent?.(); // ui:accent, store.accent, the cursor, new-tab URL, island
    if (p !== sent.page || accentChanged) { sent.page = p; pushPages(anim); }
    // The Ghost backdrop behind websites paints the user's own Night gradient (not the tab's tint).
    const night = JSON.stringify(conf().night);
    if (night !== sent.night) { sent.night = night; ctx.backdrops?.(); }
  }
  let timer = null;
  const soon = () => { if (!timer) timer = setTimeout(() => { timer = null; refresh(); }, 30); };
  function pushPages(anim) {
    const msg = JSON.stringify({ grad: { cls: pageLookV.cls, vars: pageLookV.vars }, accent: ctx.accentNow?.() ?? null, anim }).replace(/</g, "\\u003c");
    for (const t of tabs?.tabs.values() ?? []) {
      const url = urlOf(t);
      if (!(url.startsWith("ghost://") || ctx.isNewTab?.(url))) continue;
      t.wc.executeJavaScript(`window.__gpGrad && window.__gpGrad(${msg})`, false).catch(() => {});
    }
  }

  // Once per site: the colour of the top of the page, when the page gave nothing better.
  let capturing = false;
  async function captureTop(t, key) {
    if (capturing || captured.has(key) || !t?.view || !colourFor(t).needsCapture) return; // the theme-color may have come meanwhile
    capturing = true;
    try {
      const b = t.view.getBounds();
      const img = await t.wc.capturePage({ x: 0, y: 0, width: Math.max(1, Math.min(b.width, 1200)), height: Math.max(1, Math.min(48, b.height)) });
      captured.set(key, dominantColour(img, 64));
      stats.captures++;
    } catch { captured.set(key, null); } finally { capturing = false; }
    if (captured.size > 500) captured.delete(captured.keys().next().value);
    if (tabs?.active === t) refresh();
  }

  function hook(wc) {
    const id = wc.id;
    wc.on("did-change-theme-color", (_e, c) => { themeColours.set(id, G.parseColour(c)); if (tabs?.active?.wc === wc) soon(); });
    // A new document has its own meta (or none).
    wc.on("did-start-navigation", (d, _u, inPlace, main) => { if ((d?.isMainFrame ?? main) && !(d?.isSameDocument ?? inPlace)) themeColours.delete(id); });
    wc.on("did-stop-loading", async () => {
      if (!conf().follow.on || wc.isDestroyed()) return;
      // The event doesn't always arrive for a page that set its meta before we listened (or in a
      // sleeping tab's restore): read the meta once the page has loaded. One small call per load.
      if (!themeColours.get(id) && /^(https?|file):/.test(wc.getURL())) {
        const c = await wc.executeJavaScript(`(() => { const m = [...document.querySelectorAll('meta[name="theme-color" i]')].find((x) => !x.media || matchMedia(x.media).matches); return m ? m.content : null; })()`, false).catch(() => null);
        if (c && !wc.isDestroyed()) { themeColours.set(id, G.parseColour(c)); if (tabs?.active?.wc === wc) soon(); }
      }
      const t = tabs?.active;
      if (t?.wc !== wc) return;
      const r = colourFor(t);
      if (r.needsCapture && r.key) setTimeout(() => { if (tabs?.active === t) captureTop(t, r.key); }, 600);
    });
    // A new-tab or ghost:// page that loads while the tab tints the browser ("everything").
    wc.on("dom-ready", () => { if (current.colour && conf().follow.scope === "everything") pushPages(false); });
    wc.once("destroyed", () => themeColours.delete(id));
  }
  function attachTabs(t) {
    tabs = t;
    t.on("created", hook);
    for (const x of t.tabs.values()) if (x.wc) hook(x.wc);
    t.on("change", soon); // switches, navigations, favicons
    refresh({ anim: false });
  }

  // ---------- Changing settings ----------
  let saveTimer = null;
  const saveSoon = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => ctx.saveSettings(), 250); };
  /** Merges a change into settings.gradient: { night?, day?, accent?, follow? (merged), saved? }. */
  function set(patch = {}) {
    const c = conf();
    const next = { ...c, ...patch, follow: { ...c.follow, ...(patch.follow ?? {}), sites: { ...c.follow.sites, ...(patch.follow?.sites ?? {}) } } };
    if (patch.follow?.sites) for (const [h, v] of Object.entries(patch.follow.sites)) if (!v) delete next.follow.sites[h];
    settings.gradient = G.cleanSettings(next);
    saveSoon();
    refresh({ anim: false, edited: true });
    return state();
  }
  const reset = (theme) => set(theme === "both" ? { night: G.DEFAULTS.night, day: G.DEFAULTS.day } : { [theme === "day" ? "day" : "night"]: G.DEFAULTS[theme === "day" ? "day" : "night"] });
  function saveCurrent(name) {
    const c = conf();
    const id = `g-${Date.now().toString(36)}`;
    return set({ saved: [...c.saved, { id, name, night: c.night, day: c.day }].slice(-40) });
  }
  function useSaved(id) {
    const g = conf().saved.find((x) => x.id === id) ?? G.PRESETS.find((p) => p.id === id);
    return g ? set({ night: g.night, day: g.day }) : state();
  }
  const removeSaved = (id) => set({ saved: conf().saved.filter((x) => x.id !== id) });
  // Picking a named accent (menu, settings) means "keep my accent", even over a custom gradient.
  function keepAccent() { if (settings.gradient && conf().accent !== "keep") { settings.gradient = { ...conf(), accent: "keep" }; refresh({ anim: false }); } }

  function state() {
    return { gradient: conf(), presets: G.PRESETS, theme: settings.theme, current: { ...current }, lastWeb: { ...lastWeb },
      following: winLook.following, custom: winLook.custom, stats: { ...stats } };
  }

  ipcMain.handle("gradient:get", () => ({ ...winLook, anim: false }));

  // ---------- ghost://appearance ----------
  const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
  async function page(url, { action, form }) {
    if (url.host !== "appearance") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    switch (action) {
      case "lib.js": // the colour maths, for the editor's own preview
        return new Response(`${LIB()}`, { headers: { "content-type": "text/javascript" } });
      case "state": return json(state());
      case "set": { let v = {}; try { v = JSON.parse(f("v") || "{}"); } catch {} return json(set(v)); }
      case "reset": return json(reset(f("theme")));
      case "save": return json(saveCurrent(f("name")));
      case "use": return json(useSaved(f("id")));
      case "delete": return json(removeSaved(f("id")));
      case "site": { const h = G.site(f("host")); const m = f("mode"); return json(h ? set({ follow: { sites: { [h]: m === "mine" || /^#[0-9a-f]{6}$/i.test(m) ? m : "" } } }) : state()); }
      case "theme": { // after answering: switching the theme reloads ghost:// pages, this one included
        const th = f("theme") === "day" ? "day" : "night";
        setTimeout(() => ctx.setTheme?.(th), 80);
        return json({ ...state(), theme: th });
      }
      default:
        if (action) return kit.back("ghost://appearance");
        return kit.html(render());
    }
  }
  let lib = null;
  const UI = path.join(path.dirname(fileURLToPath(import.meta.url)), "../ui");
  const LIB = () => lib ?? (lib = ["accent-palette.js", "gradient-theme.js"].map((f) => fs.readFileSync(path.join(UI, f), "utf8")).join("\n"));

  function render() {
    const { esc, token } = kit;
    return kit.page({ title: "Browser colours", theme: settings.theme, style: PAGE_STYLE, body: `
      <h1>Browser colours<span>.</span></h1>
      <p class="lede">The gradient behind the whole browser: tabs, toolbar, sidebar, menus, these pages and the new tab. Night and Day each have their own.
        Drag a colour and everything follows as you go. A wallpaper other than <b>Ghost</b> sits on top of the background (glass and text still follow).</p>
      <div class="ap-top">
        <div class="ap-themes lg-seg" role="tablist" aria-label="Which theme">
          <button type="button" role="tab" data-theme="night">Night</button><button type="button" role="tab" data-theme="day">Day</button>
        </div>
        <span class="ap-note" id="theme-note"></span>
      </div>
      <div class="ap-grid">
        <div class="card ap-edit">
          <div class="ap-bar" id="bar" aria-hidden="true"></div>
          <div class="ap-stops" id="stops"></div>
          <label class="ap-row"><span><b>Angle</b><small>Which way the glow washes across.</small></span><input type="range" min="0" max="360" step="5" id="angle"><output id="angle-o"></output></label>
          <label class="ap-row"><span><b>Glow</b><small>How strong the coloured light is.</small></span><input type="range" min="0" max="150" step="5" id="glow"><output id="glow-o"></output></label>
          <label class="ap-row"><span><b>Accent follows the gradient</b><small>Buttons, focus rings and the ghost take the main glow's colour. Off: your accent colour stays.</small></span><input type="checkbox" id="accent"></label>
          <p class="ap-check" id="check" role="status"></p>
          <div class="ap-btns"><button class="gp-btn gp-btn-glass sm" type="button" id="reset">Reset to default</button><button class="gp-btn gp-btn-glass sm" type="button" id="reset-both">Reset Night and Day</button></div>
        </div>
        <div class="ap-previews" id="previews" aria-label="Preview"></div>
      </div>
      <h2 class="ap-h">Presets</h2>
      <div class="ap-presets" id="presets"></div>
      <h2 class="ap-h">Saved</h2>
      <div class="card ap-saved"><div class="ap-saverow"><input class="ap-in" id="name" maxlength="30" placeholder="Name these colours"><button class="gp-btn gp-btn-primary sm" type="button" id="save">Save</button></div><div id="saved"></div></div>
      <h2 class="ap-h" id="follow">Match the current tab</h2>
      <div class="card ap-opts">
        <label class="ap-row"><span><b>Match the current tab</b><small>The browser takes its colours from the page you're on (its theme colour, icon or header) and glides to the next one when you switch tabs.</small></span><input type="checkbox" data-f="on"></label>
        <label class="ap-row"><span><b>How strong</b><small>A subtle tint, up to the page's colours in full.</small></span><input type="range" min="10" max="100" step="5" data-f="strength"><output id="strength-o"></output></label>
        <label class="ap-row"><span><b>What it colours</b></span><select class="ap-in" data-f="scope"><option value="chrome">Tabs and toolbar only</option><option value="sidebar">Tabs, toolbar and sidebar</option><option value="everything">Everything (menus, new tab, these pages)</option></select></label>
        <label class="ap-row"><span><b>Skip dull pages</b><small>Very dark, very light and grey pages keep your gradient.</small></span><input type="checkbox" data-f="ignoreNeutral"></label>
        <label class="ap-row"><span><b>Keep text readable</b><small>Adjusts text colours and the glow so writing stays easy to read.</small></span><input type="checkbox" data-f="readable"></label>
        <p class="ap-now" id="now"></p>
        <div class="ap-btns" id="site-btns"></div>
        <div id="sites"></div>
      </div>
      <script src="ghost://appearance/lib.js?t=${esc(token)}"></script>
      <script>${PAGE_SCRIPT(token)}</script>` });
  }

  // ---------- Palette, menu, settings hub ----------
  function commands() {
    const on = conf().follow.on;
    return [
      { id: "browser-colours", title: "Edit browser colours", sub: "The gradient behind the whole browser, Night and Day", group: "Settings & help", icon: "sun",
        run: () => ctx.openInternal?.("appearance"), keywords: "gradient colours colors theme background red black white appearance edit customise" },
      { id: "browser-colours-follow", title: on ? "Stop matching the current tab's colours" : "Match the current tab's colours", sub: "The browser's colours follow the page you're on", group: "Settings & help", icon: "sun",
        run: () => set({ follow: { on: !on } }), keywords: "match tab page colour color theme follow tint site" },
    ];
  }
  function hubControls() {
    return {
      followTab: { title: "Match the current tab", desc: "The browser's colours follow the page you're on (Browser colours has the rest).", k: "gradient colour color tab page follow match tint theme",
        get: () => conf().follow.on, set: (v) => set({ follow: { on: !!v } }) },
    };
  }

  api = { accent: () => winLook.accent, pageLook: () => ({ cls: pageLookV.cls, vars: pageLookV.vars }), winLook: () => winLook };
  return { attachTabs, refresh, set, reset, saveCurrent, useSaved, removeSaved, keepAccent, state, page, commands, hubControls, colourFor, stats };
}

const PAGE_STYLE = `
  .wrap { max-width: 980px; }
  .ap-top { display: flex; align-items: center; gap: 14px; margin-bottom: 18px; flex-wrap: wrap; }
  .ap-themes button { min-width: 88px; height: 34px; padding: 0 18px; font: 550 13px/1 var(--gp-ui); }
  .ap-note { color: var(--gp-text-3); font-size: 13px; }
  .ap-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 18px; align-items: start; }
  @media (max-width: 1100px) { .ap-grid { grid-template-columns: 1fr; } .ap-previews { flex-direction: row !important; } .ap-mock { flex: 1; } }
  @media (max-width: 620px) { .ap-previews { flex-direction: column !important; } .ap-mock { flex: none; } }
  .ap-edit, .ap-opts, .ap-saved { padding: 18px 20px; }
  .ap-bar { height: 52px; border-radius: 16px; margin-bottom: 16px; box-shadow: inset 0 1.5px 1.5px -.5px rgba(255, 255, 255, .5), inset 0 0 0 1px rgba(255, 255, 255, .14); }
  .ap-stops { display: flex; flex-direction: column; align-items: stretch; gap: 8px; margin-bottom: 12px; }
  .ap-stops > .gp-btn { align-self: flex-start; }
  .ap-stop { display: flex; align-items: center; gap: 12px; min-height: 34px; }
  .ap-stop span { flex: 1; font-size: 13.5px; color: var(--gp-text-1); }
  .ap-stop code { font: 12px var(--gp-mono); color: var(--gp-text-3); }
  .ap-row { position: relative; display: flex; align-items: center; gap: 16px; min-height: 56px; box-sizing: border-box; padding: 9px 0; border-top: 1px solid var(--pg-hair); }
  .ap-opts > .ap-row:first-child { border-top: 0; }
  .ap-row > span { flex: 1; display: flex; flex-direction: column; gap: 3px; }
  .ap-row b { font-size: 14px; font-weight: 500; }
  .ap-row small { color: var(--gp-text-2); font-size: 12.5px; line-height: 1.45; }
  .ap-row input[type=range] { width: 150px; }
  .ap-row output { width: 42px; text-align: right; font: 12px var(--gp-mono); color: var(--gp-text-2); }
  .ap-check { margin: 10px 0 14px; font-size: 13px; line-height: 1.5; color: var(--gp-text-2); }
  .ap-check b { color: var(--gp-text-1); }
  .ap-btns { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 6px; }
  .ap-h { margin: 30px 0 10px 4px; font: 600 14px/1.3 var(--gp-ui); color: var(--gp-text-2); }
  .ap-presets { display: grid; grid-template-columns: repeat(auto-fill, minmax(128px, 1fr)); gap: 12px; }
  .ap-preset { border: 0; padding: 6px 6px 0; border-radius: 20px; cursor: pointer; text-align: left; color: var(--gp-text-1); background: var(--pg-card); box-shadow: var(--lg-lip), var(--lg-line); transition: transform var(--lg-d-spring) var(--lg-spring), box-shadow var(--gp-d-2); }
  .ap-preset:hover { transform: translateY(-3px); } .ap-preset:active { transform: scale(.955); transition-duration: var(--lg-d-press); }
  .ap-preset i { display: block; height: 60px; border-radius: 14px; box-shadow: inset 0 1.5px 1.5px -.5px rgba(255, 255, 255, .5), inset 0 0 0 1px rgba(255, 255, 255, .12); }
  .ap-preset b { display: block; padding: 10px 8px 12px; font: 550 13px var(--gp-ui); }
  .ap-preset.on { box-shadow: var(--lg-lip), inset 0 0 0 2px var(--gp-accent), 0 8px 22px -10px color-mix(in srgb, var(--gp-accent) 70%, transparent); }
  .ap-saverow { display: flex; gap: 10px; align-items: center; margin-bottom: 10px; } .ap-saverow .ap-in { flex: 1; }
  .ap-saved .ap-note { margin: 0; }
  .ap-item { display: flex; align-items: center; gap: 12px; padding: 9px 0; border-top: 1px solid var(--pg-hair); }
  .ap-item i { width: 52px; height: 28px; border-radius: 10px; flex: none; box-shadow: inset 0 1px 1px -.5px rgba(255, 255, 255, .6), inset 0 0 0 1px rgba(255, 255, 255, .14); }
  .ap-item span { flex: 1; font-size: 14px; }
  .ap-now { margin: 12px 0 6px; font-size: 13px; color: var(--gp-text-2); }
  .ap-now i { display: inline-block; width: 14px; height: 14px; border-radius: 5px; vertical-align: -2px; margin-right: 5px; box-shadow: inset 0 0 0 1px var(--gp-line-3); }
  .ap-previews { display: flex; flex-direction: column; gap: 14px; }
  /* The window in small. Its parts are glass in miniature: a blur, a rim of light and the theme's own tint. */
  .ap-mock { position: relative; overflow: hidden; border-radius: 20px; height: 236px; box-sizing: border-box; box-shadow: inset 0 0 0 1px var(--gp-line-2), 0 16px 34px -22px rgba(0, 0, 0, .6); font: 10px/1.2 var(--gp-ui); --m-hi: rgba(255, 255, 255, .5); --m-raise: rgba(255, 255, 255, .13); }
  .ap-mock.is-day { --m-hi: #fff; --m-raise: rgba(255, 255, 255, .8); }
  .ap-mock i { font-style: normal; }
  .ap-mock .bg { position: absolute; inset: 0; }
  .ap-mock .lg-wall { position: absolute; } .ap-mock.is-own .lg-wall { display: none; } .ap-mock .lg-wall::after { background: rgba(5, 3, 4, .22); } .ap-mock.is-day .lg-wall::after { background: rgba(250, 246, 247, .2); }
  .ap-mock .w2 { scale: -1 1; }
  .ap-mock :is(.orb, .tabs, .nav, .tool, .side) { position: absolute; box-sizing: border-box; background: var(--m-tint); backdrop-filter: blur(7px) saturate(1.5); box-shadow: inset 0 1px 1px -.5px var(--m-hi), inset 0 0 0 .75px var(--m-line), 0 3px 9px -4px rgba(0, 0, 0, .5); }
  .ap-mock .orb { left: 9px; top: 8px; width: 20px; height: 20px; border-radius: 50%; }
  .ap-mock .orb::after { content: ""; position: absolute; inset: 6px 6.5px; border-radius: 4px 4px 1px 1px; background: var(--gp-accent); }
  .ap-mock .tabs { left: 33px; top: 8px; height: 20px; padding: 2px; border-radius: 10px; display: flex; gap: 2px; }
  .ap-mock .tab { width: 66px; box-sizing: border-box; border-radius: 8px; padding: 2.5px 8px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ap-mock .tab.a { background: var(--m-raise); box-shadow: inset 0 1px 1px -.5px var(--m-hi); }
  .ap-mock .nav { left: 9px; top: 33px; width: 42px; height: 20px; border-radius: 10px; }
  .ap-mock .nav::after { content: ""; position: absolute; inset: 9px 9px auto; height: 2px; border-radius: 2px; background: currentColor; opacity: .5; }
  .ap-mock .tool { left: 55px; right: 118px; top: 33px; height: 20px; border-radius: 10px; padding: 4.5px 10px; white-space: nowrap; overflow: hidden; }
  .ap-mock .pagebox { position: absolute; left: 9px; right: 118px; top: 58px; bottom: 9px; border-radius: 10px; background: #fff; box-sizing: border-box; padding: 14px; display: grid; grid-template-columns: repeat(3, 1fr); grid-auto-rows: 40px; gap: 7px; }
  .ap-mock .pagebox i { border-radius: 7px; background: #e9e7ec; } .ap-mock .pagebox::before { content: ""; grid-column: 1 / -1; height: 9px; width: 46%; align-self: center; border-radius: 5px; background: #cfccd4; }
  .ap-mock .side { right: 9px; width: 103px; top: 33px; bottom: 9px; border-radius: 14px; padding: 9px; display: flex; flex-direction: column; gap: 6px; }
  .ap-mock .side b { font: italic 600 13px/1 var(--gp-display); }
  .ap-mock .side .ask { align-self: flex-end; max-width: 88%; margin-top: auto; padding: 5px 7px; border-radius: 9px; background: var(--m-raise); box-shadow: inset 0 1px 1px -.5px var(--m-hi); line-height: 1.3; }
  .ap-mock .side i { display: block; height: 4px; border-radius: 3px; background: currentColor; opacity: .26; } .ap-mock .side i + i { width: 66%; }
  .ap-mock .side .say { display: flex; justify-content: flex-end; padding: 4px; margin: 3px -4px -4px; border-radius: 10px; background: rgba(0, 0, 0, .16); box-shadow: inset 0 1px 2px rgba(0, 0, 0, .25), inset 0 0 0 .75px var(--m-line); } .ap-mock.is-day .side .say { background: rgba(0, 0, 0, .045); }
  .ap-mock .btn { border-radius: 7px; padding: 4px 8px; font-weight: 600; box-shadow: inset 0 1px 1px -.5px rgba(255, 255, 255, .7); }
  .ap-mock .lbl { position: absolute; left: 17px; bottom: 16px; font: 600 11.5px var(--gp-ui); padding: 4px 10px; border-radius: 999px; background: rgba(20, 14, 18, .62); color: #fff; }
`;

// The editor page's script: keeps one request in flight while dragging, and redraws its preview
// with the same maths (ghost://appearance/lib.js) the browser uses.
const PAGE_SCRIPT = (token) => `(() => {
  const T = ${JSON.stringify(token)}, G = window.gpGradientTheme, $ = (id) => document.getElementById(id);
  let st = null, editing = null, busy = false, queued = null;
  const call = (action, params = {}) => fetch("ghost://appearance/" + action + "?" + new URLSearchParams({ t: T, ...params })).then((r) => r.json());
  const LABELS = ["Main glow", "Second glow", "Deep glow"];
  function send(patch) {
    queued = patch;
    if (busy) return;
    const go = () => { const p = queued; queued = null; busy = true;
      call("set", { v: JSON.stringify(p) }).then((s) => { busy = false; if (queued) go(); else { st = s; draw(false); } }).catch(() => { busy = false; }); };
    go();
  }
  const spec = () => st.gradient[editing];
  function patchSpec(ch) { st.gradient[editing] = { ...spec(), ...ch }; draw(false); send({ [editing]: st.gradient[editing] }); }
  const css = (g, theme) => { const c = G.canonical(g, theme); return "linear-gradient(" + g.angle + "deg, " + c[0] + ", " + c[1] + " 35%, " + c[2] + " 65%, " + c.at(-1) + ")"; };
  function mock(g, theme, accentVars) {
    const k = G.tokens(g, theme, { readable: true });
    const day = theme === "day";
    const acc = accentVars ? accentVars[day ? "--gpa-day-accent" : "--gpa-accent"] : null;
    const el = document.createElement("div");
    el.className = "ap-mock";
    const glow = (c, x, y, r) => "radial-gradient(" + r + "% " + r + "% at " + x + "% " + y + "%, " + c + ", transparent 70%)";
    const op = +k["au-op"];
    // The window in small: tabs, address and sidebar as glass over its wall. The wall is the silk, or the
    // colours alone once they are your own (as in the window itself).
    const own = !G.isDefault(g, theme), c = G.canonical(g, theme);
    el.innerHTML = '<div class="bg"></div><div class="lg-wall"><i class="w2"></i></div><i class="orb"></i><div class="tabs"><span class="tab a">Ghost-Prime</span><span class="tab">News</span></div><i class="nav"></i><div class="tool">ghost://appearance</div><div class="pagebox"><i></i><i></i><i></i></div>' +
      '<div class="side"><b>Ghost-Prime</b><span class="ask">Find me a quiet cafe</span><i></i><i></i><span class="say"><span class="btn">Send</span></span></div><span class="lbl">' + (day ? "Day" : "Night") + '</span>';
    el.classList.toggle("is-day", day); el.classList.toggle("is-own", own);
    el.querySelector(".bg").style.cssText = !own ? "background:" + k["au-base"] : "background:" + [glow(k["au-2"], 15, 0, 70), glow(k["au-1"], 95, 100, 75), glow(k["au-3"], 80, 0, 40)].join(",") + ", linear-gradient(" + k["au-angle"] + ", " + k["au-wash"] + ", " + k["au-base"] + " 75%); opacity:1; filter:saturate(" + (0.4 + op * 0.6) + ")";
    el.querySelector(".w2").style.background = "linear-gradient(112deg, " + c[1] + ", " + c[0] + " 34%, " + c[2] + " 66%, " + c[0] + ")";
    el.style.setProperty("--m-tint", k["glass-2"]); el.style.setProperty("--m-line", k["line-2"]);
    for (const s of el.querySelectorAll(".tab, .tool, .side")) s.style.color = k["text-2"];
    el.querySelector(".tab.a").style.color = k["text-1"];
    el.querySelector(".side").style.color = k["text-1"];
    const b = el.querySelector(".btn"); b.style.background = acc || "var(--gp-accent)"; b.style.color = (accentVars && accentVars[day ? "--gpa-day-text-on-accent" : "--gpa-text-on-accent"]) || "#fff";
    return el;
  }
  function draw(full = true) {
    const g = st.gradient, s = spec();
    for (const b of document.querySelectorAll(".ap-themes button")) b.setAttribute("aria-selected", String(b.dataset.theme === editing));
    $("theme-note").textContent = editing === st.theme ? "The browser is showing " + (editing === "day" ? "Day" : "Night") + "." : "";
    $("bar").style.background = css(s, editing);
    if (full || !document.activeElement?.matches?.("input[type=color]")) {
      const box = $("stops"); box.textContent = "";
      s.stops.forEach((c, i) => {
        const row = document.createElement("div"); row.className = "ap-stop";
        const last = i === s.stops.length - 1;
        row.innerHTML = '<input type="color" aria-label="Colour"><span></span><code></code>';
        row.querySelector("span").textContent = last ? "Background" : LABELS[i];
        row.querySelector("code").textContent = c;
        const inp = row.querySelector("input"); inp.value = c;
        inp.addEventListener("input", () => { const stops = [...spec().stops]; stops[i] = inp.value; row.querySelector("code").textContent = inp.value; patchSpec({ stops }); });
        if (!last && s.stops.length > 2) { const x = document.createElement("button"); x.className = "gp-btn gp-btn-glass sm"; x.type = "button"; x.textContent = "Remove"; x.onclick = () => patchSpec({ stops: spec().stops.filter((_, j) => j !== i) }); row.append(x); }
        box.append(row);
      });
      if (s.stops.length < 4) { const add = document.createElement("button"); add.className = "gp-btn gp-btn-glass sm"; add.type = "button"; add.textContent = "Add a glow colour";
        add.onclick = () => { const st0 = spec().stops; patchSpec({ stops: [...st0.slice(0, -1), G.mix(st0[0], st0.at(-1), 0.35), st0.at(-1)] }); draw(); }; box.append(add); }
    }
    $("angle").value = s.angle; $("angle-o").textContent = s.angle + "°";
    $("glow").value = Math.round(s.glow * 100); $("glow-o").textContent = Math.round(s.glow * 100) + "%";
    $("accent").checked = g.accent !== "keep";
    const k = G.tokens(s, editing, { readable: true });
    const surf = k["glass-solid"];
    const r = G.contrast(k["text-1"], k["au-base"]);
    $("check").innerHTML = "Text contrast <b>" + r.toFixed(1) + ":1</b> on the background " + (r >= 7 ? "(easy to read)" : r >= 4.5 ? "(readable)" : "(adjusted where it can be)") + (G.isDefault(s, editing) ? " · today's default look" : "");
    const acc = g.accent !== "keep" ? G.accentFor(g.night, g.day) : null;
    const pv = $("previews"); pv.textContent = ""; pv.append(mock(g.night, "night", acc && acc.vars), mock(g.day, "day", acc && acc.vars));
    // Presets and saved
    const pr = $("presets"); pr.textContent = "";
    for (const p of st.presets) {
      const b = document.createElement("button"); b.type = "button"; b.className = "ap-preset";
      const on = p.night.stops.join() === g.night.stops.join() && p.day.stops.join() === g.day.stops.join();
      b.classList.toggle("on", on);
      b.innerHTML = "<i></i><b></b>"; b.querySelector("b").textContent = p.name; b.querySelector("i").style.background = css(p[editing], editing);
      b.dataset.id = p.id; b.onclick = () => call("use", { id: p.id }).then((x) => { st = x; draw(); });
      pr.append(b);
    }
    const sv = $("saved"); sv.textContent = "";
    if (!g.saved.length) sv.innerHTML = '<p class="ap-note">Nothing saved yet.</p>';
    for (const x of g.saved) {
      const row = document.createElement("div"); row.className = "ap-item";
      row.innerHTML = '<i></i><span></span><button class="gp-btn gp-btn-glass sm" type="button">Use</button><button class="gp-btn gp-btn-glass sm" type="button">Delete</button>';
      row.querySelector("i").style.background = css(x[editing], editing); row.querySelector("span").textContent = x.name;
      const [use, del] = row.querySelectorAll("button");
      use.onclick = () => call("use", { id: x.id }).then((y) => { st = y; draw(); });
      del.onclick = () => call("delete", { id: x.id }).then((y) => { st = y; draw(); });
      sv.append(row);
    }
    // Follow the tab
    const f = g.follow;
    for (const el of document.querySelectorAll("[data-f]")) { const v = f[el.dataset.f]; if (el.type === "checkbox") el.checked = !!v; else if (el.type === "range") el.value = Math.round(v * 100); else el.value = v; }
    $("strength-o").textContent = Math.round(f.strength * 100) + "%";
    const lw = st.lastWeb, host = lw && lw.host;
    $("now").innerHTML = host ? "Last page: <b></b> " + (lw.colour ? '<i style="background:' + lw.colour + '"></i>' + lw.colour + " (" + lw.source + ")" : "(" + (lw.source || "no colour") + ")") : "Open a website, then come back to set a rule for it.";
    if (host) $("now").querySelector("b").textContent = host;
    const btns = $("site-btns"); btns.textContent = "";
    if (host) {
      const mine = document.createElement("button"); mine.className = "gp-btn gp-btn-glass sm"; mine.type = "button"; mine.textContent = "Always use my gradient on " + host;
      mine.onclick = () => call("site", { host, mode: "mine" }).then((y) => { st = y; draw(); });
      const pin = document.createElement("label"); pin.className = "gp-btn gp-btn-glass sm"; pin.textContent = "Pin a colour for " + host + " ";
      const pc = document.createElement("input"); pc.type = "color"; pc.value = lw.colour || "#3366ff"; pc.onchange = () => call("site", { host, mode: pc.value }).then((y) => { st = y; draw(); });
      pin.append(pc); btns.append(mine, pin);
    }
    const sites = $("sites"); sites.textContent = "";
    for (const [h, m] of Object.entries(f.sites)) {
      const row = document.createElement("div"); row.className = "ap-item";
      row.innerHTML = '<i></i><span></span><button class="gp-btn gp-btn-glass sm" type="button">Remove</button>';
      row.querySelector("i").style.background = m === "mine" ? css(g[editing], editing) : m;
      row.querySelector("span").textContent = h + (m === "mine" ? ": always my gradient" : ": pinned " + m);
      row.querySelector("button").onclick = () => call("site", { host: h, mode: "" }).then((y) => { st = y; draw(); });
      sites.append(row);
    }
  }
  $("angle").addEventListener("input", (e) => patchSpec({ angle: +e.target.value }));
  $("glow").addEventListener("input", (e) => patchSpec({ glow: +e.target.value / 100 }));
  $("accent").addEventListener("change", (e) => { st.gradient.accent = e.target.checked ? "follow" : "keep"; send({ accent: st.gradient.accent }); });
  $("reset").onclick = () => call("reset", { theme: editing }).then((s) => { st = s; draw(); });
  $("reset-both").onclick = () => call("reset", { theme: "both" }).then((s) => { st = s; draw(); });
  $("save").onclick = () => call("save", { name: $("name").value }).then((s) => { st = s; $("name").value = ""; draw(); });
  for (const b of document.querySelectorAll(".ap-themes button")) b.onclick = () => { editing = b.dataset.theme; call("theme", { theme: editing }).then((s) => { st = s; draw(); }); };
  for (const el of document.querySelectorAll("[data-f]")) el.addEventListener(el.type === "range" ? "input" : "change", () => {
    const k = el.dataset.f; const v = el.type === "checkbox" ? el.checked : el.type === "range" ? +el.value / 100 : el.value;
    st.gradient.follow[k] = v; if (k === "strength") $("strength-o").textContent = Math.round(v * 100) + "%";
    send({ follow: { [k]: v } });
  });
  call("state").then((s) => { st = s; editing = s.theme; draw(); });
})();`;
