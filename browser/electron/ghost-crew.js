// Companion ghosts: when a companion (electron/companions.js) is @mentioned or runs (the sidebar, a
// background job, its schedule, a trigger, the agent's ask_companion), its own little ghost pops in next
// to the ghost buddy, wearing its look (electron/companion-looks.js) and a name tag: it thinks while it
// works, waves when it needs your OK (click it), celebrates when it's done and says the start of its reply
// in a bubble (out loud too, if you gave it a voice), then floats away.
//
//   one window   all companion ghosts share ONE small transparent click-through window (ui/ghost-crew.html)
//                with ONE WebGL renderer: several rigs in the same scene. It only exists while a companion
//                is on screen, sits beside the buddy and follows it (drags, flights, the desktop pet).
//   at most 3    three ghosts at a time; the rest wait as tiny coloured dots and step up as others leave.
//   quiet        hidden with the buddy (off, hidden, locked, gaming mode, a fullscreen app under the pet).
//
// INTEGRATION (main.js): ghostCrew = setupGhostCrew({ win, root, settings, saveSettings, look, jobs,
//   companions: () => companions, buddy: () => ghostBuddy, actions: { openSidebar, openTasks, openInternal } })
//   palette → ghostCrew.commands(). Test knobs: GP_CREW_HOLD_MS (how long a finished ghost stays).

import { app, BrowserWindow, ipcMain, screen, session as electronSession } from "electron";
import path from "node:path";
import { crewBus, companionLooks } from "./companion-looks.js";
import { ghostLive } from "./ghost-buddy-settings.js";

const PARTITION = "gp-ghost-crew"; // in memory, no network
const MAX_VISIBLE = 3;
const HOLD_MS = Number(process.env.GP_CREW_HOLD_MS) || 0; // 0: by the reply's length (3.5–9 s)
const LEAVE_MS = 1100;
const SLOT = 96, DOTS = 34, H = 250; // the window: three slots and the waiting dots; room for a bubble above
const W = MAX_VISIBLE * SLOT + DOTS;
const STALE_MS = 45 * 60_000; // a run we never heard the end of
const IDLE_MS = Number(process.env.GP_CREW_IDLE_MS) || 20_000; // the hidden window waits this long for the next companion, then goes
const dbg = (...a) => { if (process.env.GP_GHOST_DEBUG) console.log("[crew]", ...a); };

/** The start of a reply, for the bubble: no markdown, no REMEMBER lines, a sentence or two. */
export function bubbleText(text, max = 150) {
  const s = String(text ?? "").split("\n").filter((l) => !/^\s*[-*]?\s*\**REMEMBER\**:/i.test(l)).join(" ")
    .replace(/```[\s\S]*?```/g, " ").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]+/g, "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max), end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
  return end > 50 ? cut.slice(0, end + 1) : `${cut.replace(/\s+\S*$/, "")}…`;
}

