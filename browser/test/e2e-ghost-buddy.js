// End-to-end test of the ghost buddy (electron/ghost-buddy.js, ui/ghost-buddy.*) in the real app, with a
// scripted stand-in for the AI (an OpenAI-compatible server set up as "Ollama", as in e2e-features.js):
//   it appears in the page's bottom corner · a slow agent run → thinking · done → celebrate (confetti) ·
//   request_approval → waving, a click opens the sidebar's approval · the agent's show_visual points at an
//   element → the ghost flies there on a curve (window positions sampled) and back · gaming mode → tiny,
//   never over the page, and the "3 hours" nudge (an "hour" is 1s here) · the quick menu, double-click →
//   sidebar, Hide for 1 hour · its rows on ghost://settings.
//   The 3D ghost (ui/ghost-buddy-3d.js): WebGL pixels, the idle clip and blinks, lookAt, ~15 fps when idle,
//   no frames while gaming or hidden, add-ons (built-in + a user one; a broken one is reported) and
//   buddy_animate playing one by name; then a second launch with --disable-gpu → the 2D CSS fallback.
//   node test/e2e-ghost-buddy.js        (GP_SHOTS=<dir> keeps the screenshots there)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-ghost-"));
const shots = process.env.GP_SHOTS || path.join(os.tmpdir(), "gp-ghost-shots");
fs.mkdirSync(shots, { recursive: true });
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "ollama", providers: { ollama: { model: "fake-model" } }, restoreTabs: false, sidebarAtStart: "open", showMeMuted: true, planMode: "never" }));
// The user's own buddy add-ons (README "Buddy add-ons"): one that works, one that breaks on purpose.
fs.mkdirSync(path.join(userData, "buddy-addons"), { recursive: true });
fs.writeFileSync(path.join(userData, "buddy-addons", "wiggle.js"), `registerAnimation("wiggle", { duration: 1.2, update(t, rig, ctx) { rig.body.rotZ += Math.sin(t * 30) * 0.15 * (1 - ctx.p); rig.eyes.happy = 1; } });`);
fs.writeFileSync(path.join(userData, "buddy-addons", "broken.js"), `registerAnimation("half-done", { update() {} });\nthrow new Error("broken on purpose");`);

