// End-to-end test of the compact, auto-hiding chrome (ui/fx-compact.js/.css) with vertical tabs in the real app:
//   the page fills almost the whole window · pointing at the top edge brings the bars back (and the page
//   moves down), moving away hides them · the same for the tab panel (left) and the sidebar (right) ·
//   Ctrl+L brings the address bar out · the title-bar island is gone (the floating pill replaces it).
//   node test/e2e-compact.js        (GP_SHOT=<dir> saves screenshots)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-compact-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false,verticalTabs: true, planMode: "never", showMeMuted: true }));

// A page that counts clicks and says whether it has the keyboard.
const server = http.createServer((req, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(`<!doctype html><title>Clicks</title><body style="margin:0;height:100vh;background:#123">
<script>window.clicks=0;addEventListener("mousedown",()=>window.clicks++);</script></body>`); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 40000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(120); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };
const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let browser, ui;
const shot = async (name) => { if (!process.env.GP_SHOT) return; const c = await ui.context().newCDPSession(ui); const { data } = await c.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(process.env.GP_SHOT, name), Buffer.from(data, "base64")); await c.detach(); };
const page = () => ui.evaluate(() => { const r = document.getElementById("page").getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), W: innerWidth, H: innerHeight }; });
// The test's pointer is synthetic; when the live page hides, Chromium reports the real (virtual) cursor,
// which sits elsewhere. A real mouse is one cursor, so keep re-sending the test's position.
let aim = null; const aimer = setInterval(() => { if (aim && ui) ui.mouse.move(aim.x, aim.y).catch(() => {}); }, 120);
const moveTo = async (x, y) => { aim = { x, y }; await ui.mouse.move(x, y); };
const has = (c) => ui.evaluate((c) => document.body.classList.contains(c), c);
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 30000);
  check("app starts", !!cdp, appLog.join("").slice(-400));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  check("auto-hide is on by default with vertical tabs", !!(await until(() => has("ah"), 8000)) && (await has("tabs-vertical")));
  await ui.evaluate(() => document.activeElement?.blur()); // (the address bar is focused at start, which keeps the bars out)
  await ui.mouse.move(600, 500); await sleep(2600);
  let p = await page();
  const strip = await ui.evaluate(() => { const r = document.querySelector(".gp-wpstrip")?.getBoundingClientRect(); return r?.width ? { l: Math.round(r.left), w: Math.round(r.width) } : null; });
  check("the page fills almost the whole window", p.y <= 12 && p.x <= 16 && p.w >= p.W - 34 - (strip ? strip.w + 10 : 0), JSON.stringify({ p, strip }));
  check("the web-panels strip sits at the right edge, not mid-page", !strip || strip.l >= p.W - strip.w - 16, JSON.stringify(strip));
  check("the title-bar island is gone (the floating pill replaces it)", await has("np-float"));
  await shot("compact-hidden.png");

  const vis = (sel) => ui.evaluate((sel) => { const e = document.querySelector(sel); if (!e) return false; const cs = getComputedStyle(e), r = e.getBoundingClientRect(); return cs.opacity > 0.9 && r.right > 0 && r.left < innerWidth && r.bottom > 0; }, sel);
  const shots = () => ui.evaluate(() => document.querySelectorAll(".ah-shots img").length);
  const same = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

  // Every step waits for what it checks, for as long as `until` allows: a part only slides in once there is a still of
  // the page, and drawing in software that can take seconds.
  // Top: the bars slide in over the page; the page keeps its size and shows as a still meanwhile.
  await moveTo(Math.round(p.W / 2), 3);
  const tMove = Date.now();
  check("pointing at the top edge slides the bars in", !!(await until(() => has("ah-top"))));
  console.log(`   (slid in ${Date.now() - tMove} ms after the pointer reached the edge)`);
  check("…and they're visible over the page", !!(await until(async () => (await vis(".gp-toolbar")) && (await vis(".gp-tabs")))));
  check("…the page did NOT change size", same(await page(), p), JSON.stringify([await page(), p]));
  check("…a still of the page shows under them (the live page is hidden)", (await shots()) >= 1);
  check("…the pin to show all the bars is there", await vis("#ah-pin"));
  check("…only the top is out (not the tab panel or sidebar)", !(await has("ah-left")) && !(await has("ah-right")) && !(await vis("#vtabs")), JSON.stringify(await ui.evaluate(() => Object.fromEntries(["#vtabs", ".gp-toolbar", ".gp-tabs", "#ah-pin"].map((q) => { const e = document.querySelector(q), cs = getComputedStyle(e), r = e.getBoundingClientRect(); return [q, { op: cs.opacity, tf: cs.transform, l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom), tr: cs.transition.slice(0, 80) }]; })))));
  await shot("compact-top.png");
  check("…and stay out while the pointer is on them", (await has("ah-top")) && (await shots()) >= 1, JSON.stringify(await ui.evaluate(() => ({ st: window.gpAutoHide.state, cls: document.body.className }))));
  await moveTo(600, 500);
  check("moving away slides them out again", !!(await until(async () => !(await has("ah-top")))));
  check("…and the live page comes back (the still goes)", !!(await until(async () => (await shots()) === 0 && (await ui.evaluate(() => window.gpAutoHide.state)) === "closed")));

  // Left: the tab panel.
  await moveTo(3, Math.round(p.H / 2));
  check("pointing at the left edge slides the tab panel in", !!(await until(() => has("ah-left"))));
  check("…over the page, which keeps its size", !!(await until(() => vis("#vtabs"))) && same(await page(), p), JSON.stringify(await page()));
  await shot("compact-left.png");
  await moveTo(600, 500);
  check("…and it slides out again", !!(await until(async () => !(await has("ah-left")))));
  await until(async () => (await ui.evaluate(() => window.gpAutoHide.state)) === "closed");

  // In a maximised window the pointer stops at the very edge, beside the panel: that keeps it out as well.
  await ui.evaluate(() => document.body.classList.add("is-maximized"));
  await moveTo(0, Math.round(p.H / 2));
  const cameOut = (await until(() => has("ah-left"))) && (await until(() => vis("#vtabs")));
  const states = [];
  for (let i = 0; i < 8; i++) { await sleep(200); states.push(await ui.evaluate(() => `${window.gpAutoHide.state}${document.body.classList.contains("ah-left") ? "+left" : ""}`)); }
  check("a pointer that rests at the edge of a maximised window keeps it out", cameOut && states.every((s) => s === "open+left"), JSON.stringify({ cameOut, states }));
  await ui.evaluate(() => document.body.classList.remove("is-maximized"));
  await moveTo(600, 500);
  await until(async () => (await ui.evaluate(() => window.gpAutoHide.state)) === "closed");

  // Right: the open sidebar.
  await moveTo(p.W - 3, Math.round(p.H / 2));
  check("pointing at the right edge slides the sidebar in", !!(await until(() => has("ah-right"))));
  check("…over the page, which keeps its size", !!(await until(() => vis(".gp-sbslot"))) && same(await page(), p), JSON.stringify(await page()));
  await shot("compact-right.png");
  await moveTo(400, 500);
  check("…and it slides out again", !!(await until(async () => !(await has("ah-right")))));
  await until(async () => (await ui.evaluate(() => window.gpAutoHide.state)) === "closed");

  // Ctrl+L: the address bar slides in.
  await ui.evaluate(() => window.api.send("shortcut", { key: "l", control: true, meta: false, shift: false, alt: false }));
  check("Ctrl+L slides the address bar in", !!(await until(() => has("ah-top"))));
  await ui.evaluate(() => document.activeElement?.blur()); await moveTo(600, 500);
  await until(async () => (await ui.evaluate(() => window.gpAutoHide.state)) === "closed");

  // A click on the page while a bar is out is not lost: it reaches the live page, which gets the keyboard.
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/clicks`);
  const target = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((x) => x.url().startsWith(web)), 10000);
  await until(async () => (await target.evaluate(() => document.readyState)) === "complete", 5000);
  await sleep(800);
  await moveTo(Math.round(p.W / 2), 3);
  await until(async () => (await ui.evaluate(() => window.gpAutoHide.state)) === "open");
  await sleep(500);
  const before = await target.evaluate(() => window.clicks);
  await moveTo(600, 500); await ui.mouse.down(); await ui.mouse.up();
  check("a click on the page while a bar is out reaches the live page", !!(await until(async () => (await target.evaluate(() => window.clicks)) > before)), `clicks ${await target.evaluate(() => window.clicks)}`);
  check("…the bars went at once", (await ui.evaluate(() => window.gpAutoHide.state)) === "closed" && !(await has("ah-top")));
  check("…and the page has the keyboard", !!(await until(() => target.evaluate(() => document.hasFocus()), 3000)));
  // Brushing the edge on the way past doesn't bring a bar out.
  await moveTo(p.W - 2, 400); await sleep(40); await moveTo(700, 400); await sleep(500);
  check("brushing an edge doesn't slide anything in", !(await has("ah-right")) && (await ui.evaluate(() => window.gpAutoHide.state)) === "closed");

  // Ctrl+Shift+F: show all (the normal layout), and again: back to auto-hide.
  await ui.evaluate(() => window.api.send("shortcut", { key: "F", control: true, meta: false, shift: true, alt: false }));
  check("Ctrl+Shift+F shows all the bars", !!(await until(async () => !(await has("ah")), 3000)));
  await sleep(1300);
  const pAll = await page();
  check("…with the page beside them as usual", pAll.y >= 50 && pAll.x >= 100 && (await vis(".gp-toolbar")) && (await vis("#vtabs")), JSON.stringify(pAll));
  await shot("compact-all.png");
  await ui.click("#ah-pin");
  check("the pin turns auto-hide back on", !!(await until(() => has("ah"), 3000)));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  clearInterval(aimer);
  await browser?.close().catch(() => {});
  app.kill();
  await sleep(800);
  server.close();
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll compact chrome checks passed");
process.exit(failures ? 1 : 0);
