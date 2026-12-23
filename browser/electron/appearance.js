// Look of the browser: theme, accent, dark pages, wallpaper, and effects.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { accentForWallpaper } from "./accent-from-wallpaper.js";
import { setPointerAccent } from "../src/overlay.js";
import { cleanGlass, glassFor } from "../src/glass.js";
import { applyBackdrop, applyDarkMode } from "./darkmode.js";
import { dialog, screen } from "electron";
import { CUSTOM_RE, GRADIENTS, LIVE, MAX_CUSTOM, cleanGradient, isWallpaperId, resolveWallpaper } from "./wallpaper.js";
import { S } from "./state.js";
import { ACCENT_POINTER, NEW_TAB_URL, customGradient, fxSettings, hostOf, newTabUrl, saveSettings, send, settings, wallpapers } from "./main.js";
import { refreshIsland } from "./island.js";
import { gradientAccent } from "./browser-colours.js"; // Browser colours: a custom gradient suggests the accent

export function setTheme(theme, origin = null) {
  settings.theme = theme;
  saveSettings();
  if (origin) send("ui:theme-origin", origin);
  send("ui:theme", theme);
  if (S.store) S.store.theme = theme;
  reapplyDarkMode(); // "match theme" follows Night/Day
  reskinPages();
}

export function setAccent(accent) {
  if (!ACCENT_POINTER[accent] && accent !== "auto") return;
  settings.accent = accent;
  S.colours?.keepAccent(); // picking an accent keeps it, even over a custom gradient (electron/browser-colours.js)
  saveSettings();
  applyAccent();
  S.videoWall?.refresh(); // colour pickup runs only with "Match wallpaper"
}

// The accent in effect: { name } for a named one, or { name: "custom", hex, vars, pointer }
// when "Match wallpaper" derived a colour (electron/accent-from-wallpaper.js). The
// derivation is cached per wallpaper (and image version), since images are sampled.
export function accentLook() {
  // A custom browser gradient (or the tab's colour, in "everything") with "Accent follows the gradient":
  // its tokens for both themes; hex is the current theme's, for the new-tab URL.
  const g = gradientAccent();
  if (g) return { name: "custom", hex: settings.theme === "day" ? g.hexDay : g.hexNight, vars: g.vars, pointer: g.pointer };
  if (settings.accent !== "auto") return { name: ACCENT_POINTER[settings.accent] ? settings.accent : "crimson", vars: null };
  const wp = currentWallpaper();
  if (wp.id === "video" && S.videoWall) return S.videoWall.accentLook(); // the colour picked from the playing video
  const key = `${wp.id}|${wp.id === "image" ? wallpapers.version() : JSON.stringify(wp.gradient ?? null)}`;
  if (S.wallpaperAccent?.key !== key) S.wallpaperAccent = { key, ...accentForWallpaper(wp, { imageFile: wallpapers.file }) };
  return S.wallpaperAccent;
}

// What the UI pages get: ui/fx-theme.js setAccent, ui/fx-intro.js.
export const accentPayload = () => { const { name, vars = null } = accentLook(); return { name, vars }; };

// Pushes the effective accent everywhere it shows: the main UI, the in-page cursor,
// ghost:// pages (via the store) and new-tab pages (their URL hash).
export function applyAccent({ newTabs = true } = {}) {
  const look = accentLook();
  send("ui:accent", accentPayload());
  if (S.store) { S.store.accent = look.name; S.store.accentVars = look.vars ?? null; }
  setPointerAccent(look.pointer ?? ACCENT_POINTER[look.name] ?? ACCENT_POINTER.crimson);
  reskinPages({ newTabs });
}

// A new colour from the playing video wallpaper: the same as applyAccent, but nothing is reloaded
// (electron/video-wallpaper.js updates open new-tab and ghost:// pages in place, and the lock screen).
export function liveAccent() {
  const look = accentLook();
  send("ui:accent", accentPayload());
  if (S.store) { S.store.accent = look.name; S.store.accentVars = look.vars ?? null; }
  setPointerAccent(look.pointer ?? ACCENT_POINTER[look.name] ?? ACCENT_POINTER.crimson);
  if (S.tabs) S.tabs.newTabUrl = newTabUrl();
  refreshIsland(); // the ghost buddy and island panel pick up the look with their state
}

