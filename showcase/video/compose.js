// The showcase video, drawn on one 1920×1080 canvas as a pure function of time: frame(T) draws
// exactly what the video shows at T seconds, so render.cjs can step through it frame by frame
// (smooth at any speed) and encode each one. Runs in render.cjs's window (Node is available there).
//   This is the engine; the scenes are in scenes-v3.js (capture.mjs) or scenes-hack.js (capture-hack.mjs), which
//   add them with scene(...) and call publish(). Shots: shots/ from capture.mjs. Fonts: the browser's own (browser/ui/fonts).
/* global require */
const fs = require("fs");
const path = require("path");

const HERE = decodeURIComponent(new URL(".", location.href).pathname);
let SHOTS = path.join(HERE, "shots"); // a scenes file can point it at its own captures (scenes-hack.js: shots-hack)
const FONTS = path.join(HERE, "../../browser/ui/fonts");
const W = 1920, H = 1080;

// ---------- Maths ----------
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const prog = (t, a, b) => clamp((t - a) / (b - a));
const ease = { inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2), out: (t) => 1 - (1 - t) ** 3, outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)), outBack: (t) => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2 };
// Colours come as "#rrggbb" or, once blended, "rgb(r,g,b)": both parse to [r, g, b].
const hex = (h) => (h.startsWith("#") ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : h.match(/[\d.]+/g).slice(0, 3).map(Number));
const mixHex = (a, b, t) => { const A = hex(a), B = hex(b); return `rgb(${A.map((v, i) => Math.round(lerp(v, B[i], t))).join(",")})`; };
const rgba = (h, a) => `rgba(${hex(h).join(",")},${a})`;

// ---------- Themes: the browser's own presets ----------
const THEMES = {
  ghost: { glow: ["#ff1a3c", "#c0001a", "#ff4d2e"], base: "#050505", accent: "#ff1a3c", ink: "#ffffff" },
  ocean: { glow: ["#18c8ff", "#005f9e", "#3df0e0"], base: "#02080f", accent: "#18c8ff", ink: "#ffffff" },
  violet: { glow: ["#9b5cff", "#5a1fd1", "#ff5fa2"], base: "#07040f", accent: "#a77bff", ink: "#ffffff" },
  graphite: { glow: ["#e8e8e8", "#3a3a3a", "#9a9a9a"], base: "#030303", accent: "#eeeeee", ink: "#ffffff" },
};
const blendTheme = (a, b, t) => ({ glow: a.glow.map((c, i) => mixHex(c, b.glow[i], t)), base: mixHex(a.base, b.base, t), accent: mixHex(a.accent, b.accent, t) });
const toHexish = (c) => c; // canvas accepts rgb() strings and hex alike

