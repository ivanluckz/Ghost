// End-to-end test of video wallpapers (electron/video-wallpaper.js, ui/fx-video-wall.js) in the real app, no model calls:
//   a tiny blue webm and an orange H.264 mp4 (test/fixtures) · "Choose video…"
//   (GP_TEST_VIDEO_FILE bypasses the dialog) adds it to the library and plays it behind the chrome · "Match wallpaper"
//   turns --gp-accent bluish within seconds · every effect draws through the shader and changes the pixels · the
//   new-tab page and ghost:// pages show it · pausing on hide, gaming mode and battery · rename/delete · a file that
//   isn't a video is refused · settings and the library survive a restart · CPU with GP_PERF before/after.
//   node test/e2e-video-wallpaper.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-vwall-"));
const userData = path.join(dir, "profile");
const clip = path.join(dir, "blue-clip.webm");
const clip2 = path.join(dir, "orange-clip.mp4");
const bogus = path.join(dir, "not-a-video.mp4");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, accent: "auto", startupAnimation: false }));
fs.writeFileSync(bogus, Buffer.from("this is not a video at all ".repeat(200)));
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")); } catch { return {}; } };

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));

const appLog = [];
function launch() {
  const portFile = path.join(userData, "DevToolsActivePort");
  fs.rmSync(portFile, { force: true });
  const proc = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_PERF: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
      GP_TEST_VIDEO_FILE: clip, GP_TEST_VIDEO_HOOKS: "1", GP_LOCK_HELLO: "0", GP_TEST_ON_BATTERY: "0" }, // plugged in, even if the laptop isn't
  });
  proc.stderr.on("data", (d) => appLog.push(String(d)));
  proc.stdout.on("data", (d) => appLog.push(String(d)));
  return { proc, portFile };
}
async function connect({ portFile }) {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  const connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test, ms = 8000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  return { cdp, connections, pageWhere };
}
const accentRgb = (page, sel = "body") => page.evaluate((s) => {
  const v = getComputedStyle(document.querySelector(s)).getPropertyValue("--gp-accent").trim();
  const c = document.createElement("canvas").getContext("2d"); c.fillStyle = v; const h = c.fillStyle; // normalises to #rrggbb
  return /^#[0-9a-f]{6}$/i.test(h) ? [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) : null;
}, sel);
const bluish = (rgb) => !!rgb && rgb[2] > rgb[0] + 30 && rgb[2] >= rgb[1];
const perfCpu = (from) => {
  const lines = appLog.slice(from).join("").split("\n").filter((l) => l.includes("[perf]"));
  const parsed = lines.map((l) => { try { return JSON.parse(l.slice(l.indexOf("{"))); } catch { return null; } }).filter(Boolean);
  if (!parsed.length) return null;
  const avg = (f) => Math.round(parsed.reduce((s, p) => s + f(p), 0) / parsed.length * 10) / 10;
  return { total: avg((p) => p.cpu), gpu: avg((p) => p.top.filter((t) => t.type === "GPU").reduce((s, t) => s + t.cpu, 0)),
    ui: avg((p) => p.top.filter((t) => /ui\/index\.html/.test(t.url)).reduce((s, t) => s + t.cpu, 0)), samples: parsed.length };
};