export function setupGhostCrew({ win, root, settings, saveSettings, look = () => null, jobs = null, companions = () => null, buddy = () => ghostLive.buddy, actions = {} }) {
  const ses = electronSession.fromPartition(PARTITION);
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: /^(https?|wss?|ftp):/i.test(d.url) }));
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));

  let cw = null, ready = null, kindOf = null, closing = false, follow = null, lastSig = "", lastBounds = "", hit = false, closeT = null;
  const entries = new Map(); // companion id → { id, status, text, via, jobId, runId, since, doneAt, leaving, leaveT, goneT, spoke }
  const order = []; // ids, in the order they arrived
  const on = () => settings.ghostCrew?.on !== false;
  const alive = () => !closing && win && !win.isDestroyed();
  const B = () => { try { return buddy?.() ?? null; } catch { return null; } };
  const looks = () => companionLooks(); // made by electron/companions.js
  const findC = (id) => companions?.()?.companions?.get(id) ?? null;

  const visibleIds = () => order.filter((id) => entries.has(id)).slice(0, MAX_VISIBLE);
  const queuedIds = () => order.filter((id) => entries.has(id)).slice(MAX_VISIBLE);
  const buddyState = () => B()?.state ?? null;
  const wanted = () => {
    const s = buddyState();
    return on() && alive() && entries.size > 0 && !!s?.visible && !s.gaming && !!s.pos;
  };

  // ---------- The window ----------
  // "child": owned by the browser window (the buddy lives inside it); "top": over the desktop (screen scope, the pet).
  const kind = () => { const s = buddyState(); return s?.options?.scope === "screen" || ghostLive.pet?.active ? "top" : "child"; };
  function ensure() {
    const k = kind();
    if (cw && !cw.isDestroyed() && kindOf === k) return cw;
    if (cw && !cw.isDestroyed()) { if (process.env.GP_GHOST_DEBUG) console.log("[crew] new window kind", kindOf, "→", k); cw.destroy(); }
    kindOf = k;
    const w = cw = new BrowserWindow({ show: false, frame: false, transparent: true, backgroundColor: "#00000000", hasShadow: false, resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, thickFrame: false, roundedCorners: false, title: "Ghost crew",
      width: W, height: H, ...(k === "top" ? { alwaysOnTop: true } : { parent: win }),
      webPreferences: { partition: PARTITION, preload: path.join(root, "electron/ghost-crew-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
    if (k === "top") { w.setAlwaysOnTop(true, "floating"); w.setContentProtection(true); }
    w.setIgnoreMouseEvents(true, { forward: true }); hit = false;
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    ready = new Promise((r) => w.webContents.once("did-finish-load", r));
    w.loadFile(path.join(root, "ui/ghost-crew.html"), { query: { q: buddyState()?.options?.quality ?? "balanced", ...(process.env.GP_GHOST_2D === "1" ? { gl: "0" } : {}) } });
    w.on("closed", () => { if (cw === w) cw = null; });
    lastSig = ""; lastBounds = "";
    return w;
  }
  const send = (ch, data) => {
    const w = cw;
    if (closing || !w || w.isDestroyed()) return;
    ready.then(() => { try { if (!w.isDestroyed() && !w.webContents.isDestroyed()) w.webContents.mainFrame.send(ch, data); } catch {} }, () => {});
  };
  const fromCrew = (e) => !!cw && !cw.isDestroyed() && e.sender === cw.webContents;

  // Beside the buddy: to its left if there's room, else to its right; the row of ghosts level with it.
  function layout() {
    const s = buddyState(), p = s.pos, S = Math.round((s.options?.size === "s" ? 46 : s.options?.size === "l" ? 84 : 62));
    const gs = Math.max(30, Math.min(54, Math.round(S * 0.66)));
    const area = kind() === "top" ? screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) }).workArea : win.getContentBounds();
    const side = p.x - S * 0.55 - W >= area.x ? "left" : "right";
    const rowY = H - 30 - gs * 0.6; // the ghosts' centre line in the window
    const x = side === "left" ? Math.round(p.x - S * 0.55 - W) : Math.round(p.x + S * 0.55);
    const y = Math.round(Math.min(p.y + S * 0.18 - rowY, area.y + area.height - H + 6));
    return { bounds: { x, y, width: W, height: H }, side, gs, rowY };
  }

  const statusOf = (e) => e.status;
  function payload(lay) {
    const L = looks();
    const slot = (id) => {
      const e = entries.get(id), c = findC(id) ?? e.c;
      const r = L && c ? L.render(c) : { id, name: c?.name ?? "Companion", emoji: c?.emoji ?? "🤖", color: c?.color ?? "#e5484d", look: {}, colors: null, items: [] };
      const bubble = e.status === "waiting" ? "Needs your OK — click me" : ["done", "error"].includes(e.status) ? (bubbleText(e.text) || (e.status === "error" ? "That didn't work." : "Done!")) : "";
      return { ...r, status: statusOf(e), bubble, voice: r.look?.voice || "", doneAt: e.doneAt ?? 0, leaving: !!e.leaving };
    };
    return { W, H, side: lay?.side ?? "left", gs: lay?.gs ?? 40, rowY: lay?.rowY ?? H - 60, slots: visibleIds().map(slot),
      queue: queuedIds().map((id) => { const c = findC(id) ?? entries.get(id).c; return { id, name: c?.name ?? "", emoji: c?.emoji ?? "", color: c?.color ?? "#888" }; }),
      look: look(), quality: buddyState()?.options?.quality ?? "balanced" };
  }

  function sync() {
    if (closing) return;
    if (!wanted()) {
      if (cw && !cw.isDestroyed()) {
        if (!entries.size && lastSig) { lastSig = ""; send("crew:state", payload(null)); } // (its rigs are let go)
        if (cw.isVisible()) cw.hide();
        // Nobody left: a little later, no window and no WebGL context at all (a hidden page draws nothing meanwhile).
        if (!entries.size) closeT ??= setTimeout(() => { closeT = null; if (!entries.size && cw && !cw.isDestroyed()) { dbg("window closed: nobody left"); cw.destroy(); cw = null; } }, IDLE_MS);
      }
      stopFollow();
      return;
    }
    clearTimeout(closeT); closeT = null;
    const w = ensure(), lay = layout();
    const bs = JSON.stringify(lay.bounds);
    if (bs !== lastBounds) { lastBounds = bs; w.setBounds(lay.bounds); }
    const p = payload(lay), sig = JSON.stringify(p);
    if (sig !== lastSig) { lastSig = sig; send("crew:state", p); }
    if (!w.isVisible()) ready.then(() => { if (wanted() && !w.isDestroyed()) w.showInactive(); });
    startFollow();
    for (const id of visibleIds()) { const e = entries.get(id); if (["done", "error"].includes(e.status) && !e.leaveT && !e.leaving) scheduleLeave(e); }
  }
  // While it's up: follow the buddy (drags, flights, the pet's wandering), and the sidebar run's "waiting".
  function startFollow() {
    follow ??= setInterval(() => {
      const s = buddyState();
      for (const e of entries.values()) {
        if (e.runId && !e.jobId && (e.status === "working" || e.status === "waiting")) {
          const st = s?.agent === "waiting" ? "waiting" : "working";
          if (st !== e.status) e.status = st;
        }
        if (Date.now() - e.since > STALE_MS && !["done", "error"].includes(e.status)) finish(e.id, { status: "stopped" });
      }
      sync();
    }, 100);
  }
  function stopFollow() { if (follow) { clearInterval(follow); follow = null; } }

  // ---------- What companions are doing ----------
  function start({ companion: c, via = "sidebar", jobId = null, runId = null } = {}) {
    if (!c?.id) return;
    let e = entries.get(c.id);
    if (e) { clearTimeout(e.leaveT); clearTimeout(e.goneT); Object.assign(e, { status: "working", leaving: false, leaveT: null, goneT: null, text: "", doneAt: 0, via, c, since: Date.now(),
      jobId: jobId ?? null, runId: runId ?? null }); }
    else { e = { id: c.id, c, status: "working", text: "", via, jobId, runId, since: Date.now(), doneAt: 0, leaving: false }; entries.set(c.id, e); order.push(c.id); }
    if (process.env.GP_GHOST_DEBUG) console.log("[crew] start", c.name, via);
    sync();
  }
  function finish(id, { status = "done", text = "", error = null } = {}) {
    const e = entries.get(id);
    if (!e) return;
    if (status === "stopped") { remove(id); return; } // stopped: it just floats off
    e.status = status === "done" ? "done" : "error";
    e.text = text || e.text || error || "";
    e.doneAt = Date.now();
    sync();
  }
  function scheduleLeave(e) {
    const hold = HOLD_MS || Math.min(9000, Math.max(3500, 2600 + bubbleText(e.text).length * 40));
    e.leaveT = setTimeout(() => {
      e.leaving = true; sync();
      e.goneT = setTimeout(() => remove(e.id), LEAVE_MS);
    }, hold);
  }
  function remove(id) {
    const e = entries.get(id);
    if (process.env.GP_GHOST_DEBUG) console.log("[crew] remove", id, e?.status);
    if (e) { clearTimeout(e.leaveT); clearTimeout(e.goneT); }
    entries.delete(id);
    const i = order.indexOf(id);
    if (i >= 0) order.splice(i, 1);
    sync();
  }

  const onStart = (d) => start(d), onText = (d) => { const e = entries.get(d?.id); if (e) e.text = String(d.text ?? ""); };
  const onDone = (d) => finish(d?.id, d ?? {});
  crewBus.on("start", onStart); crewBus.on("text", onText); crewBus.on("done", onDone);
  // Background runs: follow their job (electron/jobs.js).
  const onJobs = () => {
    for (const e of [...entries.values()]) {
      if (!e.jobId || ["done", "error"].includes(e.status)) continue;
      const j = jobs.jobs.find((x) => x.id === e.jobId);
      if (!j) { finish(e.id, { status: "stopped" }); continue; }
      if (["done", "error", "stopped"].includes(j.status)) finish(e.id, { status: j.status, text: j.text, error: j.error });
      else { const st = j.status === "waiting" ? "waiting" : "working"; if (st !== e.status) { e.status = st; sync(); } }
    }
  };
  jobs?.on?.("change", onJobs);
  looksChanged();
  function looksChanged() { const L = looks(); if (L) L.onChange = () => { lastSig = ""; sync(); }; }

  // ---------- From the page ----------
  const handlers = {
    "crew:ready": (e) => { if (fromCrew(e)) { lastSig = ""; sync(); } },
    "crew:hit": (e, h) => { if (fromCrew(e) && !!h !== hit) { hit = !!h; cw.setIgnoreMouseEvents(!hit, { forward: true }); } },
    "crew:click": (e, id) => {
      if (!fromCrew(e)) return;
      const en = entries.get(String(id));
      if (!en) return;
      if (alive()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
      if (en.status === "waiting") return en.jobId ? actions.openTasks?.() : actions.openSidebar?.();
      return actions.openInternal?.(`companions?open=${encodeURIComponent(en.id)}`);
    },
  };
  for (const [ch, fn] of Object.entries(handlers)) ipcMain.on(ch, fn);

  function setOn(v) {
    settings.ghostCrew = { ...(settings.ghostCrew ?? {}), on: !!v };
    saveSettings?.();
    lastSig = ""; sync();
  }
  function shutdown() {
    if (closing) return;
    closing = true;
    stopFollow(); clearTimeout(closeT);
    for (const e of entries.values()) { clearTimeout(e.leaveT); clearTimeout(e.goneT); }
    crewBus.off("start", onStart); crewBus.off("text", onText); crewBus.off("done", onDone);
    jobs?.off?.("change", onJobs);
    for (const [ch, fn] of Object.entries(handlers)) ipcMain.removeListener(ch, fn);
    if (cw && !cw.isDestroyed()) cw.destroy();
    cw = null;
    if (ghostLive.crew === api) ghostLive.crew = null;
  }
  win.once("closed", shutdown);
  app.once("before-quit", shutdown);

  const commands = () => {
    const g = "Settings & help", k = "companion ghosts crew buddy character name tag";
    return [on()
      ? { id: "crew-off", title: "Turn off companion ghosts", sub: "Companions stop popping in next to the ghost buddy", group: g, icon: "eye", run: () => setOn(false), keywords: `${k} off hide disable` }
      : { id: "crew-on", title: "Turn on companion ghosts", sub: "Each companion pops in as its own little ghost while it works", group: g, icon: "eye", run: () => setOn(true), keywords: `${k} on show enable` },
    { id: "crew-looks", title: "Change companion ghost looks", sub: "Colour, accessories and voice: ghost://companions → Edit", group: g, icon: "brain", run: () => actions.openInternal?.("companions"), keywords: `${k} look colour color skin accessory hat voice` }];
  };

  const api = {
    commands, setOn, sync,
    get on() { return on(); },
    get window() { return cw; },
    /** For tests: who's on screen and who's waiting. */
    get state() { return { on: on(), visible: visibleIds(), queued: queuedIds(), entries: [...entries.values()].map(({ id, status, via, leaving }) => ({ id, status, via, leaving })) }; },
  };
  ghostLive.crew = api;
  return api;
}
