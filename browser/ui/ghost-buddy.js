// The ghost buddy's page (ui/ghost-buddy.html). electron/ghost-buddy.js decides where the layer is and
// what's going on; this plays moods, reactions, the bubble, the quick menu and the confetti. The ghost is
// drawn in 2D by ui/ghost-figure.js (SVG layers moved by CSS animations: nothing runs per frame, and it
// all pauses while the layer is hidden). Add-on animations (ui/ghost-addons.js) play through
// ui/ghost-clips.js, the only per-frame code, and only while one plays.
import { createFigure, CSS_CLIPS, TEMP_MOODS } from "./ghost-figure.js";
import { ClipPlayer } from "./ghost-clips.js";
import { loadAddons } from "./ghost-addons.js";

const bridge = window.ghostBridge;
const $ = (s) => document.querySelector(s);
const ghost = $("#ghost"), bubble = $("#bubble"), menu = $("#menu"), fx = $("#fx");
const T = { gaming: false, personality: "normal", mood: "idle", size: 62, room: null, running: false, paused: false, off: false, hidden: false };
const test = window.__ghost = Object.assign(window.__ghost ?? {}, { mood: "idle", react: null, reacts: [], bubble: "", point: null, menu: false, flights: 0, confetti: 0, log: [], acts: [], size: 62, gaming: false,
  renderer: "svg", anims: [], voice: null });
let reactTimer = null, bubbleTimer = null, menuTimer = null, flyTimer = null, tempTimer = null, pointing = null, hit = false, flying = false, voiceNow = { state: null, level: 0 }, litLevel = null;

// ---------- The ghost (ui/ghost-figure.js) ----------
const fig = createFigure(ghost);
const hitEl = document.createElement("div");
hitEl.className = "hit";
ghost.append(hitEl);
const reduced = () => document.body.classList.contains("gp-rm");
const clips = new ClipPlayer(fig, { reduced, onEmit: (kind, n) => { if (kind === "confetti" || kind === "sparkles") confetti(Math.min(30, n || 12), kind === "sparkles"); },
  onEnd: (name) => note(`clip end ${name}`) });
test.clipStats = clips.stats;
let resolveAddons;
const GB = window.GhostBuddy = {
  T, test, fig, clips,
  addonsReady: new Promise((r) => (resolveAddons = r)),
  hush: () => hideBubble(), // (ui/ghost-drop.js needs the room)
  resetHit: () => { hit = null; }, // the main process set the layer's mouse itself (a drag onto the ghost, electron/ghost-drop.js): resend on the next move
  /** ui/ghost-drop.js: something is dragged near (0..1), or null when it's over. */
  lit(level) { litLevel = level; applyVoice(); },
  clipsChanged() {
    const names = [...CSS_CLIPS, ...clips.names()];
    test.clips = names;
    bridge.send("ghost:clips", names);
  },
};
let gotAddons = false;
bridge.on("ghost:addons", (list) => { gotAddons = true; resolveAddons(Array.isArray(list) ? list : []); });
loadAddons(GB, clips).catch((err) => console.warn("[ghost] add-ons:", err?.message ?? err));
GB.clipsChanged();

// A clip by name (the palette, the agent's buddy_animate, features): CSS reactions, a mood for a few
// seconds (wave, think, doze, sleep), or an add-on.
function playAnim(name, params = {}) {
  test.anims.push(name); if (test.anims.length > 20) test.anims.shift();
  if (CSS_CLIPS.includes(name)) { play(name); return true; }
  if (TEMP_MOODS[name]) {
    if (T.mood !== "idle") return true; // a real mood (working, waiting…) wins over a few seconds of one
    clearTimeout(tempTimer);
    ghost.dataset.mood = TEMP_MOODS[name];
    const ms = Math.min(30, Number(params.seconds) || 3) * 1000;
    tempTimer = setTimeout(() => { tempTimer = null; ghost.dataset.mood = T.mood; }, ms);
    return true;
  }
  if (clips.play(name, params)) return true;
  play("spin"); // (unknown here: a little spin rather than nothing)
  return false;
}
bridge.on("ghost:anim", (m) => { if (m?.name && !T.hidden) playAnim(String(m.name), m.params ?? {}); });
// electron/voice-events.js (listening / thinking / speaking + mic level).
bridge.on("ghost:voice", (v) => { voiceNow = { state: v?.state ?? null, level: v?.level ?? 0 }; test.voice = voiceNow.state; applyVoice(); document.body.classList.toggle("listening", voiceNow.state === "listening"); });
function applyVoice() {
  if (litLevel != null) fig.voice("listening", litLevel);
  else fig.voice(voiceNow.state, voiceNow.level);
  test.voiceShown = ghost.dataset.voice ?? null;
}

