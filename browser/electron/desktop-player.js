// The desktop player: the now-playing pill as its own small window over EVERY app (not only inside the browser),
// on Windows, macOS and Linux: always on top (above full-screen apps where the system allows), on every
// workspace, not in the taskbar, draggable (where you leave it is kept). Under the controls the line of the song
// being sung (synced lyrics from LRCLIB, src/lyrics.js); the lyrics button opens them all, following the song.
// Shown while the pill would show (Spotify playing, by settings.nowPlaying); settings.nowPlayingDesktop === false
// keeps the old in-window pill instead, settings.nowPlayingLyrics === false leaves lyrics out.
//   setupDesktopPlayer({ root, media, settings, saveSettings, openTab, focusBrowser, look }) → { update(state), window }
import { BrowserWindow, ipcMain, screen, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createLyrics } from "../src/lyrics.js";

const W = 340, SMALL = 98, BIG = 360, MARGIN = 18;
// On a Chromebook this window can't stay on top or follow you across desks (ChromeOS ignores that from Linux
// apps), so the player offers "Float in Chrome" (electron/player-server.js) and steps aside while that's open.
export const ON_CHROMEOS = fs.existsSync("/opt/google/cros-containers");

export function setupDesktopPlayer({ root, media, settings, saveSettings, openTab, focusBrowser, look = () => null }) {
  const lyrics = createLyrics({ offline: process.env.GP_OFFLINE === "1" && !process.env.GP_LYRICS_BASE, ...(process.env.GP_LYRICS_BASE ? { fetch: (u, o) => fetch(u.replace("https://lrclib.net", process.env.GP_LYRICS_BASE), o) } : {}) });
  let win = null, ready = null, last = null, open = false, trackKey = "", pauseTimer = null, dismissed = null; // dismissed: the song × hid it for
  const wantLyrics = () => settings.nowPlayingLyrics !== false;
  let web = null; // the Chrome player's server, once asked for
  const webOn = () => !!web?.connected();
  const stateOut = (state) => ({ ...state, look: look(), lyricsOn: wantLyrics(), open, chromeos: ON_CHROMEOS });

  function where(h) {
    const saved = settings.desktopPlayerAt;
    const area = (saved && screen.getDisplayMatching({ x: saved.x, y: saved.y, width: W, height: h }) || screen.getPrimaryDisplay()).workArea;
    let x = saved?.x ?? area.x + area.width - W - MARGIN, y = saved?.y ?? area.y + area.height - h - MARGIN;
    x = Math.min(Math.max(x, area.x), area.x + area.width - W); // keep it on screen (a monitor was unplugged…)
    y = Math.min(Math.max(y, area.y), area.y + area.height - h);
    return { x: Math.round(x), y: Math.round(y), width: W, height: h };
  }
  function ensure() {
    if (win && !win.isDestroyed()) return win;
    win = new BrowserWindow({
      ...where(SMALL), frame: false, transparent: true, backgroundColor: "#00000000", resizable: false, movable: true, minimizable: false, maximizable: false,
      fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false, title: "Now playing",
      webPreferences: { preload: path.join(root, "electron/desktop-player-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    win.setAlwaysOnTop(true, "screen-saver"); // above full-screen apps and the dock/taskbar
    try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch {}
    win.webContents.on("will-navigate", (e) => e.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    let moveTimer = null;
    win.on("moved", () => { clearTimeout(moveTimer); moveTimer = setTimeout(() => { if (!win || win.isDestroyed()) return; const b = win.getBounds(); settings.desktopPlayerAt = { x: b.x, y: open ? b.y + b.height - SMALL : b.y }; saveSettings(); }, 300); });
    ready = new Promise((r) => win.webContents.once("did-finish-load", r));
    win.loadFile(path.join(root, "ui/desktop-player.html"));
    win.on("closed", () => { win = null; });
    return win;
  }
  // Opening the lyrics grows the window upward from where the pill sits, so the pill doesn't jump.
  function size(big) {
    open = big;
    if (!win || win.isDestroyed()) return;
    const b = win.getBounds(), h = big ? BIG : SMALL, bottom = b.y + b.height;
    const area = screen.getDisplayMatching(b).workArea;
    win.setBounds({ x: b.x, y: Math.max(area.y, bottom - h), width: W, height: h });
  }
  const send = (ch, v) => ready?.then(() => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); });

  function update(state, show) {
    last = state;
    if (dismissed && dismissed === `${state?.title}|${state?.artist}`) show = false; else dismissed = null;
    clearTimeout(pauseTimer);
    if (!show) {
      const visible = !!win && !win.isDestroyed() && win.isVisible();
      if (visible && state && !state.playing) { // paused: stays 15 s so play is one click away, like the in-window pill
        send("dp:state", stateOut(state));
        pauseTimer = setTimeout(() => { if (!last?.playing && win && !win.isDestroyed()) win.hide(); }, 15_000);
      } else if (visible) win.hide();
      return;
    }
    if (webOn()) { if (win && !win.isDestroyed() && win.isVisible()) win.hide(); return; } // floating in Chrome instead
    const w = ensure();
    send("dp:state", stateOut(state));
    ready.then(() => { if (!w.isDestroyed() && last?.playing && !w.isVisible()) w.showInactive(); }); // never steals focus
    const key = `${state?.title}|${state?.artist}`;
    if (wantLyrics() && state?.title && key !== trackKey) {
      trackKey = key;
      send("dp:lyrics", { key, loading: true });
      lyrics.get(state).then((l) => { if (trackKey === key) send("dp:lyrics", { key, ...(l ?? { none: true }) }); });
    }
  }
  // "Go to it": the Spotify app (raised), or the browser on its tab.
  const goTo = () => { if (last?.app) openTab(null); else if (last?.tabId != null) { focusBrowser(); openTab(last.tabId); } };
  const fromMe = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;
  ipcMain.on("dp:act", (e, { action } = {}) => { if (fromMe(e) && ["toggle", "nexttrack", "previoustrack"].includes(action)) media.act(action); });
  ipcMain.on("dp:open", (e) => { if (fromMe(e)) goTo(); });
  ipcMain.on("dp:size", (e, big) => { if (fromMe(e)) size(!!big); });
  // Float in Chrome: serve the player on localhost and open it in ChromeOS's Chrome (garcon hands links to it).
  async function floatInChrome() {
    const { startPlayerServer } = await import("./player-server.js");
    web ??= await startPlayerServer({ root, settings, saveSettings, now: () => ({ state: last, look: look(), lyricsOn: wantLyrics() }), lyrics: (st) => lyrics.get(st),
      act: (a) => media.act(a), open: () => goTo() });
    if (fs.existsSync("/usr/bin/garcon-url-handler")) spawn("/usr/bin/garcon-url-handler", [web.url], { detached: true, stdio: "ignore" }).unref();
    else shell.openExternal(web.url);
    // Once it's floating there, this one steps aside; if that's closed, it comes back with the next update.
    const check = setInterval(() => { if (webOn()) { clearInterval(check); update(last, true); } }, 1000);
    setTimeout(() => clearInterval(check), 120_000);
    if (!watching) { watching = setInterval(() => { if (!webOn() && last?.playing && win && !win.isDestroyed() && !win.isVisible() && !dismissed) update(last, true); }, 5000); }
    return web.url;
  }
  let watching = null;
  ipcMain.on("dp:float", (e) => { if (fromMe(e)) floatInChrome().catch((err) => console.error("Float in Chrome:", err.message)); });
  ipcMain.on("dp:hide", (e) => { if (fromMe(e)) { dismissed = `${last?.title}|${last?.artist}`; win.hide(); } });
  return { update, floatInChrome, hide: () => { if (win && !win.isDestroyed()) win.hide(); }, get window() { return win; } };
}