// ---------- Assets ----------
const plates = {};
async function bitmap(file) { return createImageBitmap(new Blob([fs.readFileSync(file)], { type: "image/png" })); }
function roundRect(g, x, y, w, h, r) { g.beginPath(); g.roundRect(x, y, w, h, r); }
/** A shot's layers composited into one picture of the window (device pixels). */
async function plate(name) {
  if (plates[name]) return plates[name];
  const meta = JSON.parse(fs.readFileSync(path.join(SHOTS, `${name}.json`), "utf8"));
  const ui = await bitmap(path.join(SHOTS, `${name}.ui.png`));
  const c = new OffscreenCanvas(ui.width, ui.height);
  const g = c.getContext("2d");
  g.drawImage(ui, 0, 0);
  const d = ui.width / meta.W;
  const pageFile = path.join(SHOTS, `${name}.page.png`);
  if (meta.page && fs.existsSync(pageFile)) {
    const p = await bitmap(pageFile), r = meta.page;
    g.save(); roundRect(g, r.x * d, r.y * d, r.w * d, r.h * d, r.r * d); g.clip(); g.drawImage(p, r.x * d, r.y * d, r.w * d, r.h * d); g.restore();
  }
  const ovFile = path.join(SHOTS, `${name}.overlay.png`);
  if (meta.overlay && fs.existsSync(ovFile)) {
    // An overlay the window's size sits at its corner; one the page's size (Show me over the tab) on the page.
    const o = await bitmap(ovFile), ov = meta.overlay;
    // Show me's view: on the tab, at the offset its page reported (capture-hack.mjs: dx, dy).
    const at = ov.dx != null && meta.page ? { x: meta.page.x + ov.dx, y: meta.page.y + ov.dy }
      : Math.abs(ov.w - meta.W) > 4 && meta.page && Math.abs(ov.w - meta.page.w) <= 4 ? { x: meta.page.x, y: meta.page.y } : { x: 0, y: 0 };
    // The card is frosted glass in the app (it blurs the page behind it); a screenshot of the view alone can't
    // see behind it, so blur and darken what's under it here, as the app does.
    if (ov.dx != null) { // Show me's card only (the palette's overlay is the whole, mostly clear, window)
      g.save(); g.beginPath(); g.roundRect(at.x * d, at.y * d, ov.w * d, ov.h * d, 18 * d); g.clip();
      g.filter = "blur(14px)"; g.drawImage(c, 0, 0); g.filter = "none";
      g.fillStyle = "rgba(18, 8, 12, 0.62)"; g.fillRect(at.x * d, at.y * d, ov.w * d, ov.h * d); g.restore();
    }
    g.drawImage(o, at.x * d, at.y * d, ov.w * d, ov.h * d);
    // Where its content is (what isn't transparent), in CSS px: the camera can frame Show me's card.
    const probe = new OffscreenCanvas(o.width, o.height), pg = probe.getContext("2d");
    pg.drawImage(o, 0, 0);
    const px = pg.getImageData(0, 0, o.width, o.height).data;
    let x0 = o.width, y0 = o.height, x1 = -1, y1 = -1;
    for (let y = 0; y < o.height; y += 3) for (let x = 0; x < o.width; x += 3) if (px[(y * o.width + x) * 4 + 3] > 40) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 > x0) meta.overlayBox = { x: at.x + x0 / d, y: at.y + y0 / d, w: (x1 - x0) / d, h: (y1 - y0) / d };
  }
  return (plates[name] = { c, w: ui.width, h: ui.height, d, meta });
}
const MARK = {
  body: new Path2D("M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"),
  eyes: new Path2D("M10 18H13L15 11H12ZM17 18H20L22 11H19Z"),
  spec: new Path2D("M9.2 9.6C10.5 6.7 13 5 16 5"),
};
let grain = [];
async function load() {
  for (const [family, file, style] of [["Geist", "geist-normal-latin.woff2", "normal"], ["Geist Mono", "geist-mono-normal-latin.woff2", "normal"],
    ["Bodoni Moda", "bodoni-moda-normal-latin.woff2", "normal"], ["Bodoni Moda", "bodoni-moda-italic-latin.woff2", "italic"]]) {
    const f = new FontFace(family, fs.readFileSync(path.join(FONTS, file)), { style, weight: "100 900" });
    await f.load(); document.fonts.add(f);
  }
  const names = [...new Set(SCENES.flatMap((s) => s.shots ?? []))];
  for (const n of names) await plate(n);
  // Film grain: a few noise tiles, one per frame in turn.
  for (let k = 0; k < 4; k++) {
    const c = new OffscreenCanvas(256, 256), g = c.getContext("2d"), im = g.createImageData(256, 256);
    let s = 1234 + k * 977; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < im.data.length; i += 4) { const v = rnd() * 255; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    g.putImageData(im, 0, 0); grain.push(c);
  }
}

