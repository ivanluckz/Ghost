// The hackathon cut: the agent on real websites, and Show me drawing its answers. Drawn by compose.js
// (the engine) from capture-hack.mjs's shots-hack/. Rendered with: npm run render -- --comp hack
/* global SHOTS:writable, HERE, path, fs, plates, scene, publish, windowShot, captions, highlight, ghostMark, wordmark,
   THEMES, ease, prog, clamp, lerp, mixCam, rgba, W, H */
SHOTS = path.join(HERE, "shots-hack");
window.musicOptions = { bpm: 100 };
const RED = THEMES.ghost.glow[0];

// A capture's frames in order: prefix-0, prefix-1… then prefix-done (whatever the run produced).
function framesOf(prefix) {
  const nums = fs.readdirSync(SHOTS).map((f) => f.match(new RegExp(`^${prefix}-(\\d+)\\.json$`))).filter(Boolean).map((m) => Number(m[1])).sort((a, b) => a - b);
  const names = nums.map((n) => `${prefix}-${n}`);
  if (fs.existsSync(path.join(SHOTS, `${prefix}-done.json`))) names.push(`${prefix}-done`);
  return names;
}
/** Plays frames across [t0, t1], each melting into the next. */
function playFrames(g, names, t, t0, t1, cam, opts = {}) {
  const n = names.length;
  const f = clamp((t - t0) / ((t1 - t0) / Math.max(1, n - 1)), 0, n - 1);
  const i = Math.floor(f), frac = ease.inOut(clamp((f - i) / 0.45));
  const place = windowShot(g, plates[names[i]], cam, opts);
  if (i + 1 < n && frac > 0) windowShot(g, plates[names[i + 1]], cam, { ...opts, alpha: frac });
  return { place, i };
}
/** "01 · BROWSER CONTROL" in the top left, with the accent dot. */
function chapter(g, num, label, t, d) {
  const k = ease.outExpo(prog(t, 0.15, 0.9)) * (1 - ease.inOut(prog(t, d - 0.7, d - 0.2)));
  if (k <= 0) return;
  g.save(); g.globalAlpha = k;
  g.font = '500 22px "Geist Mono"'; g.letterSpacing = "4px"; g.textBaseline = "middle";
  const x = 120 - (1 - k) * 30, y = 70;
  // A small glass pill behind it, so it reads over a zoomed-in window too.
  const w = 22 + g.measureText(`${num}  ·  ${label}`).width + 40;
  g.save(); g.beginPath(); g.roundRect(x - 22, y - 26, w, 52, 26); g.clip(); g.filter = "blur(16px)"; g.drawImage(g.canvas, x - 60, y - 60, w + 80, 120, x - 60, y - 60, w + 80, 120); g.filter = "none";
  g.fillStyle = "rgba(10,10,14,0.6)"; g.fillRect(x - 22, y - 26, w, 52); g.restore();
  g.strokeStyle = "rgba(255,255,255,0.12)"; g.lineWidth = 1.2; g.beginPath(); g.roundRect(x - 22, y - 26, w, 52, 26); g.stroke();
  g.fillStyle = RED; g.shadowColor = RED; g.shadowBlur = 16; g.beginPath(); g.arc(x, y, 6, 0, Math.PI * 2); g.fill(); g.shadowBlur = 0;
  g.fillStyle = "rgba(255,255,255,0.92)"; g.fillText(`${num}`, x + 22, y);
  g.fillStyle = "rgba(255,255,255,0.55)"; g.fillText(`·  ${label}`, x + 22 + g.measureText(`${num} `).width, y);
  g.restore();
}
/** The top or bottom part of Show me's card in a shot (CSS px), so the camera can come close and pan down it. */
function cardPart(name, part) {
  const b = plates[name]?.meta.overlayBox;
  if (!b) return { x: 0, y: 0, w: 1440, h: 920 };
  const h = b.h * 0.6;
  return { x: b.x - 18, y: part === "top" ? b.y - 14 : b.y + b.h - h, w: b.w + 36, h: h + 14 };
}
/** Show me's card in a shot (CSS px), with some room around it; the whole window if there's none. */
function cardCam(name, pad = 30) {
  const b = plates[name]?.meta.overlayBox;
  return b ? { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 } : { x: 0, y: 0, w: 1440, h: 920 };
}
const WORK = { x: 250, y: 30, w: 1190, h: 890 }; // the page and the sidebar