const note = (x) => { test.log.push(x); if (test.log.length > 40) test.log.shift(); }; // for tests (window.__ghost)
const act = (a) => { test.acts.push(a); if (test.acts.length > 20) test.acts.shift(); bridge.send("ghost:act", a); };
// Which bubbles each personality shows.
const SAYS = { quiet: ["need", "nudge", "point"], normal: ["need", "nudge", "point", "done", "message"], chatty: ["need", "nudge", "point", "done", "message", "chat"] };
const allowed = (kind) => (T.gaming ? ["need", "nudge"] : SAYS[T.personality] ?? SAYS.normal).includes(kind);

// ---------- State ----------
bridge.on("ghost:state", (s) => {
  Object.assign(T, s);
  if (s.look) window.applyLook?.(s.look);
  ghost.style.setProperty("--s", `${s.size}px`);
  if (T.mood !== s.mood) note(`mood ${s.mood} ${Date.now()}`);
  T.mood = s.mood;
  if (s.mood !== "idle" && tempTimer) { clearTimeout(tempTimer); tempTimer = null; } // (the real mood wins)
  if (!tempTimer) ghost.dataset.mood = s.mood;
  ghost.classList.toggle("minimal", !!s.gaming);
  ghost.classList.toggle("off", !!s.off);
  // Nothing animates while it can't be seen: hidden, or the page itself hidden.
  document.body.classList.toggle("paused", !!s.hidden || document.hidden);
  Object.assign(test, { mood: s.mood, size: s.size, gaming: !!s.gaming, hidden: !!s.hidden });
  if (s.hidden) { closeMenu(); hideBubble(); clips.stop(); }
  if (s.gaming) clips.stop();
  const pl = menu.querySelector(".pl");
  pl.textContent = s.paused ? "Resume agent" : "Pause agent";
  pl.closest("button").disabled = !s.running;
  // "Lock Ghost-Prime" only once the lock is set up (electron/lock.js).
  let lk = menu.querySelector('button[data-act="lock"]');
  if (s.canLock && !lk) { lk = document.createElement("button"); lk.dataset.act = "lock"; lk.setAttribute("role", "menuitem"); lk.innerHTML = "<b>Lock Ghost-Prime</b><kbd>Ctrl+Alt+L</kbd>"; menu.append(lk); }
  else if (!s.canLock && lk) lk.remove();
  if (s.mood !== "waiting" && bubble.classList.contains("need")) hideBubble();
});

// ---------- Reactions ----------
bridge.on("ghost:react", ({ type, text, kind, ms, force } = {}) => {
  const quietSkip = T.gaming && !force && !["yawn", "say"].includes(type); // force: the desktop pet cheers a game clip even in gaming mode
  if (!quietSkip && type !== "say") {
    if (!(T.personality === "quiet" && type === "peek")) play(type);
    if ((type === "celebrate" || type === "cheer") && !reduced() && !T.gaming) confetti(type === "cheer" ? 16 : T.personality === "quiet" ? 10 : 24);
  }
  if (type === "yawn" && T.off) { ghost.classList.add("peeking"); setTimeout(() => ghost.classList.remove("peeking"), ms || 8000); }
  if (text && allowed(kind ?? "chat")) say(text, { kind: kind ?? "chat", ms: ms ?? (kind === "done" ? 2600 : 3800) });
});
function play(type) {
  clearTimeout(reactTimer);
  fig.react(type); // (an add-on clip keeps playing: it moves its own layer, .g-clip, so the two add up)
  test.react = type; test.reacts.push(type); if (test.reacts.length > 40) test.reacts.shift();
  reactTimer = setTimeout(() => { test.react = null; }, fig.DUR[type] ?? 1500);
}

