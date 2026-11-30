// The now-playing player's colours, taken from the album art. Worked out here in the main process from the image's
// own bytes, so no canvas gets tainted (CORS), and the Electron player window and the Chrome picture-in-picture page
// (electron/player-server.js, served over HTTP) get the same colours. No Electron import: createArtColors is handed
// nativeImage (tests pass a fake), and paletteFromPixels is plain arithmetic.
//   paletteFromPixels(buf, width, height, { order = "bgra" }) → { base, bgDark, bgLight, accentDark, accentLight,
//     fgDark, fgLight, neutral }   colours are "#rrggbb"; neutral: true when the art is (nearly) grey, so is the palette
//   createArtColors({ fetch, nativeImage, timeoutMs = 8000, maxBytes = 3_000_000 }) → { colorFor(url) → Promise<palette | null> }
// Readable by construction: fgDark on bgDark and fgLight on bgLight at least 7:1 (WCAG AAA body text), accentDark on
// bgDark and accentLight on bgLight at least 3:1 (WCAG's minimum for controls and large text).
import { createHash } from "node:crypto";

const TEXT = 7, ACCENT = 3; // contrast targets
const HUES = 36; // hue bins of 10° that the colours vote into
const SAMPLE = 32; // the art is shrunk to this many pixels a side before its colours are counted
const MAX_PIXELS = 4096 * 4096; // bigger images aren't decoded: a small file can unpack to gigabytes
const CACHE_MAX = 120;
const NULL_TTL_MS = 10 * 60_000; // a failed lookup is tried again after this
const UA = "Ghost-Prime Browser (desktop player)";
// nativeImage decodes only PNG and JPEG (WebP, GIF and AVIF come back empty on Linux and Windows), so ask for those.
const ACCEPT = "image/jpeg,image/png;q=0.9,image/*;q=0.5";
const DATA_URL = /^data:image\/[a-z0-9.+-]+(?:;[^,;]*)*;base64,/i;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);

// ---------- colour helpers: rgb is [r, g, b] in 0–255, hsl is [h 0–360, s 0–1, l 0–1] ----------

