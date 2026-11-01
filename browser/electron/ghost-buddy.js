// The ghost buddy: Ghost-Prime's logo as a small live character on screen (ui/ghost-buddy.*).
//
//   where      a small transparent, click-through window (only the ghost, its bubble and its menu take
//              the mouse). "window" scope: owned by the browser window, so it moves, hides and stacks
//              with it; "screen" scope: always on top over the desktop (and left out of screen captures,
//              so Show me on the screen doesn't see it). The window is just big enough for the ghost and
//              a bubble; it is the WINDOW that moves (drag, flights), so nothing large is ever repainted.
//   moods      idle (floats, blinks, eyes follow the pointer) · working (swirls) · waiting (waves; a
//              click opens the approval) · doze (focus timer) · sleep (long inactivity) · minimal (gaming
//              mode: tiny, quiet, parked in the toolbar strip, never over the page)
//   reactions  celebrate (task done) · peek (new message) · cheer (focus session done) · yawn + bubble
//              (wellbeing nudge after hours of gaming) · point (Show me / the agent's show_visual)
//   pointing   flies along a curved Bézier path (~60 fps, scales up mid-flight) next to the target,
//              points at it with the label, then floats home.
//   drawing    a real-time 3D character (ui/ghost-buddy-3d.js, three.js) driven by an animation engine
//              with clips, a state machine and crossfades (ui/ghost-anim.js); the CSS/SVG ghost is the
//              automatic fallback without WebGL. Quality High / Balanced / Low (settings).
//   add-ons    extra animations from ui/buddy-addons/ and <userData>/buddy-addons/ (*.js run in a worker
//              in the buddy page; *.glb glTF animations), read here and sent to the page at start
//              (ui/ghost-addons.js, README "Buddy add-ons"). play(name) / the agent's buddy_animate /
//              Ctrl+K "Play buddy animation: …" trigger any clip by name.
//
// INTEGRATION (main.js): ghostBuddy = setupGhostBuddy({ win, tabs, root, settings, saveSettings, look,
//   timer, gaming, showme, actions: { openSidebar, openTasks, togglePause, paused, openSettings } });
//   refreshIsland → ghostBuddy.update(islandState()); agentEvent → ghostBuddy.event(e); palette → commands().
// Settings: electron/ghost-buddy-settings.js. Test knobs: GP_GHOST_HOUR_MS (how long an "hour" is),
// GP_GHOST_SLEEP_S (idle seconds before it sleeps), GP_GHOST_TICK_MS.

import { app, BrowserWindow, ipcMain, screen, powerMonitor, shell, session as electronSession } from "electron";
import fs from "node:fs";
import path from "node:path";
import { ghostOptions, ghostLive, GHOST_SIZES } from "./ghost-buddy-settings.js";
import { ensureThreeExamples } from "./three-files.js";

const PARTITION = "gp-ghost-buddy"; // in memory, no network
const HOUR = Number(process.env.GP_GHOST_HOUR_MS) || 3_600_000;
const SLEEP_S = Number(process.env.GP_GHOST_SLEEP_S) || 10 * 60;
const TICK_MS = Number(process.env.GP_GHOST_TICK_MS) || 15_000;
const NUDGE_HOURS = 3;
const DOCK_W = 340; // the window around the ghost: room for a bubble or the menu above or below it
const dockH = (S) => Math.round(S * 1.6 + 2 * 150);

const dbg = (...a) => { if (process.env.GP_GHOST_DEBUG) console.log("[ghost]", ...a); };
const pick = (a) => a[Math.floor(Math.random() * a.length)];
const DONE = ["Done!", "All done!", "Ta-da!", "Finished!"];
const CHAT_START = ["On it…", "Let me see…", "Working on it!", "Leave it to me."];
const ADDON_MAX_JS = 256 * 1024, ADDON_MAX_GLB = 5 * 1024 * 1024, ADDON_MAX = 40;
const userAddonDir = () => path.join(app.getPath("userData"), "buddy-addons");

