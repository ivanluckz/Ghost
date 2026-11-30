// The desktop player: the now-playing pill as its own small window over EVERY app (not only inside the browser),
// on Windows, macOS and Linux: always on top (above full-screen apps where the system allows), on every
// workspace, not in the taskbar, draggable (where you leave it is kept). Under the controls the line of the song
// being sung (synced lyrics from LRCLIB, src/lyrics.js); the lyrics button opens them all, following the song.
// Shown while the pill would show (Spotify playing, by settings.nowPlaying); settings.nowPlayingDesktop === false
// keeps the old in-window pill instead, settings.nowPlayingLyrics === false leaves lyrics out.
//   setupDesktopPlayer({ root, media, settings, saveSettings, openTab, focusBrowser, look }) → { update(state), window }
import { BrowserWindow, ipcMain, screen } from "electron";
import path from "node:path";
import { createLyrics } from "../src/lyrics.js";

const W = 340, SMALL = 98, BIG = 360, MARGIN = 18;

export function setupDesktopPlayer({ root, media, settings, saveSettings, openTab, focusBrowser, look = () => null }) {
  const lyrics = createLyrics({ offline: process.env.GP_OFFLINE === "1" && !process.env.GP_LYRICS_BASE, ...(process.env.GP_LYRICS_BASE ? { fetch: (u, o) => fetch(u.replace("https://lrclib.net", process.env.GP_LYRICS_BASE), o) } : {}) });
  let win = null, ready = null, last = null, open = false, trackKey = "", pauseTimer = null, dismissed = null; // dismissed: the song × hid it for
  const wantLyrics = () => settings.nowPlayingLyrics !== false;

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
        send("dp:state", { ...state, look: look(), lyricsOn: wantLyrics(), open });
        pauseTimer = setTimeout(() => { if (!last?.playing && win && !win.isDestroyed()) win.hide(); }, 15_000);
      } else if (visible) win.hide();
      return;
    }
    const w = ensure();
    send("dp:state", { ...state, look: look(), lyricsOn: wantLyrics(), open });
    ready.then(() => { if (!w.isDestroyed() && last?.playing && !w.isVisible()) w.showInactive(); }); // never steals focus
    const key = `${state?.title}|${state?.artist}`;
    if (wantLyrics() && state?.title && key !== trackKey) {
      trackKey = key;
      send("dp:lyrics", { key, loading: true });
      lyrics.get(state).then((l) => { if (trackKey === key) send("dp:lyrics", { key, ...(l ?? { none: true }) }); });
    }
  }
  const fromMe = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;
  ipcMain.on("dp:act", (e, { action } = {}) => { if (fromMe(e) && ["toggle", "nexttrack", "previoustrack"].includes(action)) media.act(action); });
  ipcMain.on("dp:open", (e) => { if (fromMe(e) && last?.tabId != null) { focusBrowser(); openTab(last.tabId); } });
  ipcMain.on("dp:size", (e, big) => { if (fromMe(e)) size(!!big); });
  ipcMain.on("dp:hide", (e) => { if (fromMe(e)) { dismissed = `${last?.title}|${last?.artist}`; win.hide(); } });
  return { update, hide: () => { if (win && !win.isDestroyed()) win.hide(); }, get window() { return win; } };
}
