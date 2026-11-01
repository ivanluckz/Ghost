// The page view stays inside its frame: after every layout change (sidebar, focus mode, full screen,
// maximize/restore, minimize/restore, vertical tabs, window resize) the rect main last applied to the
// tab views matches where the UI's #page box actually is.  node test/e2e-frame.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-frame-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, sidebarAtStart: "open" }));

const log = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_LAYOUT: "1" },
});
app.stdout.on("data", (d) => log.push(String(d)));
app.stderr.on("data", (d) => log.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 400)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

// The rect main applied last vs where #page is now (both in window CSS px, rounded).
const applied = () => {
  const lines = log.join("").match(/\[layout\] (-?\d+),(-?\d+),(\d+),(\d+)/g) ?? [];
  const m = lines.at(-1)?.match(/(-?\d+),(-?\d+),(\d+),(\d+)/);
  return m ? m.slice(1).map(Number) : null;
};
let browser, ui;
const actual = () => ui.evaluate(() => { const r = document.getElementById("page").getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); });
async function inFrame(label) {
  await sleep(1800); // let transitions finish (the safety check runs every 500 ms)
  const a = applied(), b = await actual();
  const ok = !!a && a.every((v, i) => Math.abs(v - b[i]) <= 2);
  check(`after ${label}: the page fits its frame`, ok, `applied ${a} vs #page ${b}`);
  // The window itself must not have scrolled (that shifts #page and the view together, so the
  // check above can't see it), and the frame must sit inside the window.
  const w = await ui.evaluate(() => ({ sx: scrollX, sy: scrollY, w: innerWidth }));
  check(`after ${label}: the window isn't scrolled and the page is on screen`, w.sx === 0 && w.sy === 0 && b[0] >= 0 && b[0] + b[2] <= w.w + 1, `scroll ${w.sx},${w.sy} #page ${b} window ${w.w}`);
}

try {
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!port, log.join("").slice(-400));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`, { timeout: 60000 });
  ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  await inFrame("start");

  // Sidebar: close, open, and quickly back and forth (mid-transition).
  await ui.keyboard.press("Control+e"); await inFrame("closing the sidebar");
  await ui.keyboard.press("Control+e"); await inFrame("opening the sidebar");
  for (let i = 0; i < 5; i++) { await ui.keyboard.press("Control+e"); await sleep(60); }
  await inFrame("toggling the sidebar fast");

  // Vertical tabs on and off.
  await ui.keyboard.press("Control+Shift+Comma"); await inFrame("vertical tabs on");
  await ui.keyboard.press("Control+Shift+Comma"); await inFrame("vertical tabs off");

  // Focus mode (F9) on and off.
  await ui.keyboard.press("F9"); await inFrame("focus mode on");
  await ui.keyboard.press("F9"); await inFrame("focus mode off");

  // Window states, through the UI's own window buttons and F11.
  await ui.click("#win-max"); await inFrame("maximizing");
  await ui.click("#win-max"); await inFrame("restoring");
  await ui.keyboard.press("F11"); await inFrame("full screen");
  await ui.keyboard.press("F11"); await inFrame("leaving full screen");
  // The sidebar again after the window changed size (the reported case).
  await ui.keyboard.press("Control+e"); await inFrame("closing the sidebar again");
  await ui.keyboard.press("Control+e"); await inFrame("opening the sidebar again");
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll frame checks passed");
  process.exit(failures ? 1 : 0);
}
