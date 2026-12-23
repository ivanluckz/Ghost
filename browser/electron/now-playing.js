// The floating "now playing" pill: replaces the media island in the title bar. A small layer over the page
// (electron/in-app-layer.js: web pages are native views drawn above the window's UI, so it has to be a
// view of its own) in the bottom-left corner, shown only while music plays on Spotify (or, with
// settings.nowPlaying === "any", while any tab plays media; "off" hides it). Play/pause, previous, next,
// and a click on the title goes to the tab. ui/now-playing.html draws it.
import { ipcMain } from "electron";
import path from "node:path";
import { InAppLayer } from "./in-app-layer.js";
import { passThrough } from "./lazy-view.js";
import { watchSpotifyApp } from "./mpris-app.js";
import { albumTint, keyOf, lyricsService, mediaAct, volumeOf } from "./song-info.js";

const EDGE = { top: 6, side: 12, bottom: 20 }; // around the pill in its layer, for its shadow (ui/now-playing.html)
const W = 292 + EDGE.side * 2, H = 56 + EDGE.top + EDGE.bottom, MARGIN = 18; // MARGIN: from the pill to the window's edges
const CLOSING = 190; // ms the pill needs to go (ui/overlay-glass.css)
import { combine, isSpotify, wantsPill } from "../src/now-playing-rules.js";
export { combine, isSpotify, wantsPill };

// settings.nowPlayingDesktop (on by default): the pill floats over every app instead, as its own window, with
// lyrics (electron/desktop-player.js); this in-window layer stays hidden then. What plays comes from tabs
// (electron/media.js) and the Spotify desktop app (electron/mpris-app.js, Linux), combined (src/now-playing-rules.js).
// spotifyApp: whether this process watches the Spotify desktop app (not incognito windows; among several profile
// windows, one at a time: electron/mpris-app.js createOwnerLock); a function, checked every second, so a window whose
// player can't show the app (Now playing off, or the title-bar island) leaves it to another. volume: () → { get, set }
// per-tab volume (tab-volume.js), get giving null for what isn't a tab.
export function setupNowPlaying({ win, root, media: tabMedia, settings, saveSettings = () => {}, openTab: openTabRaw, look = () => null, spotifyApp = true, volume = () => null }) {
  const appWatch = watchSpotifyApp({ enabled: spotifyApp });
  const media = combine(tabMedia, appWatch, openTabRaw);
  const openTab = (id) => media.open(id);
  const desktopOn = () => settings.nowPlayingDesktop !== false;
  let desktop = null, desktopP = null;
  const getDesktop = () => (desktopP ??= import("./desktop-player.js").then((m) => (desktop = m.setupDesktopPlayer({ root, media, settings, saveSettings, openTab, look, volume,
    focusBrowser: () => { if (!win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } } }))));
  // The browser window closing takes the player (and the Spotify-app watcher) with it, so the app can quit.
  win.on("closed", () => { appWatch.stop(); desktopP?.then((d) => d.destroy()).catch(() => {}); });
  let layer = null, ready = null, last = null;
  // The pill's album colours and controls, as the floating player's (electron/song-info.js).
  const sendPill = () => { if (layer && !layer.isDestroyed() && last) layer.webContents.send("np:state", pillState(last)); };
  const tint = albumTint({ onChange: sendPill });
  const pillState = (s) => s && ({ ...s, key: keyOf(s), look: look(), theme: look()?.theme === "day" ? "day" : "night", tint: tint.palette(s.artwork), volume: volumeOf(s, volume) });
  const mode = () => (["spotify", "any", "island", "off"].includes(settings.nowPlaying) ? settings.nowPlaying : "spotify");

  function ensure() {
    if (layer && !layer.isDestroyed()) return layer;
    layer = new InAppLayer(win, { preload: path.join(root, "electron/now-playing-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false });
    layer.webContents.on("will-navigate", (e) => e.preventDefault());
    layer.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    ready = new Promise((r) => layer.webContents.once("did-finish-load", r));
    layer.webContents.loadFile(path.join(root, "ui/now-playing.html"));
    passThrough(win, layer.view, (x, y) => !leaving && x >= EDGE.side && x < W - EDGE.side && y >= EDGE.top && y < H - EDGE.bottom); // around the pill the page keeps the mouse
    layer.on("closed", () => { layer = null; });
    return layer;
  }
  // Bottom-left of the window's content, above the page.
  function place() {
    if (!layer || layer.isDestroyed() || win.isDestroyed()) return;
    const cb = win.getContentBounds();
    layer.setBounds({ x: cb.x + MARGIN - EDGE.side, y: cb.y + cb.height - H - MARGIN + EDGE.bottom, width: W, height: H });
  }
  const up = () => !!layer && !layer.isDestroyed() && layer.isVisible() && !leaving;
  let leaving = null;
  function leave() {
    if (!up()) return;
    const l = layer;
    if (look()?.reduced) return l.hide();
    l.webContents.send("np:state", { gone: true });
    leaving = setTimeout(() => { leaving = null; if (!l.isDestroyed()) l.hide(); }, CLOSING);
  }
  let pauseTimer = null;
  function update(state = last) {
    last = state;
    if (win.isDestroyed()) return;
    if (desktopOn()) { // over every app: the desktop player shows it; this one hides
      clearTimeout(pauseTimer);
      leave();
      getDesktop().then((d) => d.update(state, wantsPill(state, mode()))).catch((err) => console.warn("[now-playing]", err?.message ?? err));
      return;
    }
    desktop?.suspend(); // "over every app" off: the desktop player stops (hidden, no retries, no Chrome copy)
    clearTimeout(pauseTimer);
    // Paused (from the pill or the page): it stays a little while so play is one click away, then goes.
    const paused = state && !state.playing && wantsPill({ ...state, playing: true }, mode()) && up();
    if (paused) { pauseTimer = setTimeout(() => { if (!last?.playing) leave(); }, 15_000); }
    else if (!wantsPill(state, mode())) { leave(); return; }
    const l = ensure();
    clearTimeout(leaving); leaving = null;
    place();
    tint.follow(state);
    ready.then(() => { if (l.isDestroyed()) return; l.webContents.send("np:state", pillState(state)); if (wantsPill(last, mode())) l.showInactive(); });
  }
  const fromPill = (e) => !!layer && !layer.isDestroyed() && e.sender === layer.webContents;
  ipcMain.on("np:act", (e, { action, arg } = {}) => {
    if (fromPill(e) && ["toggle", "nexttrack", "previoustrack", "seekto", "volume"].includes(action) && mediaAct({ media, volume, s: last, action, arg })) sendPill();
  });
  ipcMain.on("np:open", (e) => { if (fromPill(e) && (last?.app || last?.tabId != null)) openTab(last.tabId); });
  media.on("state", (s) => update(s));
  win.on("resize", () => place());
  // Clear browsing data → History: the lyrics cache and the per-song lyrics timings are a listening history.
  function clearHistory() {
    lyricsService().clear();
    delete settings.lyricsOffsets;
    saveSettings();
  }
  return { update, clearHistory, source: media, get desktop() { return desktop; }, get visible() { return up(); }, get layer() { return layer; } };
}
