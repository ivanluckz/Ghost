// Album-art colours for the now-playing player (electron/art-color.js): palettes from synthetic pixels, then
// createArtColors with a fake fetch and a fake nativeImage (no Electron, no network).   node test/art-color.js
import assert from "node:assert/strict";
import { paletteFromPixels, createArtColors, contrast, hexToHsl, hexToRgb, hslToHex, rgbToHex, rgbToHsl, imageSize } from "../electron/art-color.js";

// ---------- helpers ----------
const HEX = /^#[0-9a-f]{6}$/;
const hueOff = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
let seed = 7; // mulberry32: the same "random" colours every run
const rand = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
// An image as BGRA bytes (what nativeImage.toBitmap gives), painted by fn(x, y) → [r, g, b, a?].
function image(w, h, fn) {
  const buf = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const [r, g, b, a = 255] = fn(x, y); buf.set([b, g, r, a], (y * w + x) * 4); }
  return buf;
}
const solid = (rgb, w = 32, h = 32) => image(w, h, () => rgb);
function targets(p, label) {
  for (const k of ["base", "bgDark", "bgLight", "accentDark", "accentLight", "fgDark", "fgLight"]) assert.match(p[k], HEX, `${label}: ${k} is #rrggbb`);
  assert.equal(typeof p.neutral, "boolean", `${label}: neutral`);
  assert.ok(contrast(p.fgDark, p.bgDark) >= 7, `${label}: text on Night ${contrast(p.fgDark, p.bgDark).toFixed(2)}`);
  assert.ok(contrast(p.fgLight, p.bgLight) >= 7, `${label}: text on Day ${contrast(p.fgLight, p.bgLight).toFixed(2)}`);
  assert.ok(contrast(p.accentDark, p.bgDark) >= 3, `${label}: accent on Night ${contrast(p.accentDark, p.bgDark).toFixed(2)}`);
  assert.ok(contrast(p.accentLight, p.bgLight) >= 3, `${label}: accent on Day ${contrast(p.accentLight, p.bgLight).toFixed(2)}`);
  const [, sd, ld] = hexToHsl(p.bgDark), [, sl, ll] = hexToHsl(p.bgLight);
  assert.ok(ld >= 0.1 && ld <= 0.23 && sd <= 0.47, `${label}: bgDark deep and modest ${p.bgDark}`);
  assert.ok(ll >= 0.92 && ll <= 0.99 && sl <= 0.5, `${label}: bgLight pale ${p.bgLight}`);
  assert.ok(hexToHsl(p.fgDark)[2] > 0.9 && hexToHsl(p.fgLight)[2] < 0.15, `${label}: text near white / near black`);
}

// ---------- colour helpers ----------
assert.equal(contrast("#ffffff", "#000000").toFixed(1), "21.0");
assert.equal(contrast("#777777", "#777777"), 1);
assert.equal(contrast("#1db954", "#000000"), contrast("#000000", "#1db954"), "order doesn't matter");
assert.deepEqual(hexToRgb("#f5f1f1"), [245, 241, 241]);
assert.deepEqual(hexToRgb("#abc"), [170, 187, 204]);
assert.throws(() => hexToRgb("red"), TypeError);
assert.deepEqual(hexToHsl("#ff0000"), [0, 1, 0.5]);
assert.equal(hslToHex([120, 1, 0.25]), "#008000");
assert.equal(hslToHex([-120, 1, 0.5]), hslToHex([240, 1, 0.5]), "hue wraps");
for (let i = 0; i < 200; i++) {
  const rgb = [rand() * 255, rand() * 255, rand() * 255].map(Math.round);
  assert.equal(hslToHex(rgbToHsl(rgb)), rgbToHex(rgb), "rgb → hsl → rgb round trip");
}

// ---------- paletteFromPixels ----------
// Solid red: a red palette, readable in both themes.
const red = paletteFromPixels(solid([215, 25, 35]), 32, 32);
targets(red, "red");
assert.equal(red.neutral, false);
assert.equal(red.base, "#d71923", "a solid image's base is its colour");
for (const k of ["base", "bgDark", "bgLight", "accentDark", "accentLight"]) assert.ok(hueOff(hexToHsl(red[k])[0], 357) <= 8, `red: ${k} is reddish (${red[k]})`);
assert.ok(hexToHsl(red.accentDark)[1] >= 0.6, "red: the accent is vivid");

