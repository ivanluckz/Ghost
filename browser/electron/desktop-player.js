// The desktop player: the now-playing pill as its own small window over EVERY app (not only inside the browser),
// on Windows, macOS and Linux: always on top (above full-screen apps where the system allows), on every
// workspace, not in the taskbar, draggable (where you leave it is kept). It shows what plays in a tab or in the
// Spotify app (electron/now-playing.js combines them), with seeking, volume (scroll over it), the album's colours
// (electron/art-color.js) and synced lyrics (src/lyrics.js, LRCLIB, cached on disk): the line being sung under the
// controls, all of them with the lyrics button, following the song. Right-click: shuffle, repeat, lyrics on/off…
// Shown while the pill would show (Spotify playing, by settings.nowPlaying); settings.nowPlayingDesktop === false
// keeps the old in-window pill instead, settings.nowPlayingLyrics === false leaves lyrics out.
// On a Chromebook (Wayland) the window can't place itself or stay on top: the lyrics open downward there, and
// "Float in Chrome" (electron/player-server.js) floats the same page in Chrome's picture-in-picture window instead.
//   setupDesktopPlayer({ root, media, settings, saveSettings, openTab, focusBrowser, look, volume })
//     → { update(state, show), floatInChrome(), hide(), destroy(), window }
//   media: { act(action, arg) } (now-playing's combined source)   volume: () → { get(tabId), set(tabId, v) } | null
import { app, BrowserWindow, ipcMain, Menu, nativeImage, net, screen, shell } from "electron";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createLyrics } from "../src/lyrics.js";
import { createArtColors } from "./art-color.js";

const W = 340, MARGIN = 18;
// Window heights: the compact pill with the line being sung, without it (lyrics off or not music), and with the
// lyrics open. ui/desktop-player.js lays itself out to the same numbers.
export const HEIGHTS = { compact: 124, bare: 100, open: 400 };
export const ON_CHROMEOS = fs.existsSync("/opt/google/cros-containers");
// Under Wayland the compositor places windows: ours can't move itself and isn't told where it is.
const WAYLAND = process.platform === "linux" && app.commandLine.getSwitchValue("ozone-platform") === "wayland";

// Music sites (and the Spotify app) get lyrics; other pages playing sound (videos…) don't, so their titles are
// never sent to LRCLIB.
const MUSIC_HOSTS = /(^|\.)(spotify\.com|music\.youtube\.com|soundcloud\.com|music\.apple\.com|deezer\.com|tidal\.com|bandcamp\.com|music\.amazon\.[a-z.]+|pandora\.com|audiomack\.com|jiosaavn\.com|qobuz\.com|napster\.com|anghami\.com|boomplay\.com|gaana\.com|music\.yandex\.[a-z]+)$/i;
export const isMusicSource = (s) => !!s && (!!s.app || MUSIC_HOSTS.test(String(s.host ?? "").replace(/^www\./, "")));
// Album art is decoded here, in the main process, only from music services' image servers.
const ART_HOSTS = /(^|\.)(scdn\.co|spotifycdn\.com|ytimg\.com|googleusercontent\.com|ggpht\.com|sndcdn\.com|mzstatic\.com|dzcdn\.net|tidal\.com|bcbits\.com|media-amazon\.com|ssl-images-amazon\.com|p-cdn\.us|saavncdn\.com)$/i;
export const artAllowed = (url) => {
  try { const u = new URL(url); return (u.protocol === "https:" && ART_HOSTS.test(u.hostname)) || (process.env.GP_TEST_ART === "1" && u.protocol === "http:" && u.hostname === "127.0.0.1"); } catch { return false; }
};
const keyOf = (s) => (s?.title ? `${s.title}|${s.artist ?? ""}` : "");
const BACKOFF = [4000, 12000, 30000, 60000, 120000]; // retries after a lyrics lookup couldn't reach LRCLIB
const LOOPS = ["None", "Track", "Playlist"];

