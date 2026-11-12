import { nativeImage } from "electron";
import fs from "node:fs";
import path from "node:path";

// Wallpapers for the new-tab page and, dimmed, behind the window chrome.
// Built-ins are pure CSS (ui/fx-wallpaper.css); a chosen image is re-encoded
// into the app's data folder, so pages only ever see ghost://newtab/wallpaper,
// never a path on disk.

export const GRADIENTS = [
  { id: "ember", label: "Ember" },
  { id: "midnight", label: "Midnight" },
  { id: "rose", label: "Rose" },
  { id: "ocean", label: "Ocean" },
  { id: "dusk", label: "Dusk" },
];
// Animated scenes drawn on a canvas (ui/fx-live.js). Not part of "daily".
export const LIVE = [
  { id: "live-drift", label: "Drift (live, calm)" },
  { id: "live-hills", label: "Kigali Hills (live)" },
  { id: "live-stars", label: "Starfield (live)" },
  { id: "live-embers", label: "Embers (live)" },
  { id: "live-rain", label: "Rain on Glass (live)" },
];
// "video": the chosen video wallpaper (electron/video-wallpaper.js, settings.videoWall.id).
const IDS = new Set(["ghost", "daily", "image", "video", ...GRADIENTS.map((g) => g.id), ...LIVE.map((g) => g.id)]);

// Gradients the user designs (new-tab page → Customize → New gradient), kept in
// settings.customGradients and drawn by ui/fx-gradient.js.
export const CUSTOM_RE = /^custom-[a-z0-9]{6,12}$/;
export const MAX_CUSTOM = 12;
const STYLES = ["aurora", "mesh", "linear", "radial"];

export const isWallpaperId = (id) => IDS.has(id) || CUSTOM_RE.test(id ?? "");

/** A safe copy of a gradient from the page, or null: only known styles, #rrggbb colours and bounded numbers. */
export function cleanGradient(g) {
  if (!g || typeof g !== "object") return null;
  const colors = (Array.isArray(g.colors) ? g.colors : []).filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 4).map((c) => c.toLowerCase());
  if (colors.length < 2) return null;
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : d);
  return {
    id: CUSTOM_RE.test(g.id ?? "") ? g.id : null,
    name: String(g.name ?? "").replace(/[\p{C}]/gu, "").trim().slice(0, 30) || "My gradient",
    style: STYLES.includes(g.style) ? g.style : "aurora",
    colors,
    angle: Math.round(num(g.angle, 0, 360, 135)),
    intensity: Math.round(num(g.intensity, 0.3, 1, 0.85) * 100) / 100,
    motion: g.motion !== false,
  };
}

/** What actually shows today: "daily" picks a gradient by the local date. */
export function resolveWallpaper(id, date = new Date()) {
  if (id === "daily") {
    const day = Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000);
    return GRADIENTS[day % GRADIENTS.length].id;
  }
  return isWallpaperId(id) ? id : "ghost";
}

export class Wallpapers {
  constructor(dir) {
    this.dir = path.join(dir, "wallpaper");
    this.file = path.join(this.dir, "wallpaper.jpg");
    this.thumb = null; // small data URL for the window chrome, made on demand
  }

  hasImage() {
    return fs.existsSync(this.file);
  }

  version() {
    try { return Math.round(fs.statSync(this.file).mtimeMs); } catch { return 0; }
  }

  /** Copies the picked image in as a JPEG no wider than 2560px. Throws if it can't be read. */
  importImage(source) {
    const img = nativeImage.createFromPath(source);
    if (img.isEmpty()) throw new Error("That file isn't an image Ghost-Prime can read (use PNG or JPEG).");
    const { width } = img.getSize();
    const scaled = width > 2560 ? img.resize({ width: 2560, quality: "best" }) : img;
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.file, scaled.toJPEG(88));
    this.thumb = null;
  }

  /** A small, cheap copy for the chrome background: it's blurred there anyway. */
  thumbDataUrl() {
    if (this.thumb || !this.hasImage()) return this.thumb;
    const img = nativeImage.createFromPath(this.file);
    if (img.isEmpty()) return null;
    this.thumb = `data:image/jpeg;base64,${img.resize({ width: 480, quality: "good" }).toJPEG(70).toString("base64")}`;
    return this.thumb;
  }

  imageBytes() {
    try { return fs.readFileSync(this.file); } catch { return null; }
  }
}