// Mostly grey (and some dark grey) with a small blue area: the colourful part wins.
const blue = [35, 95, 215];
const greyBlue = paletteFromPixels(image(32, 32, (x, y) => (x >= 26 && y >= 26 ? blue : x < 10 ? [60, 60, 60] : [140, 140, 140])), 32, 32);
targets(greyBlue, "grey + blue");
assert.equal(greyBlue.neutral, false, "36 of 1024 pixels of colour are enough");
assert.ok(hueOff(hexToHsl(greyBlue.base)[0], hexToHsl(rgbToHex(blue))[0]) <= 6, `grey + blue: base is blue (${greyBlue.base})`);

// Pure greyscale, black and white, and grey with JPEG-like colour noise: neutral (grey) palettes.
for (const [label, buf] of [
  ["greyscale", image(32, 32, (x, y) => { const v = (x * 8 + y * 3) % 256; return [v, v, v]; })],
  ["black/white", image(32, 32, (x, y) => ((x >> 2) + (y >> 2)) % 2 ? [255, 255, 255] : [0, 0, 0])],
  ["noisy grey", image(32, 32, (x) => [100 + x * 3, 100 + x * 3, 100 + x * 3].map((v) => v + Math.round(rand() * 8 - 4)))],
  ["black", solid([0, 0, 0])],
  ["white", solid([255, 255, 255])],
  ["warm grey", image(32, 32, (x) => [120 + x, 112 + x, 104 + x])], // a faint tint, as in a toned black-and-white photo
  ["a speck of colour", image(32, 32, (x, y) => (x < 2 && y < 2 ? [230, 30, 40] : [(x * 9) % 256, (x * 9) % 256, (x * 9) % 256]))], // 4 of 1024 pixels
]) {
  const p = paletteFromPixels(buf, 32, 32);
  targets(p, label);
  assert.equal(p.neutral, true, `${label}: neutral`);
  for (const k of ["base", "bgDark", "bgLight", "accentDark", "accentLight", "fgDark", "fgLight"]) assert.ok(hexToHsl(p[k])[1] <= 0.02, `${label}: ${k} is grey (${p[k]})`);
}

// When two colours are about as colourful, the one with more pixels is the base.
const twoTone = paletteFromPixels(image(32, 32, (x) => (x < 20 ? [230, 120, 30] : [20, 160, 150])), 32, 32);
assert.ok(hueOff(hexToHsl(twoTone.base)[0], 28) <= 6, `two tone: orange has more pixels (${twoTone.base})`);

// 20 random colours as solid images, and 20 random busy images: always readable.
for (let i = 0; i < 20; i++) {
  const hex = hslToHex([rand() * 360, rand(), 0.05 + rand() * 0.9]);
  const p = paletteFromPixels(solid(hexToRgb(hex)), 32, 32);
  targets(p, `random ${hex}`);
  const [, , l] = hexToHsl(hex), chroma = Math.max(...hexToRgb(hex)) - Math.min(...hexToRgb(hex));
  if (!p.neutral) assert.equal(p.base, hex, `random ${hex}: base is the colour`);
  else assert.ok(chroma < 30 || l < 0.1 || l > 0.92, `random ${hex}: only near-greys, near-blacks and near-whites are neutral`);
}
for (let i = 0; i < 20; i++) {
  const spots = Array.from({ length: 4 }, () => [rand() * 255, rand() * 255, rand() * 255].map(Math.round));
  const p = paletteFromPixels(image(32, 32, (x, y) => spots[((x >> 3) + (y >> 4)) % 4].map((v) => Math.min(255, Math.max(0, v + Math.round(rand() * 30 - 15))))), 32, 32);
  targets(p, `busy ${i}`);
}

// Byte order and alpha.
const rgbaBuf = Buffer.alloc(32 * 32 * 4);
for (let i = 0; i < 32 * 32; i++) rgbaBuf.set([215, 25, 35, 255], i * 4);
assert.deepEqual(paletteFromPixels(rgbaBuf, 32, 32, { order: "rgba" }), red, "RGBA in, same palette");
assert.notEqual(paletteFromPixels(rgbaBuf, 32, 32).base, red.base, "read as BGRA it's another colour");
assert.throws(() => paletteFromPixels(rgbaBuf, 32, 32, { order: "argb" }), TypeError);
// toBitmap's alpha is premultiplied: half-transparent pure red arrives as [b 0, g 0, r 128, a 128].
const halfRed = Buffer.alloc(16 * 4);
for (let i = 0; i < 16; i++) halfRed.set([0, 0, 128, 128], i * 4);
assert.equal(paletteFromPixels(halfRed, 4, 4).base, "#ff0000", "BGRA is un-premultiplied");
assert.equal(paletteFromPixels(halfRed, 4, 4, { premultiplied: false }).base, "#800000");
// Transparent pixels don't count, whatever colour bytes they hold.
const clearGreen = image(32, 32, (x, y) => (x < 8 && y < 8 ? blue : [0, 255, 0, 0]));
assert.ok(hueOff(hexToHsl(paletteFromPixels(clearGreen, 32, 32).base)[0], hexToHsl(rgbToHex(blue))[0]) <= 6, "transparent green ignored");
// Odd input never breaks it: a neutral palette.
assert.equal(paletteFromPixels(Buffer.alloc(0), 0, 0).neutral, true);
assert.equal(paletteFromPixels(null, 10, 10).neutral, true);
assert.equal(paletteFromPixels(solid([215, 25, 35], 4, 4), 100, 100).base, red.base, "a short buffer: the pixels it has");
assert.equal(paletteFromPixels([35, 25, 215, 255], 1, 1).base, red.base, "a plain array works too");

