// End-to-end test of the ghost as a desktop pet (electron/ghost-pet.js + the buddy's "pet" window in
// electron/ghost-buddy.js) in the real app. The other windows come from a file instead of the helper
// (GP_PET_FAKE_WINDOWS, in DIP) and wandering runs on a fast test clock (GP_PET_TICK_MS):
//   "Live on the desktop" (the ghost menu) → the ghost's window covers the display, click-through · it wanders
//   (its spot changes over time) · a tab playing music → it dances · a fullscreen foreground window → hidden
//   (and drawing nothing), back when it's gone · "Back into the browser" → the small window again.
//   node test/e2e-desktop-pet.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 150) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-pet-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const winFile = path.join(dir, "windows.json");
const setWindows = (o) => fs.writeFileSync(winFile, JSON.stringify(o));
setWindows({ fg: { full: false, shell: true }, wins: [[220, 260, 900, 520, 0]] });
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));

// A page that plays a quiet looping tone, so the media island (electron/media.js) says something's playing.
const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><title>Tone</title><audio id="a" loop></audio><script>
    const rate = 8000, n = rate * 4, b = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o, s) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
    w(0, "RIFF"); b.setUint32(4, 36 + n * 2, true); w(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, "data"); b.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) b.setInt16(44 + i * 2, Math.sin(i / rate * 2 * Math.PI * 440) * 300, true);
    a.src = URL.createObjectURL(new Blob([b], { type: "audio/wav" })); a.play();
  </script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1",
    GP_PET_FAKE_WINDOWS: winFile, GP_PET_TICK_MS: "1300", GP_PET_POLL_MS: "300" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections = [await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)];
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (await test(p).catch(() => false)) return p; return null; };
  const pageWhere = async (test, ms = 10000) => {
    let p = await until(() => find(test), ms);
    for (let i = 0; !p && i < 3; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const isGhost = async (p) => /ui\/ghost-buddy\.html(\?|$)/.test(await p.evaluate(() => location.href));
  const ui = await pageWhere(async (p) => (await p.evaluate(() => location.href)).endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1, 20000);
  const work = await pageWhere(async (p) => (await p.evaluate(() => location.href)).includes("newtab.html"));

  // ---------- In the browser to begin with ----------
  let ghost = await pageWhere(async (p) => (await isGhost(p)) && (await p.evaluate(() => !!window.__ghost?.pet && document.visibilityState === "visible")), 15000);
  check("the ghost buddy starts in the browser (pet off, offered in its menu)", !!ghost && (await ghost.evaluate(() => window.__ghost.pet.on === false && window.__ghost.pet.available === true)),
    ghost && JSON.stringify(await ghost.evaluate(() => window.__ghost.pet)));
  const small = await ghost.evaluate(() => ({ w: innerWidth, h: innerHeight }));

  // ---------- "Live on the desktop" (its menu) ----------
  await ghost.evaluate(() => window.ghostBridge.send("ghost:act", "pet"));
  ghost = await pageWhere(async (p) => (await isGhost(p)) && (await p.evaluate(() => window.__ghost?.pet?.on === true && document.visibilityState === "visible")), 15000);
  check("enabling desktop mode moves the ghost into a desktop window", !!ghost);
  const geo = await ghost.evaluate(() => ({ w: innerWidth, h: innerHeight, sx: screenX, sy: screenY, scr: { w: screen.width, h: screen.height }, pet: window.__ghost.pet }));
  check("…whose bounds are the display's bounds", geo.w === geo.scr.w && geo.h === geo.scr.h && geo.pet.bounds?.width === geo.scr.w && geo.pet.bounds?.height === geo.scr.h, JSON.stringify(geo));
  check("…click-through (only the ghost takes the mouse)", geo.pet.clickThrough === true, JSON.stringify(geo.pet));
  check("…and a smaller window than before is gone", small.w < geo.w, JSON.stringify({ small, geo }));
  const p0 = await until(() => ghost.evaluate(() => window.__ghost.place), 5000);
  check("the ghost is placed inside it", !!p0 && p0.x > 0 && p0.x < geo.w && p0.y > 0 && p0.y < geo.h, JSON.stringify(p0));
  // The fake window's title bar is at y = 260 (DIP): it sits on it (its hem on the edge) at some point.
  const perched = await until(async () => { const p = await ghost.evaluate(() => window.__ghost.place); return p && Math.abs(p.y + geo.sy - (260 - 62 * 0.46)) < 6 && p.x + geo.sx > 220 && p.x + geo.sx < 1120 ? p : null; }, 40000, 150);
  check("it sits on top of another window's title bar", !!perched, JSON.stringify(await ghost.evaluate(() => ({ place: window.__ghost.place, pet: window.__ghost.pet }))));

  // ---------- It wanders ----------
  const seen = new Set();
  const wandered = await until(async () => { const p = await ghost.evaluate(() => window.__ghost.place); if (p) seen.add(`${Math.round(p.x / 8)},${Math.round(p.y / 8)}`); return seen.size >= 3; }, 25000, 250);
  check("it wanders: its position changes over time (test clock)", !!wandered, JSON.stringify([...seen]));

  // ---------- Music → it dances ----------
  await ui.mouse.move(4, 400);
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", web);
  await ui.press("#address", "Enter");
  await until(async () => (await work.evaluate(() => location.href)).startsWith(web));
  const danced = await until(() => ghost.evaluate(() => (window.__ghost.anims ?? []).includes("dance") || window.__ghost.anim?.clips && (window.__ghost.anims ?? []).includes("spin")), 20000, 300);
  check("a tab playing music → it dances (the dance clip)", !!danced && (await ghost.evaluate(() => window.__ghost.anims.includes("dance"))), JSON.stringify(await ghost.evaluate(() => ({ anims: window.__ghost.anims, pet: window.__ghost.pet }))));
  await work.evaluate(() => document.querySelector("audio")?.pause()).catch(() => {});

  // ---------- A fullscreen app in front → hidden, drawing nothing ----------
  setWindows({ fg: { x: 0, y: 0, w: geo.scr.w, h: geo.scr.h, full: true, shell: false }, wins: [] });
  const hid = await until(() => ghost.evaluate(() => (document.visibilityState === "hidden" || window.__ghost.hidden ? { vis: document.visibilityState, gl: window.__ghost.gl?.mode } : null)), 8000);
  check("a fullscreen foreground window → the ghost hides", !!hid, JSON.stringify(await ghost.evaluate(() => ({ vis: document.visibilityState, hidden: window.__ghost.hidden }))));
  const still = await until(() => ghost.evaluate(() => (window.__ghost.renderer !== "webgl" || window.__ghost.gl?.mode === "paused" ? true : null)), 5000);
  check("…and stops drawing", !!still, JSON.stringify(await ghost.evaluate(() => window.__ghost.gl)));
  setWindows({ fg: { full: false, shell: true }, wins: [[220, 260, 900, 520, 0]] });
  const back = await until(() => ghost.evaluate(() => (document.visibilityState === "visible" && !window.__ghost.hidden ? true : null)), 8000);
  check("…and comes back when it's gone", !!back);

  // ---------- "Back into the browser" ----------
  await ghost.evaluate(() => window.ghostBridge.send("ghost:act", "pet"));
  ghost = await pageWhere(async (p) => (await isGhost(p)) && (await p.evaluate(() => window.__ghost?.pet?.on === false && document.visibilityState === "visible")), 15000);
  const after = ghost && await ghost.evaluate(() => ({ w: innerWidth, h: innerHeight, scr: screen.width, place: window.__ghost.place ?? null }));
  check("disabling returns it to the browser (its small window again)", !!after && after.w === small.w && after.w < after.scr, JSON.stringify(after));
  const settings = JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8"));
  check("…and the setting is saved off", settings.ghostPet?.on === false, JSON.stringify(settings.ghostPet));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(800);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll desktop pet checks passed");
process.exit(failures ? 1 : 0);
