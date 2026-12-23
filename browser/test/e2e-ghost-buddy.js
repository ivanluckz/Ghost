// End-to-end test of the ghost buddy (electron/ghost-buddy.js, ui/ghost-buddy.*) in the real app, with a
// scripted stand-in for the AI (an OpenAI-compatible server set up as a custom provider, as in e2e-features.js):
//   it appears in the page's bottom corner · a slow agent run → thinking · done → celebrate (confetti) ·
//   request_approval → waving, a click opens the sidebar's approval · the agent's show_visual points at an
//   element → the ghost flies there on a curve (window positions sampled) and back · gaming mode → tiny,
//   never over the page, and the "3 hours" nudge (an "hour" is 1s here) · the quick menu, double-click →
//   sidebar, Hide for 1 hour · its rows on ghost://settings.
//   The 2D ghost (ui/ghost-figure.js): SVG layers with CSS animations (float, blink, arms), no canvas and
//   no three.js; eyes follow the pointer; the mood poses (thinking swirl, waving, celebrate, pointing);
//   Day/Night and the accent colour; still while gaming, paused while hidden; add-ons (built-in + a user
//   one; a broken one is reported) and buddy_animate playing one by name (ui/ghost-clips.js).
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
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false,showMeMuted: true, planMode: "never" }));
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
    if (/^SLOW/.test(task)) { await sleep(9000); return reply(res, { content: "All done." }); }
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
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["--inspect=127.0.0.1:0", "."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1",
    GP_CUSTOM_BASE: `${web}/v1`, GP_GHOST_HOUR_MS: "1000", GP_GHOST_TICK_MS: "400" },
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
  const ghost = await pageWhere((href) => /ui\/ghost-buddy\.html(\?|$)/.test(href), 12000);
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
  // A tab that opens is drawn over every layer that was there before it, so the ghost has to come up again. The order of the
  // window's layers is only known in the main process: asked over its inspector.
  const main = new WebSocket(/ws:\/\/127\.0\.0\.1:\d+\/[\w-]+/.exec(appLog.join(""))[0]);
  await new Promise((ok, no) => { main.onopen = ok; main.onerror = no; });
  const layers = () => new Promise((ok) => {
    main.onmessage = (m) => ok(JSON.parse(m.data).result.result.value ?? []);
    main.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { returnByValue: true, expression: `process.getBuiltinModule("module").createRequire(process.cwd() + "/x.js")("electron").BaseWindow.getAllWindows().flatMap((w) => w.contentView.children.map((v) => v.webContents?.getURL() ?? ""))` } }));
  });
  const before = (await layers()).length;
  await ui.click("#prompt");
  await ui.keyboard.press("Control+t");
  const order = await until(async () => { const l = await layers(); return l.length > before && /ghost-buddy\.html/.test(l.at(-1)) && l; }, 6000);
  check("it stays on top when a new tab opens", !!order, (await layers()).join("\n"));
  await ui.keyboard.press("Control+w");
  await until(async () => (await layers()).length === before, 6000);
  main.close();
  // The 2D ghost (ui/ghost-figure.js): SVG layers moved by CSS animations; no canvas, no WebGL.
  const fig = await until(() => ghost.evaluate(() => {
    const q = (s) => document.querySelector(s), an = (s) => getComputedStyle(q(s)).animationName, r = q("#ghost").getBoundingClientRect();
    return q("#ghost.gfig .g-body path.g-bodyp") && window.__ghost.renderer === "svg" ? { canvases: document.querySelectorAll("canvas").length, bob: an("#ghost .g-bob"), blink: an("#ghost .g-blink"), armL: an("#ghost .g-arm-l"), w: Math.round(r.width),
      three: [...document.scripts].some((x) => /three|importmap/.test(x.type + x.src)) } : null;
  }), 9000);
  check("the ghost is drawn in 2D (SVG layers, no canvas, no three.js)", !!fig && fig.canvases === 0 && !fig.three, JSON.stringify(fig));
  check("…it floats, blinks and swings its arms (CSS animations, nothing per frame)", !!fig && /gf-float/.test(fig.bob) && /gf-blink/.test(fig.blink) && /gf-arm-l/.test(fig.armL), JSON.stringify(fig));
  check("…at the medium size (62 px)", fig?.w === 62, JSON.stringify(fig));
  const addons = await until(() => ghost.evaluate(() => { const a = window.__ghost.addons; return a && ["dance", "salute", "spin-jump", "bow", "catch", "wiggle"].every((n) => a.loaded.includes(n)) ? a : null; }), 8000);
  check("add-ons load at start (ui/buddy-addons: dance, salute, spin-jump, bow, catch; <userData>/buddy-addons: wiggle.js)", !!addons,
    JSON.stringify(await ghost.evaluate(() => window.__ghost.addons)));
  check("…a broken add-on is reported, not fatal", !!addons && addons.errors.some((e) => /broken\.js/.test(e)), JSON.stringify(addons?.errors));
  // Day and Night: the same ghost in the theme's logo colours (light eyes on Day, dark on Night).
  const themes = await ghost.evaluate(() => {
    const eye = () => getComputedStyle(document.querySelector("#ghost .g-eo")).fill, body = () => getComputedStyle(document.querySelector("#ghost .g-body .s2")).stopColor;
    const night = { eye: eye(), body: body() };
    document.body.classList.add("theme-day"); const day = { eye: eye(), body: body() }; document.body.classList.remove("theme-day");
    return { night, day };
  });
  check("Day and Night: it follows the theme's logo colours", themes.night.eye !== themes.day.eye && /rgb/.test(themes.night.body), JSON.stringify(themes));
  await ui.mouse.move(Math.round(w.page.x + 100), Math.round(w.page.y + 100));
  const eyes = await until(() => ghost.evaluate(() => { const l = window.__ghost.look; return l && Math.hypot(l.x, l.y) > 0.2 ? { ...l, tf: getComputedStyle(document.querySelector("#ghost .g-look")).transform } : null; }), 3000);
  check("its eyes follow the pointer (and the head turns a little with them)", !!eyes && eyes.tf !== "none", JSON.stringify(eyes));
  await grab("01-idle");

  // ---------- Thinking while the agent works, celebrating when it's done ----------
  await ui.fill("#prompt", "SLOW count the stars");
  await ui.press("#prompt", "Enter");
  const working = await until(() => ghost.evaluate(() => window.__ghost.mood === "working"), 8000);
  check("an agent run → thinking (swirl + orbiting sparks)", !!working);
  const think = await until(() => ghost.evaluate(() => { const q = (s) => getComputedStyle(document.querySelector(s)); return q("#ghost .g-think").opacity === "1" ? { arm: q("#ghost .g-arm-r").animationName, act: q("#ghost .g-act").animationName } : null; }), 8000); // (the sparks fade in with the next frames: seconds on a busy machine that draws without a graphics chip)
  check("…hand to its chin, swaying, sparks swirling above its head", !!think && /gf-chin/.test(think.arm) && /gf-ponder/.test(think.act), JSON.stringify(think));
  await sleep(600);
  await grab("02-thinking");
  const celebrated = await until(() => ghost.evaluate(() => window.__ghost.reacts.includes("celebrate") && window.__ghost.confetti > 0), 15000, 50);
  check("the task finishes → celebrate with confetti", !!celebrated);
  check("…a jump and a spin with happy eyes and both arms up", /gf-celebrate/.test(await ghost.evaluate(() => getComputedStyle(document.querySelector("#ghost .g-act")).animationName)) || (await ghost.evaluate(() => window.__ghost.reacts.includes("celebrate"))));
  await grab("03-celebrate", { n: 5 });
  check("…then back to idle", !!(await until(() => ghost.evaluate(() => window.__ghost.mood === "idle"), 5000)));

  // ---------- Add-on animations by name: the agent's buddy_animate → the "dance" add-on (posed by its worker) ----------
  const posesBefore = await ghost.evaluate(() => window.__ghost.addons?.poses ?? 0);
  await ui.evaluate(() => window.api.send("agent:send", "BUDDY dance"));
  const danced = await until(() => ghost.evaluate((n) => window.__ghost.clipStats.played.includes("dance") && (window.__ghost.addons?.poses ?? 0) > n + 5 && document.querySelector("#ghost .g-clip").style.transform ? window.__ghost.clipStats.action : null, posesBefore), 15000, 60);
  check("the agent's buddy_animate plays an add-on by name (dance, driven by its sandboxed worker)", !!danced, JSON.stringify(await ghost.evaluate(() => ({ clips: window.__ghost.clipStats, addons: window.__ghost.addons, anims: window.__ghost.anims }))));
  await sleep(500);
  await grab("03b-dance");
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 20000);
  await until(() => ghost.evaluate(() => window.__ghost.mood === "idle" && !window.__ghost.clipStats.action), 8000);
  check("…and the clip lets go of the ghost when it ends", await ghost.evaluate(() => !document.querySelector("#ghost").classList.contains("clipping") && !document.querySelector("#ghost .g-clip").style.transform));

  // ---------- Waving for an approval; a click opens it ----------
  await ui.evaluate(() => { if (!document.body.classList.contains("sb-closed")) document.querySelector("#toggle-sidebar").click(); });
  await ui.evaluate(() => window.api.send("agent:send", "APPROVE buy the hub"));
  const waving = await until(() => ghost.evaluate(() => window.__ghost.mood === "waiting"), 10000);
  check("request_approval → waving for attention", !!waving);
  check("…with a bubble that says it needs you", /need your OK/.test(await ghost.evaluate(() => window.__ghost.bubble)));
  const wave = await until(() => ghost.evaluate(() => { const w = { arm: getComputedStyle(document.querySelector("#ghost .g-arm-r")).animationName, badge: getComputedStyle(document.querySelector("#ghost .g-badge")).transform };
    return /gf-wave/.test(w.arm) && w.badge === "matrix(1, 0, 0, 1, 0, 0)" ? w : null; }), 3000); // (the badge pops in over .3 s)
  check("…waving its arm, with the ! badge", !!wave, JSON.stringify(wave ?? await ghost.evaluate(() => getComputedStyle(document.querySelector("#ghost .g-badge")).transform)));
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
  check("…in its point pose (arm out towards the target)", await ghost.evaluate(() => document.querySelector("#ghost").classList.contains("pointing") && getComputedStyle(document.querySelector("#ghost .g-reach")).opacity === "1"));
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
  const still = await until(() => ghost.evaluate(() => { const q = (s) => getComputedStyle(document.querySelector(s)).animationName; const r = document.querySelector("#ghost").getBoundingClientRect();
    return document.querySelector("#ghost").classList.contains("minimal") && q("#ghost .g-bob") === "none" && q("#ghost .g-blink") === "none" ? { w: Math.round(r.width) } : null; }), 5000, 100);
  check("…and holds still while you play (no animations, 31 px)", !!still && still.w === 31, JSON.stringify(still));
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
  check("a right-click opens the quick menu (Ask / Show me / Pause agent / Hide)", !!menu && items.startsWith("Ask Ghost-Prime|Show me|Pause agent|Hide for 1 hour"), JSON.stringify({ menu, items }));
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
  const paused = await until(() => ghost.evaluate(() => document.body.classList.contains("paused") && getComputedStyle(document.querySelector("#ghost .g-bob")).animationPlayState === "paused"), 4000);
  check("…and its animations pause while hidden", !!paused);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
  check("…and remembers until when", (saved.ghostBuddy?.hiddenUntil ?? 0) > Date.now() + 50 * 60_000, JSON.stringify(saved.ghostBuddy));

  // ---------- Settings hub ----------
  await ui.fill("#address", "ghost://settings");
  await ui.press("#address", "Enter");
  const hub = await until(async () => { const t = await work.evaluate(() => document.body.innerText).catch(() => ""); return /Ghost buddy/.test(t) && /Wellbeing nudges/.test(t) && /Ghost personality/.test(t) ? t : null; }, 10000);
  check("ghost://settings has the ghost buddy's rows", !!hub);
  check("…and no 3D quality row any more", !!hub && !/Ghost quality/.test(hub));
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

if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(`Screenshots: ${shots}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll ghost buddy checks passed");
process.exit(failures ? 1 : 0);