// ---------- imageSize ----------
function fakePng(w, h, rgb = [215, 25, 35]) { // a PNG signature and IHDR, then the colour the fake decoder paints
  const b = Buffer.alloc(33 + 3);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); b.set([8, 6, 0, 0, 0], 24); b.set(rgb, 33);
  return b;
}
const jpeg = (w, h, sof = 0xc0) => Buffer.from([0xff, 0xd8, // start of image
  0xff, 0xe0, 0, 16, ...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0, // APP0
  0xff, 0xff, 0xdb, 0, 4, 0, 0, // a fill byte, then a (tiny) quantisation table
  0xff, sof, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, // frame header
  0xff, 0xd9]);
assert.deepEqual(imageSize(fakePng(640, 480)), { type: "png", width: 640, height: 480 });
assert.deepEqual(imageSize(new Uint8Array(fakePng(10, 20))), { type: "png", width: 10, height: 20 }, "a Uint8Array works too");
assert.deepEqual(imageSize(jpeg(300, 200)), { type: "jpeg", width: 300, height: 200 }, "baseline JPEG, with a fill byte before a marker");
assert.deepEqual(imageSize(jpeg(1280, 720, 0xc2)), { type: "jpeg", width: 1280, height: 720 }, "progressive JPEG");
assert.equal(imageSize(Buffer.from("RIFF....WEBPVP8 ")), null, "WebP isn't decoded");
assert.equal(imageSize(Buffer.from("<html>not an image</html>")), null);
assert.equal(imageSize(Buffer.from([0xff, 0xd8, 0xff, 0xda, 0, 2, 0, 0, 0, 0, 0, 0])), null, "no frame header before the data");

// ---------- createArtColors (fake fetch, fake nativeImage) ----------
const made = []; // every createFromBuffer call
const resized = [];
function fakeImage(w, h, rgb, empty = false) {
  return {
    isEmpty: () => empty,
    getSize: () => ({ width: w, height: h }),
    resize: (o) => { resized.push(o); return fakeImage(o.width ?? w, o.height ?? h, rgb); },
    toBitmap: () => solid(rgb, w, h),
  };
}
const nativeImage = {
  createFromBuffer(buf) {
    made.push(buf.length);
    if (buf[33] === 1) throw new Error("decoder crashed");
    const size = imageSize(buf);
    return fakeImage(size.width, size.height, [...buf.subarray(33, 36)], buf[34] === 2);
  },
};
const png = (body, extra = {}) => new Response(body, { status: 200, headers: { "content-type": "image/png", ...extra } });
const asked = [];
const routes = new Map();
const fetch = async (url, opts) => { asked.push({ url, opts }); const r = routes.get(url); if (!r) throw new Error("offline"); return typeof r === "function" ? r(opts) : r; };
let clock = 1_000_000;
const art = createArtColors({ fetch, nativeImage, now: () => clock, maxBytes: 5000 });
const count = (url) => asked.filter((a) => a.url === url).length;

// A download, decoded, shrunk to 32×32 and turned into a palette; cached after that.
routes.set("https://i.scdn.co/image/red", () => png(fakePng(640, 640)));
const p1 = await art.colorFor("https://i.scdn.co/image/red");
assert.deepEqual(p1, red, "the same palette as from the pixels");
assert.deepEqual(resized.at(-1), { width: 32, height: 32, quality: "good" }, "shrunk to 32×32 first");
assert.ok(asked[0].opts.signal instanceof AbortSignal && asked[0].opts.credentials === "omit" && /image\/jpeg/.test(asked[0].opts.headers.accept), "fetched with a timeout signal, no cookies, asking for JPEG/PNG");
assert.equal(await art.colorFor("https://i.scdn.co/image/red"), p1, "cached: the same object");
assert.equal(count("https://i.scdn.co/image/red"), 1, "cached: fetched once");
assert.ok(Object.isFrozen(p1), "a shared palette can't be changed by one caller");
// Small art isn't resized.
routes.set("https://x.test/small.png", () => png(fakePng(16, 16, [35, 95, 215])));
const before = resized.length;
assert.ok(hueOff(hexToHsl((await art.colorFor("https://x.test/small.png")).base)[0], 220) <= 6, "16×16 art: blue");
assert.equal(resized.length, before, "16×16 art: no resize");

