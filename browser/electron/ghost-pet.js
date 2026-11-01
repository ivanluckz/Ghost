// The ghost as a desktop pet: the ghost buddy leaves the browser window and lives on the Windows desktop.
//
//   where     the buddy's own window (electron/ghost-buddy.js) becomes a click-through, never-focused,
//             always-on-top window covering the display under the cursor (only the ghost takes the mouse);
//             the page moves the ghost inside it, so nothing big is ever re-laid out
//   wanders   gently along the taskbar and the screen edges, and hops up to sit on other windows' title
//             bars (it rides along when a window moves and drops down when it closes or gets covered).
//             Window rectangles come from electron/win-rects.cs, a tiny helper compiled once with Windows'
//             own csc.exe and polled every ~1.5 s (just rectangles: no titles, no contents)
//   reacts    music playing (electron/media.js) → it dances; gaming mode → it sits quietly in the corner,
//             and cheers when the game sidekick clips that; you're idle → it sleeps on the taskbar;
//             pick it up and drop it anywhere (drag); a click is the usual ghost chat / menu
//   hides     whenever the foreground window fills its monitor (a fullscreen game or video): it never
//             covers fullscreen apps, and a hidden ghost draws nothing
//
// INTEGRATION (main.js, after the buddy): ghostPet = setupGhostPet({ win, root, settings, saveSettings, media, gaming,
//   buddy: () => ghostBuddy }); palette → ghostPet.commands(). Settings: settings.ghostPet = { on } (off by default).
// Test knobs: GP_PET_FAKE_WINDOWS (a JSON file read instead of the helper, in DIP: { fg: { full }, wins: [[x, y, w, h, max]] }),
//   GP_PET_TICK_MS (time between wanders: the test clock), GP_PET_POLL_MS.

import { app, screen } from "electron";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ghostLive, GHOST_SIZES } from "./ghost-buddy-settings.js";

const POLL_MS = Number(process.env.GP_PET_POLL_MS) || 1500;
const TICK_MS = Number(process.env.GP_PET_TICK_MS) || 0; // 0: every 6–14 s
const FAKE = process.env.GP_PET_FAKE_WINDOWS || "";
const WALK = 70; // px per second along a surface
const DANCE_MS = 5200;
const dbg = (...a) => { if (process.env.GP_GHOST_DEBUG) console.log("[pet]", ...a); };

/** Compiles electron/win-rects.cs into binDir once per source version → the exe (rejects without csc.exe). */
export async function ensureRectsHelper(root, binDir) {
  const src = path.join(root, "electron", "win-rects.cs");
  const hash = crypto.createHash("sha1").update(fs.readFileSync(src)).digest("hex").slice(0, 10);
  const exe = path.join(binDir, `win-rects-${hash}.exe`);
  if (fs.existsSync(exe)) return exe;
  fs.mkdirSync(binDir, { recursive: true });
  const sys = process.env.SystemRoot || "C:\\Windows";
  const csc = [path.join(sys, "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe"), path.join(sys, "Microsoft.NET", "Framework", "v4.0.30319", "csc.exe")].find((f) => fs.existsSync(f));
  if (!csc) throw new Error("The .NET Framework compiler (csc.exe) wasn't found.");
  const tmp = exe.replace(/\.exe$/, `.${process.pid}.tmp.exe`);
  await new Promise((resolve, reject) => {
    const c = spawn(csc, ["-nologo", "-optimize+", "-target:exe", `-out:${tmp}`, src], { windowsHide: true });
    let out = "";
    c.stdout.on("data", (d) => { out += d; }); c.stderr.on("data", (d) => { out += d; });
    c.on("error", reject);
    c.on("exit", (code) => (code === 0 && fs.existsSync(tmp) ? resolve() : reject(new Error(`csc failed (${code}): ${out.trim().slice(0, 300)}`))));
  });
  try { fs.renameSync(tmp, exe); } catch { if (!fs.existsSync(exe)) throw new Error("Couldn't save the window helper."); try { fs.rmSync(tmp, { force: true }); } catch {} }
  for (const f of fs.readdirSync(binDir)) if (/^win-rects-[0-9a-f]+\.exe$/.test(f) && f !== path.basename(exe)) { try { fs.rmSync(path.join(binDir, f), { force: true }); } catch {} }
  return exe;
}