const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `call_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url.startsWith("/v1/")) {
    if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
    const b = JSON.parse(body);
    const msgs = b.messages;
    if (!b.tools) return reply(res, { content: /short plans/.test(msgs[0]?.content ?? "") ? JSON.stringify({ steps: [] }) : "{}" });
    const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
    const task = msgs[at]?.content ?? "";
    const results = msgs.slice(at + 1).filter((m) => m.role === "tool");
    if (/^SLOW/.test(task)) { await sleep(3500); return reply(res, { content: "All done." }); }
    if (/^BUDDY/.test(task)) return results.length ? reply(res, { content: "Ta-da." }) : reply(res, call("buddy_animate", { name: task.split(/\s+/)[1] }));
    if (/^APPROVE/.test(task)) return results.length ? reply(res, { content: "Ordered." }) : reply(res, call("request_approval", { action: "Place order for a USB hub", details: "$19.99" }));
    if (/^SHOWTOOL/.test(task)) return results.length ? reply(res, { content: "There it is." })
      : reply(res, call("show_visual", { speech: "That's the button.", visuals: [{ kind: "annotate", items: [{ selector: "#target", label: "Click this one", style: "box" }] }] }));
    return reply(res, { content: "ok" });
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Ghost test</title><style>body{font:16px/1.5 system-ui;margin:0;padding:40px 60px;background:linear-gradient(160deg,#f7f4ef,#e9e2f2);color:#222;min-height:100vh;box-sizing:border-box}
    #target{margin-top:30px;padding:12px 18px;font-size:16px;border-radius:10px;border:0;background:#2463eb;color:#fff}</style>
    <h1>Ghost buddy test page</h1><p>The little ghost lives in the corner.</p><button id="target">Subscribe</button>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// Screenshots: the app UI, the page and the ghost's own (transparent) window, put together on a canvas in
// the UI page, so the picture is what you'd see, without grabbing the real screen.
const P = {}; // { ui, work, ghost } once they're found
async function compose(bg, layers) {
  const b64 = await P.ui.evaluate(async ({ bg, layers }) => {
    const bmp = async (s) => createImageBitmap(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type: "image/png" }));
    const base = await bmp(bg.ui);
    const c = new OffscreenCanvas(base.width, base.height), g = c.getContext("2d");
    g.drawImage(base, 0, 0);
    if (bg.work) g.drawImage(await bmp(bg.work), bg.page.x, bg.page.y);
    for (const l of layers) g.drawImage(await bmp(l.png), l.x, l.y);
    const blob = await c.convertToBlob({ type: "image/png" });
    const u8 = new Uint8Array(await blob.arrayBuffer());
    let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  }, { bg, layers });
  return Buffer.from(b64, "base64");
}
async function background() {
  const page = await P.ui.evaluate(() => { const r = document.querySelector("#page")?.getBoundingClientRect(); return r ? { x: Math.round(r.left), y: Math.round(r.top) } : { x: 0, y: 0 }; });
  const [ui, work] = await Promise.all([P.ui.screenshot({ scale: "css" }), P.work.screenshot({ scale: "css" }).catch(() => null)]);
  return { ui: ui.toString("base64"), work: work?.toString("base64") ?? null, page };
}
async function ghostLayer() {
  const [png, at] = await Promise.all([P.ghost.screenshot({ scale: "css", omitBackground: true }), P.ghost.evaluate(() => ({ x: (window.__ghost.at?.x ?? screenX + innerWidth / 2) - innerWidth / 2, y: (window.__ghost.at?.y ?? screenY + innerHeight / 2) - innerHeight / 2 }))]);
  const u = await P.ui.evaluate(() => ({ x: screenX, y: screenY }));
  return { png: png.toString("base64"), x: at.x - u.x, y: at.y - u.y };
}
// Flight frames: the resting ghost drawn at positions sampled during a real flight (screenshots are too slow
// to catch a ~1 s flight), one picture per frame plus a long exposure of the whole path.
async function flightFrames(rest, pts) {
  try {
    if (!rest || pts.length < 4) return;
    const bg = await background(), u = await P.ui.evaluate(() => ({ x: screenX, y: screenY }));
    const W = await P.ghost.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    const flying = pts.filter((p) => p.flying);
    const pick = (flying.length >= 4 ? flying : pts).filter((_, i, a) => i % Math.max(1, Math.floor(a.length / 8)) === 0).slice(0, 10);
    const layers = pick.map((p) => ({ png: rest.png, x: p.x - W.w / 2 - u.x, y: p.y - W.h / 2 - u.y }));
    for (let i = 0; i < layers.length; i++) fs.writeFileSync(path.join(shots, `05-flight-${String(i).padStart(2, "0")}.png`), await compose(bg, [layers[i]]));
    fs.writeFileSync(path.join(shots, "05-flight-trail.png"), await compose(bg, layers));
  } catch (err) { console.log(`   (flight frames failed: ${err.message.split(/\r?\n/)[0]})`); }
}
async function grab(name, { n = 1, every = 0 } = {}) {
  const t0 = Date.now();
  try {
    const bg = await background();
    if (n === 1) { fs.writeFileSync(path.join(shots, `${name}.png`), await compose(bg, [await ghostLayer()])); return; }
    const layers = [];
    for (let i = 0; i < n; i++) { layers.push(await ghostLayer()); if (every) await sleep(every); }
    for (let i = 0; i < layers.length; i++) fs.writeFileSync(path.join(shots, `${name}-${String(i).padStart(2, "0")}.png`), await compose(bg, [layers[i]]));
    // …and one picture with every frame, like a long exposure of the flight.
    fs.writeFileSync(path.join(shots, `${name}-trail.png`), await compose(bg, layers));
    if (process.env.GP_GHOST_DEBUG) console.log(`   (${name}: ${Date.now() - t0}ms at ${t0})`);
  } catch (err) { console.log(`   (screenshot ${name} failed: ${err.message.split("\n")[0]})`); }
}

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_OLLAMA_BASE: `${web}/v1`, GP_GHOST_HOUR_MS: "1000", GP_GHOST_TICK_MS: "400" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const until = async (fn, ms = 15000, step = 120) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  await ui.mouse.move(4, 400);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", web);
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith(web));
  await sleep(500);

  // ---------- It shows up, in the page's bottom corner ----------
  const ghost = await pageWhere((href) => /ui\/ghost-buddy\.html(\?|$)/.test(href), 12000); // (?q=<quality>: the 3D ghost's start quality)
  Object.assign(P, { ui, work, ghost });
  check("the ghost buddy's window opens", !!ghost);
  const geo = async () => {
    const w = await ui.evaluate(() => { const r = document.querySelector("#page")?.getBoundingClientRect(); return { sx: screenX, sy: screenY, dpr: devicePixelRatio, ww: outerWidth, wh: outerHeight, page: r ? { x: r.left, y: r.top, w: r.width, h: r.height } : null }; });
    const g = await ghost.evaluate(() => ({ cx: window.__ghost.at?.x ?? screenX + innerWidth / 2, cy: window.__ghost.at?.y ?? screenY + innerHeight / 2, ...window.__ghost, visible: document.visibilityState }));
    return { w, g };
  };
  await until(async () => (await ghost.evaluate(() => document.visibilityState)) === "visible", 8000);
  let { w, g } = await geo();
  const pageScreen = w.page && { x: w.sx + w.page.x, y: w.sy + w.page.y, w: w.page.w, h: w.page.h };
  check("it rests in the page's bottom-right corner", !!pageScreen && g.cx > pageScreen.x + pageScreen.w * 0.7 && g.cy > pageScreen.y + pageScreen.h * 0.7 && g.cx < pageScreen.x + pageScreen.w && g.cy < pageScreen.y + pageScreen.h, JSON.stringify({ g, pageScreen }));
  check("…idle, at the medium size", g.mood === "idle" && g.size === 62, JSON.stringify(g));
  // The 3D ghost (ui/ghost-buddy-3d.js): the idle clip floats/breathes and the blink overlay fires; the
  // 2D fallback (checked in its own launch at the end) does it with CSS animations.
  const floats = await until(() => ghost.evaluate(() => window.__ghost.renderer === "webgl" && window.__ghost.anim?.base === "idle" && window.__ghost.anim.blinks > 0 && window.__ghost.gl.frames > 10
    ? { base: window.__ghost.anim.base, blinks: window.__ghost.anim.blinks, frames: window.__ghost.gl.frames } : null), 9000);
  check("it floats and blinks (3D: idle clip + random blinks)", !!floats, JSON.stringify(await ghost.evaluate(() => ({ r: window.__ghost.renderer, err: window.__ghost.glError, anim: window.__ghost.anim, gl: window.__ghost.gl }))));
  const px = await ghost.evaluate(() => window.GhostBuddy.engine?.samplePixels() ?? null);
  check("the 3D ghost renders (WebGL canvas: the ghost's crimson pixels, transparent around it)", !!px && px.opaque > px.w * px.h * 0.05 && px.reddish > px.opaque * 0.5 && px.opaque < px.w * px.h * 0.5, JSON.stringify(px && { ...px, line: undefined }));
  const addons = await until(() => ghost.evaluate(() => { const a = window.__ghost.addons; return a && ["dance", "salute", "spin-jump", "bow", "wiggle"].every((n) => a.loaded.includes(n)) ? a : null; }), 8000);
  check("add-ons load at start (ui/buddy-addons: dance, salute, spin-jump, bow.glb; <userData>/buddy-addons: wiggle.js)", !!addons,
    JSON.stringify(await ghost.evaluate(() => window.__ghost.addons)));
  check("…a broken add-on is reported, not fatal", !!addons && addons.errors.some((e) => /broken\.js/.test(e)), JSON.stringify(addons?.errors));
  const idle15 = await until(() => ghost.evaluate(() => window.__ghost.gl.mode === "idle" && window.__ghost.gl.fps > 0 && window.__ghost.gl.fps <= 20 ? { ...window.__ghost.gl } : null), 12000, 300);
  check("left alone, it drops to ~15 fps", !!idle15, JSON.stringify(await ghost.evaluate(() => window.__ghost.gl)));
  await ui.mouse.move(Math.round(w.page.x + 100), Math.round(w.page.y + 100));
  const eyes = await until(() => ghost.evaluate(() => { const l = window.__ghost.anim?.look; return l && Math.hypot(l.x, l.y) > 0.2 ? l : null; }), 3000);
  check("its eyes follow the pointer (lookAt)", !!eyes, JSON.stringify(eyes));
  await grab("01-idle");

  // ---------- Thinking while the agent works, celebrating when it's done ----------
  await ui.fill("#prompt", "SLOW count the stars");
  await ui.press("#prompt", "Enter");
  const working = await until(() => ghost.evaluate(() => window.__ghost.mood === "working"), 8000);
  check("an agent run → thinking (swirl + orbiting sparks)", !!working);
  await sleep(600);
  await grab("02-thinking");
  const celebrated = await until(() => ghost.evaluate(() => window.__ghost.reacts.includes("celebrate") && window.__ghost.confetti > 0), 15000, 50);
  check("the task finishes → celebrate with confetti", !!celebrated);
  await grab("03-celebrate", { n: 5 });
  check("…then back to idle", !!(await until(() => ghost.evaluate(() => window.__ghost.mood === "idle"), 5000)));

  // ---------- Add-on animations by name: the agent's buddy_animate → the "dance" add-on (posed by its worker) ----------
  const posesBefore = await ghost.evaluate(() => window.__ghost.addons?.poses ?? 0);
  await ui.evaluate(() => window.api.send("agent:send", "BUDDY dance"));
  const danced = await until(() => ghost.evaluate((n) => window.__ghost.anim?.played.includes("dance") && (window.__ghost.addons?.poses ?? 0) > n + 5 ? window.__ghost.anim.action : null, posesBefore), 15000, 60);
  check("the agent's buddy_animate plays an add-on by name (dance, driven by its sandboxed worker)", !!danced, JSON.stringify(await ghost.evaluate(() => ({ anim: window.__ghost.anim, addons: window.__ghost.addons, anims: window.__ghost.anims }))));
  await sleep(500);
  await grab("03b-dance");
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 20000);
  await until(() => ghost.evaluate(() => window.__ghost.mood === "idle" && !window.__ghost.anim?.action), 8000);

  // ---------- Waving for an approval; a click opens it ----------
  await ui.evaluate(() => { if (!document.body.classList.contains("sb-closed")) document.querySelector("#toggle-sidebar").click(); });
  await ui.evaluate(() => window.api.send("agent:send", "APPROVE buy the hub"));
  const waving = await until(() => ghost.evaluate(() => window.__ghost.mood === "waiting"), 10000);
  check("request_approval → waving for attention", !!waving);
  check("…with a bubble that says it needs you", /need your OK/.test(await ghost.evaluate(() => window.__ghost.bubble)));
  await sleep(500);
  await grab("04-waiting");
  await ghost.click("#ghost .hit");
  // (a single click waits out the double-click window before it acts)
  const acted = await until(() => ghost.evaluate(() => window.__ghost.acts.includes("approval")), 3000, 50);
  const opened = acted && await until(() => ui.evaluate(() => !document.body.classList.contains("sb-closed") && !!document.querySelector(".gp-approve:not([data-resolved])")), 5000);
  check("clicking the ghost opens the approval in the sidebar", !!opened);
  await ui.locator(".gp-approve:not([data-resolved]) .gp-btn-primary").last().click();
  check("…approving lets the run finish", !!(await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 30000)));
  await until(() => ghost.evaluate(() => window.__ghost.mood === "idle"), 5000);

  // ---------- Pointing: the agent's show_visual → the ghost flies to the element ----------
  ({ w, g } = await geo());
  const home = { x: g.cx, y: g.cy };
  const target = await work.evaluate(() => { const r = document.getElementById("target").getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const tScreen = { x: w.sx + w.page.x + target.x, y: w.sy + w.page.y + target.y, w: target.w, h: target.h };
  await until(() => ghost.evaluate(() => !window.__ghost.react && !window.__ghost.bubble), 6000);
  const restLayer = await ghostLayer().catch(() => null); // the ghost at rest, for the flight frames below
  const flightsBefore = await ghost.evaluate(() => window.__ghost.flights);
  await ui.evaluate(() => window.api.send("agent:send", "SHOWTOOL point at the subscribe button"));
  const took = await until(() => ghost.evaluate((n) => window.__ghost.flights > n, flightsBefore), 20000, 15);
  check("show_visual starts a flight", !!took);
  const path_ = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 1800) { path_.push(await ghost.evaluate(() => ({ x: window.__ghost.at?.x, y: window.__ghost.at?.y, flying: document.getElementById("ghost").classList.contains("flying") })).catch(() => null)); }
  const pts = path_.filter(Boolean);
  const pointed = await until(() => ghost.evaluate(() => window.__ghost.point), 4000);
  ({ g } = await geo());
  const dx = Math.max(tScreen.x - g.cx, 0, g.cx - (tScreen.x + tScreen.w)), dy = Math.max(tScreen.y - g.cy, 0, g.cy - (tScreen.y + tScreen.h));
  check("show_visual → the ghost flies next to the target and points", !!pointed && Math.hypot(dx, dy) < 62 * 1.2, JSON.stringify({ pointed, ghost: { x: g.cx, y: g.cy }, tScreen }));
  check("…with the label in its bubble", /Click this one/.test(g.bubble), g.bubble);
  check("…in its 3D point pose (arm out towards the target)", (await ghost.evaluate(() => window.__ghost.anim?.base)) === "point", JSON.stringify(await ghost.evaluate(() => window.__ghost.anim)));
  if (process.env.GP_GHOST_DEBUG) console.log(await ghost.evaluate(() => window.__ghost.log.join(" | ")));
  // Curved: the path leaves the straight line from home to the target by a good margin, and scales up mid-flight.
  const end = { x: g.cx, y: g.cy }, L = Math.hypot(end.x - home.x, end.y - home.y) || 1;
  const off = Math.max(0, ...pts.map((p) => Math.abs((end.x - home.x) * (home.y - p.y) - (home.x - p.x) * (end.y - home.y)) / L));
  const distinct = new Set(pts.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`)).size;
  check("…along a curved path (Bézier, not a straight line)", off > 25, JSON.stringify({ off, samples: pts.length }));
  check("…moving smoothly (many distinct positions while flying)", distinct >= 8 && pts.some((p) => p.flying), JSON.stringify({ distinct, samples: pts.length }));
  await sleep(300);
  await grab("06-pointing");
  await flightFrames(restLayer, pts);
  const back = await until(async () => { const r = await geo(); return Math.hypot(r.g.cx - home.x, r.g.cy - home.y) < 4 && !r.g.point ? r : null; }, 9000);
  check("…then floats back home", !!back);
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 20000);
  await work.keyboard.press("Escape").catch(() => {});

  // ---------- Gaming mode: tiny, quiet, never over the page; the wellbeing nudge ----------
  await ui.evaluate(() => window.api.send("gaming:set", { on: true }));
  const tiny = await until(() => ghost.evaluate(() => window.__ghost.gaming && window.__ghost.size === 31), 6000);
  check("gaming mode → the ghost shrinks to half size", !!tiny);
  const still = await until(async () => {
    const a = await ghost.evaluate(() => ({ ...window.__ghost.gl, base: window.__ghost.anim?.base }));
    if (a.mode !== "paused" || a.why !== "gaming") return null;
    await sleep(700);
    const b = await ghost.evaluate(() => window.__ghost.gl.frames);
    return b === a.frames ? a : null;
  }, 5000, 100);
  check("…and stops drawing while you play (one still frame, tiny pose)", !!still && still.base === "mini", JSON.stringify(await ghost.evaluate(() => ({ gl: window.__ghost.gl, base: window.__ghost.anim?.base }))));
  await sleep(300);
  ({ w, g } = await geo());
  const pg = { x: w.sx + w.page.x, y: w.sy + w.page.y, w: w.page.w, h: w.page.h };
  check("…and parks outside the page, so it never covers the game", g.cy + 31 / 2 <= pg.y + 2, JSON.stringify({ g: { x: g.cx, y: g.cy }, pg }));
  const nudge = await until(() => ghost.evaluate(() => /gaming for 3 hours/.test(window.__ghost.bubble) ? window.__ghost.bubble : null), 8000);
  check("…after three (test) hours: a yawn and a gentle nudge", !!nudge && (await ghost.evaluate(() => window.__ghost.reacts.includes("yawn"))), nudge);
  await grab("07-gaming-nudge");
  await ui.evaluate(() => window.api.send("gaming:set", { on: false }));
  check("gaming off → full size again", !!(await until(() => ghost.evaluate(() => !window.__ghost.gaming && window.__ghost.size === 62), 6000)));
  await sleep(700);

  // ---------- The quick menu, double-click, hide ----------
  // (a click opens the ghost chat now, electron/ghost-chat.js and test/e2e-ghost-chat.js; the menu is on right-click)
  await ghost.click("#ghost .hit", { button: "right" });
  const menu =await until(() => ghost.evaluate(() => window.__ghost.menu && !document.getElementById("menu").hidden), 3000);
  const items = (await ghost.locator("#menu button b").allTextContents()).join("|");
  check("a right-click opens the quick menu (Ask / Show me / Wardrobe / Pause agent / Hide)", !!menu && items.startsWith("Ask Ghost-Prime|Show me|Wardrobe|Pause agent|Hide for 1 hour"), JSON.stringify({ menu, items }));
  check("…Pause agent is off while nothing runs", await ghost.locator('#menu button[data-act="pause"]').isDisabled());
  await grab("08-menu");
  await ghost.click("#ghost .hit"); // closes it
  await sleep(400);
  await ui.evaluate(() => { if (!document.body.classList.contains("sb-closed")) document.querySelector("#toggle-sidebar").click(); });
  await sleep(300);
  await ghost.dblclick("#ghost .hit");
  check("a double-click opens the sidebar", !!(await until(() => ui.evaluate(() => !document.body.classList.contains("sb-closed")), 3000)));
  await sleep(400);
  await ghost.click("#ghost .hit", { button: "right" });
  await until(() => ghost.evaluate(() => window.__ghost.menu), 3000);
  await ghost.click('#menu button[data-act="hide"]');
  check("Hide for 1 hour hides it", !!(await until(() => ghost.evaluate(() => window.__ghost.hidden), 5000)));
  const paused = await until(async () => { const a = await ghost.evaluate(() => window.__ghost.gl); if (a.mode !== "paused") return null; await sleep(500); return (await ghost.evaluate(() => window.__ghost.gl.frames)) === a.frames ? a : null; }, 4000);
  check("…and stops rendering while hidden", !!paused, JSON.stringify(await ghost.evaluate(() => window.__ghost.gl)));
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
  check("…and remembers until when", (saved.ghostBuddy?.hiddenUntil ?? 0) > Date.now() + 50 * 60_000, JSON.stringify(saved.ghostBuddy));

  // ---------- Settings hub ----------
  await ui.fill("#address", "ghost://settings");
  await ui.press("#address", "Enter");
  const hub = await until(async () => { const t = await work.evaluate(() => document.body.innerText).catch(() => ""); return /Ghost buddy/.test(t) && /Wellbeing nudges/.test(t) && /Ghost personality/.test(t) ? t : null; }, 10000);
  check("ghost://settings has the ghost buddy's rows", !!hub);
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
// The ghost buddy never leaves errors in the log (sends to a closing window are guarded).
const ghostErrors = appLog.join("").split(/\r?\n/).filter((l) => /ghost-buddy|\[ghost\]/i.test(l) && /error|disposed|Uncaught/i.test(l));
check("the app log has no ghost buddy errors", !ghostErrors.length, ghostErrors.slice(0, 5).join(" | "));