// Two asks while the first is in flight: one download, both get it.
let release;
routes.set("https://x.test/slow.png", () => new Promise((r) => { release = () => r(png(fakePng(64, 64, [35, 95, 215]))); }));
const [s1, s2] = [art.colorFor("https://x.test/slow.png"), art.colorFor("https://x.test/slow.png")];
await new Promise((r) => setTimeout(r, 10));
release();
const [r1, r2] = await Promise.all([s1, s2]);
assert.ok(r1 && r1 === r2, "in flight: shared");
assert.equal(count("https://x.test/slow.png"), 1, "in flight: one download");

// Not an image, an HTTP error, too big (declared, or streamed past the cap): null, nothing decoded.
const madeBefore = made.length;
routes.set("https://x.test/page", () => new Response("<html></html>", { headers: { "content-type": "text/html" } }));
routes.set("https://x.test/missing.png", () => new Response(fakePng(64, 64), { status: 404, headers: { "content-type": "image/png" } }));
let pulled = 0;
const stream = () => new ReadableStream({ pull(c) { pulled++; if (pulled > 100) c.close(); else c.enqueue(new Uint8Array(100)); } });
routes.set("https://x.test/declared-big.png", () => { pulled = 0; return png(stream(), { "content-length": "10000" }); });
assert.equal(await art.colorFor("https://x.test/page"), null, "text/html: null");
const pngStream = () => new ReadableStream({ pull(c) { pulled++; if (pulled === 1) c.enqueue(new Uint8Array(fakePng(64, 64))); else c.close(); } });
routes.set("https://x.test/png-as-html", () => { pulled = 0; return new Response(pngStream(), { headers: { "content-type": "text/html; charset=utf-8" } }); });
routes.set("https://x.test/png-untyped", () => new Response(fakePng(64, 64)));
assert.equal(await art.colorFor("https://x.test/png-as-html"), null, "served as text/html: null, whatever the bytes");
assert.ok(pulled <= 1, `not an image: body not read (${pulled} chunks)`);
assert.equal(await art.colorFor("https://x.test/png-untyped"), null, "no content-type: null");
assert.equal(await art.colorFor("https://x.test/missing.png"), null, "404: null");
assert.equal(await art.colorFor("https://x.test/declared-big.png"), null, "Content-Length over the cap: null");
assert.ok(pulled <= 1, `declared too big: body not read (${pulled} chunks)`);
routes.set("https://x.test/streamed-big.png", () => { pulled = 0; return png(stream()); });
assert.equal(await art.colorFor("https://x.test/streamed-big.png"), null, "streamed past the cap: null");
assert.ok(pulled > 40 && pulled < 60, `streamed: stopped at the cap (${pulled} chunks of 100 bytes, cap 5000)`);
routes.set("https://x.test/plain.png", () => ({ ok: true, headers: new Headers({ "content-type": "image/png" }), arrayBuffer: async () => new Uint8Array(6000).buffer }));
assert.equal(await art.colorFor("https://x.test/plain.png"), null, "a body without a stream is capped too");
// Not a PNG or JPEG, too many pixels, an empty decode, a decoder that throws: null.
routes.set("https://x.test/a.webp", () => new Response(Buffer.from("RIFF\0\0\0\0WEBPVP8 ....."), { headers: { "content-type": "image/webp" } }));
routes.set("https://x.test/bomb.png", () => png(fakePng(4097, 4096)));
assert.equal(await art.colorFor("https://x.test/a.webp"), null, "WebP: null");
assert.equal(await art.colorFor("https://x.test/bomb.png"), null, "over 4096×4096: null");
assert.equal(made.length, madeBefore, "none of those reached the decoder");
routes.set("https://x.test/max.png", () => png(fakePng(4096, 4096)));
assert.ok(await art.colorFor("https://x.test/max.png"), "4096×4096 is fine");
routes.set("https://x.test/empty.png", () => png(fakePng(64, 64, [9, 2, 9])));
routes.set("https://x.test/crash.png", () => png(fakePng(64, 64, [1, 1, 1])));
assert.equal(await art.colorFor("https://x.test/empty.png"), null, "empty image: null");
assert.equal(await art.colorFor("https://x.test/crash.png"), null, "decoder throws: null");

