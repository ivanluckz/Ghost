// The ghost buddy's wardrobe (README "Ghost wardrobe"): what it wears, on ghost://wardrobe, applied at once
// to the live buddy (ui/ghost-accessories.js draws it). Everything is free and there from the start.
//
//   settings.ghostWardrobe = { outfit: { hat, face, held, neck, back, feet, orbit: [ids], skin },
//     colors: { itemId: "#rrggbb" }, saved: [{ name, outfit, colors }], auto: { media, gaming, focus } }
//   auto outfits (off by default): headphones while media plays, the controller in gaming mode, the
//   graduation cap during a focus session; they're layered on the outfit, never saved into it.
//   ghost://wardrobe   the page: a live 3D preview (its own ghost: ui/ghost-buddy-3d.js createView), tabs per
//                      category, colours, randomize, saved outfits, reset, the auto toggles. Its modules are
//                      served from ghost://wardrobe/m/ (ui files and three.js, read-only); every change is a
//                      token-checked POST to ghost://wardrobe/api.
//   the buddy          asks with "ghost:wardrobe" when its 3D ghost starts; gets "ghost:outfit" on every change.
//
// INTEGRATION (main.js): wardrobe = setupWardrobe({ settings, saveSettings, root, theme, openInternal });
//   extraPage → wardrobe.page(url, o); refreshIsland → wardrobe.update(islandState()); palette → commands().

import { ipcMain } from "electron";
import fs from "node:fs";
import path from "node:path";
import { ITEMS, SKINS, SLOTS, CATEGORIES, normalizeOutfit, normalizeColors, emptyOutfit } from "../ui/ghost-accessories-catalog.js";
import { ghostLive } from "./ghost-buddy-settings.js";
import { readBuddyAddons } from "./ghost-buddy.js";
import { readThree, THREE_EXAMPLES } from "./three-files.js";
import { internalKit as K } from "./internal.js";

export const AUTO_DEFAULTS = { media: false, gaming: false, focus: false };
const MAX_SAVED = 40;
// What ghost://wardrobe/m/ serves: the preview's modules (ui) and three.js (build + the examples the ghost uses).
const UI_MODULES = new Set(["ghost-buddy-3d.js", "ghost-anim.js", "ghost-addons.js", "ghost-accessories.js", "ghost-accessories-catalog.js", "wardrobe-page.js"]);
const THREE_FILES = new Set(["build/three.module.js", "build/three.core.js", ...THREE_EXAMPLES]);