export function setupDesktopPlayer({ root, media, settings, saveSettings, openTab, focusBrowser, look = () => null, volume = () => null }) {
  const offline = process.env.GP_OFFLINE === "1";
  const lyrics = createLyrics({
    offline: offline && !process.env.GP_LYRICS_BASE,
    cacheFile: path.join(app.getPath("userData"), "lyrics-cache.json"),
    // Electron's net.fetch: the system's proxy and certificates, and quicker than Node's fetch for these small requests.
    fetch: process.env.GP_LYRICS_BASE ? (u, o) => fetch(u.replace("https://lrclib.net", process.env.GP_LYRICS_BASE), o) : (u, o) => net.fetch(u, o),
  });
  const colours = createArtColors({ nativeImage, fetch: (u, o) => net.fetch(u, o) });

  let win = null, ready = null, destroyed = false, suspended = false; // suspended: "over every app" was turned off
  let last = null, lastShow = false; // the latest state and whether now-playing wants it shown
  let open = false, compactAt = null, openedAt = null;
  let dismissed = null; // the song × hid it for
  let pauseTimer = null, leaveTimer = null;
  let lyr = { key: "", status: "off" }, lyrTimer = null, lyrTries = 0;
  let tint = { url: "", palette: null }, tintNext = null, tintBusy = false, tintAt = 0, tintTimer = null;
  let lastMenu = 0;
  let webP = null, web = null, webWatch = null, webWas = false;
  const wantLyrics = () => settings.nowPlayingLyrics !== false;
  const lyricsShown = (s = last) => wantLyrics() && isMusicSource(s);
  const webOn = () => !!web?.connected();
  const visible = () => !!win && !win.isDestroyed() && win.isVisible();
  const height = () => (open ? HEIGHTS.open : lyricsShown() ? HEIGHTS.compact : HEIGHTS.bare);

  // ---------- Per-song lyrics timing (Earlier / Later), shared by this window and the Chrome player ----------
  const offsets = () => (settings.lyricsOffsets && typeof settings.lyricsOffsets === "object" ? settings.lyricsOffsets : (settings.lyricsOffsets = {}));
  const offsetFor = (key) => { const v = offsets()[key]; return Number.isFinite(v) ? v : 0; };
  function setOffset(key, v) {
    if (!key) return;
    v = Math.round(Math.min(10, Math.max(-10, v)) * 100) / 100;
    const all = offsets();
    delete all[key];
    if (v) all[key] = v;
    const keys = Object.keys(all);
    for (const k of keys.slice(0, Math.max(0, keys.length - 400))) delete all[k]; // the oldest go first
    saveSettings();
    pushState();
  }

  // ---------- What the page gets ----------
  function stateOut(s = last) {
    if (!s) return null;
    const vol = s.app ? s.volume : s.tabId != null ? volume()?.get?.(s.tabId) : null;
    return {
      key: keyOf(s), title: s.title || "", artist: s.artist || "", album: s.album || "", artwork: s.artwork || "",
      playing: !!s.playing, position: s.position ?? 0, duration: s.duration ?? 0, rate: s.rate || 1, at: s.at || Date.now(),
      canSeek: s.canSeek !== false && (s.duration ?? 0) > 0, canPrev: s.canPrev !== false, canNext: s.canNext !== false,
      volume: Number.isFinite(vol) ? vol : null, shuffle: s.app ? s.shuffle ?? null : null, loop: s.app ? s.loop ?? null : null,
      app: !!s.app, host: s.host || "", pageTitle: s.pageTitle || "",
      theme: look()?.theme === "day" ? "day" : "night",
      tint: tint.url && tint.url === s.artwork ? tint.palette : null,
      lyricsOn: lyricsShown(s), open, chromeos: ON_CHROMEOS, down: WAYLAND, offset: offsetFor(keyOf(s)),
    };
  }
  const send = (ch, v) => ready?.then(() => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); });
  const pushState = () => { if (last) send("dp:state", stateOut()); };
  const pushAll = () => { pushState(); send("dp:lyrics", lyr); };

  // ---------- Lyrics: looked up once per song, retried with a growing wait when LRCLIB can't be reached ----------
  function setLyr(v) { lyr = v; send("dp:lyrics", lyr); }
  function startLyrics(s) {
    const key = keyOf(s);
    if (!lyricsShown(s) || !key) { if (lyr.status !== "off" || lyr.key !== key) { clearTimeout(lyrTimer); setLyr({ key, status: "off" }); } return; }
    if (key === lyr.key && lyr.status !== "off") return; // same song: already found, or on its way
    clearTimeout(lyrTimer);
    lyrTries = 0;
    setLyr({ key, status: "loading" });
    // Sites publish the length a moment after the title, and the length makes the match exact: wait for it briefly.
    if (s.app || s.duration > 0) lookup(key); else lyrTimer = setTimeout(() => lookup(key), 1200);
  }
  async function lookup(key) {
    clearTimeout(lyrTimer);
    lyrTimer = null;
    if (destroyed || suspended || lyr.key !== key) return;
    const s = last;
    // The music moved on (or lyrics were turned off) before this lookup: start over when that song is back.
    if (keyOf(s) !== key || !lyricsShown(s)) { setLyr({ key: "", status: "off" }); return; }
    if (lyr.status !== "loading") setLyr({ key, status: "loading" });
    const r = await lyrics.lookup({ title: s.title, artist: s.artist || "", artists: s.artists, album: s.album || "", duration: s.duration || undefined });
    if (destroyed || suspended || lyr.key !== key) return; // kept for the song, even if something else plays meanwhile
    if (r.status === "ok") setLyr(r.instrumental ? { key, status: "instrumental" } : { key, status: "ok", synced: r.synced ?? null, plain: r.plain ?? null });
    else if (r.status === "none") setLyr({ key, status: "none" });
    else {
      setLyr({ key, status: "error", message: r.message });
      lyrTimer = setTimeout(() => lookup(key), BACKOFF[Math.min(lyrTries++, BACKOFF.length - 1)]);
    }
  }

  // ---------- Album colours ----------
  // Decoding happens in this (main) process, so: music only, the latest cover only, at most one every 2 s (a page
  // changing its artwork in a loop can't keep the browser busy).
  function startTint(s) {
    const url = s?.artwork || "";
    if (url === tint.url) return;
    tint = { url, palette: null };
    if (!url || !isMusicSource(s) || (offline && process.env.GP_TEST_ART !== "1") || !artAllowed(url)) return;
    tintNext = url;
    runTint();
  }
  function runTint() {
    if (tintBusy || !tintNext || destroyed) return;
    const wait = tintAt + 2000 - Date.now();
    if (wait > 0) { clearTimeout(tintTimer); tintTimer = setTimeout(runTint, wait); return; }
    const url = tintNext;
    tintNext = null; tintBusy = true; tintAt = Date.now();
    colours.colorFor(url).then((p) => {
      tintBusy = false;
      if (!destroyed && tint.url === url) { tint.palette = p && !p.neutral ? p : null; if (tint.palette) pushState(); }
      runTint();
    });
  }

  // ---------- The window ----------
  // Where it goes: where you left it (its bottom edge, so opening the lyrics doesn't move the controls), else the
  // bottom-right corner of the main screen; always kept on a screen.
  function where(h) {
    const saved = settings.desktopPlayerAt;
    const bottom = Number.isFinite(saved?.bottom) ? saved.bottom : Number.isFinite(saved?.y) ? saved.y + 98 : null;
    const probe = saved && Number.isFinite(saved.x) && bottom != null ? { x: saved.x, y: bottom - h, width: W, height: h } : null;
    const area = (probe ? screen.getDisplayMatching(probe) : screen.getPrimaryDisplay()).workArea;
    let x = probe ? probe.x : area.x + area.width - W - MARGIN;
    let y = probe ? probe.y : area.y + area.height - h - MARGIN;
    x = Math.min(Math.max(x, area.x), area.x + area.width - W);
    y = Math.min(Math.max(y, area.y), area.y + area.height - h);
    return { x: Math.round(x), y: Math.round(y), width: W, height: h };
  }
  let saveTimer = null;
  function rememberPlace() {
    if (WAYLAND) return; // the compositor places it and won't say where
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      const b = win.getBounds();
      settings.desktopPlayerAt = { x: b.x, bottom: b.y + b.height };
      saveSettings();
    }, 400);
  }
  function ensure() {
    if (win && !win.isDestroyed()) return win;
    const w = new BrowserWindow({
      ...where(height()), frame: false, transparent: true, backgroundColor: "#00000000", resizable: false, movable: true, minimizable: false,
      maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, acceptFirstMouse: true, show: false,
      title: "Now playing",
      webPreferences: { preload: path.join(root, "electron/desktop-player-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false },
    });
    win = w;
    w.setAlwaysOnTop(true, "screen-saver"); // above full-screen apps and the dock/taskbar
    try { w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch {}
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    // Electron fires "moved" only on macOS and Windows; "move" everywhere (debounced).
    w.on("move", rememberPlace);
    // Most of the pill is a drag area, where a right-click is the window's (Windows' Move/Close menu): ours instead.
    w.on("system-context-menu", (e) => { e.preventDefault(); menu(); });
    // A crashed page: start again with a fresh window at the next update.
    w.webContents.on("render-process-gone", () => {
      if (win === w) { win = null; ready = null; }
      try { w.destroy(); } catch {}
      setTimeout(() => { if (!destroyed && !suspended && last) update(last, lastShow); }, 500);
    });
    ready = new Promise((r) => w.webContents.once("did-finish-load", r));
    ready.then(pushAll); // a fresh page gets everything again (the song, the lyrics)
    w.loadFile(path.join(root, "ui/desktop-player.html"));
    w.on("closed", () => { if (win === w) { win = null; ready = null; } });
    return w;
  }
  // Moves/resizes the window. It isn't resizable by hand, and for such a window Electron pins the minimum and
  // maximum size to the current size, so a smaller size would be refused: lift the pins first, set them after.
  function place(b) {
    if (!win || win.isDestroyed()) return;
    win.setMinimumSize(1, 1);
    win.setMaximumSize(10_000, 10_000);
    if (WAYLAND) win.setSize(b.width, b.height); else win.setBounds(b);
    win.setMinimumSize(b.width, b.height);
    win.setMaximumSize(b.width, b.height);
  }
  // The size follows the view: the lyrics open upward from where the pill sits (downward under Wayland), and
  // closing them puts the pill back exactly where it was.
  function applySize() {
    if (!win || win.isDestroyed()) return;
    const h = height(), b = win.getBounds();
    if (b.height === h) return;
    if (WAYLAND) { place({ ...b, width: W, height: h }); return; }
    const area = screen.getDisplayMatching(b).workArea;
    if (open && b.height < h) {
      compactAt = b;
      const y = Math.min(Math.max(area.y, b.y + b.height - h), area.y + area.height - h);
      place({ x: b.x, y, width: W, height: h });
      openedAt = win.getBounds();
    } else if (!open && compactAt && openedAt && b.x === openedAt.x && b.y === openedAt.y) {
      place({ ...compactAt, height: h, y: compactAt.y + compactAt.height - h });
      compactAt = openedAt = null;
    } else {
      const y = Math.min(Math.max(area.y, b.y + b.height - h), area.y + area.height - h);
      place({ x: b.x, y, width: W, height: h });
      compactAt = openedAt = null;
    }
  }
  // Keep it on a screen when screens change (a monitor unplugged, the resolution changed).
  function keepOnScreen() {
    if (!win || win.isDestroyed() || WAYLAND) return;
    const b = win.getBounds(), area = screen.getDisplayMatching(b).workArea;
    const x = Math.min(Math.max(b.x, area.x), area.x + area.width - b.width), y = Math.min(Math.max(b.y, area.y), area.y + area.height - b.height);
    if (x !== b.x || y !== b.y) place({ ...b, x, y });
  }
  screen.on("display-removed", keepOnScreen);
  screen.on("display-metrics-changed", keepOnScreen);

  function hideNow() { clearTimeout(leaveTimer); if (visible()) win.hide(); }
  // Leaving: the page fades out first.
  function leave() {
    if (!visible()) return;
    send("dp:leave");
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => { if (visible() && !(lastShow && last?.playing)) win.hide(); }, 170);
  }

  // ---------- What to show ----------
  function update(state, show) {
    if (destroyed) return;
    suspended = false;
    last = state;
    lastShow = !!show;
    const key = keyOf(state);
    if (dismissed && dismissed !== key) dismissed = null;
    if (dismissed) show = false;
    clearTimeout(pauseTimer);
    if (open && !lyricsShown()) open = false; // lyrics turned off (or not music any more) while they were open
    if (state?.title && (show || webOn() || visible())) { startLyrics(state); startTint(state); } // also a paused pill's new song
    if (webOn()) { hideNow(); return; } // floating in Chrome instead
    if (!show) {
      if (visible() && state && !state.playing && !dismissed) { // paused: stays 15 s so play is one click away
        applySize(); pushState();
        pauseTimer = setTimeout(() => { if (!last?.playing) leave(); }, 15_000);
      } else leave();
      return;
    }
    const w = ensure();
    applySize();
    pushState();
    clearTimeout(leaveTimer);
    ready.then(() => { if (!destroyed && w === win && !w.isDestroyed() && lastShow && !dismissed && !webOn() && !w.isVisible()) w.showInactive(); }); // never steals focus
  }

  // ---------- What the page (or the Chrome player) asks for ----------
  const goTo = () => {
    if (last?.app) openTab(null);
    else if (last?.tabId != null) { focusBrowser(); openTab(last.tabId); }
  };
  function act(action, arg) {
    const s = last;
    switch (action) {
      case "toggle": case "nexttrack": case "previoustrack": case "play": case "pause":
        return media.act(action);
      case "seekto":
        if (s && Number.isFinite(arg) && arg >= 0 && s.canSeek !== false && s.duration > 0) media.act("seekto", Math.min(arg, Math.max(0, s.duration - 0.5)));
        return;
      case "volume":
        if (!(typeof arg === "number" && arg >= 0 && arg <= 1) || !s) return;
        if (s.app) media.act("volume", arg);
        else if (s.tabId != null && volume()) { volume().set(s.tabId, arg); pushState(); }
        return;
      case "shuffle": if (s?.app && typeof arg === "boolean") media.act("shuffle", arg); return;
      case "repeat": if (s?.app && LOOPS.includes(arg)) media.act("repeat", arg); return;
      case "retry": if (lyr.key && lyr.status === "error") { lyrTries = 0; setLyr({ key: lyr.key, status: "loading" }); lookup(lyr.key); } return;
      case "offset": if (Number.isFinite(arg)) setOffset(keyOf(s), arg); return;
      case "open": return goTo();
      case "hide": dismissed = keyOf(s) || null; hideNow(); return;
    }
  }
  function resetPlace() {
    delete settings.desktopPlayerAt;
    saveSettings();
    if (win && !win.isDestroyed() && !WAYLAND) { compactAt = openedAt = null; place(where(height())); }
  }
  function size(big) {
    open = !!big && lyricsShown();
    applySize();
    pushState();
  }
  function menu() {
    if (!win || win.isDestroyed() || Date.now() - lastMenu < 400) return;
    lastMenu = Date.now();
    const s = last;
    const items = [
      { label: s?.playing ? "Pause" : "Play", click: () => act("toggle") },
      { label: "Next", enabled: s?.canNext !== false, click: () => act("nexttrack") },
      { label: "Previous", enabled: s?.canPrev !== false, click: () => act("previoustrack") },
    ];
    if (s?.app && (s.shuffle != null || s.loop != null)) {
      items.push({ type: "separator" });
      if (s.shuffle != null) items.push({ label: "Shuffle", type: "checkbox", checked: !!s.shuffle, click: () => act("shuffle", !s.shuffle) });
      if (s.loop != null) items.push({ label: "Repeat", submenu: [["None", "Off"], ["Playlist", "All"], ["Track", "This song"]].map(([v, label]) => ({ label, type: "radio", checked: s.loop === v, click: () => act("repeat", v) })) });
    }
    items.push({ type: "separator" });
    items.push({ label: "Show lyrics", type: "checkbox", checked: wantLyrics(), click: () => { settings.nowPlayingLyrics = !wantLyrics(); saveSettings(); update(last, lastShow); } });
    if (ON_CHROMEOS) items.push({ label: "Float in Chrome", click: () => floatInChrome().catch(() => {}) });
    items.push({ label: s?.app ? "Go to Spotify" : "Go to the tab", enabled: !!s && (s.app || s.tabId != null), click: goTo });
    if (!WAYLAND) items.push({ label: "Move back to the corner", click: resetPlace });
    items.push({ type: "separator" }, { label: "Hide until the next song", click: () => act("hide") });
    Menu.buildFromTemplate(items).popup({ window: win });
  }

  // ---------- Float in Chrome (ChromeOS): the same player in Chrome's picture-in-picture window ----------
  function floatInChrome() {
    webP ??= import("./player-server.js").then(({ startPlayerServer }) => startPlayerServer({
      root, settings, saveSettings,
      snapshot: () => ({ state: stateOut(), lyrics: lyr }),
      act: (a, arg) => act(a, arg),
    })).catch((err) => { webP = null; throw err; });
    return webP.then((srv) => {
      web = srv;
      if (fs.existsSync("/usr/bin/garcon-url-handler")) spawn("/usr/bin/garcon-url-handler", [srv.url], { detached: true, stdio: "ignore" }).unref();
      else shell.openExternal(srv.url);
      // While it's floating there, this window steps aside; when it's closed, this one comes back (if it should).
      webWatch ??= setInterval(() => { const on = webOn(); if (on !== webWas) { webWas = on; if (last) update(last, lastShow); } }, 1500);
      return srv.url;
    });
  }

  // ---------- IPC ----------
  const fromMe = (e) => !!win && !win.isDestroyed() && e.sender === win.webContents;
  const handlers = {
    "dp:act": (e, { action, arg } = {}) => { if (fromMe(e) && typeof action === "string") act(action, arg); },
    "dp:open": (e) => { if (fromMe(e)) goTo(); },
    "dp:size": (e, big) => { if (fromMe(e)) size(big); },
    "dp:hide": (e) => { if (fromMe(e)) act("hide"); },
    "dp:float": (e) => { if (fromMe(e)) floatInChrome().catch((err) => console.error("Float in Chrome:", err.message)); },
    "dp:menu": (e) => { if (fromMe(e)) menu(); },
  };
  for (const [ch, fn] of Object.entries(handlers)) ipcMain.on(ch, fn);

  // "Now playing over every app" turned off: hide, stop the retries and the Chrome copy, until update() is called again.
  function suspend() {
    if (destroyed || suspended) return;
    suspended = true;
    lastShow = false;
    for (const t of [pauseTimer, leaveTimer, lyrTimer, tintTimer]) clearTimeout(t);
    clearInterval(webWatch);
    webWatch = null; webWas = false;
    hideNow();
    if (webP) { webP.then((srv) => srv.close()).catch(() => {}); webP = null; web = null; }
    if (lyr.status === "loading" || lyr.status === "error") lyr = { key: "", status: "off" };
  }
  // Clear browsing data → History: the lyrics cache (a listening history) goes too.
  function clearHistory() { lyrics.clear?.(); pushState(); }

  // Closing the browser window closes the player too (else the app would keep running with no window), and the
  // lyrics cache is written before the app quits.
  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const t of [pauseTimer, leaveTimer, lyrTimer, saveTimer, tintTimer]) clearTimeout(t);
    clearInterval(webWatch);
    for (const [ch, fn] of Object.entries(handlers)) ipcMain.removeListener(ch, fn);
    screen.removeListener("display-removed", keepOnScreen);
    screen.removeListener("display-metrics-changed", keepOnScreen);
    try { lyrics.flush?.(); } catch {}
    try { if (win && !win.isDestroyed()) win.destroy(); } catch {}
    win = null; ready = null;
    webP?.then((srv) => srv.close()).catch(() => {});
  }
  app.once("before-quit", () => { try { lyrics.flush?.(); } catch {} });

  return { update, floatInChrome, destroy, suspend, clearHistory, hide: hideNow, get window() { return win; } };
}