const WIKI = framesOf("wiki"), BH = framesOf("bh"), GH = framesOf("gh"), PS = framesOf("ps");

scene(4.8, { id: "hook", theme: "ghost", draw(g, t) {
  g.save(); g.textAlign = "center"; g.textBaseline = "alphabetic";
  // Line one: what browsers do, then it steps back.
  const a = ease.out(prog(t, 0.2, 0.9)) * (1 - ease.inOut(prog(t, 2.0, 2.5)));
  g.globalAlpha = a; g.font = '600 66px "Geist"'; g.fillStyle = "rgba(255,255,255,0.9)";
  g.fillText("Your browser shows you the web.", W / 2, H / 2 + 20 - 18 * (1 - ease.out(prog(t, 0.2, 0.9))) - 30 * ease.inOut(prog(t, 2.0, 2.5)));
  // Line two: what this one does, the turn in Bodoni italic, in red.
  const b = ease.outExpo(prog(t, 2.45, 3.3));
  if (b > 0) {
    g.globalAlpha = b;
    g.font = '600 66px "Geist"'; const lead = "Ghost-Prime ", wl = g.measureText(lead).width;
    g.font = 'italic 500 84px "Bodoni Moda"'; const turn = "uses it for you.", wt = g.measureText(turn).width;
    const x0 = W / 2 - (wl + wt) / 2, y = H / 2 + 20 + 24 * (1 - b);
    g.textAlign = "left";
    g.font = '600 66px "Geist"'; g.fillStyle = "#fff"; g.fillText(lead, x0, y);
    g.font = 'italic 500 84px "Bodoni Moda"'; g.fillStyle = RED; g.shadowColor = RED; g.shadowBlur = 30 * b; g.fillText(turn, x0 + wl, y);
    g.shadowBlur = 0;
    // An underline drawn under the turn.
    const u = ease.inOut(prog(t, 3.1, 3.9));
    g.fillStyle = RED; g.globalAlpha = b * 0.9; g.fillRect(x0 + wl, y + 22, wt * u, 3);
  }
  g.restore();
} });

scene(4.0, { id: "title", theme: "ghost", draw(g, t) {
  const th = THEMES.ghost;
  const m = ease.outBack(prog(t, 0.1, 1.1));
  ghostMark(g, W / 2, H / 2 - 120, 180 * (0.7 + 0.3 * m), th, { alpha: prog(t, 0.1, 0.7), glow: 1.4 });
  g.save(); g.fillStyle = "#fff";
  const wipe = ease.inOut(prog(t, 0.6, 1.5));
  g.beginPath(); g.rect(W / 2 - 520, H / 2 - 40, 1040 * wipe, 220); g.clip();
  wordmark(g, W / 2, H / 2 + 80, 120);
  g.restore();
  g.save(); g.textAlign = "center"; g.globalAlpha = ease.out(prog(t, 1.4, 2.2));
  g.font = '400 34px "Geist"'; g.fillStyle = "rgba(255,255,255,0.82)"; g.fillText("The AI browser that does it for you.", W / 2, H / 2 + 150);
  g.font = '500 20px "Geist Mono"'; g.letterSpacing = "5px"; g.fillStyle = "rgba(255,255,255,0.45)"; g.globalAlpha = ease.out(prog(t, 1.9, 2.7));
  g.fillText("AGENT  ·  SHOW ME  ·  VERTICAL TABS", W / 2, H / 2 + 210);
  g.restore();
} });

scene(12.6, { id: "wiki", theme: "ghost", shots: WIKI, draw(g, t, d) {
  const cam = mixCam(FULL, WORK, ease.inOut(prog(t, 0.4, 2.6)));
  playFrames(g, WIKI, t, 0.9, d - 1.4, cam, { glow: RED });
  chapter(g, "01", "IT USES THE WEB FOR YOU", t, d);
  captions(g, [{ at: 0.4, title: "Just ask.", sub: "“Find out how black holes form and explain it simply.”" },
    { at: d / 2, title: "It does the clicking.", sub: "Real Wikipedia: it types in the search box, opens the article, reads it." }], t, d);
} });