function confetti(n, sparkles = false) {
  const cs = getComputedStyle(document.body);
  const colors = [cs.getPropertyValue("--gp-accent"), cs.getPropertyValue("--gp-mk-1"), cs.getPropertyValue("--gp-ember"), "#ffffff", "#ffd36b"].map((c) => c.trim()).filter(Boolean);
  const r = ghost.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height * 0.4;
  for (let i = 0; i < n; i++) {
    const p = document.createElement("i");
    const a = (-Math.PI / 2) + (Math.random() - 0.5) * Math.PI * 1.5, v = 50 + Math.random() * 80;
    p.className = sparkles ? "spark" : Math.random() < 0.4 ? "dot" : "";
    p.style.cssText = `--x:${cx}px;--y:${cy}px;--dx:${Math.cos(a) * v}px;--dy:${Math.sin(a) * v + 40 + Math.random() * 30}px;--r:${Math.round((Math.random() - 0.5) * 720)}deg;--c:${colors[i % colors.length]};--d:${(0.9 + Math.random() * 0.6).toFixed(2)}s;animation-delay:${(Math.random() * 0.12).toFixed(2)}s`;
    fx.append(p);
    setTimeout(() => p.remove(), 1800);
  }
  test.confetti++;
}

// ---------- The bubble ----------
// The bubble and the menu come out of the ghost and go back into it (ui/overlay-glass.js); "hidden" follows once that is over.
const isUp = (el) => !el.hidden && !el.classList.contains("ov-shut");
const goners = new Map();
// The layer gets its room only once one of them shows (electron/ghost-buddy.js "ghost:wide"), so it takes its place, and
// comes out, when the layer has grown.
function comeOut(el, order) {
  clearTimeout(goners.get(el));
  el.classList.remove("ov-shut"); el.classList.add("ov-away");
  el.hidden = false;
  let went = false;
  const go = () => {
    if (went) return;
    went = true;
    removeEventListener("resize", go);
    if (!isUp(el)) return;
    const from = place(el);
    order?.(el.classList.contains("above"));
    window.GpOverlay.open(el, { from });
  };
  if (innerWidth > 300) return go();
  addEventListener("resize", go);
  setTimeout(go, 160);
}
addEventListener("resize", () => { for (const el of [bubble, menu]) if (isUp(el) && !el.classList.contains("ov-away")) window.GpOverlay.aim(el, place(el)); });
function goIn(el) {
  if (!isUp(el)) return;
  window.GpOverlay.shut(el);
  goners.set(el, setTimeout(() => { el.hidden = true; }, 185));
}

function say(text, { kind = "chat", ms = 3800 } = {}) {
  if (isUp(menu)) return;
  if (pointing && kind !== "point" && kind !== "need") return; // the label stays while it points
  clearTimeout(bubbleTimer);
  const was = isUp(bubble) ? bubble.getBoundingClientRect() : null;
  bubble.className = kind;
  bubble.querySelector(".t").textContent = text;
  test.bubble = text;
  if (!was) comeOut(bubble);
  else { // new words: the same glass flows around them
    window.GpOverlay.aim(bubble, place(bubble));
    const now = bubble.getBoundingClientRect();
    window.GpOverlay.turn(bubble, { x: was.x - now.x, y: was.y - now.y, w: was.width, h: was.height });
  }
  if (ms) bubbleTimer = setTimeout(hideBubble, ms);
}
function hideBubble() { clearTimeout(bubbleTimer); goIn(bubble); test.bubble = ""; }

