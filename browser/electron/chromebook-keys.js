// Chromebook top-row keys. Linux apps on a Chromebook get the top row either as key names (BrowserBack,
// BrowserRefresh, ZoomToggle…) or as F1–F10, depending on the ChromeOS keyboard setting. Either way they do
// what the icons say, as in Chrome:
//   newer keyboards (most since 2020): F1 ← Back · F2 ↻ Reload · F3 ⛶ Fullscreen · F4 ▭▭ Overview · F5 Screenshot
//   older keyboards (with a Forward key): F1 ← Back · F2 → Forward · F3 ↻ Reload · F4 ⛶ Fullscreen · F5 ▭▭ Overview
//   Overview opens the palette (it lists every tab); Shift+Reload is a hard reload.
//   F6–F10  brightness and volume: left to ChromeOS (never the browser's F6 address bar or F9 focus mode)
// Key names always work; the F-key layout is on when the browser runs on a Chromebook (settings.chromebookKeys:
// "auto" (default), "on", "off"; settings.chromebookLayout: "newer" (default) or "older").
import fs from "node:fs";

export const isChromebook = () => process.platform === "linux" && (fs.existsSync("/opt/google/cros-containers") || fs.existsSync("/dev/.cros_milestone"));

// Named keys (DOM key values), on any computer.
const NAMED = { BrowserBack: "back", BrowserForward: "forward", BrowserRefresh: "reload", BrowserHome: "home",
  ZoomToggle: "fullscreen", LaunchApplication1: "palette", LaunchApp1: "palette", LaunchMyComputer: "palette" };
// The top row as F-keys, on a Chromebook: which icon is where depends on the keyboard.
export const LAYOUTS = {
  newer: { F1: "back", F2: "reload", F3: "fullscreen", F4: "palette", F5: "screenshot" },
  older: { F1: "back", F2: "forward", F3: "reload", F4: "fullscreen", F5: "palette" },
};
const SYSTEM = new Set(["F6", "F7", "F8", "F9", "F10"]); // brightness, mute, volume

export function topRowOn(settings, chromebook = isChromebook()) {
  const m = settings?.chromebookKeys ?? "auto";
  return m === "on" || (m === "auto" && chromebook);
}

/**
 * The action for a top-row key, or undefined to fall through to the normal shortcuts. null: leave the key alone
 * (a brightness or volume key on a Chromebook). Only keys without Ctrl/Alt/Meta; Shift+Reload is a hard reload.
 */
export function topRowAction({ key, control, meta, alt, shift }, { on, layout = "newer" }) {
  const TOP_ROW = LAYOUTS[layout] ?? LAYOUTS.newer;
  if (control || meta || alt) return undefined;
  const named = NAMED[key];
  if (named) return named === "reload" && shift ? "hardReload" : named;
  if (!on) return undefined;
  if (TOP_ROW[key]) return TOP_ROW[key] === "reload" && shift ? "hardReload" : shift ? undefined : TOP_ROW[key];
  if (SYSTEM.has(key) && !shift) return null;
  return undefined;
}