/** The add-on files, built-in examples first: [{ file, kind: "js" | "glb", origin, source | data (base64) }]. */
export function readBuddyAddons(root) {
  const out = [];
  for (const [dir, origin] of [[path.join(root, "ui", "buddy-addons"), "builtin"], [userAddonDir(), "user"]]) {
    let names = [];
    try { names = fs.readdirSync(dir).sort(); } catch { continue; }
    for (const file of names) {
      if (out.length >= ADDON_MAX) break;
      try {
        const full = path.join(dir, file), st = fs.statSync(full);
        if (!st.isFile()) continue;
        if (/\.js$/i.test(file) && st.size <= ADDON_MAX_JS) out.push({ file, kind: "js", origin, source: fs.readFileSync(full, "utf8") });
        else if (/\.glb$/i.test(file) && st.size <= ADDON_MAX_GLB) out.push({ file, kind: "glb", origin, data: fs.readFileSync(full).toString("base64") });
      } catch {}
    }
  }
  return out;
}
const TEMP_STATES = ["wave", "think", "doze", "sleep"]; // moods a trick can ask for by name; held for ~3 s
const titleCase = (n) => n.replace(/[-_]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function setupGhostBuddy({ win, tabs, root, settings, saveSettings, look, timer, gaming, showme, actions = {} }) {
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) }));
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));

  let gw = null, ready = null, scopeOf = null;
  const st = { agent: "idle", step: null, jobsWaiting: 0, gaming: false, focus: false, asleep: false };
  let lastEnd = null, lastUnread = null, gamingSince = 0, nudges = 0, lastChat = 0;
  let pos = null; // the ghost's centre, screen DIP
  let mode = "rest"; // rest | drag | fly | point
  let closing = false, anim = null, drag = null, pointHold = null, hideTimer = null, lastSig = "", lastCursor = "";
  let clips = []; // what the page can play by name (built-in reactions + add-ons), from "ghost:clips"
  let target = null; // where a pointing flight is headed (screen DIP), until it's home again
  try { ensureThreeExamples(); } catch {} // running from source: the 3D ghost's three.js examples into electron/vendor

  const opts = () => ghostOptions(settings);
  const size = () => GHOST_SIZES[opts().size];
  const S = () => Math.round(size() * (st.gaming ? 0.5 : 1));
  const hidden = () => (settings.ghostBuddy?.hiddenUntil ?? 0) > Date.now();
  const alive = () => !closing && win && !win.isDestroyed();
  // The desktop pet (electron/ghost-pet.js): while it's on, this window covers the display and the ghost lives on the desktop.
  const petHost = () => (ghostLive.pet?.active ? ghostLive.pet : null);
  let ignoring = true; // the window lets clicks through (all but the ghost itself)
  const wanted = () => opts().on && !hidden() && alive() && !actions.locked?.() && !petHost()?.hiddenNow && (opts().scope === "screen" || !!petHost() || (win.isVisible() && !win.isMinimized()));
  const save = (patch) => { settings.ghostBuddy = { ...(settings.ghostBuddy ?? {}), ...patch }; saveSettings(); };

  // ---------- Geometry (all screen DIP) ----------
  const base = () => (opts().scope === "screen" ? screen.getDisplayMatching(win.getBounds()).workArea : win.getContentBounds());
  function page() {
    const cb = win.getContentBounds();
    const tb = tabs.active?.view?.getBounds?.() ?? { x: 0, y: 0, width: cb.width, height: cb.height };
    return { x: cb.x + tb.x, y: cb.y + tb.y, w: tb.width, h: tb.height, top: tb.y };
  }
  const clampTo = (p, r, m) => ({ x: Math.min(Math.max(p.x, r.x + m), r.x + r.width - m), y: Math.min(Math.max(p.y, r.y + m), r.y + r.height - m) });
  /** Where the ghost rests now. */
  function home() {
    const s = S();
    if (petHost()) return petHost().home(s); // on the desktop: wherever the pet is (it does its own gaming corner)
    if (st.gaming) {
      const p = page(), cb = win.getContentBounds();
      // Gaming: tiny, in the title bar to the right of the island (never over the page); with no chrome
      // around the page (full screen) it waits off the top edge and only peeks in for a nudge.
      if (p.top < 30 || win.isFullScreen()) return { x: p.x + p.w - 40, y: cb.y - s, off: true };
      return { x: Math.min(cb.x + cb.width / 2 + 230, cb.x + cb.width - 170), y: cb.y + Math.min(20, p.top / 4), off: false };
    }
    const b = base(), saved = opts().pos?.[opts().scope];
    if (saved && Number.isFinite(saved.fx) && Number.isFinite(saved.fy)) return clampTo({ x: b.x + saved.fx * b.width, y: b.y + saved.fy * b.height }, b, s / 2 + 4);
    if (opts().scope === "screen") return { x: b.x + b.width - s - 24, y: b.y + b.height - s - 18 };
    const p = page();
    return { x: p.x + p.w - s * 0.95 - 18, y: p.y + p.h - s * 0.95 - 10 };
  }
  function dockAt(p) {
    const s = S(), h = dockH(size());
    return { x: Math.round(p.x - DOCK_W / 2), y: Math.round(p.y - h / 2), width: DOCK_W, height: h, s };
  }

  // ---------- The window ----------
  function ensure() {
    const scope = petHost() ? "pet" : opts().scope; // "pet": a click-through window over the whole display (electron/ghost-pet.js)
    if (gw && !gw.isDestroyed() && scopeOf === scope) return gw;
    if (gw && !gw.isDestroyed()) gw.destroy();
    scopeOf = scope; ignoring = true; petBox = null;
    const w = gw = new BrowserWindow({ show: false, frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, thickFrame: false, roundedCorners: false, title: "Ghost buddy",
      ...(scope !== "window" ? { alwaysOnTop: true } : { parent: win }),
      webPreferences: { partition: PARTITION, preload: path.join(root, "electron/ghost-buddy-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
    if (scope !== "window") { w.setAlwaysOnTop(true, "floating"); w.setContentProtection(true); }
    w.setIgnoreMouseEvents(true, { forward: true });
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    ready = new Promise((r) => w.webContents.once("did-finish-load", r));
    // q: the 3D quality to start with; gl=0 (GP_GHOST_2D=1): the flat CSS ghost only.
    w.loadFile(path.join(root, "ui/ghost-buddy.html"), { query: { q: opts().quality, ...(process.env.GP_GHOST_2D === "1" ? { gl: "0" } : {}) } });
    w.on("closed", () => { if (gw === w) { gw = null; stopAnim(); } });
    lastSig = "";
    return w;
  }
  // Sends never throw or log: the window (or its frame) may be gone by the time it's ready, e.g. on a quick quit.
  const sendNow = (w, ch, data) => {
    try {
      if (closing || !w || w.isDestroyed()) return;
      const wc = w.webContents;
      if (!wc || wc.isDestroyed() || wc.isCrashed?.() || wc.isLoading?.()) return;
      const f = wc.mainFrame;
      if (!f || f.isDestroyed?.() || f.detached) return;
      f.send(ch, data);
    } catch {}
  };
  const toGhost = (ch, data) => { const w = gw; if (closing || !w || w.isDestroyed()) return; ready.then(() => sendNow(w, ch, data), () => {}); };
  const fromGhost = (e) => !!gw && !gw.isDestroyed() && e.sender === gw.webContents;

  let petBox = null; // the pet's window: the display it's on (electron/ghost-pet.js)
  function moveTo(p) {
    pos = p;
    if (!gw || gw.isDestroyed()) return;
    if (petHost() && scopeOf === "pet") { // the window stays put over the display; the page moves the ghost inside it
      const b = petHost().bounds(p);
      if (!petBox || b.x !== petBox.x || b.y !== petBox.y || b.width !== petBox.width || b.height !== petBox.height) { petBox = b; gw.setBounds(b); const got = gw.getBounds(); if (got.width !== b.width || got.x !== b.x) gw.setBounds(b); }
      toGhost("ghost:place", { x: Math.round(p.x - b.x), y: Math.round(p.y - b.y) });
      toGhost("ghost:at", { x: Math.round(p.x), y: Math.round(p.y) });
      return;
    }
    const d = dockAt(p);
    gw.setBounds({ x: d.x, y: d.y, width: d.width, height: d.height });
    toGhost("ghost:at", { x: Math.round(p.x), y: Math.round(p.y) }); // where it is (the renderer's screenX can lag behind setBounds)
  }

  const mood = () => (st.agent === "waiting" || st.jobsWaiting ? "waiting" : st.agent === "working" ? "working" : st.focus ? "doze" : st.asleep ? "sleep" : "idle");
  function payload() {
    const pet = petHost() && scopeOf === "pet" ? petHost() : null;
    const o = opts(), d = pet ? petBox : pos ? dockAt(pos) : null, b = pet && pos ? pet.workArea(pos) : base();
    return { size: S(), personality: o.personality, quality: o.quality, mood: mood(), gaming: st.gaming, off: !!(st.gaming && home().off), look: look(),
      running: st.agent !== "idle", paused: !!actions.paused?.(), scope: o.scope, hidden: !wanted(), canLock: !!actions.canLock?.(),
      chat: !!actions.chat, // a click opens the ghost chat (electron/ghost-chat.js); the menu is on right-click
      // The desktop pet (electron/ghost-pet.js): whether it's out, its window (the display) and if clicks go through.
      pet: pet ? { on: true, bounds: petBox, clickThrough: ignoring, ...pet.info() } : { on: false, available: !!ghostLive.pet },
      // The area the bubble/menu should stay inside, in the window's own px.
      room: d ? { x: b.x - d.x, y: b.y - d.y, w: b.width, h: b.height } : null };
  }
  function push(force = false) {
    if (!gw || gw.isDestroyed()) return;
    const p = payload();
    const sig = JSON.stringify(p);
    if (!force && sig === lastSig) return;
    lastSig = sig;
    toGhost("ghost:state", p);
  }

  /** Puts the window where it should be (or hides it). */
  function sync() {
    if (closing) return;
    if (!wanted()) {
      if (gw && !gw.isDestroyed() && gw.isVisible()) { sendNow(gw, "ghost:state", { ...payload(), hidden: true }); lastSig = ""; gw.hide(); }
      stopAnim(); mode = "rest"; return;
    }
    const w = ensure();
    if (mode === "rest") moveTo(home());
    if (!w.isVisible()) ready.then(() => { if (wanted() && !w.isDestroyed()) w.showInactive(); });
    push();
  }
  const syncSoon = (() => { let t = null; return () => { t ??= setTimeout(() => { t = null; sync(); }, 40); }; })();

  // ---------- Flights (the window moves; the renderer plays the squash, scale and tilt) ----------
  function stopAnim() { if (anim) { clearInterval(anim.t); anim = null; } }
  function fly(to, { onDone, reduced = !!look().reduced } = {}) {
    stopAnim();
    const from = pos ?? to;
    const dx = to.x - from.x, dy = to.y - from.y, dist = Math.hypot(dx, dy);
    dbg("fly", JSON.stringify(from), JSON.stringify(to));
    if (dist < 2) { moveTo(to); onDone?.(); return; }
    if (reduced) { // reduced motion: fade out, move, fade in
      toGhost("ghost:fly", { dur: 360, reduced: true });
      setTimeout(() => { moveTo(to); }, 180);
      anim = { t: setTimeout(() => { anim = null; onDone?.(); }, 380) };
      return;
    }
    const dur = Math.round(Math.min(1300, Math.max(560, 420 + dist * 0.55)));
    // A curve that arcs upwards (or sideways for mostly vertical trips).
    let nx = -dy / (dist || 1), ny = dx / (dist || 1);
    if (ny > 0) { nx = -nx; ny = -ny; }
    const bend = Math.min(240, 40 + dist * 0.35);
    const c1 = { x: from.x + dx * 0.25 + nx * bend, y: from.y + dy * 0.25 + ny * bend };
    const c2 = { x: from.x + dx * 0.8 + nx * bend * 0.55, y: from.y + dy * 0.8 + ny * bend * 0.55 };
    const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
    const bez = (a, b, c, d, t) => { const u = 1 - t; return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d; };
    toGhost("ghost:fly", { dur, dir: Math.sign(dx) || 1 });
    const t0 = Date.now();
    const a = anim = { t: setInterval(() => {
      if (anim !== a) return;
      const t = Math.min(1, (Date.now() - t0) / dur), e = ease(t);
      moveTo({ x: bez(from.x, c1.x, c2.x, to.x, e), y: bez(from.y, c1.y, c2.y, to.y, e) });
      if (t >= 1) { stopAnim(); onDone?.(); }
    }, 16) };
  }

  /** Flies next to a rect (screen DIP) and points at it with the label, then home again. */
  /** Where the ghost goes to point at a rect (screen DIP): { to, left, s } (also used to anchor cards beside it: electron/ghost-chat.js). */
  function aim(rect) {
    const s = S(), work = screen.getDisplayNearestPoint({ x: Math.round(rect.x + rect.w / 2), y: Math.round(rect.y + rect.h / 2) }).workArea;
    const r = { x: rect.x, y: rect.y, w: Math.min(rect.w, 160), h: Math.min(rect.h, 60) }; // a big box: point at its start
    const left = r.x - s * 1.05 > work.x + 4;
    return { to: clampTo({ x: left ? r.x - s * 0.62 : r.x + r.w + s * 0.62, y: r.y + r.h / 2 + s * 0.1 }, work, s / 2 + 2), left, s };
  }
  function point(rect, label = "") {
    dbg("point", JSON.stringify(rect), mode, wanted());
    target = null;
    if (!wanted() || st.gaming || mode === "drag" || !rect) return false;
    const { to, left } = aim(rect);
    target = { ...to, left }; // where it's headed (left: it points from the target's left side) (ghost-chat anchors Show me's card there)
    clearTimeout(pointHold);
    mode = "fly";
    // Over other apps (a whole-screen Show me point) it needs to be on top while it's there.
    if (scopeOf === "window" && !inside(to, win.getContentBounds())) gw?.setAlwaysOnTop(true, "floating");
    toGhost("ghost:react", { type: "launch" });
    fly(to, { onDone: () => {
      mode = "point";
      toGhost("ghost:point", { side: left ? "right" : "left", label: String(label ?? "").slice(0, 80) });
      pointHold = setTimeout(goHome, opts().personality === "chatty" ? 4200 : 3400);
    } });
    return true;
  }
  const inside = (p, b) => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.width && p.y <= b.y + b.height;
  function goHome() {
    dbg("home", mode);
    clearTimeout(pointHold);
    if (mode !== "point" && mode !== "fly") return;
    toGhost("ghost:point", null);
    mode = "fly";
    fly(home(), { onDone: () => { mode = "rest"; target = null; if (scopeOf === "window") gw?.setAlwaysOnTop(false); sync(); } });
  }

  // Show me's annotations → the first one found (electron/showme.js onPoint).
  showme?.onPoint?.((p) => {
    try {
      if (p?.screen) {
        const m = p.screen.marks?.[0], o = p.screen.origin ?? { x: 0, y: 0 };
        if (m) point({ x: o.x + m.x, y: o.y + m.y, w: m.w || 0, h: m.h || 0 }, m.label);
        return;
      }
      const i = (p?.boxes ?? []).findIndex(Boolean);
      if (i < 0) return;
      const b = p.boxes[i], z = p.zoom || 1, cb = win.getContentBounds(), tb = p.tab ?? { x: 0, y: 0 };
      point({ x: cb.x + tb.x + b.x * z, y: cb.y + tb.y + b.y * z, w: b.w * z, h: b.h * z }, p.items?.[i]?.label ?? "");
    } catch (err) { console.warn("[ghost] point:", err?.message ?? err); }
  });

  // ---------- Reactions ----------
  const react = (type, extra = {}) => { if (wanted()) toGhost("ghost:react", { type, ...extra }); };
  /**
   * Plays an animation by name (a built-in reaction like "celebrate" or "cheer", an add-on like "dance";
   * "point" points to the side in place). For features: ghostBuddy.play("cheer"). False if it can't now.
   */
  function play(name, params = {}) {
    name = String(name ?? "").trim().toLowerCase();
    if (!name || !wanted() || mode === "drag") return false;
    if (name === "point") { toGhost("ghost:point", { side: params.side === "left" ? "left" : "right", label: "" }); clearTimeout(pointHold); mode = mode === "rest" ? "point" : mode; pointHold = setTimeout(goHome, 2600); return true; }
    if (clips.length && !clips.includes(name) && !TEMP_STATES.includes(name)) return false;
    toGhost("ghost:anim", { name, params: { seconds: Number(params.seconds) || undefined } });
    return true;
  }
  /** The agent's buddy_animate tool (src/tools.js). */
  function fromAgent({ name } = {}) {
    if (!opts().on || hidden()) return "The ghost buddy is turned off or hidden right now.";
    if (st.gaming) return "The ghost buddy is in gaming mode (tiny and still); it can't play animations now.";
    const list = ["point", ...TEMP_STATES, ...clips];
    if (!name || !list.includes(String(name).toLowerCase())) return `Unknown animation. Available: ${list.join(", ")}.`;
    return play(name) ? `The ghost buddy plays "${String(name).toLowerCase()}".` : "The ghost buddy can't play that right now.";
  }

  /** The island's state (main.js islandState()). */
  function update(s) {
    if (!s) return;
    const agent = s.agent ? (s.agent.waiting ? "waiting" : "working") : "idle";
    const prev = st.agent, prevJobs = st.jobsWaiting;
    st.agent = agent; st.step = s.agent?.step ?? null;
    st.jobsWaiting = (s.jobs ?? []).filter((j) => j.status === "waiting").length;
    st.focus = s.timer?.kind === "focus" && !s.timer.paused;
    setGaming(!!s.gaming);
    if (prev === "idle" && agent !== "idle") { lastEnd = null; if (opts().personality === "chatty" && !st.gaming) react("say", { text: pick(CHAT_START), kind: "chat" }); }
    if (prev !== "idle" && agent === "idle" && !st.gaming) {
      if (lastEnd === "error" || lastEnd === "api_error") react("oops", { text: "Hmm, that didn't work.", kind: "done" });
      else if (lastEnd !== "stopped") react("celebrate", { text: pick(DONE), kind: "done" });
    }
    if ((agent === "waiting" && prev !== "waiting") || (st.jobsWaiting > prevJobs)) react("say", { text: agent === "waiting" ? "I need your OK — click me" : "A background task needs you", kind: "need", ms: 6000 });
    const unread = s.unread ?? 0;
    if (lastUnread !== null && unread > lastUnread && !st.gaming) {
      const m = (s.messages ?? []).find((x) => !x.read);
      react("peek", { text: m ? `${m.from ?? m.label ?? "New message"}${m.app ? ` · ${m.label ?? m.app}` : ""}` : "New message", kind: "message" });
    }
    lastUnread = unread;
    push();
  }
  /** An agent event (main.js agentEvent). */
  function event(e) {
    if (!e?.type) return;
    if (["result", "error", "api_error", "stopped"].includes(e.type)) lastEnd = e.type;
    if (e.type === "tool_start" && opts().personality === "chatty" && !st.gaming && Date.now() - lastChat > 7000 && st.step) { lastChat = Date.now(); react("say", { text: st.step, kind: "chat", ms: 2600 }); }
  }

  timer?.on?.("done", ({ kind } = {}) => { if (kind === "focus" && !st.gaming) react("cheer", { text: "Focus session done. Nice work!", kind: "done" }); });
  gaming?.on?.("change", () => setGaming(!!gaming.isOn));

  // ---------- Other features' events (both modules optional: the buddy works without them) ----------
  // electron/ghost-events.js (tricks, moods, the daily check-in): trick/animation → a clip by name;
  // mood → an expression on the idle pose; celebrate → the celebrate clip + bubble; line → a bubble; checkin → nod + its first line.
  let feeling = null, voice = { state: null, level: 0 }, lastLevel = 0; // the ghost-events mood (mood() is the agent mood)
  const unhook = [];
  const hook = (em, ev, fn) => { em.on(ev, fn); unhook.push(() => em.removeListener(ev, fn)); };
  const quietNow = () => st.gaming || !wanted();
  import("./ghost-events.js").then(({ ghostEvents: ge }) => {
    if (closing || !ge) return;
    feeling = ge.current?.mood ?? null;
    hook(ge, "trick", ({ animation } = {}) => { if (animation && !quietNow()) play(animation); });
    hook(ge, "animation", ({ name } = {}) => { if (name && !quietNow()) play(name); });
    hook(ge, "mood", ({ mood: m } = {}) => { feeling = m ?? null; toGhost("ghost:expr", { mood: feeling }); });
    hook(ge, "celebrate", ({ title, text } = {}) => { if (!st.gaming) react("celebrate", { text: String(title || text || pick(DONE)).slice(0, 120), kind: "done" }); });
    hook(ge, "line", ({ text } = {}) => { if (text && !st.gaming) react("say", { text: String(text).slice(0, 160), kind: "message", ms: 4500 }); });
    hook(ge, "checkin", ({ lines } = {}) => { if (quietNow()) return; play("nod"); const l = Array.isArray(lines) ? lines.find((x) => typeof x === "string" ? x : x?.text) : null; if (l) react("say", { text: String(typeof l === "string" ? l : l.text).slice(0, 160), kind: "message", ms: 5000 }); });
  }).catch(() => {});
  // electron/voice-events.js: perks up while listening (eyes wide, arms up, glow with the mic level), looks
  // up while the agent thinks, talks (mouth + glow pulse) while speaking.
  import("./voice-events.js").then(({ voiceEvents: ve }) => {
    if (closing || !ve) return;
    const set = (state) => { voice = { state, level: state === "listening" ? voice.level : 0 }; toGhost("ghost:voice", voice); };
    hook(ve, "listening-start", () => set("listening"));
    hook(ve, "speech-start", () => set("listening"));
    hook(ve, "listening-stop", () => { if (voice.state === "listening") set(null); });
    hook(ve, "thinking", () => set("thinking"));
    hook(ve, "speaking-start", () => set("speaking"));
    hook(ve, "speaking-stop", () => set(null));
    hook(ve, "barge-in", () => set("listening"));
    hook(ve, "conversation", ({ on } = {}) => { if (!on) set(null); });
    hook(ve, "error", () => set(null));
    hook(ve, "level", ({ level } = {}) => {
      if (voice.state !== "listening" || Date.now() - lastLevel < 80) return; // ~12/s at most
      lastLevel = Date.now(); voice.level = Math.max(0, Math.min(1, Number(level) || 0)); toGhost("ghost:voice", voice);
    });
  }).catch(() => {});
  function setGaming(g) {
    if (g === st.gaming) return;
    st.gaming = g;
    if (g) { gamingSince = Date.now(); nudges = 0; }
    if (mode !== "rest") { stopAnim(); clearTimeout(pointHold); toGhost("ghost:point", null); mode = "rest"; }
    syncSoon();
  }

  // Idle → sleep, the gaming nudge.
  const tick = setInterval(() => {
    if (!alive()) return;
    let idle = 0;
    try { idle = powerMonitor.getSystemIdleTime(); } catch {}
    const asleep = idle >= SLEEP_S && st.agent === "idle" && !st.jobsWaiting;
    if (asleep !== st.asleep) { st.asleep = asleep; if (!asleep) react("wake"); push(); }
    if (st.gaming && opts().nudges) {
      const hours = Math.floor((Date.now() - gamingSince) / HOUR);
      if (hours >= NUDGE_HOURS + nudges) { nudges = hours - NUDGE_HOURS + 1; nudge(`You've been gaming for ${hours} hours. Maybe stretch and grab some water?`); }
    }
  }, TICK_MS);
  function nudge(text) { react("yawn", { text, kind: "nudge", ms: 9000 }); }

  // Eyes follow the pointer (polled while it's shown; the renderer eases them with CSS).
  const eyes = setInterval(() => {
    if (!gw || gw.isDestroyed() || !gw.isVisible() || !pos || st.gaming) return;
    const c = screen.getCursorScreenPoint(), sig = `${c.x},${c.y},${Math.round(pos.x)},${Math.round(pos.y)}`;
    if (sig === lastCursor) return;
    lastCursor = sig;
    toGhost("ghost:cursor", { dx: c.x - pos.x, dy: c.y - pos.y });
  }, 110);

  // ---------- From the renderer ----------
  const on = {
    "ghost:ready": (e) => { if (!fromGhost(e)) return; push(true); toGhost("ghost:addons", readBuddyAddons(root)); if (feeling) toGhost("ghost:expr", { mood: feeling }); if (voice.state) toGhost("ghost:voice", voice); },
    "ghost:clips": (e, names) => { if (fromGhost(e) && Array.isArray(names)) clips = names.filter((n) => typeof n === "string" && n.length <= 32).slice(0, 80); },
    "ghost:hit": (e, hit) => { if (fromGhost(e)) { ignoring = !hit; gw.setIgnoreMouseEvents(!hit, { forward: true }); if (scopeOf === "pet") push(); } },
    "ghost:drag": (e, phase) => {
      if (!fromGhost(e)) return;
      if (phase === "start" && pos && (mode === "rest" || mode === "point")) {
        clearTimeout(pointHold); stopAnim(); toGhost("ghost:point", null);
        const c = screen.getCursorScreenPoint();
        mode = "drag";
        drag = { ox: pos.x - c.x, oy: pos.y - c.y, t: setInterval(() => {
          const k = screen.getCursorScreenPoint();
          const b = petHost() ? screen.getDisplayNearestPoint(k).bounds : opts().scope === "screen" ? screen.getDisplayNearestPoint(k).workArea : win.getContentBounds();
          moveTo(clampTo({ x: k.x + drag.ox, y: k.y + drag.oy }, b, S() / 2));
        }, 16) };
      } else if (phase === "end" && drag) {
        clearInterval(drag.t); drag = null; mode = "rest";
        if (petHost() && pos) petHost().dropped(pos); // picked up and dropped: the pet takes it from there (electron/ghost-pet.js)
        else if (!st.gaming && pos) {
          const b = opts().scope === "screen" ? screen.getDisplayNearestPoint({ x: Math.round(pos.x), y: Math.round(pos.y) }).workArea : base();
          save({ pos: { ...(opts().pos ?? {}), [opts().scope]: { fx: (pos.x - b.x) / b.width, fy: (pos.y - b.y) / b.height } } });
        }
        sync();
      }
    },
    "ghost:act": (e, action) => { if (fromGhost(e)) act(action); },
  };
  for (const [ch, fn] of Object.entries(on)) ipcMain.on(ch, fn);

  function focusWin() { if (!alive()) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); win.webContents.focus(); }
  function act(action) {
    switch (action) {
      case "ask": focusWin(); return actions.openSidebar?.();
      case "sidebar": focusWin(); return actions.openSidebar?.();
      case "showme": focusWin(); return setTimeout(() => showme?.start?.(), 80);
      case "pause": return actions.togglePause?.();
      case "approval": focusWin(); return st.agent === "waiting" ? actions.openSidebar?.() : st.jobsWaiting ? actions.openTasks?.() : actions.openSidebar?.();
      case "settings": focusWin(); return actions.openSettings?.();
      case "wardrobe": focusWin(); return actions.openWardrobe?.(); // ghost://wardrobe (electron/ghost-wardrobe.js)
      case "hide": return hideFor(3_600_000);
      case "lock": return actions.lock?.(); // Lock Ghost-Prime (electron/lock.js)
      case "home": return goHome();
      case "pet": return ghostLive.pet?.toggle(); // "Live on the desktop" / "Back into the browser" (electron/ghost-pet.js)
      case "chat": return actions.chat?.(); // talk to the ghost (electron/ghost-chat.js)
    }
  }
  function hideFor(ms) {
    save({ hiddenUntil: Date.now() + ms });
    sync();
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { save({ hiddenUntil: 0 }); sync(); }, ms + 500);
  }

  // ---------- Following the browser window ----------
  for (const ev of ["move", "resize", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen", "minimize", "restore", "show", "hide"]) win.on(ev, syncSoon);
  tabs.on?.("change", syncSoon);
  const watch = setInterval(() => { if (alive() && opts().on) { if (mode === "rest" && gw?.isVisible()) { const h = home(); if (!pos || Math.abs(h.x - pos.x) > 1 || Math.abs(h.y - pos.y) > 1) moveTo(h); } push(); } }, 900); // the sidebar opening, theme changes
  screen.on("display-metrics-changed", syncSoon);
  function shutdown() {
    if (closing) return;
    closing = true;
    clearInterval(tick); clearInterval(eyes); clearInterval(watch); clearTimeout(hideTimer); clearTimeout(pointHold); stopAnim();
    if (drag) { clearInterval(drag.t); drag = null; }
    for (const [ch, fn] of Object.entries(on)) ipcMain.removeListener(ch, fn);
    for (const off of unhook.splice(0)) off();
    screen.removeListener("display-metrics-changed", syncSoon);
    if (gw && !gw.isDestroyed()) gw.destroy();
    gw = null;
    if (ghostLive.buddy === api) ghostLive.buddy = null;
  }
  win.once("closed", shutdown);
  app.once("before-quit", shutdown);
  if (hidden()) hideTimer = setTimeout(() => { save({ hiddenUntil: 0 }); sync(); }, settings.ghostBuddy.hiddenUntil - Date.now() + 500);
  setTimeout(sync, 1200);

  function setOptions(patch) {
    const before = opts();
    save(patch);
    // A new scope or quality: a fresh window (quality picks the WebGL context's anti-aliasing at creation).
    if (((patch.scope && patch.scope !== before.scope) || (patch.quality && patch.quality !== before.quality)) && gw && !gw.isDestroyed()) { gw.destroy(); gw = null; }
    mode = "rest"; stopAnim();
    sync();
    push(true);
  }

  const commands = () => {
    const o = opts(), g = "Settings & help", k = "ghost buddy companion character mascot";
    return [
      o.on && !hidden()
        ? { id: "ghost-hide", title: "Hide the ghost buddy for an hour", sub: "It comes back by itself", group: g, icon: "eye", run: () => hideFor(3_600_000), keywords: `${k} hide away later` }
        : { id: "ghost-show", title: "Show the ghost buddy", sub: "The little ghost on screen", group: g, icon: "eye", run: () => setOptions({ on: true, hiddenUntil: 0 }), keywords: `${k} show on enable` },
      ...(o.on ? [{ id: "ghost-off", title: "Turn off the ghost buddy", sub: "Settings → General brings it back", group: g, icon: "eye", run: () => setOptions({ on: false }), keywords: `${k} off disable` }] : []),
      { id: "ghost-scope", title: o.scope === "screen" ? "Keep the ghost buddy inside the window" : "Let the ghost buddy roam the whole screen", sub: "Ghost buddy", group: g, icon: "eye",
        run: () => setOptions({ scope: o.scope === "screen" ? "window" : "screen", on: true }), keywords: `${k} desktop screen window scope` },
      { id: "ghost-settings", title: "Open ghost buddy settings", sub: "Size, personality, nudges, quality", group: g, icon: "settings", run: () => actions.openSettings?.(), keywords: `${k} settings size personality quiet chatty nudges quality 3d` },
      // "Play buddy animation…": one row per clip (type "play buddy animation" to list them all).
      ...(o.on && !hidden() && !st.gaming ? ["point", ...clips].map((n) => ({ id: `ghost-anim-${n}`, title: `Play buddy animation: ${titleCase(n)}`, sub: "Ghost buddy", group: g, icon: "eye",
        run: () => play(n), keywords: `${k} play buddy animation dance emote ${n}` })) : []),
      { id: "ghost-addons", title: "Open the buddy add-ons folder", sub: "Your own animations (*.js, *.glb) — README: Buddy add-ons", group: g, icon: "folder",
        run: () => { try { fs.mkdirSync(userAddonDir(), { recursive: true }); } catch {} shell.openPath(userAddonDir()); }, keywords: `${k} add-ons addons animations folder custom` },
    ];
  };

  const api = {
    update, event, point, commands, setOptions, hideFor, sync, play, fromAgent,
    aim, get target() { return target; }, openMenu: () => toGhost("ghost:menu"), // for electron/ghost-chat.js
    get clips() { return [...clips]; },
    get window() { return gw; },
    /** For tests: what the buddy thinks is going on. */
    get state() { return { ...st, mood: mood(), mode, pos, options: opts(), visible: !!gw && !gw.isDestroyed() && gw.isVisible() }; },
    react,
    // For the desktop pet (electron/ghost-pet.js): glide (only while resting), fly there on a curve, a fresh window.
    petMove: (p) => { if (mode === "rest" && p) moveTo(p); },
    petFly: (to, done) => { if (mode !== "rest" || !wanted()) return false; mode = "fly"; fly(to, { onDone: () => { mode = "rest"; done?.(); } }); return true; },
    reset: () => { if (gw && !gw.isDestroyed()) gw.destroy(); gw = null; petBox = null; mode = "rest"; stopAnim(); lastSig = ""; sync(); push(true); },
  };
  ghostLive.buddy = api;
  return api;
}