// ---------- Drawing pieces ----------
function background(g, T, th, energy = 1) {
  g.fillStyle = th.base; g.fillRect(0, 0, W, H);
  g.save(); g.globalCompositeOperation = "screen";
  const blobs = [
    [0.18 + 0.06 * Math.sin(T * 0.21), 0.12 + 0.05 * Math.cos(T * 0.17), 1100, th.glow[0], 0.34],
    [0.9 + 0.05 * Math.cos(T * 0.19), 0.92 + 0.05 * Math.sin(T * 0.23), 1000, th.glow[1], 0.4],
    [0.78 + 0.07 * Math.sin(T * 0.13 + 1), 0.08 + 0.04 * Math.sin(T * 0.29), 700, th.glow[2], 0.16],
  ];
  for (const [x, y, r, c, a] of blobs) {
    const gr = g.createRadialGradient(x * W, y * H, 0, x * W, y * H, r);
    gr.addColorStop(0, rgba(c, a * energy));
    gr.addColorStop(1, "rgba(0,0,0,0)");
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
  }
  g.restore();
}
function finish(g, T) {
  // Vignette, then grain.
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, H * 0.95);
  v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, "rgba(0,0,0,0.55)");
  g.fillStyle = v; g.fillRect(0, 0, W, H);
  g.save(); g.globalAlpha = 0.045; g.globalCompositeOperation = "overlay";
  const tile = grain[Math.floor(T * 30) % grain.length];
  g.fillStyle = g.createPattern(tile, "repeat"); g.translate((T * 997) % 256, (T * 613) % 256); g.fillRect(-256, -256, W + 512, H + 512);
  g.restore();
}
/**
 * The app window floating on the stage. cam: { x, y, w, h } — the part of the window (CSS px) to frame;
 * the whole window fits in about 84% of the screen; a smaller region zooms in.
 */
function windowShot(g, p, cam, { alpha = 1, glow = "#ff1a3c", lift = 0 } = {}) {
  const fitW = W * 0.8, fitH = H * 0.76;
  const z = Math.min(fitW / cam.w, fitH / cam.h);
  const cx = cam.x + cam.w / 2, cy = cam.y + cam.h / 2;
  const s = z / p.d; // device px → screen px
  const ox = W / 2 - cx * z, oy = H / 2 - 40 - cy * z + lift;
  const rw = p.w * s, rh = p.h * s, R = 22 * (z / Math.min(fitW / p.meta.W, fitH / p.meta.H));
  g.save(); g.globalAlpha = alpha;
  // Shadow and a faint glow in the theme's colour.
  g.save(); g.shadowColor = "rgba(0,0,0,0.65)"; g.shadowBlur = 90; g.shadowOffsetY = 40; g.fillStyle = "#000"; roundRect(g, ox, oy, rw, rh, R); g.fill(); g.restore();
  g.save(); g.shadowColor = rgba(glow, 0.35); g.shadowBlur = 140; g.fillStyle = "#000"; roundRect(g, ox, oy, rw, rh, R); g.fill(); g.restore();
  g.save(); roundRect(g, ox, oy, rw, rh, R); g.clip(); g.imageSmoothingQuality = "high"; g.drawImage(p.c, ox, oy, rw, rh); g.restore();
  // A thin light rim.
  g.strokeStyle = "rgba(255,255,255,0.10)"; g.lineWidth = 1.5; roundRect(g, ox + 0.75, oy + 0.75, rw - 1.5, rh - 1.5, R); g.stroke();
  g.restore();
  return { ox, oy, z }; // to place highlights: screen = o + css * z
}
const mixCam = (a, b, t) => ({ x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t), w: lerp(a.w, b.w, t), h: lerp(a.h, b.h, t) });
const FULL = { x: 0, y: 0, w: 1440, h: 920 };
/** A glowing outline drawn on around a region of the window (CSS px), placed with windowShot's result. */
function highlight(g, place, r, t, colour = "#ffffff") {
  if (t <= 0) return;
  const x = place.ox + r.x * place.z, y = place.oy + r.y * place.z, w = r.w * place.z, h = r.h * place.z;
  const per = 2 * (w + h), drawn = per * ease.out(clamp(t * 1.4));
  g.save(); g.lineWidth = 3; g.strokeStyle = colour; g.shadowColor = colour; g.shadowBlur = 24; g.globalAlpha = clamp(t * 3) * (t > 0.85 ? 1 - (t - 0.85) / 0.15 : 1);
  g.setLineDash([drawn, per]); roundRect(g, x, y, w, h, 16); g.stroke(); g.restore();
}
/**
 * Kinetic captions on one frosted glass card that stays for the whole scene: parts = [{ at, title, sub }].
 * The card fades in with the first part and out at the scene's end, resizing smoothly between parts;
 * each part's words come in one by one and leave before the next part's arrive.
 */