/** "#rrggbb" or "#rgb" → [r, g, b]. Throws on anything else. */
export function hexToRgb(hex) {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex ?? "").trim());
  if (!m) throw new TypeError(`not a hex colour: ${hex}`);
  const s = m[1].length === 3 ? [...m[1]].map((c) => c + c).join("") : m[1];
  const n = parseInt(s, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, "0")).join("")}`;

export function rgbToHsl([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min, l = (max + min) / 2;
  if (d <= 0) return [0, 0, l];
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, Math.min(1, d / (1 - Math.abs(2 * l - 1))), l];
}

/** [h, s, l] → [r, g, b], unrounded. */
export function hslToRgb([h, s, l]) {
  h = ((h % 360) + 360) % 360; s = clamp(s, 0, 1); l = clamp(l, 0, 1);
  const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}

export const hexToHsl = (hex) => rgbToHsl(hexToRgb(hex));
export const hslToHex = (hsl) => rgbToHex(hslToRgb(hsl));

/** WCAG relative luminance: 0 (black) … 1 (white). */
export function luminance(hex) {
  const [r, g, b] = hexToRgb(hex).map((v) => lin(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two hex colours: 1 … 21. */
export function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

// ---------- the palette ----------

/**
 * A palette from raw pixels, 4 bytes each. order: "bgra" (what nativeImage.toBitmap() gives: BGRA with premultiplied
 * alpha, checked on Linux with Electron 44; Skia's native order is BGRA on Windows and macOS too) or "rgba" (canvas
 * ImageData). premultiplied defaults to true for "bgra" and false for "rgba".
 * The pixels go into a 4-bit-per-channel histogram; each colour there votes for its hue by how many pixels have it
 * and how colourful it is (chroma), so greys, near-blacks and near-whites barely vote and a small colourful area beats
 * a big grey one. base is the average colour of the winning hue. If under ~1% of the picture is clearly colourful,
 * the palette is neutral (greys).
 */
export function paletteFromPixels(buf, width, height, { order = "bgra", premultiplied } = {}) {
  const ord = String(order).toLowerCase();
  if (ord !== "bgra" && ord !== "rgba") throw new TypeError(`paletteFromPixels: order is "bgra" or "rgba", not ${order}`);
  const pre = premultiplied ?? ord === "bgra";
  const R = ord === "rgba" ? 0 : 2, B = 2 - R;
  const px = buf ?? [];
  const avail = Math.floor(px.length / 4);
  const n = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? Math.min(width * height, avail) : avail;

  const cells = new Float64Array(4096 * 4); // per histogram cell: weight, then the r, g, b sums
  let total = 0;
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const a = px[o + 3];
    if (!(a >= 16)) continue; // (nearly) transparent
    let r = px[o + R], g = px[o + 1], b = px[o + B];
    if (pre && a < 255) { const k = 255 / a; r = Math.min(255, r * k); g = Math.min(255, g * k); b = Math.min(255, b * k); }
    const w = a / 255, c = (((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)) * 4;
    cells[c] += w; cells[c + 1] += r * w; cells[c + 2] += g * w; cells[c + 3] += b * w;
    total += w;
  }

  const votes = new Float64Array(HUES), sums = new Float64Array(HUES * 3);
  let colourful = 0;
  for (let c = 0; c < cells.length; c += 4) {
    const w = cells[c];
    if (!w) continue;
    const rgb = [cells[c + 1] / w, cells[c + 2] / w, cells[c + 3] / w];
    const [h, , l] = rgbToHsl(rgb);
    const chroma = (Math.max(...rgb) - Math.min(...rgb)) / 255;
    // Colourful (ignoring the faint tint JPEG noise gives greys) and not lost in the shadows or highlights.
    const score = w * chroma * smooth(0.05, 0.18, chroma) * smooth(0.04, 0.25, l) * (1 - smooth(0.8, 0.97, l));
    if (!(score > 0)) continue;
    const bin = Math.floor(h / (360 / HUES)) % HUES;
    votes[bin] += score;
    for (let k = 0; k < 3; k++) sums[bin * 3 + k] += rgb[k] * score;
    colourful += score;
  }
  if (!total || colourful < total * 0.01) return derive(0, 0, 0.5, true);

  // The winning hue counts half of each neighbour's votes, so a colour split across two bins still wins.
  let best = 0, bestVote = -1;
  for (let i = 0; i < HUES; i++) {
    const v = votes[i] + 0.5 * (votes[(i + 1) % HUES] + votes[(i + HUES - 1) % HUES]);
    if (v > bestVote) { bestVote = v; best = i; }
  }
  const mix = [0, 0, 0];
  let weight = 0;
  for (const j of [best - 1, best, best + 1]) {
    const k = (j + HUES) % HUES;
    for (let m = 0; m < 3; m++) mix[m] += sums[k * 3 + m];
    weight += votes[k];
  }
  const base = rgbToHex(mix.map((v) => v / weight));
  const [h, s, l] = hexToHsl(base);
  return derive(h, s, l, false, base);
}

// Steps the lightness from l until ok(hex) holds (or it reaches black or white).
function walk(h, s, l, step, ok) {
  for (let i = 0; ; i++) {
    const hex = hslToHex([h, s, l]);
    if (ok(hex) || l <= 0 || l >= 1 || i > 100) return hex;
    l = clamp(l + step, 0, 1);
  }
}

// Both themes' colours from one hue, saturation and lightness (neutral: all grey).
function derive(h, s, l, neutral, base = hslToHex([h, s, l])) {
  const fgDark = hslToHex([h, Math.min(s, 0.2), 0.955]);
  const fgLight = hslToHex([h, Math.min(s, 0.16), 0.1]);
  // Night: the hue, deep (a little lighter for lighter art); Day: the hue, pale. Saturation stays modest for the text.
  const bgS = Math.min(s, 0.45);
  const bgDark = walk(h, bgS, 0.16 + 0.06 * clamp((l - 0.2) / 0.6, 0, 1), -0.01, (c) => contrast(c, fgDark) >= TEXT);
  const bgLight = walk(h, bgS, 0.94, 0.01, (c) => contrast(c, fgLight) >= TEXT);
  // Accents: a vivid version of the colour, lightened on Night and darkened on Day until it stands out.
  const vivid = (cap) => (neutral ? 0 : clamp(Math.max(s, 0.55), 0, cap));
  const accentDark = walk(h, vivid(0.85), neutral ? 0.72 : clamp(l, 0.5, 0.65), 0.01, (c) => contrast(c, bgDark) >= ACCENT);
  const accentLight = walk(h, vivid(0.9), neutral ? 0.4 : clamp(l, 0.35, 0.5), -0.01, (c) => contrast(c, bgLight) >= ACCENT);
  return { base, bgDark, bgLight, accentDark, accentLight, fgDark, fgLight, neutral };
}

// ---------- from a URL ----------

/** { type, width, height } from a PNG or JPEG header, else null. Only these two are decoded, and only once their size is known. */
export function imageSize(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a && b.toString("latin1", 12, 16) === "IHDR") {
    return { type: "png", width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  }
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
  // JPEG: walk the segments to the frame header (SOFn), which holds the size.
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; } // fill byte
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd8)) { i += 2; continue; } // markers without a length
    if (m === 0xd9 || m === 0xda) return null; // end of image, or image data before any frame header
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { type: "jpeg", width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
    const len = b.readUInt16BE(i + 2);
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

// The body as a Buffer, or null once it passes max bytes (the rest isn't downloaded).
async function readCapped(res, max) {
  if (!res.body?.getReader) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length <= max ? buf : null;
  }
  const reader = res.body.getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(parts, size);
}

/**
 * Album-art palettes by URL: https:/http: URLs and data:image (base64) URLs; anything else is null.
 * The download is time-limited (timeoutMs) and size-limited (maxBytes), must say it is an image, must be a PNG or
 * JPEG of at most 4096×4096, and is decoded by nativeImage, shrunk to 32×32 and read with toBitmap().
 * Results are kept per URL (the 120 most recently used); a lookup in flight is shared; a failure (null) is kept for
 * 10 minutes only, then tried again. colorFor never throws or rejects: anything that goes wrong is null.
 * now: the clock, for tests.
 */
export function createArtColors({ fetch = globalThis.fetch, nativeImage, timeoutMs = 8000, maxBytes = 3_000_000, now = Date.now } = {}) {
  if (typeof nativeImage?.createFromBuffer !== "function") throw new TypeError("createArtColors needs Electron's nativeImage");
  if (typeof fetch !== "function") throw new TypeError("createArtColors needs fetch");
  const cache = new Map(); // key → { promise, until }, least recently used first

  const drop = (res) => { try { res?.body?.cancel?.().catch(() => {}); } catch {} };

  async function download(url, signal) {
    const res = await fetch(url, { signal, credentials: "omit", redirect: "follow", headers: { accept: ACCEPT, "user-agent": UA } });
    const type = String(res?.headers?.get?.("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const declared = Number(res?.headers?.get?.("content-length") ?? NaN);
    if (!res?.ok || !type.startsWith("image/") || declared > maxBytes) { drop(res); return null; }
    return readCapped(res, maxBytes);
  }

  function fromDataUrl(url) {
    const body = url.slice(url.indexOf(",") + 1);
    if (body.length > (maxBytes / 3) * 4 + 4) return null;
    const buf = Buffer.from(body, "base64");
    return buf.length <= maxBytes ? buf : null;
  }

  function decode(bytes) {
    const size = imageSize(bytes);
    if (!size?.width || !size.height || size.width * size.height > MAX_PIXELS) return null;
    let img = nativeImage.createFromBuffer(bytes);
    if (!img || img.isEmpty()) return null;
    let { width, height } = img.getSize();
    if (!width || !height) return null;
    if (width > SAMPLE || height > SAMPLE) {
      img = img.resize({ width: SAMPLE, height: SAMPLE, quality: "good" });
      ({ width, height } = img.getSize());
    }
    const px = img.toBitmap(); // BGRA, premultiplied: paletteFromPixels' default
    return px?.length >= 4 ? Object.freeze(paletteFromPixels(px, width, height)) : null;
  }

  async function lookup(url, signal) {
    const bytes = url.startsWith("data:") ? fromDataUrl(url) : await download(url, signal);
    return bytes?.length ? decode(bytes) : null;
  }

  // Resolves null if the work takes longer than timeoutMs (and aborts its download). The timer isn't unref'd, so the
  // promise settles even when nothing else keeps the process alive.
  function timed(work) {
    const ctl = new AbortController();
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => { ctl.abort(); resolve(null); }, timeoutMs); });
    return Promise.race([Promise.resolve().then(() => work(ctl.signal)), late]).finally(() => clearTimeout(timer));
  }

  // The cache key, or null for a URL this won't load. Data URLs are keyed by a hash, not kept whole.
  function keyFor(url) {
    if (typeof url !== "string") return null;
    if (/^data:/i.test(url)) {
      if (!DATA_URL.test(url.slice(0, 256)) || url.length > (maxBytes / 3) * 4 + 512) return null;
      return `data:${createHash("sha256").update(url).digest("base64url")}`;
    }
    if (url.length > 4096 || !/^https?:\/\//i.test(url)) return null;
    try { new URL(url); } catch { return null; }
    return url;
  }

  function colorFor(url) {
    try {
      const key = keyFor(url);
      if (!key) return Promise.resolve(null);
      const hit = cache.get(key);
      cache.delete(key);
      if (hit && hit.until > now()) { cache.set(key, hit); return hit.promise; }
      const entry = { until: Infinity, promise: null };
      entry.promise = timed((signal) => lookup(url, signal)).catch(() => null).then((p) => {
        if (!p) entry.until = now() + NULL_TTL_MS;
        return p ?? null;
      }).catch(() => null);
      cache.set(key, entry);
      while (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      return entry.promise;
    } catch {
      return Promise.resolve(null);
    }
  }

  return { colorFor };
}