let app = launch();
const browsers = [];
try {
  let { connections, pageWhere } = await connect(app);
  browsers.push(...connections);
  check("app starts", connections.length > 0, appLog.join("").slice(-600));
  let ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  let work = await pageWhere((href) => href.includes("newtab.html"));

  // ---------- The test videos: tiny fixtures with known colours (test/fixtures, made with ffmpeg) ----------
  // (MediaRecorder on a canvas gives empty files in this Electron build, so they are shipped instead.)
  fs.copyFileSync(path.resolve("test/fixtures/video-wall-blue.webm"), clip); // mostly #1e5bff, VP8
  fs.copyFileSync(path.resolve("test/fixtures/video-wall-orange.mp4"), clip2); // mostly #ff6a1a, H.264
  check("the fixtures are small", fs.statSync(clip).size < 300000 && fs.statSync(clip2).size < 300000);

  const go = async (url, expect = url) => {
    await ui.mouse.move(4, 400);
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await work.evaluate(() => location.href)).startsWith(expect));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
  };

  // CPU (GP_PERF logs every 5 s), with the tab on about:blank so only the wallpaper differs.
  const perf = {};
  const measure = async (label, url = "about:blank") => {
    if (url) await go(url);
    await sleep(1500);
    const mark = appLog.length;
    await sleep(16000);
    perf[label] = perfCpu(mark);
  };
  await measure("no video");

  // ---------- Choose a video ----------
  await go("ghost://video-wallpaper");
  check("ghost://video-wallpaper opens", await until(async () => /Video wallpaper/.test(await work.locator("h1").first().innerText())));
  const crimson = await accentRgb(ui);
  await work.click("#choose");
  check("Choose video… adds it to the library", await until(async () => (await work.locator(".vw-item").count()) === 1, 20000), await work.locator("#msg").innerText().catch(() => ""));
  check("it's copied into <userData>/wallpapers with a thumbnail", await until(async () => fs.readdirSync(path.join(userData, "wallpapers")).some((f) => f.endsWith(".webm"))
    && fs.readdirSync(path.join(userData, "wallpapers", "thumbs")).some((f) => f.endsWith(".jpg"))));
  check("the wallpaper setting is now video", saved().wallpaper === "video" && /^v[0-9a-f]{10}$/.test(saved().videoWall?.id ?? ""), JSON.stringify(saved().videoWall));
  const playing = await until(() => ui.evaluate(() => { const s = window.gpVideoWallState; return s?.on && s.video && !s.video.paused && s.wall.frames > 5 && s.canvas?.isConnected ? s.wall : null; }), 15000);
  check("it plays behind the window chrome (shader canvas, frames drawn)", !!playing, JSON.stringify(await ui.evaluate(() => window.gpVideoWallState?.wall ?? null)));
  check("drawn with WebGL", !!playing?.webgl);
  check("the video is muted and looped", await ui.evaluate(() => { const v = window.gpVideoWallState.video; return v.muted && v.loop; }));

  // ---------- Colour pickup ----------
  const blue = await until(async () => { const c = await accentRgb(ui); return bluish(c) ? c : null; }, 12000);
  check("Match wallpaper: --gp-accent turns bluish within a few seconds", !!blue, `${JSON.stringify(crimson)} → ${JSON.stringify(await accentRgb(ui))}`);
  check("the accent changed from crimson", !!blue && !!crimson && Math.abs(blue[0] - crimson[0]) > 60);
  const t1 = await work.evaluate(() => window.gpVwApi("test"));
  check("the main window sent sampled colours and the app pushed one update per change", t1.stats.colours >= 1 && t1.stats.pushes >= 1 && t1.stats.pushes <= t1.stats.colours, JSON.stringify(t1.stats));
  check("ghost:// pages get the colour in place", await until(async () => bluish(await accentRgb(work)), 8000), JSON.stringify(await accentRgb(work)));
  await sleep(5000);
  const t2 = await work.evaluate(() => window.gpVwApi("test"));
  check("a steady video doesn't keep re-skinning the app", t2.stats.pushes - t1.stats.pushes <= 1, JSON.stringify([t1.stats, t2.stats]));

  await measure("video behind the chrome");
  await go("ghost://video-wallpaper");

  // ---------- Effects ----------
  const effects = t1.payload ? (await work.evaluate(() => window.gpVwApi("state"))).effects.map(([id]) => id) : [];
  check("twelve effects", effects.length === 12, effects.join(","));
  const pixels = await ui.evaluate(async (ids) => {
    const v = window.gpVideoWallState.video;
    const gl = document.createElement("canvas"); gl.width = 96; gl.height = 54;
    const r = new window.gpVideoWall.Renderer(gl);
    const out = document.createElement("canvas"); out.width = 96; out.height = 54;
    const x = out.getContext("2d", { willReadFrequently: true });
    const grab = (effect) => { r.draw(v, v.videoWidth, v.videoHeight, { effect, strength: 1, duo: ["#001133", "#ffcc00"], gradient: { style: "linear", colors: ["#00ff88", "#ff00aa"], angle: 90, intensity: 1 }, blend: "overlay" }, 3); x.drawImage(gl, 0, 0); return x.getImageData(0, 0, 96, 54).data; };
    v.pause();
    const base = grab("original");
    const res = {};
    for (const id of ids) { const d = grab(id); let diff = 0; for (let i = 0; i < d.length; i += 4) diff += Math.abs(d[i] - base[i]) + Math.abs(d[i + 1] - base[i + 1]) + Math.abs(d[i + 2] - base[i + 2]); res[id] = Math.round(diff / (d.length / 4)); }
    v.play();
    return res;
  }, effects.filter((e) => e !== "original"));
  const flat = Object.entries(pixels).filter(([, d]) => d < 6).map(([id]) => id);
  check("every effect changes the pixels (shader output vs Original)", !flat.length, JSON.stringify(pixels));
  for (const id of ["neon", "duotone", "glass"]) {
    await work.evaluate((e) => window.gpVwApi("set", { v: JSON.stringify({ effect: e }) }), id);
    check(`effect "${id}" applies behind the chrome`, !!(await until(() => ui.evaluate((e) => window.gpVideoWallState?.wall?.effect === e && window.gpVideoWallState.cfg.effect === e, id), 5000)));
  }
  check("the effect is saved", saved().videoWall?.effect === "glass");
  check("the picker draws live effect previews", await until(() => work.evaluate(() => {
    const c = document.querySelector('#fx button[data-fx="neon"] canvas'); if (!c) return false;
    const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let s = 0; for (let i = 0; i < d.length; i += 16) s += d[i] + d[i + 1] + d[i + 2]; return s > 1000;
  }), 6000));

  // ---------- The new-tab page ----------
  await ui.click("#new-tab");
  const nt = await until(async () => { const p = await pageWhere((h) => h.includes("newtab.html"), 4000); return p && (await p.evaluate(() => window.gpNewTabVideo?.().on && window.gpNewTabVideo().canvas)) ? p : null; }, 15000);
  check("the new-tab page plays it too", !!nt);
  if (nt && process.env.GP_SHOTS) await nt.screenshot({ path: path.join(process.env.GP_SHOTS, "video-newtab.png") }).catch(() => {});
  if (nt && process.env.GP_SHOTS) await ui.screenshot({ path: path.join(process.env.GP_SHOTS, "video-chrome.png") }).catch(() => {});
  if (nt) { await sleep(2500); check("the island doesn't show the wallpaper as \"now playing\"", !/New tab/.test(await ui.locator("#isl-title").textContent().catch(() => "")), await ui.locator("#isl-title").textContent().catch(() => "")); }
  if (nt) { const m = appLog.length; await sleep(16000); perf["new-tab page open (full-size shader) + chrome"] = perfCpu(m); }
  if (nt) check("its accent follows the video", await until(async () => bluish(await accentRgb(nt, ".nt")), 6000), JSON.stringify(await accentRgb(nt, ".nt")));
  if (nt) check("the Customize switcher lists the video", await nt.evaluate(async () => { document.getElementById("nt-customize").click(); await new Promise((r) => setTimeout(r, 300)); return [...document.querySelectorAll(".nt-sw")].some((b) => b.dataset.id.startsWith("video:")); }));
  await ui.keyboard.press("Control+w").catch(() => {});
  await sleep(500);

  // ---------- Pausing ----------
  const reason = () => work.evaluate(() => window.gpVwApi("test").then((r) => r.reason));
  const chromePaused = (want) => until(() => ui.evaluate((w) => { const s = window.gpVideoWallState; return s?.on && s.video && s.video.paused === w && s.cfg.paused === w; }, want), 6000);
  await ui.click("#prompt").catch(() => {});
  await ui.keyboard.press("Control+Alt+g");
  check("gaming mode pauses it (the last frame stays)", (await until(async () => (await reason()) === "gaming", 6000)) && !!(await chromePaused(true)), await reason());
  { const m = appLog.length; await sleep(11000); perf["paused (gaming mode)"] = perfCpu(m); }
  check("the canvas keeps the last frame while paused", await ui.evaluate(() => window.gpVideoWallState.canvas.isConnected && !window.gpVideoWallState.canvas.hidden));
  await ui.keyboard.press("Control+Alt+g");
  check("leaving gaming mode plays it again", !!(await chromePaused(false)), await reason());
  await work.evaluate(() => window.gpVwApi("test", { battery: "1" }));
  check("on battery it pauses", (await reason()) === "battery" && !!(await chromePaused(true)));
  await work.evaluate(() => window.gpVwApi("test", { battery: "0" }));
  check("plugged in again it plays", !!(await chromePaused(false)));
  await ui.evaluate(() => window.api.send("win:min"));
  check("minimising the window pauses it", await until(async () => (await reason()) === "hidden", 6000), await reason());
  await work.evaluate(() => window.gpVwApi("test", { restore: "1" }));
  check("restoring plays it again", (await until(async () => (await reason()) === null, 6000)) !== null && !!(await chromePaused(false)), await reason());

  // ---------- Library ----------
  await work.reload();
  await work.waitForLoadState("domcontentloaded");
  const added = await work.evaluate((f) => window.gpVwApi("test", { add: f, use: "0" }), clip2);
  check("a second video joins the library", added.ok && fs.existsSync(path.join(userData, "wallpapers", "videos.json")) && JSON.parse(fs.readFileSync(path.join(userData, "wallpapers", "videos.json"), "utf8")).length === 2, JSON.stringify(added));
  const renamed = await work.evaluate((id) => window.gpVwApi("rename", { id, name: "Orange loop" }), added.id);
  check("rename", renamed.ok && renamed.videos.some((v) => v.name === "Orange loop"));
  const deleted = await work.evaluate((id) => window.gpVwApi("delete", { id }), added.id);
  check("delete removes it, its file and thumbnail", deleted.ok && deleted.videos.length === 1 && !fs.readdirSync(path.join(userData, "wallpapers")).some((f) => f.startsWith(added.id)));
  const refused = await work.evaluate((f) => window.gpVwApi("test", { add: f }), bogus);
  check("a file that isn't a playable video is refused (and nothing is kept)", !refused.ok && JSON.parse(fs.readFileSync(path.join(userData, "wallpapers", "videos.json"), "utf8")).length === 1, JSON.stringify(refused));
  check("the served file needs the per-launch key", await work.evaluate(async (id) => { try { const r = await fetch(`gp-wall://media/${id}?k=wrong`); return r.status === 403; } catch { return true; } }, saved().videoWall.id));

  // ---------- Hub ----------
  await go("ghost://settings");
  check("Settings → Appearance lists the video wallpaper rows", await until(async () => { const t = await work.locator("#general").innerText(); return /Video wallpaper/.test(t) && /Colours from the video/.test(t); }));

  // ---------- Restart ----------
  const effectBefore = saved().videoWall.effect, idBefore = saved().videoWall.id;
  for (const b of browsers) await b.close().catch(() => {});
  browsers.length = 0;
  app.proc.kill();
  await new Promise((r) => app.proc.once("exit", r));
  app = launch();
  ({ connections, pageWhere } = await connect(app));
  browsers.push(...connections);
  ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  check("after a restart the same video and effect come back and play", !!(await until(() => ui.evaluate((e) => { const s = window.gpVideoWallState; return s?.on && s.cfg.effect === e && s.video && !s.video.paused && s.wall.frames > 3; }, effectBefore), 20000))
    && saved().videoWall.id === idBefore, JSON.stringify(saved().videoWall));
  check("and the accent follows it again", !!(await until(async () => bluish(await accentRgb(ui)), 12000)), JSON.stringify(await accentRgb(ui)));

  // ---------- The lock screen ----------
  work = await pageWhere((href) => href.includes("newtab.html") || href.startsWith("ghost://"));
  await ui.fill("#address", "ghost://lock"); await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith("ghost://lock"));
  await work.waitForLoadState("domcontentloaded").catch(() => {});
  await work.fill("#pw", "ghost-1234"); await work.fill("#pw2", "ghost-1234"); await work.click("#pw-save");
  await until(() => work.locator("#opts").isVisible(), 8000);
  await work.click("#lock-now");
  const lockPage = await pageWhere((href) => href.endsWith("ui/lock.html"), 10000);
  check("the lock screen plays the video wallpaper", !!lockPage && !!(await until(() => lockPage.evaluate(() => { const s = window.gpLockVideo?.(); return s?.on && s.state.frames > 3 && s.state.playing; }), 10000)),
    JSON.stringify(await lockPage?.evaluate(() => window.gpLockVideo?.()).catch(() => null)));
  check("behind the lock screen, the chrome's copy pauses", !!(await until(() => ui.evaluate(() => window.gpVideoWallState?.cfg?.reason === "locked" && window.gpVideoWallState.video.paused), 6000)));
  if (lockPage) { await lockPage.fill("#pw", "ghost-1234").catch(() => {}); await lockPage.press("#pw", "Enter").catch(() => {}); }
  check("after unlocking it plays again", !!(await until(() => ui.evaluate(() => window.gpVideoWallState?.cfg && !window.gpVideoWallState.cfg.paused && !window.gpVideoWallState.video.paused), 10000)));

  console.log("\nPERF (GP_PERF, avg % of one core over ~15 s; total, GPU process, main UI renderer):");
  for (const [k, v] of Object.entries(perf)) console.log(`  ${k}: ${JSON.stringify(v)}`);
} catch (err) {
  failures++;
  console.log("FAIL (exception)", err?.stack ?? err);
  console.log(appLog.join("").slice(-2000));
} finally {
  for (const b of browsers) await b.close().catch(() => {});
  app.proc.kill();
  await sleep(500);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