function captions(g, parts, t, d, { x = 150, y = H - 150, size = 70 } = {}) {
  if (t <= parts[0].at) return;
  const subSize = Math.round(size * 0.42);
  const width = (pt) => { g.font = `italic 500 ${size}px "Bodoni Moda"`; const a = g.measureText(pt.title).width; g.font = `400 ${subSize}px "Geist"`; return Math.max(a, pt.sub ? g.measureText(pt.sub).width : 0); };
  const i = parts.findLastIndex((pt) => t >= pt.at);
  const part = parts[i], tp = t - part.at, partEnd = (parts[i + 1]?.at ?? d) - part.at, last = i === parts.length - 1;
  const sceneOut = clamp((t - (d - 0.55)) / 0.45);
  g.save();
  const pad = 40, wNow = i > 0 ? lerp(width(parts[i - 1]), width(part), ease.inOut(prog(tp, 0, 0.6))) : width(part);
  const rx = x - pad, ry = y - size * 0.95 - 26, rw = wNow + pad * 2, rh = size * 0.95 + 26 + size * 0.8 + 30;
  const cardK = ease.out(prog(t, parts[0].at, parts[0].at + 0.5)) * (1 - sceneOut);
  if (cardK > 0) {
    g.save();
    g.globalAlpha = cardK;
    g.beginPath(); g.roundRect(rx, ry + (1 - cardK) * 16, rw, rh, 26); g.clip();
    g.filter = "blur(26px)"; g.drawImage(g.canvas, rx - 40, ry - 40, rw + 80, rh + 80, rx - 40, ry - 40, rw + 80, rh + 80); g.filter = "none";
    g.fillStyle = "rgba(10,10,14,0.62)"; g.fillRect(rx, ry, rw, rh);
    const sheen = g.createLinearGradient(0, ry, 0, ry + rh); sheen.addColorStop(0, "rgba(255,255,255,0.08)"); sheen.addColorStop(0.5, "rgba(255,255,255,0)"); g.fillStyle = sheen; g.fillRect(rx, ry, rw, rh);
    g.restore();
    g.save(); g.globalAlpha = cardK; g.strokeStyle = "rgba(255,255,255,0.14)"; g.lineWidth = 1.5; g.beginPath(); g.roundRect(rx + 0.75, ry + 0.75 + (1 - cardK) * 16, rw - 1.5, rh - 1.5, 26); g.stroke(); g.restore();
  }
  // This part's words: in one by one; out before the next part (or with the card at the scene's end).
  const out = last ? sceneOut : clamp((tp - (partEnd - 0.3)) / 0.26);
  const line = (text, font, yy, start, colour, stagger) => {
    g.font = font;
    const words = text.split(" ");
    const widths = words.map((w) => g.measureText(w + " ").width);
    let cx = x;
    g.textAlign = "left"; g.textBaseline = "alphabetic";
    words.forEach((w, k) => {
      const e = ease.outExpo(prog(tp, start + k * stagger, start + k * stagger + 0.7));
      g.globalAlpha = e * (1 - out);
      g.fillStyle = colour;
      g.fillText(w, cx, yy + (1 - e) * 30 - out * 14);
      cx += widths[k];
    });
  };
  line(part.title, `italic 500 ${size}px "Bodoni Moda"`, y, i === 0 ? 0.2 : 0.0, "#ffffff", 0.06);
  if (part.sub) line(part.sub, `400 ${subSize}px "Geist"`, y + size * 0.72, i === 0 ? 0.5 : 0.18, "rgba(255,255,255,0.8)", 0.03);
  g.restore();
}
/** "Ghost-Prime" in Bodoni Moda italic, centred, with a drawn hyphen (the font's own is a hairline). */
function wordmark(g, cx, y, size, tail = "") {
  g.save();
  g.font = `italic 500 ${size}px "Bodoni Moda"`; g.textAlign = "left";
  const a = g.measureText("Ghost").width, gap = size * 0.3, b = g.measureText(`Prime${tail}`).width;
  const x = cx - (a + gap + b) / 2;
  g.fillText("Ghost", x, y);
  g.fillRect(x + a + gap * 0.12, y - size * 0.3, gap * 0.62, Math.max(3, size * 0.045));
  g.fillText(`Prime${tail}`, x + a + gap, y);
  g.restore();
}
function ghostMark(g, cx, cy, size, th, { alpha = 1, glow = 1 } = {}) {
  const s = size / 32;
  g.save(); g.globalAlpha = alpha; g.translate(cx - size / 2, cy - size / 2); g.scale(s, s);
  const gr = g.createLinearGradient(0, 2, 0, 30);
  const a = th.accent;
  gr.addColorStop(0, mixHex(a, "#ffffff", 0.35)); gr.addColorStop(0.45, a); gr.addColorStop(1, mixHex(a, "#000000", 0.45));
  g.shadowColor = a; g.shadowBlur = 30 * glow / s;
  g.fillStyle = gr; g.fill(MARK.body);
  g.shadowBlur = 0;
  g.fillStyle = "rgba(10,10,12,0.92)"; g.fill(MARK.eyes);
  g.strokeStyle = "rgba(255,255,255,0.75)"; g.lineWidth = 1.1; g.lineCap = "round"; g.stroke(MARK.spec);
  g.restore();
}