scene(12.5, { id: "blackhole", theme: "ghost", shots: BH, draw(g, t, d) {
  const last = BH.at(-1);
  // In from the window onto the card's top (the 3D scene, the diagram), then down to the chart.
  const top = cardPart(last, "top"), bottom = cardPart(last, "bottom");
  const cam = t < 6.5 ? mixCam(WORK, top, ease.inOut(prog(t, 1.2, 3.8))) : mixCam(top, bottom, ease.inOut(prog(t, 7.4, 10.4)));
  playFrames(g, BH, t, 0.6, d - 2.6, cam, { glow: RED });
  chapter(g, "02", "SHOW ME", t, d);
  captions(g, [{ at: 0.4, title: "Then it shows you.", sub: "Press Alt+S, ask, and it draws the answer live." },
    { at: d / 2 + 0.4, title: "Diagrams, charts, 3D.", sub: "And it highlights the real page you're reading." }], t, d);
} });

scene(9.6, { id: "github", theme: "ghost", shots: GH, draw(g, t, d) {
  const cam = mixCam(FULL, WORK, ease.inOut(prog(t, 0.3, 2.2)));
  playFrames(g, GH, t, 0.7, d - 1.3, cam, { glow: RED });
  chapter(g, "03", "ANY SITE, ANY TASK", t, d);
  captions(g, [{ at: 0.4, title: "Any site.", sub: "It searches GitHub, clicks the right repo and sums it up." }], t, d);
} });

scene(5.6, { id: "approve", theme: "ghost", shots: ["gh-approve"], draw(g, t, d) {
  const cam = mixCam(WORK, { x: 1040, y: 330, w: 410, h: 600 }, ease.inOut(prog(t, 0.2, 2.4)));
  windowShot(g, plates["gh-approve"], cam, { glow: RED });
  captions(g, [{ at: 0.5, title: "It asks first.", sub: "Starring, buying, sending: nothing happens until you say yes." }], t, d);
} });

scene(10.6, { id: "photosynthesis", theme: "ghost", shots: PS, draw(g, t, d) {
  const last = PS.at(-1);
  const top = cardPart(last, "top"), bottom = cardPart(last, "bottom");
  const cam = t < 5.6 ? mixCam(FULL, top, ease.inOut(prog(t, 0.8, 3.2))) : mixCam(top, bottom, ease.inOut(prog(t, 6.2, 9.0)));
  playFrames(g, PS, t, 0.5, d - 2.2, cam, { glow: RED });
  chapter(g, "04", "SHOW ME, AGAIN", t, d);
  captions(g, [{ at: 0.4, title: "Any subject.", sub: "Chemistry, physics, maths, history: explained in pictures." }], t, d);
} });

scene(6.0, { id: "parallel", theme: "ghost", shots: ["parallel"], draw(g, t, d) {
  const cam = mixCam({ x: 0, y: 30, w: 420, h: 520 }, FULL, ease.inOut(prog(t, 1.8, 4.6)));
  windowShot(g, plates.parallel, cam, { glow: RED });
  chapter(g, "05", "PARALLEL AGENTS", t, d);
  captions(g, [{ at: 0.4, title: "An agent in every tab.", sub: "As many as you like, side by side." }], t, d);
} });

scene(6.0, { id: "outro", theme: "ghost", draw(g, t, d) {
  const th = THEMES.ghost;
  const a = ease.out(prog(t, 0.3, 1.3)) * (1 - ease.inOut(prog(t, d - 1.3, d)));
  ghostMark(g, W / 2, H / 2 - 130, 170, th, { alpha: a, glow: 1.3 });
  g.save(); g.globalAlpha = a; g.fillStyle = "#fff"; wordmark(g, W / 2, H / 2 + 50, 110);
  g.textAlign = "center";
  g.font = '400 34px "Geist"'; g.fillStyle = "rgba(255,255,255,0.8)"; g.globalAlpha = a * ease.out(prog(t, 0.8, 1.7));
  g.fillText("Ask. Watch it work. Stay in control.", W / 2, H / 2 + 125);
  g.font = '500 20px "Geist Mono"'; g.letterSpacing = "5px"; g.fillStyle = "rgba(255,255,255,0.45)"; g.globalAlpha = a * ease.out(prog(t, 1.4, 2.3));
  g.fillText("GHOST-PRIME BROWSER", W / 2, H / 2 + 190);
  g.restore();
} });

publish();
