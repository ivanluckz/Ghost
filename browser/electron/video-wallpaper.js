import { BrowserWindow, dialog, ipcMain, powerMonitor, session } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import "../ui/accent-palette.js"; // globalThis.gpAccentPalette
import { imageColour } from "./accent-from-wallpaper.js";
import { internalKit as K } from "./internal.js";

// Video wallpapers: a video (or animated GIF/APNG/WebP) the user picked, played muted and looped
// behind the window chrome, on the new-tab page, the lock screen and ghost:// pages, drawn through
// a WebGL shader with a chosen look (ui/fx-video-wall.js). Only files the user picks: nothing on
// the PC is scanned. They're copied into <userData>/wallpapers/ (or linked, a setting), with a
// thumbnail from a frame, and served only through gp-wall://, behind a per-launch key that reaches
// our own pages alone (the main UI over IPC, new-tab and ghost:// pages in their data or HTML).
//
// "Match wallpaper": the main window samples the drawn frames (after the effect) every ~2 s and
// sends the most vivid colour here (videowall:colours); this turns it into the accent tokens
// (ui/accent-palette.js, contrast-checked) and pushes them everywhere without reloading pages,
// at most once a second and only when the colour really changed. With a fixed accent nothing is
// sampled. The video pauses (last frame stays) when the window is hidden, unfocused for a minute,
// on battery, in gaming mode, behind the lock screen, and shows a still frame when the system asks
// for reduced motion (ui/fx-video-wall.js).
//
// INTEGRATION (main.js): videoWall = setupVideoWallpaper({ win, root, userData, settings, saveSettings,
//   send, tabs: () => tabs, sessions: [ses], gaming: () => gaming, lock: () => lock, isNewTab(url),
//   currentWallpaper, setWallpaper(id), liveAccent() });
//   currentWallpaper(): { …, video: videoWall.payload() }; accentLook(): videoWall.accentLook() for "video".
// Tests: GP_TEST_VIDEO_FILE stands in for the file dialog; GP_TEST_VIDEO_HOOKS=1 adds test actions.

export const VIDEO_KEY = crypto.randomUUID();
const TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/mp4", webm: "video/webm", mkv: "video/webm", ogv: "video/ogg",
  gif: "image/gif", png: "image/png", apng: "image/png", webp: "image/webp" };
const ANIM = new Set(["gif", "png", "apng", "webp"]);
export const VIDEO_EXTS = Object.keys(TYPES);
export const SIZE_WARN = 500 * 1024 * 1024;
const SIZE_MAX = 4 * 1024 * 1024 * 1024;
const MAX_VIDEOS = 24;
const ID_RE = /^v[0-9a-f]{10}$/;
export const EFFECTS = [
  ["original", "Original"], ["crimson", "Crimson glow"], ["duotone", "Duotone"], ["neon", "Neon"], ["sunset", "Sunset"],
  ["ocean", "Ocean"], ["aurora", "Aurora"], ["vaporwave", "Vaporwave"], ["mono", "Mono"], ["nightdim", "Night dim"],
  ["glass", "Blur glass"], ["gradient", "Custom gradient"],
];
const BLENDS = ["soft-light", "overlay", "screen", "multiply", "color"];
export const VIDEO_DEFAULTS = { id: null, effect: "original", strength: 0.85, blur: 0, bright: 0, dim: 0, animate: false,
  duo: ["#120533", "#ff4d73"], gradientId: null, blend: "soft-light", pickup: true, sampleSec: 2,
  pauseUnfocused: true, pauseBattery: true, pauseGaming: true, pauseLocked: false, copy: true, fps: 30, maxWidth: 1280, prev: "ghost" };

const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
const hex = (c, d) => (/^#[0-9a-f]{6}$/i.test(c ?? "") ? c.toLowerCase() : d);
/** A safe copy of the video wallpaper options (from settings.json or a page). */
export function cleanVideoOptions(v = {}, base = VIDEO_DEFAULTS) {
  const o = { ...VIDEO_DEFAULTS, ...base };
  const b = (k) => (typeof v[k] === "boolean" ? v[k] : o[k]);
  return {
    id: ID_RE.test(v.id ?? "") ? v.id : v.id === null ? null : o.id,
    effect: EFFECTS.some(([id]) => id === v.effect) ? v.effect : o.effect,
    strength: Math.round(num(v.strength, 0, 1, o.strength) * 100) / 100,
    blur: Math.round(num(v.blur, 0, 12, o.blur) * 10) / 10,
    bright: Math.round(num(v.bright, -0.5, 0.5, o.bright) * 100) / 100,
    dim: Math.round(num(v.dim, 0, 0.8, o.dim) * 100) / 100,
    animate: b("animate"),
    duo: Array.isArray(v.duo) ? [hex(v.duo[0], o.duo[0]), hex(v.duo[1], o.duo[1])] : o.duo,
    gradientId: typeof v.gradientId === "string" && /^custom-[a-z0-9]{6,12}$/.test(v.gradientId) ? v.gradientId : v.gradientId === null ? null : o.gradientId,
    blend: BLENDS.includes(v.blend) ? v.blend : o.blend,
    pickup: b("pickup"), sampleSec: num(v.sampleSec, 1.5, 3, o.sampleSec),
    pauseUnfocused: b("pauseUnfocused"), pauseBattery: b("pauseBattery"), pauseGaming: b("pauseGaming"), pauseLocked: b("pauseLocked"), copy: b("copy"),
    fps: [15, 24, 30].includes(+v.fps) ? +v.fps : o.fps, maxWidth: [640, 960, 1280].includes(+v.maxWidth) ? +v.maxWidth : o.maxWidth,
    prev: typeof v.prev === "string" && v.prev !== "video" && v.prev.length < 40 ? v.prev : o.prev,
  };
}
const cleanName = (s) => String(s ?? "").replace(/[\p{C}]/gu, "").replace(/\s+/g, " ").trim().slice(0, 40);
const rgbDist = (a, b) => { const p = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); const x = p(a), y = p(b); return Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]); };