// Above the ghost if there's room in the browser window, else below; kept inside it sideways. → the spot of its edge
// nearest to the ghost, where it comes out.
function place(el) {
  const g = ghost.getBoundingClientRect(), W = innerWidth, H = innerHeight;
  const room = T.room ?? { x: 0, y: 0, w: W, h: H };
  const rx0 = Math.max(4, room.x + 4), rx1 = Math.min(W - 4, room.x + room.w - 4), ry0 = Math.max(4, room.y + 4), ry1 = Math.min(H - 4, room.y + room.h - 4);
  const w = el.offsetWidth, h = el.offsetHeight, cx = g.left + g.width / 2;
  const lift = (T.off ? 0 : g.height * 0.18) + 10;
  // A pointing label goes below: Show me draws its own tag above the element.
  let above = g.top - lift - h >= ry0 && !T.off && !el.classList.contains("point");
  if (!above && el.classList.contains("point") && g.bottom + 12 + h > ry1) above = true;
  if (!above && !el.classList.contains("point") && g.bottom + 12 + h > ry1 && g.top - lift - h >= 4) above = true;
  let y = above ? g.top - lift - h : (T.off ? g.top + g.height * 1.25 + 8 : g.bottom + 12);
  if (y + h > ry1 && !above) { above = !T.off; y = Math.max(ry0, Math.min(g.top - lift - h, ry1 - h)); } // no room on either side: over the ghost's head rather than out of the window
  const x = Math.min(Math.max(cx - w / 2, rx0), Math.max(rx0, rx1 - w));
  el.style.left = `${Math.round(x)}px`; el.style.top = `${Math.round(y)}px`;
  el.classList.toggle("above", above); el.classList.toggle("below", !above);
  const tx = Math.round(Math.min(Math.max(cx - x, 18), w - 18));
  el.style.setProperty("--tx", `${tx}px`);
  return { x: x + tx, y: above ? y + h : y };
}

// ---------- Flying and pointing ----------
bridge.on("ghost:fly", ({ dur = 900, dir = 1, reduced: fade } = {}) => {
  hideBubble(); closeMenu();
  clearTimeout(flyTimer);
  test.flights++;
  if (fade) { ghost.classList.add("fading"); flyTimer = setTimeout(() => ghost.classList.remove("fading"), dur / 2); return; }
  ghost.style.setProperty("--fd", `${dur}ms`);
  ghost.style.setProperty("--dir", String(dir));
  ghost.classList.remove("flying"); void ghost.offsetWidth; ghost.classList.add("flying");
  flying = true;
  flyTimer = setTimeout(() => { ghost.classList.remove("flying"); flying = false; }, dur + 20);
});
bridge.on("ghost:point", (p) => {
  pointing = p;
  test.point = p;
  fig.point(p);
  if (!p) { if (bubble.classList.contains("point")) hideBubble(); return; }
  if (p.label) say(p.label, { kind: "point", ms: 0 });
});

bridge.on("ghost:at", (at) => { test.at = at; });
// The layer is only the ghost until the bubble, the menu or an add-on's card shows: then it needs room
// (electron/ghost-buddy.js "ghost:wide"). Sent before they appear is impossible, so they appear a frame later.
{
  let wideNow = false;
  const check = () => {
    const on = !bubble.hidden || !menu.hidden || !!document.querySelector("[data-gp-hit]:not([hidden])");
    if (on !== wideNow) { wideNow = on; test.wide = on; bridge.send("ghost:wide", on); }
  };
  new MutationObserver(check).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"], childList: true });
  check();
}

// ---------- The eyes follow the pointer (the head turns a little with them) ----------
bridge.on("ghost:cursor", ({ dx, dy }) => {
  if (pointing || flying) return;
  fig.look(dx, dy);
  test.look = { x: Number(ghost.style.getPropertyValue("--lx")), y: Number(ghost.style.getPropertyValue("--ly")) };
});