// ---------- Scenes ----------
// start/dur in seconds; consecutive scenes overlap by X (a cross-fade with a little zoom).
const X = 0.8;
const sceneList = [];
let clock = 0;
const scene = (dur, s) => { sceneList.push({ ...s, start: clock, dur }); clock += dur - X; };

// Set by publish(), once a scenes file (scenes-v3.js, scenes-hack.js) has added its scenes.
let SCENES = [], DURATION = 0, CUES = [];

// ---------- One frame ----------
const layer = new OffscreenCanvas(W, H), lg = layer.getContext("2d");
function themeAt(s, t) { return typeof s.theme === "function" ? s.theme(t, s.dur) : THEMES[s.theme]; }
function frame(g, T) {
  const active = SCENES.filter((s) => T >= s.start && T < s.start + s.dur);
  // The stage's colours: the scenes' themes, blended through a cross-fade.
  let th = themeAt(active[0], T - active[0].start);
  if (active.length > 1) th = blendTheme(th, themeAt(active[1], T - active[1].start), ease.inOut(clamp((T - active[1].start) / X)));
  const fade = Math.min(1, T / 0.8) * Math.min(1, (DURATION - T) / 1.0); // from and to black
  background(g, T, th, fade);
  for (const s of active) {
    const t = T - s.start;
    const inK = s === SCENES[0] ? 1 : ease.inOut(clamp(t / X)), outK = s === SCENES.at(-1) ? 1 : ease.inOut(clamp((s.dur - t) / X));
    const a = Math.min(inK, outK);
    lg.clearRect(0, 0, W, H);
    s.draw(lg, t, s.dur, themeAt(s, t));
    g.save();
    g.globalAlpha = a * fade;
    const z = 1 + 0.035 * (1 - inK) - 0.025 * (1 - outK); // in: settle from a little larger; out: drift back
    g.translate(W / 2, H / 2); g.scale(z, z); g.translate(-W / 2, -H / 2);
    // Through a cross-fade the outgoing scene goes out of focus and the incoming one comes into it.
    const blur = Math.max(14 * (1 - outK), 10 * (1 - inK));
    if (blur > 0.3) g.filter = `blur(${blur.toFixed(1)}px)`;
    g.drawImage(layer, 0, 0);
    g.filter = "none";
    g.restore();
  }
  finish(g, T);
}

/** Called by a scenes file after its scene(...) calls: fixes the timeline and hands it to encode.js. */
function publish() {
  SCENES = sceneList;
  DURATION = clock + X; // the last scene ends here
  CUES = SCENES.slice(1).map((s) => s.start); // the music marks each scene's start with a whoosh
  window.composer = { W, H, load, frame, DURATION, CUES, SCENES: SCENES.map(({ id, start, dur }) => ({ id, start, dur })) };
}