// Re-skin open new-tab and internal pages after a theme or accent change.
// newTabs: false leaves new-tab pages alone (one of them is the one asking).
export function reskinPages({ newTabs = true } = {}) {
  if (S.tabs) {
    S.tabs.newTabUrl = newTabUrl();
    // Re-skin open new-tab and internal pages too.
    for (const t of S.tabs.tabs.values()) {
      const url = t.wc.getURL();
      if (url.startsWith(NEW_TAB_URL)) { if (newTabs) t.wc.loadURL(newTabUrl()); }
      // A timed exam holds its answers in the page: a reload would lose the last ones, so it keeps its look until it's next opened.
      else if (url.startsWith("ghost://") && !/^ghost:\/\/exam\b/.test(url)) t.wc.reload();
    }
  }
}

/** How much liquid glass a view other than the main window draws right now. */
export const glassNow = () => glassFor(settings.glass, S.glassTier, S.gaming?.isOn);

export function setGlass(glass) {
  settings.glass = cleanGlass(glass);
  saveSettings();
  S.glassTier = null; // back on Auto, it finds out anew
  send("ui:glass", { glass: settings.glass, chosen: true });
  reskinPages();
}

/** Auto settled in the main window (ui/fx-glass.js). Open pages keep what they have until they load again. */
export function glassFound(tier) {
  if (settings.glass !== "auto" || !["full", "frosted", "solid"].includes(tier)) return;
  S.glassTier = tier;
  if (S.tabs) S.tabs.newTabUrl = newTabUrl();
}

export function setBackdrop(on) {
  settings.backdrop = !!on;
  saveSettings();
  reapplyDarkMode();
}

export function setDarkPages(mode) {
  settings.darkPages = mode;
  saveSettings();
  reapplyDarkMode();
}

export function toggleDarkException(url) {
  const host = hostOf(url);
  if (!host) return;
  const list = settings.darkExceptions;
  settings.darkExceptions = list.includes(host) ? list.filter((h) => h !== host) : [...list, host];
  saveSettings();
  reapplyDarkMode();
}

export function reapplyDarkMode() {
  for (const t of [...(S.tabs?.tabs.values() ?? []), ...(S.panels?.all() ?? [])]) {
    const url = t.wc.getURL();
    applyDarkMode(t.wc, darkModeFor(url));
    applyBackdrop(t.wc, backdropFor(url), settings.gradient?.night);
  }
}

// The backdrop paints the browser's Night gradient: repaint it in open tabs and panels when that changes
// (electron/browser-colours.js calls this after an edit or a preset). applyBackdrop skips unchanged CSS.
export function refreshBackdrops() {
  if (!settings.backdrop) return;
  for (const t of [...(S.tabs?.tabs.values() ?? []), ...(S.panels?.all() ?? [])]) {
    const url = t.wc.getURL();
    if (backdropFor(url)) applyBackdrop(t.wc, true, settings.gradient?.night);
  }
}

export function darkModeFor(url) {
  // Ghost-Prime's own pages already follow the theme.
  if (url.startsWith(NEW_TAB_URL) || url.startsWith("ghost://") || url.startsWith("devtools://")) return "off";
  if (settings.darkExceptions.includes(hostOf(url))) return "off";
  if (backdropFor(url)) return "force";
  if (settings.darkPages === "force") return "force";
  if (settings.darkPages === "match") return settings.theme === "night" ? "dark" : "off";
  return "off";
}

// The Ghost backdrop (our gradient behind websites) applies to web pages that
// aren't excepted, and needs force-dark so text stays readable on it.
export function backdropFor(url) {
  return settings.backdrop && /^https?:/.test(url) && !settings.darkExceptions.includes(hostOf(url));
}