// ---------- Mouse: only the ghost, bubble and menu take it ----------
const over = (x, y) => !!document.elementFromPoint(x, y)?.closest("#ghost .hit, #menu:not([hidden]), #bubble.need:not([hidden]), [data-gp-hit]:not([hidden])"); // [data-gp-hit]: add-on UI (ui/ghost-drop.js)
function setHit(on) { if (on !== hit) { hit = on; bridge.send("ghost:hit", on); } }
addEventListener("mousemove", (e) => { if (!press) setHit(over(e.clientX, e.clientY)); if (isUp(menu)) holdMenu(); }, { passive: true });
addEventListener("mouseleave", () => { if (!press) setHit(false); });

let press = null, clickTimer = null, lastClick = 0;
hitEl.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  press = { x: e.screenX, y: e.screenY, drag: false, id: e.pointerId };
  hitEl.setPointerCapture(e.pointerId);
});
hitEl.addEventListener("pointermove", (e) => {
  if (press?.drag) { bridge.send("ghost:drag", { dx: e.screenX - press.x, dy: e.screenY - press.y }); return; } // the browser moves the layer
  if (!press) return;
  if (Math.hypot(e.screenX - press.x, e.screenY - press.y) > 5) { press.drag = true; closeMenu(); hideBubble(); bridge.send("ghost:drag", "start"); ghost.classList.add("dragging"); }
});
const release = (e) => {
  note(`release ${e?.type} ${Date.now()} press=${!!press}`);
  const p = press;
  press = null;
  if (!p) return;
  if (p.drag) { bridge.send("ghost:drag", "end"); ghost.classList.remove("dragging"); play("wake"); return; }
  const now = Date.now();
  if (now - lastClick < 300) { clearTimeout(clickTimer); lastClick = 0; closeMenu(); act("sidebar"); return; }
  lastClick = now;
  clickTimer = setTimeout(click, 300);
};
hitEl.addEventListener("pointerup", release);
hitEl.addEventListener("pointercancel", release);
// Right-click (or the ghost chat's "⋯", electron/ghost-chat.js): the quick menu.
hitEl.addEventListener("contextmenu", (e) => { e.preventDefault(); if (isUp(menu)) return closeMenu(); clearTimeout(clickTimer); lastClick = 0; openMenu(); });
bridge.on("ghost:menu", () => { clearTimeout(clickTimer); openMenu(); });

function click() {
  note(`click ${Date.now()} mood=${T.mood} pointing=${!!pointing}`);
  if (T.mood === "waiting") { hideBubble(); return act("approval"); }
  if (pointing) return act("home");
  if (isUp(menu)) return closeMenu();
  if (T.gaming) return; // tiny and quiet while you play
  // Talk to the ghost (electron/ghost-chat.js): a click opens the chat beside it, unless it's mid-reaction
  // (then the menu, as before). The menu is also on right-click and the chat's "⋯".
  if (T.chat && !test.react) { hideBubble(); return act("chat"); }
  openMenu();
}
function openMenu() {
  if (T.gaming || T.hidden) return;
  hideBubble();
  test.menu = true;
  comeOut(menu, (up) => { const rows = [...menu.querySelectorAll("button")]; rows.forEach((b, i) => b.style.setProperty("--i", String((up ? rows.length - 1 - i : i) * 3))); }); // the rows appear from the ghost outwards
  play("wake");
  holdMenu();
}
function holdMenu() { clearTimeout(menuTimer); menuTimer = setTimeout(closeMenu, 4000); }
function closeMenu() { clearTimeout(menuTimer); if (!isUp(menu)) return; goIn(menu); test.menu = false; }
menu.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-act]");
  if (!b || b.disabled) return;
  closeMenu();
  setHit(false);
  if (b.dataset.act === "hide") play("yawn");
  act(b.dataset.act);
});
bubble.addEventListener("click", () => { if (bubble.classList.contains("need")) { hideBubble(); act("approval"); } });

document.addEventListener("visibilitychange", () => document.body.classList.toggle("paused", document.hidden || !!T.hidden));
bridge.send("ghost:ready");
setTimeout(() => { if (!gotAddons) bridge.send("ghost:ready"); }, 3000); // the first answer can be lost while the page loads