const cleanSaved = (list) => (Array.isArray(list) ? list : []).slice(0, MAX_SAVED).map((s) => ({
  name: String(s?.name ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || "Outfit", outfit: normalizeOutfit(s?.outfit), colors: normalizeColors(s?.colors) }));

/** The wardrobe's settings, cleaned. */
export function wardrobeOptions(settings) {
  const w = settings?.ghostWardrobe ?? {};
  const auto = { ...AUTO_DEFAULTS };
  for (const k of Object.keys(AUTO_DEFAULTS)) if (typeof w.auto?.[k] === "boolean") auto[k] = w.auto[k];
  return { outfit: normalizeOutfit(w.outfit), colors: normalizeColors(w.colors), saved: cleanSaved(w.saved), auto };
}

export function setupWardrobe({ settings, saveSettings, root, theme = () => "night", openInternal }) {
  const live = { media: false, gaming: false, focus: false };
  const opts = () => wardrobeOptions(settings);
  const save = (patch) => { settings.ghostWardrobe = { ...opts(), ...patch }; saveSettings(); push(); };

  /** The outfit the buddy wears now: the saved one plus whichever auto outfits are on and apply. */
  function effective() {
    const o = opts(), outfit = { ...o.outfit, orbit: [...o.outfit.orbit] }, applied = [];
    if (o.auto.media && live.media) { outfit.hat = "headphones"; applied.push("media"); }
    if (o.auto.focus && live.focus) { outfit.hat = "grad-cap"; applied.push("focus"); }
    if (o.auto.gaming && live.gaming) { outfit.held = "controller"; applied.push("gaming"); }
    if (exam) { outfit.face = "round-glasses"; applied.push("exam"); } // the practice-exam invigilator (electron/tutor.js setExam)
    return { outfit, colors: o.colors, applied };
  }
  let exam = false;
  /** The exam simulator's invigilator: round glasses while a practice exam runs (never saved into the outfit). */
  const setExam = (on) => { if (exam === !!on) return; exam = !!on; push(); };
  const buddyWc = () => { const w = ghostLive.buddy?.window; return w && !w.isDestroyed() && !w.webContents.isDestroyed() ? w.webContents : null; };
  let lastSent = "";
  function push(force = false) {
    const wc = buddyWc();
    if (!wc || wc.isLoading()) return;
    const msg = { ...effective(), music: live.media }, sig = JSON.stringify(msg);
    if (!force && sig === lastSent) return;
    lastSent = sig;
    try { wc.send("ghost:outfit", msg); } catch {}
  }
  const onAsk = (e) => { const wc = buddyWc(); if (wc && e.sender === wc) push(true); };
  ipcMain.on("ghost:wardrobe", onAsk);

  /** The island's state (main.js islandState()): media, gaming, the focus timer. */
  function update(st) {
    if (!st) return;
    const next = { media: !!st.media?.playing, gaming: !!st.gaming, focus: st.timer?.kind === "focus" && !st.timer.paused };
    if (next.media === live.media && next.gaming === live.gaming && next.focus === live.focus) return;
    Object.assign(live, next);
    push();
  }

  function state() {
    const o = opts();
    return { ...o, effective: effective(), live: { ...live } };
  }

  // ---------- ghost://wardrobe ----------
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  const js = (text) => new Response(text, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
  function staticFile(url) {
    const rest = decodeURIComponent(url.pathname).replace(/^\/m\//, "");
    if (rest.startsWith("ui/")) {
      const f = rest.slice(3);
      if (!UI_MODULES.has(f)) return new Response("Not found", { status: 404 });
      return js(fs.readFileSync(path.join(root, "ui", f), "utf8"));
    }
    if (rest.startsWith("three/")) {
      const f = rest.slice(6);
      if (!THREE_FILES.has(f)) return new Response("Not found", { status: 404 });
      try { return js(readThree(f)); } catch { return new Response("Not found", { status: 404 }); }
    }
    return new Response("Not found", { status: 404 });
  }
  function api(form) {
    let d = {};
    try { d = JSON.parse(String(form?.get("data") ?? "{}")); } catch {}
    const o = opts();
    switch (d.op) {
      case "set": save({ outfit: normalizeOutfit(d.outfit), colors: normalizeColors(d.colors ?? o.colors) }); break;
      case "auto": { const auto = { ...o.auto }; for (const k of Object.keys(AUTO_DEFAULTS)) if (typeof d.auto?.[k] === "boolean") auto[k] = d.auto[k]; save({ auto }); break; }
      case "save-outfit": {
        const name = String(d.name ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || `Outfit ${o.saved.length + 1}`;
        save({ saved: cleanSaved([{ name, outfit: o.outfit, colors: o.colors }, ...o.saved.filter((s) => s.name.toLowerCase() !== name.toLowerCase())]) });
        break;
      }
      case "wear-outfit": { const s = o.saved.find((x) => x.name === d.name); if (s) save({ outfit: s.outfit, colors: s.colors }); break; }
      case "delete-outfit": save({ saved: o.saved.filter((x) => x.name !== d.name) }); break;
      case "reset": save({ outfit: emptyOutfit(), colors: {} }); break;
    }
    return json({ ok: true, state: state() });
  }
  function pageHtml() {
    const addons = readBuddyAddons(root).filter((a) => a.kind === "js" && /\bregisterAccessory\s*\(/.test(a.source ?? ""));
    const boot = { state: state(), catalog: { items: ITEMS, skins: SKINS, slots: SLOTS, categories: CATEGORIES }, addons, token: K.token };
    const data = JSON.stringify(boot).replace(/</g, "\\u003c");
    const map = JSON.stringify({ imports: { three: "ghost://wardrobe/m/three/build/three.module.js", "three/addons/": "ghost://wardrobe/m/three/examples/jsm/" } });
    return K.page({ title: "Ghost wardrobe", theme: theme(), style: WARDROBE_CSS, wrapClass: "wd-wrap", body: `
<h1>Ghost <span>wardrobe</span></h1>
<p class="lede">Dress up the ghost buddy. Everything here is free and ready to wear: click to put it on, click again to take it off. Changes show on the buddy right away.</p>
<div class="wd">
  <section class="card wd-stage" aria-label="Preview">
    <div class="wd-view" id="wd-view" title="Drag to turn the ghost"><div id="ghost"></div><p class="wd-nogl" hidden>The 3D preview needs graphics acceleration. Your choices still apply to the buddy.</p></div>
    <div class="wd-anim" role="group" aria-label="Try an animation">
      <button class="gp-btn gp-btn-glass sm" data-play="wave">Wave</button><button class="gp-btn gp-btn-glass sm" data-play="celebrate">Celebrate</button>
      <button class="gp-btn gp-btn-glass sm" data-play="point">Point</button><button class="gp-btn gp-btn-glass sm" data-play="spin">Spin</button>
    </div>
    <div class="wd-actions">
      <button class="gp-btn gp-btn-primary sm" id="wd-random">Randomize</button>
      <button class="gp-btn gp-btn-ghost sm" id="wd-reset">Reset</button>
    </div>
    <p class="wd-wearing" id="wd-wearing"></p>
  </section>
  <section class="wd-side">
    <div class="wd-tabs" role="tablist" id="wd-tabs"></div>
    <div class="card wd-panel" id="wd-panel" role="tabpanel"></div>
    <div class="card wd-box">
      <h2>Saved outfits</h2>
      <form class="wd-save" id="wd-save"><input class="wd-input" name="name" maxlength="40" placeholder="Name this outfit" aria-label="Outfit name"><button class="gp-btn gp-btn-glass sm" type="submit">Save outfit</button></form>
      <div class="wd-saved" id="wd-saved"></div>
    </div>
    <div class="card wd-box">
      <h2>Automatic outfits</h2>
      <p class="wd-note">Off unless you turn them on. They're added on top of your outfit while they apply.</p>
      <label class="wd-auto"><input type="checkbox" data-auto="media"> <span><b>Headphones while music plays</b><small>When a tab plays media</small></span></label>
      <label class="wd-auto"><input type="checkbox" data-auto="gaming"> <span><b>Game controller in gaming mode</b><small>While gaming mode is on</small></span></label>
      <label class="wd-auto"><input type="checkbox" data-auto="focus"> <span><b>Graduation cap during a focus session</b><small>While the focus timer runs</small></span></label>
    </div>
  </section>
</div>
<script id="wd-boot" type="application/json">${data}</script>
<script type="importmap">${map}</script>
<script type="module" src="ghost://wardrobe/m/ui/wardrobe-page.js"></script>` });
  }
  function page(url, o = {}) {
    if (url.host !== "wardrobe") return null;
    const action = o.action ?? "";
    if (action === "m") return staticFile(url);
    if (action === "api") return api(o.form);
    if (action === "state") return json({ ok: true, state: state() });
    return K.html(pageHtml());
  }

  const commands = () => [
    { id: "ghost-wardrobe", title: "Dress up the ghost…", sub: "Ghost wardrobe: hats, glasses, capes, colours (all free)", group: "Settings & help", icon: "eye",
      run: () => openInternal?.("wardrobe"), keywords: "ghost buddy wardrobe dress up outfit hat accessories costume skin colour color clothes" },
  ];
  function shutdown() { ipcMain.removeListener("ghost:wardrobe", onAsk); }

  return { page, update, commands, push, effective, state, shutdown, setExam, get live() { return { ...live }; } };
}

const WARDROBE_CSS = `
  .wrap.wd-wrap { max-width: 1120px; }
  .wd { display: grid; grid-template-columns: minmax(300px, 420px) 1fr; gap: 18px; align-items: start; }
  @media (max-width: 900px) { .wd { grid-template-columns: 1fr; } }
  .wd-stage { padding: 14px; position: sticky; top: 16px; }
  .wd-view { position: relative; height: 430px; border-radius: 14px; overflow: hidden; cursor: grab; touch-action: none;
    background: radial-gradient(120% 90% at 50% 30%, color-mix(in srgb, var(--gp-accent) 16%, transparent), transparent 70%), var(--gp-hover); }
  .wd-view:active { cursor: grabbing; }
  .wd-view #ghost { position: absolute; left: 50%; top: 50%; width: 220px; height: 220px; margin: -100px 0 0 -110px; }
  .wd-view #ghost canvas { position: absolute; pointer-events: none; }
  .wd-nogl { position: absolute; inset: auto 16px 16px; margin: 0; color: var(--gp-text-2); font-size: 12.5px; text-align: center; }
  .wd-anim, .wd-actions { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; margin-top: 10px; }
  .wd-wearing { margin: 10px 4px 0; font-size: 12px; color: var(--gp-text-3); text-align: center; min-height: 1.2em; }
  .wd-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
  .wd-tab { border: 0; cursor: pointer; padding: 8px 13px; border-radius: 999px; font: 500 13px var(--gp-ui); color: var(--gp-text-2); background: var(--gp-glass-2);
    box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .wd-tab[aria-selected="true"] { color: var(--gp-text-1); background: var(--gp-accent-tint); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
  .wd-panel { padding: 12px; }
  .wd-panel h3 { margin: 6px 4px 10px; font: 600 11px/1 var(--gp-ui); letter-spacing: .1em; text-transform: uppercase; color: var(--gp-text-3); }
  .wd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; margin-bottom: 12px; }
  .wd-item { position: relative; display: flex; flex-direction: column; gap: 6px; padding: 10px 10px 9px; border-radius: 13px; background: var(--gp-hover); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .wd-item.on { background: var(--gp-accent-tint); box-shadow: inset 0 0 0 1.5px var(--gp-line-accent); }
  .wd-item b { font: 600 13px/1.25 var(--gp-ui); color: var(--gp-text-1); }
  .wd-item small { font-size: 11.5px; color: var(--gp-text-3); min-height: 1.1em; }
  .wd-item .row2 { display: flex; align-items: center; gap: 6px; }
  .wd-equip { flex: 1; border: 0; cursor: pointer; padding: 6px 8px; border-radius: 9px; font: 600 12px var(--gp-ui); color: var(--gp-text-1); background: var(--gp-glass-2); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .wd-item.on .wd-equip { background: var(--gp-accent); color: #fff; box-shadow: none; }
  .wd-color { width: 30px; height: 28px; padding: 0; border: 0; border-radius: 8px; background: none; cursor: pointer; }
  .wd-swatch { width: 100%; height: 26px; border-radius: 9px; box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .wd-box { padding: 14px 16px; }
  .wd-box h2 { margin: 0 0 8px; font: 600 14px/1.3 var(--gp-ui); }
  .wd-note { margin: 0 0 10px; font-size: 12.5px; color: var(--gp-text-2); }
  .wd-save { display: flex; gap: 8px; margin-bottom: 10px; }
  .wd-input { flex: 1; min-width: 0; height: 34px; padding: 0 12px; border: 0; border-radius: 10px; color: var(--gp-text-1); font: 400 13px var(--gp-ui); background: var(--gp-hover); box-shadow: inset 0 0 0 1px var(--gp-line-2); outline: 0; }
  .wd-saved { display: flex; flex-direction: column; gap: 6px; }
  .wd-outfit { display: flex; align-items: center; gap: 8px; padding: 6px 6px 6px 12px; border-radius: 11px; background: var(--gp-hover); }
  .wd-outfit span { flex: 1; min-width: 0; font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .wd-outfit small { color: var(--gp-text-3); font-size: 11.5px; }
  .wd-auto { display: flex; gap: 10px; align-items: flex-start; padding: 8px 4px; cursor: pointer; }
  .wd-auto input { margin-top: 3px; accent-color: var(--gp-accent); }
  .wd-auto span { display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
  .wd-auto small { color: var(--gp-text-3); font-size: 11.5px; }
  .wd-empty { margin: 0; padding: 4px; color: var(--gp-text-3); font-size: 12.5px; }
`;