// Where the pointer is in the window, so the theme cross-fade can spread from
// the menu item that was clicked; null when it's outside (e.g. keyboard use).
export function pointerInWindow() {
  if (!S.win || S.win.isDestroyed()) return null;
  const p = screen.getCursorScreenPoint();
  const b = S.win.getContentBounds();
  const x = p.x - b.x, y = p.y - b.y;
  return x >= 0 && y >= 0 && x <= b.width && y <= b.height ? { x, y } : null;
}

export function currentWallpaper() {
  let id = resolveWallpaper(settings.wallpaper);
  if (id === "image" && !wallpapers.hasImage()) id = "ghost";
  if (CUSTOM_RE.test(id) && !customGradient(id)) id = "ghost"; // deleted
  const video = id === "video" ? S.videoWall?.payload("chrome") ?? null : null; // electron/video-wallpaper.js
  if (id === "video" && !video) id = "ghost"; // none chosen, or its file is gone
  return { id, thumb: id === "image" ? wallpapers.thumbDataUrl() : null, gradient: customGradient(id), video };
}

export function wallpaperChoices() {
  return [{ id: "ghost", label: "Ghost" }, ...GRADIENTS, { id: "daily", label: "Daily (a new one each day)", preview: resolveWallpaper("daily") },
    ...(wallpapers.hasImage() ? [{ id: "image", label: "My image" }] : []),
    ...LIVE, ...settings.customGradients.map((g) => ({ id: g.id, label: g.name, gradient: g })),
    ...(S.videoWall?.choices() ?? [])]; // saved video wallpapers, "video:<id>" (electron/video-wallpaper.js)
}

// Saves a new or edited gradient and shows it. Returns its id.
export function saveGradient(spec) {
  const g = cleanGradient(spec);
  if (!g) return null;
  const i = g.id ? settings.customGradients.findIndex((x) => x.id === g.id) : -1;
  if (i >= 0) settings.customGradients[i] = g;
  else {
    g.id = `custom-${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`;
    settings.customGradients = [...settings.customGradients, g].slice(-MAX_CUSTOM);
  }
  setWallpaper(g.id, { fromNewTab: true });
  return g.id;
}

export function deleteGradient(id) {
  settings.customGradients = settings.customGradients.filter((g) => g.id !== id);
  if (settings.wallpaper === id) setWallpaper("ghost", { fromNewTab: true });
  else saveSettings();
}

// From the new-tab page itself, that page updates in place and other new-tab pages
// catch up when they're next shown, so the editor isn't reloaded away.
export function setWallpaper(id, { fromNewTab = false } = {}) {
  if (!isWallpaperId(id) || (CUSTOM_RE.test(id) && !customGradient(id))) return;
  settings.wallpaper = id;
  saveSettings();
  send("ui:wallpaper", currentWallpaper());
  // "Match wallpaper": a new accent too; re-skinning loads new-tab pages with the new hash,
  // so they don't need the plain reload below.
  if (settings.accent === "auto") applyAccent({ newTabs: !fromNewTab });
  else if (!fromNewTab) for (const t of S.tabs?.tabs.values() ?? []) if (t.wc.getURL().startsWith(NEW_TAB_URL)) t.wc.reload();
  S.videoWall?.refresh(); // ghost:// pages and the lock screen start or stop the video
}

// "Create gradient…" in the menu: a new tab with the editor open.
export function openGradientEditor() {
  S.tabs.create(`${newTabUrl()}.gradient`);
}

// GP_TEST_WALLPAPER_FILE stands in for the file dialog in tests.
export async function chooseWallpaperImage() {
  let file = process.env.GP_TEST_WALLPAPER_FILE;
  if (!file) {
    const r = await dialog.showOpenDialog(S.win, { title: "Choose a wallpaper", properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }] });
    if (r.canceled || !r.filePaths[0]) return;
    file = r.filePaths[0];
  }
  try { wallpapers.importImage(file); } catch (e) { dialog.showErrorBox("Couldn't use that image", e.message); return; }
  setWallpaper("image");
}

export function setFx(changes) {
  Object.assign(settings, changes);
  saveSettings();
  send("fx:settings", fxSettings());
}