export function setupGhostPet({ win, root, settings, saveSettings, media = null, gaming = null, buddy = () => ghostLive.buddy, binDir = null }) {
  let pos = null; // the ghost's centre (screen DIP); the buddy rests here (home())
  let perch = null; // { kind: "floor" | "title" | "edge" | "corner" | "air", rect? }
  let walk = null, wanderT = null, pollT = null, danceT = null, helper = null, helperBuf = "", closing = false, starting = false;
  let rects = { fg: null, wins: [] }, hiddenNow = false, playing = false, lastWander = 0, wanders = 0;
  const on = () => settings.ghostPet?.on === true;
  const alive = () => !closing && win && !win.isDestroyed();
  const B = () => { try { return buddy?.() ?? null; } catch { return null; } };
  const bs = () => B()?.state ?? null;
  const size = () => { const s = bs(); return Math.round((GHOST_SIZES[s?.options?.size] ?? 62) * (s?.gaming ? 0.5 : 1)); };
  const disp = (p) => (p ? screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) }) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));
  const floorY = (wa, s) => wa.y + wa.height - s * 0.46; // its hem on the taskbar's top edge (the bottom of the work area)
  const rnd = (a, b) => a + Math.random() * (b - a);
  const resting = () => bs()?.mode === "rest" && !walk;

  // ---------- What the buddy asks (electron/ghost-buddy.js) ----------
  function home(s) {
    if (!pos) {
      const d = disp(null), wa = d.workArea;
      pos = { x: wa.x + wa.width - s * 1.6, y: floorY(wa, s) };
      perch = { kind: "floor" };
    }
    return { x: pos.x, y: pos.y, off: false };
  }
  const bounds = (p) => disp(p ?? pos).bounds;
  const workArea = (p) => disp(p ?? pos).workArea;
  const info = () => ({ perch: perch?.kind ?? null, hiddenNow, playing, wanders, display: disp(pos).id });

  // ---------- Moving ----------
  function stopWalk() { if (walk) { clearInterval(walk.t); walk = null; } }
  /** Goes to a spot: a gentle glide along a surface, or a short flight for a hop up, down or far. */
  function goTo(to, nextPerch) {
    stopWalk();
    if (!pos) return;
    const s = size(), dist = Math.hypot(to.x - pos.x, to.y - pos.y);
    dbg("go", nextPerch?.kind, Math.round(to.x), Math.round(to.y), Math.round(dist));
    if (dist < 2) { perch = nextPerch; return; }
    if (Math.abs(to.y - pos.y) > s * 0.6 || dist > 420) {
      const from = pos;
      pos = { ...to };
      if (!B()?.petFly(to, () => { perch = nextPerch; })) { pos = from; return; } // busy (a drag, Show me pointing): next time
      perch = { kind: "air" };
      return;
    }
    let last = Date.now();
    walk = { to, t: setInterval(() => {
      if (!alive() || !on()) return stopWalk();
      if (bs()?.mode !== "rest") return; // a drag or a flight took over: wait
      const now = Date.now(), dt = Math.min(0.1, (now - last) / 1000); last = now;
      const dx = to.x - pos.x, dy = to.y - pos.y, d = Math.hypot(dx, dy), step = WALK * dt;
      if (d <= step) { pos = { ...to }; B()?.petMove(pos); perch = nextPerch; stopWalk(); return; }
      pos = { x: pos.x + (dx / d) * step, y: pos.y + (dy / d) * step };
      B()?.petMove(pos);
    }, 33) };
  }

  // Title bars it could sit on: other windows on this display, not maximized, not covered at that spot.
  function titleSpots(wa, s) {
    const out = [], wins = rects.wins ?? [];
    wins.forEach((w, i) => {
      const [x, y, ww, , max] = w;
      if (max || ww < 240 || y < wa.y + s * 1.2 || y > wa.y + wa.height - s * 2) return;
      if (x + ww / 2 < wa.x || x + ww / 2 > wa.x + wa.width) return;
      const px = rnd(x + s * 0.9, x + ww - 150), probe = { x: px - s / 2, y: y - s * 0.95, w: s, h: s };
      if (px < wa.x + s || px > wa.x + wa.width - s) return;
      const covered = wins.slice(0, i).some(([a, b, c, d]) => probe.x < a + c && probe.x + probe.w > a && probe.y < b + d && probe.y + probe.h > b);
      if (!covered) out.push({ x: px, y: y - s * 0.46, rect: w });
    });
    return out;
  }
  function wander() {
    if (!on() || !alive() || hiddenNow || !pos || !bs()?.visible || !resting()) return;
    const st = bs(), s = size(), wa = workArea(), floor = floorY(wa, s);
    if (st.gaming) { if (perch?.kind !== "corner") goTo({ x: wa.x + wa.width - s * 0.9, y: floor }, { kind: "corner" }); return; } // quietly in the corner
    if (st.asleep || st.mood === "sleep") { if (perch?.kind !== "floor") goTo({ x: pos.x, y: floor }, { kind: "floor" }); return; } // naps on the taskbar
    if (playing || st.agent !== "idle") return; // dancing, or busy thinking: it stays put
    lastWander = Date.now(); wanders++;
    const r = Math.random(), spots = titleSpots(wa, s);
    if (r < 0.35 && spots.length) { const t = spots[Math.floor(Math.random() * spots.length)]; return goTo({ x: t.x, y: t.y }, { kind: "title", rect: t.rect }); }
    if (r < 0.55) { // along a side edge
      const left = Math.random() < 0.5;
      return goTo({ x: left ? wa.x + s * 0.7 : wa.x + wa.width - s * 0.7, y: rnd(wa.y + wa.height * 0.3, floor) }, { kind: "edge" });
    }
    // Along the taskbar: a short stroll, not across the whole screen.
    const span = Math.min(wa.width * 0.35, 360), x = Math.min(Math.max(pos.x + rnd(-span, span), wa.x + s), wa.x + wa.width - s);
    goTo({ x, y: floor }, { kind: "floor" });
  }
  function scheduleWander() {
    clearTimeout(wanderT);
    if (closing || !on()) return;
    wanderT = setTimeout(() => { try { wander(); } catch (err) { console.warn("[pet] wander:", err?.message ?? err); } scheduleWander(); }, TICK_MS || rnd(6000, 14000));
  }

  // ---------- Where the other windows are ----------
  function applyRects(r) {
    rects = { fg: r?.fg ?? null, wins: Array.isArray(r?.wins) ? r.wins : [] };
    const hide = !!(rects.fg?.full && !rects.fg?.shell);
    if (hide !== hiddenNow) { hiddenNow = hide; dbg("fullscreen", hide); if (hide) stopWalk(); B()?.sync(); }
    // Sitting on a title bar: ride along when that window moves, drop down when it's gone or covered.
    if (perch?.kind === "title" && perch.rect && resting() && pos) {
      const [ox, oy, ow, oh] = perch.rect;
      const same = rects.wins.map((w, i) => ({ w, i })).filter(({ w }) => Math.abs(w[2] - ow) <= 2 && Math.abs(w[3] - oh) <= 2 && !w[4])
        .sort((a, b) => Math.hypot(a.w[0] - ox, a.w[1] - oy) - Math.hypot(b.w[0] - ox, b.w[1] - oy))[0];
      const s = size();
      const covered = same && rects.wins.slice(0, same.i).some(([a, b, c, d]) => pos.x > a && pos.x < a + c && pos.y > b && pos.y - s / 2 < b + d);
      if (!same || covered) { const wa = workArea(); goTo({ x: pos.x, y: floorY(wa, s) }, { kind: "floor" }); }
      else if (same.w[0] !== ox || same.w[1] !== oy) { pos = { x: pos.x + same.w[0] - ox, y: pos.y + same.w[1] - oy }; perch = { kind: "title", rect: same.w }; B()?.petMove(pos); }
    }
  }
  const toDip = (x, y, w, h) => { try { const r = screen.screenToDipRect(null, { x, y, width: w, height: h }); return [r.x, r.y, r.width, r.height]; } catch { return [x, y, w, h]; } };
  function onHelperLine(line) {
    let j; try { j = JSON.parse(line); } catch { return; }
    const fg = j.fg ? { ...j.fg, ...(([x, y, w, h]) => ({ x, y, w, h }))(toDip(j.fg.x, j.fg.y, j.fg.w, j.fg.h)) } : null;
    applyRects({ fg, wins: (j.wins ?? []).map(([x, y, w, h, m]) => [...toDip(x, y, w, h), m]) });
  }
  async function startWatching() {
    if (pollT || helper || starting || closing) return;
    if (FAKE) { // tests: the "windows" come from a file
      const read = () => { try { applyRects(JSON.parse(fs.readFileSync(FAKE, "utf8"))); } catch {} };
      read(); pollT = setInterval(read, Math.min(POLL_MS, 500)); return;
    }
    if (process.platform !== "win32") return;
    starting = true;
    try {
      const exe = await ensureRectsHelper(root, binDir ?? path.join(app.getPath("userData"), "bin"));
      if (closing || !on()) return;
      helper = spawn(exe, [String(POLL_MS)], { windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      helper.stdout.on("data", (d) => { helperBuf += d; let i; while ((i = helperBuf.indexOf("\n")) >= 0) { const l = helperBuf.slice(0, i).trim(); helperBuf = helperBuf.slice(i + 1); if (l) onHelperLine(l); } });
      helper.on("error", (err) => { console.warn("[pet] window helper:", err?.message ?? err); helper = null; });
      helper.on("exit", () => { helper = null; });
    } catch (err) { console.warn("[pet] no window helper (it still wanders the taskbar):", err?.message ?? err); }
    finally { starting = false; }
  }
  function stopWatching() {
    clearInterval(pollT); pollT = null;
    if (helper) { try { helper.stdin.end(); } catch {} const h = helper; helper = null; setTimeout(() => { try { if (h.exitCode === null) h.kill(); } catch {} }, 1500); } // only ever our own child
    if (hiddenNow) { hiddenNow = false; }
  }

  // ---------- Music, games, clips ----------
  function danceNow() {
    if (!on() || hiddenNow || !resting() || !playing) return;
    const st = bs();
    if (!st?.visible || st.gaming || st.asleep) return;
    const b = B(), clip = b.clips.includes("dance") ? "dance" : "spin";
    b.play(clip);
  }
  function updateDance() {
    const want = on() && playing;
    if (want && !danceT) { stopWalk(); setTimeout(danceNow, 300); danceT = setInterval(danceNow, DANCE_MS); }
    else if (!want && danceT) { clearInterval(danceT); danceT = null; }
    // (Headphones while music plays: the wardrobe's own auto outfit, ghost://wardrobe, electron/ghost-wardrobe.js.)
  }
  const onMedia = (s) => { const p = !!s?.playing; if (p !== playing) { playing = p; dbg("music", p); updateDance(); B()?.sync(); } };
  media?.on?.("state", onMedia);
  const onGaming = () => { if (on()) { stopWalk(); setTimeout(wander, 400); } };
  gaming?.on?.("change", onGaming);
  let offEvents = null;
  import("./ghost-events.js").then(({ ghostEvents }) => {
    if (closing) return;
    const fn = ({ kind } = {}) => { if (kind === "clip" && on() && !hiddenNow) B()?.react("cheer", { force: true, text: "Nice clip! 🎬", kind: "nudge", ms: 2600 }); };
    ghostEvents.on("celebrate", fn);
    offEvents = () => ghostEvents.removeListener("celebrate", fn);
  }).catch(() => {});

  // ---------- Picked up and dropped ----------
  function dropped(p) {
    stopWalk();
    pos = { ...p };
    const s = size(), wa = workArea(p), floor = floorY(wa, s);
    // Close to a title bar or the taskbar: it lands there; anywhere else it just floats where you left it.
    const spot = (rects.wins ?? []).find(([x, y, w, , m]) => !m && p.x > x + 20 && p.x < x + w - 20 && Math.abs(p.y + s * 0.46 - y) < s * 0.8);
    if (spot) { perch = { kind: "title", rect: spot }; pos = { x: p.x, y: spot[1] - s * 0.46 }; }
    else if (floor - p.y < s * 1.2) { perch = { kind: "floor" }; pos = { x: p.x, y: floor }; }
    else perch = { kind: "air" };
    lastWander = Date.now();
  }

  // ---------- On and off ----------
  function setOn(v) {
    v = !!v;
    settings.ghostPet = { ...(settings.ghostPet ?? {}), on: v };
    saveSettings?.();
    const b = B();
    stopWalk();
    if (v) {
      pos = null; perch = null; // a fresh spot on the display under the cursor
      if (b && (!b.state.options.on || (settings.ghostBuddy?.hiddenUntil ?? 0) > Date.now())) b.setOptions({ on: true, hiddenUntil: 0 });
      startWatching(); scheduleWander();
    } else {
      clearTimeout(wanderT); wanderT = null; stopWatching(); hiddenNow = false;
    }
    updateDance();
    b?.reset();
    ghostLive.crew?.sync?.();
  }
  const toggle = () => setOn(!on());

  const onDisplays = () => { if (on()) { pos = null; stopWalk(); B()?.sync(); } };
  screen.on("display-removed", onDisplays);
  function shutdown() {
    if (closing) return;
    closing = true;
    stopWalk(); clearTimeout(wanderT); clearInterval(danceT); stopWatching();
    media?.off?.("state", onMedia); gaming?.off?.("change", onGaming); offEvents?.();
    screen.removeListener("display-removed", onDisplays);
    if (ghostLive.pet === api) ghostLive.pet = null;
  }
  win.once("closed", shutdown);
  app.once("before-quit", shutdown);

  const commands = () => [on()
    ? { id: "pet-off", title: "Bring the ghost back into the browser", sub: "Ghost buddy · it stops living on the desktop", group: "Settings & help", icon: "eye", run: () => setOn(false),
      keywords: "ghost buddy desktop pet back inside browser window home off" }
    : { id: "pet-on", title: "Let the ghost out on the desktop", sub: "Ghost buddy · it wanders the taskbar and sits on window title bars", group: "Settings & help", icon: "eye", run: () => setOn(true),
      keywords: "ghost buddy desktop pet out wander taskbar windows screen mascot shimeji" }];

  const api = {
    home, bounds, workArea, info, dropped, setOn, toggle, commands,
    get active() { return on() && alive(); },
    get hiddenNow() { return on() && hiddenNow; },
    /** For tests: where it is and what it's doing. */
    get state() { return { on: on(), pos, perch: perch?.kind ?? null, hiddenNow, playing, wanders, helper: !!helper || !!pollT }; },
  };
  ghostLive.pet = api;
  if (on()) { startWatching(); scheduleWander(); setTimeout(updateDance, 1500); }
  return api;
}
