import { nativeImage } from "electron";
import "../ui/accent-palette.js"; // defines globalThis.gpAccentPalette (shared with the new-tab page)

// "Match wallpaper" (app menu → Accent colour): the accent follows the wallpaper.
// Images and the user's own gradients give a free colour, turned into tokens by
// ui/accent-palette.js; built-in and live wallpapers map to the named accent that
// was designed for their mood.

const palette = globalThis.gpAccentPalette;
const { toOklch, hexToRgb, rgbToOklab } = palette;

// Built-ins and live scenes → the hand-tuned accent that suits them.
export const WALLPAPER_ACCENT = {
  ghost: "crimson", ember: "amber", midnight: "violet", rose: "rose", ocean: "cyan", dusk: "violet",
  "live-drift": "sage", "live-hills": "amber", "live-stars": "violet", "live-embers": "amber", "live-rain": "cyan",
};

/** The most saturated colour of a custom gradient, or null if they're all grey. */
export function gradientColour(gradient) {
  const colours = (gradient?.colors ?? []).filter((c) => /^#[0-9a-f]{6}$/i.test(c));
  let best = null;
  for (const c of colours) {
    const { C } = toOklch(hexToRgb(c));
    if (!best || C > best.C) best = { c, C };
  }
  return best && best.C >= 0.035 ? best.c : null;
}

/**
 * A vivid dominant colour of an image file, or null. The image is shrunk to ~64px
 * and its pixels voted into hue buckets weighted by chroma, so a small bright
 * subject can beat a large dull sky, but greys, near-blacks and blown highlights
 * don't vote at all.
 */
export function imageColour(file) {
  const img = nativeImage.createFromPath(file);
  if (img.isEmpty()) return null;
  const small = img.resize({ width: 64, quality: "good" });
  const { width, height } = small.getSize();
  const px = small.toBitmap(); // BGRA on every platform Electron supports
  const BINS = 36;
  const weight = new Float64Array(BINS);
  const sums = Array.from({ length: BINS }, () => [0, 0, 0]);
  for (let i = 0; i + 3 < px.length && i < width * height * 4; i += 4) {
    const rgb = [px[i + 2], px[i + 1], px[i]];
    const [L, a, b] = rgbToOklab(rgb);
    const C = Math.hypot(a, b);
    if (C < 0.05 || L < 0.22 || L > 0.94) continue;
    // Favour mid lightness: that's where a colour reads as itself.
    const w = C * C * (1 - Math.abs(L - 0.62));
    const bin = Math.floor((((Math.atan2(b, a) * 180) / Math.PI + 360) % 360) / (360 / BINS)) % BINS;
    weight[bin] += w;
    sums[bin][0] += L * w; sums[bin][1] += a * w; sums[bin][2] += b * w;
  }
  // Smooth over neighbouring buckets so a hue split across a boundary still wins.
  let best = -1, bestW = 0;
  for (let i = 0; i < BINS; i++) {
    const w = weight[(i + BINS - 1) % BINS] * 0.5 + weight[i] + weight[(i + 1) % BINS] * 0.5;
    if (w > bestW) { bestW = w; best = i; }
  }
  // Too little colour in the whole picture (a black-and-white photo): no match.
  if (best < 0 || bestW < width * height * 0.0004) return null;
  const acc = [0, 0, 0];
  let total = 0;
  for (const j of [best - 1, best, best + 1]) {
    const k = (j + BINS) % BINS;
    for (let n = 0; n < 3; n++) acc[n] += sums[k][n];
    total += weight[k];
  }
  const [L, a, b] = acc.map((v) => v / total);
  // Back to sRGB through the palette's gamut-aware OKLCH helper.
  return palette.oklch(L, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360);
}

/**
 * The accent for a wallpaper: { name } for a named accent, or
 * { name: "custom", hex, vars, pointer } for a derived one.
 * wallpaper: { id, gradient } as main.js currentWallpaper() returns it.
 */
export function accentForWallpaper(wallpaper, { imageFile } = {}) {
  const id = wallpaper?.id ?? "ghost";
  let hex = null;
  if (id === "image" && imageFile) {
    try { hex = imageColour(imageFile); } catch { hex = null; }
  } else if (wallpaper?.gradient) hex = gradientColour(wallpaper.gradient);
  else return { name: WALLPAPER_ACCENT[id] ?? "crimson" };
  const p = hex && palette(hex);
  return p ? { name: "custom", hex: p.hex, vars: p.vars, pointer: p.pointer } : { name: "crimson" };
}
