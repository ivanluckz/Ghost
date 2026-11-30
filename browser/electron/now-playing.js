// The floating "now playing" pill: replaces the media island in the title bar. A small layer over the page
// (electron/in-app-layer.js: web pages are native views drawn above the window's UI, so it has to be a
// view of its own) in the bottom-left corner, shown only while music plays on Spotify (or, with
// settings.nowPlaying === "any", while any tab plays media; "off" hides it). Play/pause, previous, next,
// and a click on the title goes to the tab. ui/now-playing.html draws it.
import { ipcMain } from "electron";
import path from "node:path";
import { InAppLayer } from "./in-app-layer.js";
import { EventEmitter } from "node:events";
import { watchSpotifyApp } from "./mpris-app.js";

const W = 300, H = 64, MARGIN = 14;
import { isSpotify, wantsPill } from "../src/now-playing-rules.js";
export { isSpotify, wantsPill };

// settings.nowPlayingDesktop (on by default): the pill floats over every app instead, as its own window, with
// lyrics (electron/desktop-player.js); this in-window layer stays hidden then.
// Two sources: tabs (electron/media.js) and the Spotify desktop app (electron/mpris-app.js, Linux). Whichever is
// playing shows (a tab first); the controls and "go to it" act on the one shown.
function combine(tabs, app, openTab) {
  const em = new EventEmitter();
  let t = null, a = null, cur = null;
  const pick = () => { cur = t?.playing ? t : a?.playing ? a : t ?? a; em.emit("state", cur); };
  tabs.on("state", (s) => { t = s; pick(); });
  app.on("state", (s) => { a = s; pick(); });
  em.act = (action) => (cur?.app ? app.act(action) : tabs.act(action));
  em.open = (tabId) => (cur?.app ? app.raise() : openTab(tabId));
  return em;
}

export function setupNowPlaying({ win, root, media: tabMedia, settings, saveSettings = () => {}, openTab: openTabRaw, look = () => null }) {
  const media = combine(tabMedia, watchSpotifyApp(), openTabRaw);
  const openTab = (id) => media.open(id);
  const desktopOn = () => settings.nowPlayingDesktop !== false;
  let desktop = null;
  const getDesktop = async () => (desktop ??= (await import("./desktop-player.js")).setupDesktopPlayer({ root, media, settings, saveSettings, openTab, look,
    focusBrowser: () => { if (!win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } } }));
  let layer = null, ready = null, last = null;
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
      getDesktop().then((d) => d.update(state, wantsPill(state, mode())));
      return;
    }
    desktop?.hide();
    clearTimeout(pauseTimer);
    // Paused (from the pill or the page): it stays a little while so play is one click away, then goes.
    const paused = state && !state.playing && wantsPill({ ...state, playing: true }, mode()) && layer && !layer.isDestroyed() && layer.isVisible();
    if (paused) { pauseTimer = setTimeout(() => { if (!last?.playing && layer && !layer.isDestroyed()) layer.hide(); }, 15_000); }
    else if (!wantsPill(state, mode())) { if (layer && !layer.isDestroyed() && layer.isVisible()) layer.hide(); return; }
    const l = ensure();
    place();
    ready.then(() => { if (l.isDestroyed()) return; l.webContents.send("np:state", { ...state, look: look() }); if (wantsPill(last, mode())) l.showInactive(); });
  }
  const fromPill = (e) => !!layer && !layer.isDestroyed() && e.sender === layer.webContents;
  ipcMain.on("np:act", (e, { action } = {}) => { if (fromPill(e) && ["toggle", "nexttrack", "previoustrack"].includes(action)) media.act(action); });
  ipcMain.on("np:open", (e) => { if (fromPill(e) && (last?.app || last?.tabId != null)) openTab(last.tabId); });
  media.on("state", (s) => update(s));
  win.on("resize", () => place());
  return { update, get visible() { return !!layer && !layer.isDestroyed() && layer.isVisible(); }, get layer() { return layer; } };
}