// ---------- Without WebGL (--disable-gpu: no hardware GL, and software GL is refused): the 2D ghost ----------
{
  const fbDir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-ghost-2d-")), fbData = path.join(fbDir, "profile"), fbPort = path.join(fbData, "DevToolsActivePort");
  fs.mkdirSync(fbData, { recursive: true });
  fs.writeFileSync(path.join(fbData, "settings.json"), JSON.stringify({ restoreTabs: false }));
  const fb = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), [".", "--disable-gpu"], { env: { ...env, GP_USER_DATA: fbData, GP_OFFLINE: "1", GP_NO_INTRO: "1" } });
  fb.stdout.on("data", () => {}); fb.stderr.on("data", () => {});
  let b = null;
  try {
    const port = await until(async () => fs.existsSync(fbPort) && fs.readFileSync(fbPort, "utf8").split("\n")[0].trim(), 30000);
    b = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
    const gp = await until(async () => b.contexts().flatMap((c) => c.pages()).find((p) => /ui\/ghost-buddy\.html(\?|$)/.test(p.url())), 15000);
    const st = gp && await until(() => gp.evaluate(() => window.__ghost.renderer === "css" && window.__ghost.glError ? { r: window.__ghost.renderer, err: window.__ghost.glError,
      bob: getComputedStyle(document.querySelector("#ghost .bob")).animationName, blink: getComputedStyle(document.querySelector(".eyes")).animationName, svg: getComputedStyle(document.querySelector(".face")).display } : null), 10000);
    check("no WebGL → it falls back to the 2D ghost by itself", !!st && st.svg !== "none", JSON.stringify(st ?? (gp && await gp.evaluate(() => ({ r: window.__ghost.renderer, err: window.__ghost.glError })))));
    check("…which floats and blinks (CSS animations, no loop)", !!st && /gb-float/.test(st.bob) && /gb-blink/.test(st.blink), JSON.stringify(st));
  } catch (err) { check("2D fallback launch", false, err.stack); }
  finally { await b?.close().catch(() => {}); fb.kill(); await sleep(800); try { fs.rmSync(fbDir, { recursive: true, force: true, maxRetries: 5 }); } catch {} }
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(`Screenshots: ${shots}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll ghost buddy checks passed");
process.exit(failures ? 1 : 0);