// Only http(s) and data:image URLs; nothing is fetched for the rest.
const n = asked.length;
for (const bad of ["file:///etc/hosts", "blob:https://x.test/1", "javascript:alert(1)", "ftp://x.test/a.png", "", "   ", null, undefined, 42, {}, "data:text/html;base64,PGh0bWw+", `https://x.test/${"a".repeat(5000)}`]) {
  assert.equal(await art.colorFor(bad), null, `refused: ${String(bad).slice(0, 40)}`);
}
assert.equal(asked.length, n, "nothing fetched for refused URLs");
const dataUrl = `data:image/png;base64,${fakePng(64, 64, [35, 95, 215]).toString("base64")}`;
const fromData = await art.colorFor(dataUrl);
assert.ok(hueOff(hexToHsl(fromData.base)[0], 220) <= 6, "data:image URL decoded without a download");
assert.equal(asked.length, n, "data: URL: nothing fetched");
const bigPng = Buffer.concat([fakePng(64, 64), Buffer.alloc(5100)]); // a valid header, 5136 bytes in all (cap 5000)
assert.equal(await art.colorFor(`data:image/png;base64,${bigPng.toString("base64")}`), null, "data: URL over the cap: null");
assert.ok(await art.colorFor(`data:image/png;base64,${bigPng.subarray(0, 4900).toString("base64")}`), "just under the cap: fine");

// A failure is remembered for 10 minutes, then tried again.
routes.delete("https://x.test/later.png");
assert.equal(await art.colorFor("https://x.test/later.png"), null, "offline: null");
routes.set("https://x.test/later.png", () => png(fakePng(64, 64)));
assert.equal(await art.colorFor("https://x.test/later.png"), null, "still null within 10 minutes");
clock += 9 * 60_000;
assert.equal(await art.colorFor("https://x.test/later.png"), null, "still null at 9 minutes");
assert.equal(count("https://x.test/later.png"), 1, "not retried within 10 minutes");
clock += 60_001;
assert.deepEqual(await art.colorFor("https://x.test/later.png"), red, "retried after 10 minutes");
assert.equal(count("https://x.test/later.png"), 2);
clock += 3_600_000;
await art.colorFor("https://x.test/later.png");
assert.equal(count("https://x.test/later.png"), 2, "a palette is kept (no expiry)");

// A download that never answers: null after timeoutMs, and the request is aborted.
let seenSignal = null;
const quick = createArtColors({ nativeImage, timeoutMs: 40, fetch: (url, o) => { seenSignal = o.signal; return new Promise(() => {}); } });
const t0 = Date.now();
assert.equal(await quick.colorFor("https://x.test/hang.png"), null, "timed out: null");
assert.ok(Date.now() - t0 < 1000 && seenSignal.aborted, "timed out quickly and aborted");
// fetch that throws right away, or returns nothing: null, never an exception.
assert.equal(await createArtColors({ nativeImage, fetch: () => { throw new Error("sync boom"); } }).colorFor("https://x.test/a.png"), null);
assert.equal(await createArtColors({ nativeImage, fetch: async () => undefined }).colorFor("https://x.test/a.png"), null);
assert.throws(() => createArtColors({ fetch }), TypeError, "nativeImage is required");

// LRU of 120: the least recently used goes first; using one keeps it.
const lru = createArtColors({ nativeImage, fetch });
for (let i = 0; i <= 120; i++) routes.set(`https://x.test/lru/${i}.png`, () => png(fakePng(8, 8, [35, 95, 215])));
for (let i = 0; i < 120; i++) await lru.colorFor(`https://x.test/lru/${i}.png`);
await lru.colorFor("https://x.test/lru/0.png"); // used again: now the most recent
await lru.colorFor("https://x.test/lru/120.png"); // the 121st pushes out the least recent, 1
const lruAsked = (i) => count(`https://x.test/lru/${i}.png`);
await lru.colorFor("https://x.test/lru/0.png");
await lru.colorFor("https://x.test/lru/2.png");
assert.deepEqual([lruAsked(0), lruAsked(2)], [1, 1], "recently used ones stay");
await lru.colorFor("https://x.test/lru/1.png");
assert.equal(lruAsked(1), 2, "the least recent was dropped and is fetched again");

console.log("art-color: all checks passed");
