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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-compact-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, sidebarAtStart: "open", verticalTabs: true, planMode: "never", showMeMuted: true }));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(120); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };
const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let browser, ui;
const shot = async (name) => { if (!process.env.GP_SHOT) return; const c = await ui.context().newCDPSession(ui); const { data } = await c.send("Page.captureScreenshot", { format: "png" }); fs.writeFileSync(path.join(process.env.GP_SHOT, name), Buffer.from(data, "base64")); await c.detach(); };
const page = () => ui.evaluate(() => { const r = document.getElementById("page").getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), W: innerWidth, H: innerHeight }; });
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

  // Top: the bars come back on the edge, the page moves down; away, they go again.
  await ui.mouse.move(Math.round(p.W / 2), 2);
  check("pointing at the top edge brings the bars back", !!(await until(() => has("ah-top"), 3000)));
  await sleep(450);
  const pTop = await page();
  check("…and the page moves down under them", pTop.y >= 50, JSON.stringify(pTop));
  check("…which are compact (title bar + address bar under ~80px)", pTop.y <= 82, JSON.stringify(pTop));
  await shot("compact-top.png");
  await ui.mouse.move(600, 500);
  check("moving away hides them again", !!(await until(async () => !(await has("ah-top")), 3000)));

  // Left: the tab panel.
  await ui.mouse.move(2, Math.round(p.H / 2));
  check("pointing at the left edge brings the tab panel", !!(await until(() => has("ah-left"), 3000)));
  await sleep(450);
  check("…and the page moves right", (await page()).x >= 100, JSON.stringify(await page()));
  await shot("compact-left.png");
  await ui.mouse.move(600, 500);
  check("…and it goes again", !!(await until(async () => !(await has("ah-left")), 3000)));

  // Right: the open sidebar.
  await ui.mouse.move(p.W - 2, Math.round(p.H / 2));
  check("pointing at the right edge brings the sidebar", !!(await until(() => has("ah-right"), 3000)));
  await sleep(450);
  check("…and the page makes room", (await page()).w <= p.W - 300, JSON.stringify(await page()));
  await shot("compact-right.png");
  await ui.mouse.move(400, 500);
  check("…and it goes again", !!(await until(async () => !(await has("ah-right")), 3000)));

  // Ctrl+L: the address bar comes out.
  await ui.evaluate(() => window.api.send("shortcut", { key: "l", control: true, meta: false, shift: false, alt: false }));
  check("Ctrl+L brings the address bar out", !!(await until(() => has("ah-top"), 3000)));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  await sleep(800);
  fs.rmSync(dir, { recursive: true, force: true });
}
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} check(s) failed` : "\nAll compact chrome checks passed");
process.exit(failures ? 1 : 0);