/** Serves a file with HTTP range support (video seeking and looping need it). */
function serveFile(req, file, type) {
  let size;
  try { size = fs.statSync(file).size; } catch { return new Response("Not found", { status: 404 }); }
  const base = { "content-type": type, "accept-ranges": "bytes", "access-control-allow-origin": "*", "cache-control": "no-store" };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get("range") ?? "");
  if (m && (m[1] || m[2])) {
    let start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
    let end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (start >= size || start > end) return new Response(null, { status: 416, headers: { ...base, "content-range": `bytes */${size}` } });
    return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status: 206,
      headers: { ...base, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(file)), { status: 200, headers: { ...base, "content-length": String(size) } });
}

export function setupVideoWallpaper(ctx) {
  const { win, root, userData, settings, saveSettings, send } = ctx;
  const dir = path.join(userData, "wallpapers");
  const thumbs = path.join(dir, "thumbs");
  const listFile = path.join(dir, "videos.json");
  const testHooks = process.env.GP_TEST_VIDEO_HOOKS === "1";
  let list = [];
  try { list = JSON.parse(fs.readFileSync(listFile, "utf8")).filter((v) => ID_RE.test(v?.id ?? "") && TYPES[v.ext]); } catch {}
  const saveList = () => { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(listFile, JSON.stringify(list, null, 2)); } catch {} };
  const opts = () => (settings.videoWall = cleanVideoOptions(settings.videoWall ?? {}));
  opts();
  const find = (id) => list.find((v) => v.id === id) ?? null;
  const fileOf = (v) => (v.file ? path.join(dir, path.basename(v.file)) : v.linked);
  const thumbOf = (v) => path.join(thumbs, `${v.id}.jpg`);
  const active = () => settings.wallpaper === "video" && !!current();
  const current = () => { const v = find(opts().id); return v && fs.existsSync(fileOf(v) ?? "") ? v : null; };

  // ---------- gp-wall:// ----------
  const handler = (req) => {
    let url;
    try { url = new URL(req.url); } catch { return new Response("Bad request", { status: 400 }); }
    if (url.searchParams.get("k") !== VIDEO_KEY) return new Response("Forbidden", { status: 403 });
    const v = find(url.pathname.replace(/^\//, ""));
    if (!v) return new Response("Not found", { status: 404 });
    if (url.host === "media") return serveFile(req, fileOf(v), TYPES[v.ext]);
    if (url.host === "thumb") return serveFile(req, thumbOf(v), "image/jpeg");
    return new Response("Not found", { status: 404 });
  };
  for (const ses of new Set([session.defaultSession, ...(ctx.sessions ?? [])])) {
    try { ses.protocol.handle("gp-wall", handler); } catch (err) { console.warn("[video-wall] protocol:", err.message); }
  }
  const srcOf = (v) => `gp-wall://media/${v.id}?k=${VIDEO_KEY}&v=${v.added}`;
  const thumbUrl = (v) => `gp-wall://thumb/${v.id}?k=${VIDEO_KEY}&v=${v.added}`;

  // ---------- Pausing ----------
  let onBattery = false;
  try { onBattery = powerMonitor.isOnBatteryPower(); } catch {}
  const fixedPower = process.env.GP_TEST_ON_BATTERY; // tests: "1" on battery, "0" plugged in, whatever the laptop says
  if (fixedPower) onBattery = fixedPower === "1";
  powerMonitor.on("on-battery", () => { if (!fixedPower) { onBattery = true; refresh(); } });
  powerMonitor.on("on-ac", () => { if (!fixedPower) { onBattery = false; refresh(); } });
  let blurredAt = null, blurTimer = null, testPause = null;
  const UNFOCUS_MS = Number(process.env.GP_VIDEO_UNFOCUS_MS) || 60000;
  win.on("blur", () => { blurredAt = Date.now(); clearTimeout(blurTimer); blurTimer = setTimeout(refresh, UNFOCUS_MS + 50); });
  win.on("focus", () => { const was = pauseReason(); blurredAt = null; clearTimeout(blurTimer); if (was) refresh(); });
  for (const ev of ["minimize", "restore", "hide", "show"]) win.on(ev, () => refresh());
  const locked = () => !!ctx.lock?.()?.locked;
  function pauseReason() {
    if (testPause) return testPause;
    if (win.isDestroyed() || win.isMinimized() || !win.isVisible()) return "hidden";
    const o = opts();
    if (o.pauseGaming && ctx.gaming?.()?.isOn) return "gaming";
    if (o.pauseBattery && onBattery) return "battery";
    if (o.pauseUnfocused && blurredAt && Date.now() - blurredAt >= UNFOCUS_MS) return "unfocused";
    return null;
  }
  const hooked = new Set();
  function hookLater() { // gaming and lock are made after this module
    const g = ctx.gaming?.(), l = ctx.lock?.();
    if (g?.on && !hooked.has(g)) { hooked.add(g); g.on("change", () => refresh()); }
    if (l?.on && !hooked.has(l)) { hooked.add(l); l.on("lock", () => refresh()); l.on("unlock", () => refresh()); }
  }
  setTimeout(hookLater, 3000); setTimeout(hookLater, 15000);

  // ---------- What the pages get ----------
  function gradientFor(o) {
    const gs = settings.customGradients ?? [];
    return gs.find((g) => g.id === o.gradientId) ?? gs[0] ?? { style: "aurora", colors: ["#ff1a3c", "#6a2ae0", "#ff7a1a"], angle: 135, intensity: 0.8 };
  }
  /** The video wallpaper for a page, or null. where: "chrome" (main UI) | "page" | "lock". */
  function payload(where = "chrome") {
    if (!active()) return null;
    const v = current(), o = opts();
    const reason = where === "lock" ? (o.pauseLocked ? "locked" : pauseReason() === "hidden" ? "hidden" : null)
      : locked() && where === "chrome" ? "locked" : pauseReason();
    return { id: v.id, name: v.name, src: srcOf(v), thumb: thumbUrl(v), kind: ANIM.has(v.ext) ? "anim" : "video",
      effect: o.effect, strength: o.strength, blur: o.blur, bright: o.bright, dim: o.dim, animate: o.animate, duo: o.duo,
      gradient: o.effect === "gradient" ? gradientFor(o) : null, blend: o.blend,
      pickup: where === "chrome" && settings.accent === "auto" && o.pickup, sampleMs: Math.round(o.sampleSec * 1000),
      fps: o.fps, maxWidth: o.maxWidth, paused: !!reason, reason };
  }

  // ---------- Accent ----------
  let live = null; // { hex, colors, at } from the main window's last sample
  const palette = globalThis.gpAccentPalette;
  function baseHex(v) {
    if (live?.id === v.id && live.hex) return live.hex;
    if (v.accent) return v.accent;
    try { return imageColour(thumbOf(v)); } catch { return null; }
  }
  /** main.js accentLook() for the "video" wallpaper: the colour picked from it. */
  let lookCache = null;
  function accentLook() {
    const v = current();
    const key = `${v?.id}|${live?.id === v?.id ? live?.hex : ""}`;
    if (lookCache?.key === key) return lookCache.look;
    const h = v ? baseHex(v) : null;
    const p = h ? palette(h) : null;
    const look = p ? { name: "custom", hex: p.hex, vars: p.vars, pointer: p.pointer } : { name: "crimson", vars: null };
    lookCache = { key, look };
    return look;
  }
  /** The new-tab Customize switcher's entries ("video:<id>"; main.js wallpaperChoices). */
  const choices = () => list.map((v) => ({ id: `video:${v.id}`, label: v.name, video: true, thumb: thumbUrl(v) }));
  let lastPush = 0, pending = null;
  function onColours(c) {
    const v = current();
    if (!v || !c || !/^#[0-9a-f]{6}$/i.test(c.accent ?? "")) return;
    const colors = (Array.isArray(c.colors) ? c.colors : []).filter((x) => /^#[0-9a-f]{6}$/i.test(x)).slice(0, 4);
    if (live?.id === v.id && live.hex && rgbDist(live.hex, c.accent) < 10) return; // barely changed
    const next = { id: v.id, hex: c.accent.toLowerCase(), colors, at: Date.now() };
    // One update a second at most, however many sources report.
    const wait = 1000 - (Date.now() - lastPush);
    if (wait > 0) { pending = next; setTimeout(() => { if (pending) { const p = pending; pending = null; apply(p); } }, wait); return; }
    apply(next);
  }
  function apply(next) {
    live = next;
    lastPush = Date.now();
    if (settings.accent !== "auto" || !active()) return;
    ctx.liveAccent?.(); // main UI, the store (new ghost:// pages), the in-page cursor, the ghost buddy
    const look = accentLook();
    pushPages({ accent: { name: look.name, hex: look.hex ?? null, vars: look.vars ?? null } });
    ctx.lock?.()?.relook?.();
    stats.pushes++;
  }
  const stats = { pushes: 0, colours: 0 };

  // ---------- Pushing changes ----------
  function pushPages(msg) {
    for (const t of ctx.tabs?.()?.tabs?.values() ?? []) {
      let url = "";
      try { url = t.wc.getURL(); } catch { continue; }
      if (!(ctx.isNewTab?.(url) || url.startsWith("ghost://"))) continue;
      t.wc.executeJavaScript(`window.__gpVW && window.__gpVW(${JSON.stringify(msg)})`, false).catch(() => {});
    }
  }
  let refreshTimer = null;
  function refresh() {
    hookLater();
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => {
      send("ui:wallpaper", ctx.currentWallpaper());
      pushPages({ video: payload("page") });
      ctx.lock?.()?.relook?.();
    }, 30);
  }

  // ---------- Library ----------
  async function probe(v) {
    const w = new BrowserWindow({ show: false, width: 480, height: 270, paintWhenInitiallyHidden: true,
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    try {
      await w.loadFile(path.join(root, "ui/video-probe.html"));
      return await w.webContents.executeJavaScript(`window.gpVideoWall.probe(${JSON.stringify(srcOf(v))}, ${JSON.stringify(ANIM.has(v.ext) ? "anim" : "video")})`, true);
    } catch (err) { return { ok: false, error: String(err?.message ?? err) }; }
    finally { if (!w.isDestroyed()) w.destroy(); }
  }
  const message = (title, detail, type = "warning") => { if (!testHooks && !process.env.GP_TEST_VIDEO_FILE) dialog.showMessageBox(win, { type, title, message: title, detail }).catch(() => {}); };

  /** Adds a file the user picked. → { ok, id } or { ok: false, error } */
  async function add(file, { use = true } = {}) {
    const ext = path.extname(file ?? "").slice(1).toLowerCase();
    if (!TYPES[ext]) return { ok: false, error: `Ghost-Prime can use ${VIDEO_EXTS.join(", ")} files.` };
    let size = 0;
    try { size = fs.statSync(file).size; } catch { return { ok: false, error: "That file can't be read." }; }
    if (size > SIZE_MAX) return { ok: false, error: "That file is over 4 GB, too big for a wallpaper." };
    let copy = opts().copy;
    if (copy && size > SIZE_WARN && !process.env.GP_TEST_VIDEO_FILE) {
      const r = await dialog.showMessageBox(win, { type: "question", title: "A big video", message: `This video is ${Math.round(size / 1048576)} MB.`,
        detail: "Copying it into Ghost-Prime's folder uses that much space again. Linking plays it from where it is (it stops working if you move it).",
        buttons: ["Link to it instead", "Copy anyway", "Cancel"], defaultId: 0, cancelId: 2 });
      if (r.response === 2) return { ok: false, error: "Cancelled." };
      copy = r.response === 1;
    }
    const id = `v${crypto.randomBytes(5).toString("hex")}`;
    const v = { id, name: cleanName(path.basename(file, path.extname(file))) || "My video", ext, file: copy ? `${id}.${ext}` : null,
      linked: copy ? null : path.resolve(file), size, added: Date.now() };
    fs.mkdirSync(thumbs, { recursive: true });
    if (copy) await fs.promises.copyFile(file, path.join(dir, v.file));
    list.push(v);
    const p = await probe(v);
    if (!p?.ok) {
      list = list.filter((x) => x !== v);
      if (copy) fs.rmSync(path.join(dir, v.file), { force: true });
      return { ok: false, error: p?.error || "Ghost-Prime can't play that file." };
    }
    Object.assign(v, { width: p.width, height: p.height, duration: Math.round(p.duration * 10) / 10, accent: p.accent ?? null, colors: p.colors ?? [] });
    try { fs.writeFileSync(thumbOf(v), Buffer.from(String(p.thumb).split(",")[1] ?? "", "base64")); } catch {}
    list = list.slice(-MAX_VIDEOS);
    saveList();
    if (use) useVideo(id);
    return { ok: true, id };
  }
  async function choose() {
    let file = process.env.GP_TEST_VIDEO_FILE;
    if (!file) {
      const r = await dialog.showOpenDialog(win, { title: "Choose a video wallpaper", properties: ["openFile"],
        filters: [{ name: "Videos and animations", extensions: VIDEO_EXTS }] });
      if (r.canceled || !r.filePaths[0]) return { ok: false, error: "Cancelled." };
      file = r.filePaths[0];
    }
    const r = await add(file);
    if (!r.ok && r.error !== "Cancelled.") message("Couldn't use that video", r.error);
    return r;
  }
  function useVideo(id) {
    if (!find(id)) return false;
    const o = opts();
    if (settings.wallpaper !== "video") o.prev = settings.wallpaper ?? "ghost";
    o.id = id;
    live = null;
    saveSettings();
    ctx.setWallpaper("video"); // sends ui:wallpaper, re-derives the accent with "Match wallpaper"
    refresh();
    return true;
  }
  function rename(id, name) {
    const v = find(id), n = cleanName(name);
    if (!v || !n) return false;
    v.name = n;
    saveList();
    return true;
  }
  function remove(id) {
    const v = find(id);
    if (!v) return false;
    list = list.filter((x) => x !== v);
    if (v.file) fs.rmSync(path.join(dir, path.basename(v.file)), { force: true });
    fs.rmSync(thumbOf(v), { force: true });
    saveList();
    if (opts().id === id) {
      opts().id = list.at(-1)?.id ?? null;
      saveSettings();
      if (settings.wallpaper === "video") { if (opts().id) useVideo(opts().id); else ctx.setWallpaper(opts().prev || "ghost"); }
    }
    return true;
  }
  function setOptions(patch) {
    settings.videoWall = cleanVideoOptions({ ...opts(), ...patch }, opts());
    saveSettings();
    refresh();
    return opts();
  }
  // The main window couldn't play it: back to the previous wallpaper, with a note.
  function failed(msg) {
    if (!active()) return;
    const prev = opts().prev && opts().prev !== "video" ? opts().prev : "ghost";
    console.warn("[video-wall] playback failed:", msg);
    ctx.setWallpaper(prev);
    send("videowall:toast", { text: `Couldn't play “${current()?.name ?? "that video"}”, so your previous wallpaper is back. ${msg ?? ""}`.trim() });
    refresh();
  }

  ipcMain.on("videowall:colours", (e, c) => { if (e.sender === win.webContents) { stats.colours++; onColours(c); } });
  ipcMain.on("videowall:error", (e, m) => { if (e.sender === win.webContents) failed(String(m ?? "").slice(0, 200)); });

  // ---------- ghost:// pages ----------
  /** HTML for internal.js page(): the video behind a ghost:// page, and the live-accent hook. */
  function pageBackdrop(host) {
    const p = host === "video-wallpaper" ? null : payload("page");
    if (!p) return "";
    const cfg = { ...p, maxWidth: Math.min(640, p.maxWidth), fps: Math.min(24, p.fps), extraBlur: 3 };
    return `<div class="gp-vw-page" aria-hidden="true"></div>
<link rel="stylesheet" href="ghost://assets/fx-video-wall.css">
<script src="ghost://video-wallpaper/engine.js?t=${K.token}"></script>
<script>(() => {
  const host = document.querySelector(".gp-vw-page"), b = document.body;
  if (!window.gpVideoWall || !host) return;
  b.classList.add("gp-vw-on", "gp-vw-live");
  const wall = gpVideoWall.create(host, { maxWidth: ${cfg.maxWidth}, fps: ${cfg.fps} });
  wall.set(${JSON.stringify(cfg).replace(/</g, "\\u003c")});
  window.__gpVW = (m) => {
    if (m.video !== undefined) {
      if (!m.video) { wall.set(null); b.classList.remove("gp-vw-on"); }
      else { b.classList.add("gp-vw-on"); wall.set({ ...m.video, maxWidth: Math.min(640, m.video.maxWidth), fps: Math.min(24, m.video.fps), extraBlur: 3 }); }
    }
    const a = m.accent;
    if (a) {
      for (const k of [...b.style]) if (k.startsWith("--gpa-")) b.style.removeProperty(k);
      for (const [k, v] of Object.entries(a.vars || {})) if (/^--gpa-/.test(k)) b.style.setProperty(k, v);
      for (const c of [...b.classList]) if (c.startsWith("accent-")) b.classList.remove(c);
      if (a.name && a.name !== "crimson") b.classList.add("accent-" + a.name);
    }
  };
})();</script>`;
  }

  async function page(url, { action, form }) {
    if (url.host !== "video-wallpaper") return null;
    const f = (k) => String(form?.get(k) ?? url.searchParams.get(k) ?? "");
    const json = (o) => new Response(JSON.stringify(o), { headers: { "content-type": "application/json", "cache-control": "no-store" } });
    switch (action) {
      case "engine.js":
        return new Response(fs.readFileSync(path.join(root, "ui/fx-video-wall.js")), { headers: { "content-type": "text/javascript" } });
      case "state": return json(state());
      case "choose": return json({ ...(await choose()), ...state() });
      case "use": return json({ ok: useVideo(f("id")), ...state() });
      case "rename": return json({ ok: rename(f("id"), f("name")), ...state() });
      case "delete": return json({ ok: remove(f("id")), ...state() });
      case "off": if (settings.wallpaper === "video") ctx.setWallpaper(opts().prev || "ghost"); refresh(); return json({ ok: true, ...state() });
      case "set": {
        let v = {};
        try { v = JSON.parse(f("v") || "{}"); } catch {}
        delete v.id; delete v.prev;
        setOptions(v);
        return json({ ok: true, ...state() });
      }
      case "test": { // GP_TEST_VIDEO_HOOKS=1 only: simulate a pause reason, read counters
        if (!testHooks) return json({ ok: false });
        if (url.searchParams.has("pause")) { testPause = f("pause") || null; refresh(); }
        if (f("battery")) { onBattery = f("battery") === "1"; refresh(); }
        if (f("restore")) { win.restore(); win.focus(); }
        if (f("add")) return json(await add(f("add"), { use: f("use") !== "0" }));
        return json({ ok: true, reason: pauseReason(), stats, live, payload: payload("chrome") });
      }
      default:
        if (action) return K.back("ghost://video-wallpaper");
        return K.html(render());
    }
  }
  function state() {
    const o = opts();
    return { on: active(), current: o.id, options: o, accentMode: settings.accent, effects: EFFECTS, blends: BLENDS,
      videos: list.map((v) => ({ id: v.id, name: v.name, ext: v.ext, size: v.size, width: v.width, height: v.height, duration: v.duration,
        linked: !!v.linked, thumb: thumbUrl(v), src: srcOf(v), kind: ANIM.has(v.ext) ? "anim" : "video" })),
      gradients: (settings.customGradients ?? []).map((g) => ({ id: g.id, name: g.name, gradient: g })),
      preview: current() ? { ...payload("page"), paused: false, reason: null, pickup: false } : null };
  }

  function render() {
    const { esc, token } = K;
    return K.page({ title: "Video wallpaper", theme: settings.theme, style: PAGE_STYLE, body: `
      <h1>Video wallpaper<span>.</span></h1>
      <p class="lede">A video or animated GIF from your computer behind the browser, the new-tab page, the lock screen and these pages, muted and looped.
        Only files you pick are used; nothing on your PC is scanned. With <b>Match wallpaper</b> as the accent, the colours follow the video as it plays.</p>
      <div class="vw-top">
        <div class="vw-preview card"><div class="vw-stage" id="stage"><p class="vw-none" id="none">No video wallpaper yet.</p></div>
          <div class="vw-bar"><button class="gp-btn gp-btn-primary sm" id="choose" type="button">Choose video…</button>
            <button class="gp-btn gp-btn-glass sm" id="off" type="button">Turn off</button><span class="vw-msg" id="msg" role="status" aria-live="polite"></span></div></div>
      </div>
      <h2 class="vw-h">Your videos</h2>
      <div class="vw-lib" id="lib"></div>
      <h2 class="vw-h" id="effects">Effect</h2>
      <div class="vw-fx" id="fx"></div>
      <div class="card vw-opts">
        <label class="vw-row"><span><b>Strength</b><small>How much of the effect shows over the original.</small></span><input type="range" min="0" max="1" step="0.05" data-k="strength"></label>
        <label class="vw-row"><span><b>Blur</b></span><input type="range" min="0" max="12" step="0.5" data-k="blur"></label>
        <label class="vw-row"><span><b>Brightness</b></span><input type="range" min="-0.5" max="0.5" step="0.05" data-k="bright"></label>
        <label class="vw-row"><span><b>Dim</b><small>Darker, so text on top stays easy to read.</small></span><input type="range" min="0" max="0.8" step="0.05" data-k="dim"></label>
        <label class="vw-row"><span><b>Animate the colours</b><small>A slow hue drift.</small></span><input type="checkbox" data-k="animate"></label>
        <label class="vw-row" data-only="duotone"><span><b>Duotone colours</b></span><span><input type="color" data-k="duo0"> <input type="color" data-k="duo1"></span></label>
        <label class="vw-row" data-only="gradient"><span><b>Gradient</b><small>One of your saved gradients (new-tab page → Customize → New gradient).</small></span><select class="lk-in" data-k="gradientId"></select></label>
        <label class="vw-row" data-only="gradient"><span><b>Blend</b></span><select class="lk-in" data-k="blend"></select></label>
      </div>
      <h2 class="vw-h">Colours &amp; performance</h2>
      <div class="card vw-opts">
        <label class="vw-row"><span><b>Pick up colours from the video</b><small>With Match wallpaper as the accent, buttons, glows and the ghost follow the video. <span id="accent-note"></span></small></span><input type="checkbox" data-k="pickup"></label>
        <label class="vw-row"><span><b>How often</b></span><select class="lk-in" data-k="sampleSec"><option value="1.5">Every 1.5 s</option><option value="2">Every 2 s</option><option value="3">Every 3 s</option></select></label>
        <label class="vw-row"><span><b>Frame rate</b></span><select class="lk-in" data-k="fps"><option value="30">30 fps</option><option value="24">24 fps</option><option value="15">15 fps (lightest)</option></select></label>
        <label class="vw-row"><span><b>Resolution</b><small>The effect is drawn at this width at most.</small></span><select class="lk-in" data-k="maxWidth"><option value="1280">1280 px</option><option value="960">960 px</option><option value="640">640 px</option></select></label>
        <label class="vw-row"><span><b>Pause when Ghost-Prime isn't in front</b><small>After a minute without focus; the last frame stays.</small></span><input type="checkbox" data-k="pauseUnfocused"></label>
        <label class="vw-row"><span><b>Pause on battery</b></span><input type="checkbox" data-k="pauseBattery"></label>
        <label class="vw-row"><span><b>Pause in gaming mode</b></span><input type="checkbox" data-k="pauseGaming"></label>
        <label class="vw-row"><span><b>Pause on the lock screen</b></span><input type="checkbox" data-k="pauseLocked"></label>
        <label class="vw-row"><span><b>Copy videos into Ghost-Prime</b><small>Off: link to the file where it is. Over ${Math.round(SIZE_WARN / 1048576)} MB, it asks.</small></span><input type="checkbox" data-k="copy"></label>
        <p class="lk-note">With your system's reduce-motion setting on, a still frame shows. Videos are decoded by your graphics card where it can.</p>
      </div>
      <script src="ghost://video-wallpaper/engine.js?t=${esc(token)}"></script>
      <script>${PAGE_SCRIPT(token)}</script>` });
  }

  // ---------- Menu, palette, settings hub ----------
  function menuItems() {
    const o = opts();
    return [
      ...list.map((v) => ({ label: v.name, type: "radio", checked: settings.wallpaper === "video" && o.id === v.id, click: () => useVideo(v.id) })),
      ...(list.length ? [{ type: "separator" }] : []),
      { label: "Choose video…", click: () => choose() },
      { label: "Effect", enabled: !!list.length, submenu: EFFECTS.map(([id, label]) => ({ label, type: "radio", checked: o.effect === id, click: () => setOptions({ effect: id }) })) },
      { label: "Video wallpaper settings…", click: () => ctx.openInternal?.("video-wallpaper") },
    ];
  }
  function commands() {
    return [
      { id: "video-wallpaper-choose", title: "Choose a video wallpaper…", sub: "A video or GIF from your PC behind the browser", group: "Settings & help", icon: "camera",
        run: () => choose(), keywords: "video wallpaper live background mp4 webm gif animated choose file" },
      { id: "video-wallpaper-effect", title: "Video wallpaper effect…", sub: "Crimson glow, Duotone, Neon, Aurora, Blur glass…", group: "Settings & help", icon: "sun",
        run: () => ctx.openInternal?.("video-wallpaper"), keywords: "video wallpaper effect filter shader gradient colour look neon aurora duotone" },
    ];
  }
  function hubControls() {
    return {
      videoEffect: { title: "Video wallpaper effect", desc: "The look over your video wallpaper (ghost://video-wallpaper has the rest).", k: "video wallpaper effect filter shader live background",
        options: EFFECTS, get: () => opts().effect, set: (v) => setOptions({ effect: v }) },
      videoPickup: { title: "Colours from the video", desc: "With Match wallpaper, the accent follows the video as it plays.", k: "video wallpaper colour accent match pickup",
        get: () => opts().pickup, set: (v) => setOptions({ pickup: !!v }) },
      videoPauseBattery: { title: "Pause the video wallpaper on battery", desc: "Shows its last frame while the laptop isn't plugged in.", k: "video wallpaper battery power saver pause",
        get: () => opts().pauseBattery, set: (v) => setOptions({ pauseBattery: !!v }) },
    };
  }

  return { payload, accentLook, choices, active, page, pageBackdrop, menuItems, commands, hubControls, choose, add, use: useVideo, rename, remove, setOptions,
    refresh, pauseReason, get list() { return list; }, get stats() { return stats; }, onColours };
}

const PAGE_STYLE = `
  .vw-top { margin-bottom: 18px; }
  .vw-preview { padding: 10px; }
  .vw-stage { position: relative; aspect-ratio: 16 / 9; border-radius: 16px; overflow: hidden; background: var(--gp-au-base); box-shadow: var(--lg-dent), var(--lg-line); }
  .vw-stage:has(> .vw-none:not([hidden])) { aspect-ratio: auto; height: 190px; }
  .vw-stage canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
  .vw-none { position: absolute; inset: 0; display: grid; place-items: center; margin: 0; color: var(--gp-text-3); }
  .vw-bar { display: flex; gap: 10px; align-items: center; padding: 12px 4px 4px; flex-wrap: wrap; }
  .vw-msg { font-size: 13px; color: var(--gp-text-2); }
  .vw-h { margin: 28px 0 10px 4px; font: 600 14px/1.3 var(--gp-ui); color: var(--gp-text-2); }
  .vw-lib > .lk-note { grid-column: 1 / -1; margin: 0 4px; }
  .vw-lib { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 14px; }
  .vw-item { position: relative; border-radius: 20px; padding: 7px; background: var(--pg-card); box-shadow: var(--lg-lip), var(--lg-line); transition: transform var(--lg-d-spring) var(--lg-spring), box-shadow var(--gp-d-2); }
  .vw-item:has(img:hover) { transform: translateY(-3px); } .vw-item:has(img:active) { transform: scale(.97); transition-duration: var(--lg-d-press), var(--gp-d-2); }
  .vw-item.on { box-shadow: var(--lg-lip), inset 0 0 0 2px var(--gp-accent), 0 8px 22px -10px color-mix(in srgb, var(--gp-accent) 70%, transparent); }
  .vw-item img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 14px; cursor: pointer; background: var(--pg-hover); }
  .vw-item input { width: 100%; margin: 7px 0 3px; height: 32px; padding: 0 10px; border-radius: 11px; background: transparent; box-shadow: none; font: 550 13px var(--gp-ui); }
  .vw-item input:hover { background: var(--pg-hover); } .vw-item input:focus { background: var(--lg-well); }
  .vw-item small { display: block; padding: 0 10px 7px; color: var(--gp-text-3); font: 400 12px var(--gp-ui); }
  .vw-item .del { position: absolute; top: 13px; right: 13px; opacity: 0; color: #fff; background: rgba(10, 6, 8, .6); }
  .vw-item:hover .del, .vw-item .del:focus-visible { opacity: 1; }
  .vw-fx { display: grid; grid-template-columns: repeat(auto-fill, minmax(136px, 1fr)); gap: 12px; margin-bottom: 18px; }
  .vw-fx button { display: flex; flex-direction: column; gap: 8px; padding: 6px 6px 11px; border: 0; border-radius: 18px; cursor: pointer; color: var(--gp-text-2); font: 500 13px var(--gp-ui); background: var(--pg-card); box-shadow: var(--lg-lip), var(--lg-line); transition: transform var(--lg-d-spring) var(--lg-spring), box-shadow var(--gp-d-2), color var(--gp-d-2); }
  .vw-fx button:hover { color: var(--gp-text-1); transform: translateY(-2px); } .vw-fx button:active { transform: scale(.955); transition-duration: var(--lg-d-press); }
  .vw-fx button.on { color: var(--gp-text-1); box-shadow: var(--lg-lip), inset 0 0 0 2px var(--gp-accent), 0 8px 22px -10px color-mix(in srgb, var(--gp-accent) 70%, transparent); }
  .vw-fx canvas { width: 100%; aspect-ratio: 16 / 9; border-radius: 13px; background: var(--gp-au-base); }
  .vw-opts { padding: 8px 20px; }
  .vw-row { display: flex; align-items: center; justify-content: space-between; gap: 18px; min-height: 56px; box-sizing: border-box; padding: 9px 0; border-top: 1px solid var(--pg-hair); }
  .vw-row:first-child { border-top: 0; }
  .vw-row > span:first-child { display: flex; flex-direction: column; gap: 3px; } .vw-row b { font: 500 14px/1.3 var(--gp-ui); } .vw-row small { color: var(--gp-text-2); font-size: 12.5px; line-height: 1.45; }
  .vw-row input[type=range] { width: 210px; }
  .lk-note { font-size: 13px; line-height: 1.55; color: var(--gp-text-3); }
  [hidden] { display: none !important; }`;

const PAGE_SCRIPT = (token) => `(() => {
  const T = ${JSON.stringify(token)};
  const $ = (s) => document.querySelector(s);
  const api = (a, p = {}) => fetch("ghost://video-wallpaper/" + a + "?" + new URLSearchParams({ t: T, ...p })).then((r) => r.json());
  let S = null, wall = null, fxR = null;
  const msg = (t) => { $("#msg").textContent = t || ""; };
  const mb = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.round(n / 1024) + " KB";
  function render(s) {
    S = s;
    const o = s.options;
    $("#none").hidden = !!s.preview; $("#off").hidden = !s.on;
    if (s.preview) { wall ??= gpVideoWall.create($("#stage"), { maxWidth: 960, fps: 30 }); wall.set(s.preview); } else wall?.set(null);
    $("#lib").replaceChildren(...s.videos.map((v) => {
      const d = document.createElement("div"); d.className = "vw-item" + (s.on && v.id === s.current ? " on" : ""); d.dataset.id = v.id;
      const img = new Image(); img.src = v.thumb; img.alt = ""; img.title = "Use " + v.name; img.onclick = () => api("use", { id: v.id }).then(render);
      const name = document.createElement("input"); name.value = v.name; name.setAttribute("aria-label", "Name");
      name.onchange = () => api("rename", { id: v.id, name: name.value }).then((r) => { msg(r.ok ? "Renamed." : "Couldn't rename it."); render(r); });
      const meta = document.createElement("small"); meta.textContent = [v.ext.toUpperCase(), v.width ? v.width + "×" + v.height : "", v.duration ? v.duration + " s" : "", mb(v.size), v.linked ? "linked" : ""].filter(Boolean).join(" · ");
      const del = document.createElement("button"); del.className = "gp-btn gp-btn-glass sm del"; del.type = "button"; del.textContent = "Delete"; del.title = "Delete " + v.name;
      del.onclick = () => { if (confirm("Delete “" + v.name + "” from your video wallpapers?")) api("delete", { id: v.id }).then((r) => { msg("Deleted."); render(r); }); };
      d.append(img, name, meta, del); return d;
    }));
    if (!s.videos.length) $("#lib").innerHTML = '<p class="lk-note">Your videos show here. Choose one with the button above.</p>';
    $("#fx").replaceChildren(...s.effects.map(([id, label]) => {
      const b = document.createElement("button"); b.type = "button"; b.dataset.fx = id; b.className = id === o.effect ? "on" : "";
      const c = document.createElement("canvas"); c.width = 160; c.height = 90; b.append(c, document.createTextNode(label));
      b.onclick = () => set({ effect: id }); return b;
    }));
    for (const el of document.querySelectorAll("[data-k]")) {
      const k = el.dataset.k;
      if (k === "duo0" || k === "duo1") el.value = o.duo[+k.slice(3)];
      else if (el.type === "checkbox") el.checked = !!o[k];
      else if (k === "gradientId") { el.replaceChildren(...s.gradients.map((g) => new Option(g.name, g.id))); if (!s.gradients.length) el.append(new Option("(make one on the new-tab page)", "")); el.value = o.gradientId || s.gradients[0]?.id || ""; }
      else if (k === "blend") { if (!el.options.length) el.append(...s.blends.map((b) => new Option(b, b))); el.value = o.blend; }
      else el.value = String(o[k]);
    }
    for (const el of document.querySelectorAll("[data-only]")) el.hidden = el.dataset.only !== o.effect;
    $("#accent-note").textContent = s.accentMode === "auto" ? "Match wallpaper is on." : "Your accent is fixed right now: choose Match wallpaper (Appearance → Accent colour) for this.";
  }
  let t = null;
  function set(patch) { Object.assign(S.options, patch); if (wall && S.preview) wall.set({ ...S.preview, ...S.options, gradient: S.preview.gradient, effect: S.options.effect });
    clearTimeout(t); t = setTimeout(() => api("set", { v: JSON.stringify(patch) }).then(render), 150); }
  for (const el of document.querySelectorAll("[data-k]")) el.addEventListener(el.type === "range" ? "input" : "change", () => {
    const k = el.dataset.k;
    if (k === "duo0" || k === "duo1") return set({ duo: [document.querySelector('[data-k=duo0]').value, document.querySelector('[data-k=duo1]').value] });
    set({ [k]: el.type === "checkbox" ? el.checked : el.type === "range" || k === "sampleSec" || k === "fps" || k === "maxWidth" ? Number(el.value) : el.value });
  });
  $("#choose").onclick = () => { msg("Opening…"); api("choose").then((r) => { msg(r.ok ? "Added." : r.error === "Cancelled." ? "" : (r.error || "Couldn't add it.")); render(r); }); };
  $("#off").onclick = () => api("off").then(render);
  // Live previews of every effect: one shared renderer draws each look from the preview's video.
  const glc = document.createElement("canvas"); glc.width = 160; glc.height = 90;
  fxR = new gpVideoWall.Renderer(glc);
  setInterval(() => {
    const v = wall?.video;
    if (!S?.preview || !v || v.readyState < 2 || document.hidden) return;
    for (const b of document.querySelectorAll("#fx button")) {
      const fx = b.dataset.fx;
      fxR.draw(v, v.videoWidth, v.videoHeight, { ...S.options, effect: fx, gradient: S.preview.gradient, strength: Math.max(0.6, S.options.strength) }, performance.now() / 1000);
      b.querySelector("canvas").getContext("2d").drawImage(glc, 0, 0);
    }
  }, 250);
  window.gpVwApi = api; // for tests
  api("state").then(render);
})();`;
