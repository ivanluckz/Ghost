// End-to-end test of gaming mode in the real app (no model calls). A "ticker" page reports to
// this test's server every 300 ms, so whether a background tab is running, slowed or frozen can
// be counted from outside. While any debugging client is attached, Chromium treats every tab as
// visible (no throttling, no freezing), so each measurement disconnects this test first.
//   node test/e2e-gaming.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-game-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
// (The island is in the title bar only with "Now playing: Title-bar island"; by default the player floats over the page.)
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, nowPlaying: "island" }));

let ticks = 0, vis = "";
const server = http.createServer((req, res) => {
  if (req.url.startsWith("/tick?")) { ticks++; vis = new URL(req.url, "http://x").searchParams.get("v"); res.end("ok"); return; }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(req.url === "/ticker"
    ? `<!doctype html><title>Ticker</title><p>tick</p><script>setInterval(() => fetch("/tick?v=" + document.visibilityState), 300)</script>`
    : `<!doctype html><title>Game</title><canvas width=300 height=200></canvas><script>const c = document.querySelector("canvas").getContext("2d"); let x = 0;
       (function f() { x = (x + 3) % 300; c.clearRect(0, 0, 300, 200); c.fillRect(x, 90, 20, 20); requestAnimationFrame(f); })();</script>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_PERF: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui, cdp;
const connect = async () => {
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
};
// Ticks the ticker sends over `ms` with nobody attached, and what it says its visibility is.
const measure = async (ms) => {
  await browser.close().catch(() => {});
  await sleep(1500); // let the pages settle into their real visibility
  const a = ticks;
  await sleep(ms);
  const out = { n: ticks - a, vis };
  await connect();
  return out;
};
const tab = (name) => ui.locator(".gp-tab:not(.is-leaving)", { hasText: name });
// Switches tabs with Ctrl+1 / Ctrl+2 and makes sure it happened.
const switchTo = async (n, name) => {
  await ui.click("#prompt");
  await ui.keyboard.press(`Control+${n}`);
  return until(async () => (await ui.locator(".gp-tab.is-active").textContent()).includes(name));
};

try {
  cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-500));
  await connect();
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  // The game in the first tab, the ticker in a second one, then back to the game.
  await ui.locator(".gp-tab").first().click();
  await ui.fill("#address", `${web}/game`);
  await ui.press("#address", "Enter");
  await until(async () => (await tab("Game").count()) > 0);
  await ui.click("#new-tab");
  await ui.fill("#address", `${web}/ticker`);
  await ui.press("#address", "Enter");
  check("the ticker page runs", await until(async () => ticks > 3), `${ticks} ticks`);
  check("the game is the active tab, the ticker behind it", await switchTo(1, "Game"));

  const normal = await measure(4000);
  check("in the background it's slowed down, as Chromium does (and seen as hidden)", normal.n >= 2 && normal.n <= 8 && normal.vis === "hidden", JSON.stringify(normal));

  await ui.click("#prompt");
  await ui.keyboard.press("Control+Alt+g");
  check("Ctrl+Alt+G turns gaming mode on", await until(async () => ui.evaluate(() => document.body.classList.contains("gaming"))));
  check("the island shows the game's frame rate, CPU and memory", await until(async () => /\d+ FPS/.test(await ui.locator("#isl-title").textContent())
    && /CPU \d+%[\s\S]*RAM [\d.]+ GB/.test(await ui.locator("#isl-artist").textContent())), `${await ui.locator("#isl-title").textContent()} | ${await ui.locator("#isl-artist").textContent()}`);

  const frozen = await measure(4000);
  check("the background tab is frozen: nothing runs", frozen.n === 0, JSON.stringify(frozen));
  check("…and the readout counts it", await until(async () => /1 tab frozen/.test(await ui.locator("#isl-artist").textContent())), await ui.locator("#isl-artist").textContent());

  await switchTo(2, "Ticker");
  const front = await measure(3000);
  check("switching to it thaws it at once", front.n >= 2, JSON.stringify(front)); // in front (full speed unless the window is covered)
  await switchTo(1, "Game");
  const again = await measure(3000);
  check("back in the background, it's frozen again", again.n === 0, JSON.stringify(again));

  await ui.mouse.move(4, 400);
  await ui.click("#isl-text");
  const panel = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/island-panel.html")));
  check("the island panel shows the numbers and switches", await until(async () => /FPS[\s\S]*CPU[\s\S]*RAM[\s\S]*Freeze background tabs[\s\S]*Mute other tabs/i.test(await panel.locator("#game").innerText())));
  await panel.locator("#game-opts label", { hasText: "Freeze background tabs" }).locator("input").uncheck();
  const unfrozen = await measure(4000);
  check("turning off \"Freeze background tabs\" lets it run", unfrozen.n >= 2, JSON.stringify(unfrozen));
  await ui.mouse.move(4, 400);
  // (Still open unless it lost the focus meanwhile; a click on the pill would close it then.)
  if (!(await ui.evaluate(() => document.getElementById("island").classList.contains("is-open")))) await ui.click("#isl-text");
  const panel2 = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/island-panel.html")));
  await panel2.locator("#game-opts label", { hasText: "Freeze background tabs" }).locator("input").check();
  await panel2.click("#game-off");
  check("Turn off ends gaming mode", await until(async () => !(await ui.evaluate(() => document.body.classList.contains("gaming")))));
  const after = await measure(4000);
  check("…and the background tab is back to normal", after.n >= 2 && after.vis === "hidden", JSON.stringify(after));
} catch (err) {
  failures++;
  console.log(`FAIL ${err.stack}`);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
if (failures) console.log("   app log ([gaming]):", (appLog.join("").match(/\[gaming\][^\n]*/g) ?? ["none"]).slice(0, 30).join("\n     "));
const uncaught = appLog.join("").match(/Uncaught[^\n]*|Error occurred in handler[^\n]*|TypeError[^\n]*/g);
if (uncaught) { failures++; console.log(`FAIL errors in the app log:\n   ${[...new Set(uncaught)].join("\n   ")}`); }
console.log(failures ? `\n${failures} failure(s)` : "\nAll gaming mode checks passed");
process.exit(failures ? 1 : 0);
