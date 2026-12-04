// The floating "now playing" pill: replaces the media island in the title bar. A small layer over the page
// (electron/in-app-layer.js: web pages are native views drawn above the window's UI, so it has to be a
// view of its own) in the bottom-left corner, shown only while music plays on Spotify (or, with
// settings.nowPlaying === "any", while any tab plays media; "off" hides it). Play/pause, previous, next,
// and a click on the title goes to the tab. ui/now-playing.html draws it.
import { app, ipcMain, nativeImage, net } from "electron";
import fs from "node:fs";
import path from "node:path";
import { InAppLayer } from "./in-app-layer.js";
import { watchSpotifyApp } from "./mpris-app.js";
import { createArtColors } from "./art-color.js";
import { artAllowed, isMusicSource } from "./desktop-player.js";

const W = 300, H = 64, MARGIN = 14;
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
  win.on("closed", () => { appWatch.stop?.(); desktopP?.then((d) => d.destroy()).catch(() => {}); });
  let layer = null, ready = null, last = null;
  // The pill's album colours (electron/art-color.js): music services' covers only, decoded here.
  const colours = createArtColors({ nativeImage, fetch: (u, o) => net.fetch(u, o) });
  let tint = { url: "", palette: null };
  const pillState = (s) => s && ({ ...s, look: look(), tint: tint.url && tint.url === s.artwork ? tint.palette : null,
    volume: s.app ? s.volume ?? null : s.tabId != null ? volume()?.get?.(s.tabId) ?? null : null });
  function startTint(s) {
    const url = s?.artwork || "";
    if (url === tint.url) return;
    tint = { url, palette: null };
    if (!url || !isMusicSource(s) || (process.env.GP_OFFLINE === "1" && process.env.GP_TEST_ART !== "1") || !artAllowed(url)) return;
    colours.colorFor(url).then((p) => {
      if (tint.url !== url) return;
      tint.palette = p && !p.neutral ? p : null;
      if (tint.palette && layer && !layer.isDestroyed() && last) layer.webContents.send("np:state", pillState(last));
    });
  }
  const mode = () => (["spotify", "any", "island", "off"].includes(settings.nowPlaying) ? settings.nowPlaying : "spotify");

  function ensure() {
    if (layer && !layer.isDestroyed()) return layer;
    layer = new InAppLayer(win, { preload: path.join(root, "electron/now-playing-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false });
    layer.webContents.on("will-navigate", (e) => e.preventDefault());
    layer.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    ready = new Promise((r) => layer.webContents.once("did-finish-load", r));
    layer.webContents.loadFile(path.join(root, "ui/now-playing.html"));
    layer.on("closed", () => { layer = null; });
    return layer;
  }
  // Bottom-left of the window's content, above the page.
  function place() {
    if (!layer || layer.isDestroyed() || win.isDestroyed()) return;
    const cb = win.getContentBounds();
    layer.setBounds({ x: cb.x + MARGIN, y: cb.y + cb.height - H - MARGIN, width: W, height: H });
  }
  let pauseTimer = null;
  function update(state = last) {
    last = state;
    if (win.isDestroyed()) return;
    if (desktopOn()) { // over every app: the desktop player shows it; this one hides
      clearTimeout(pauseTimer);
      if (layer && !layer.isDestroyed() && layer.isVisible()) layer.hide();
      getDesktop().then((d) => d.update(state, wantsPill(state, mode()))).catch((err) => console.warn("[now-playing]", err?.message ?? err));
      return;
    }
    desktop?.suspend(); // "over every app" off: the desktop player stops (hidden, no retries, no Chrome copy)
    clearTimeout(pauseTimer);
    // Paused (from the pill or the page): it stays a little while so play is one click away, then goes.
    const paused = state && !state.playing && wantsPill({ ...state, playing: true }, mode()) && layer && !layer.isDestroyed() && layer.isVisible();
    if (paused) { pauseTimer = setTimeout(() => { if (!last?.playing && layer && !layer.isDestroyed()) layer.hide(); }, 15_000); }
    else if (!wantsPill(state, mode())) { if (layer && !layer.isDestroyed() && layer.isVisible()) layer.hide(); return; }
    const l = ensure();
    place();
    startTint(state);
    ready.then(() => { if (l.isDestroyed()) return; l.webContents.send("np:state", pillState(state)); if (wantsPill(last, mode())) l.showInactive(); });
  }
  const fromPill = (e) => !!layer && !layer.isDestroyed() && e.sender === layer.webContents;
  ipcMain.on("np:act", (e, { action, arg } = {}) => {
    if (!fromPill(e)) return;
    const s = last;
    if (["toggle", "nexttrack", "previoustrack"].includes(action)) media.act(action);
    else if (action === "seekto" && s && Number.isFinite(arg) && arg >= 0 && s.canSeek !== false && s.duration > 0) media.act("seekto", Math.min(arg, s.duration - 0.5));
    else if (action === "volume" && s && typeof arg === "number" && arg >= 0 && arg <= 1) {
      if (s.app) media.act("volume", arg);
      else if (s.tabId != null && volume()) { volume().set(s.tabId, arg); if (layer && !layer.isDestroyed()) layer.webContents.send("np:state", pillState(s)); }
    }
  });
  ipcMain.on("np:open", (e) => { if (fromPill(e) && (last?.app || last?.tabId != null)) openTab(last.tabId); });
  media.on("state", (s) => update(s));
  win.on("resize", () => place());
  // Clear browsing data → History: the lyrics cache and the per-song lyrics timings are a listening history.
  function clearHistory() {
    if (desktop) desktop.clearHistory();
    else { try { fs.rmSync(path.join(app.getPath("userData"), "lyrics-cache.json"), { force: true }); } catch {} }
    delete settings.lyricsOffsets;
    saveSettings();
  }
  return { update, clearHistory, source: media, get desktop() { return desktop; }, get visible() { return !!layer && !layer.isDestroyed() && layer.isVisible(); }, get layer() { return layer; } };
}
