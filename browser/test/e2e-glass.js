// End-to-end test of the liquid glass setting in the real app (no model calls): an older version's value
// falls back to Auto · Auto settles in the main window and the other views follow · a choice made in
// Settings reaches the window, the browser's own pages, new tabs and the overlays, and is saved · pages
// about keys and passwords get the glass without its script · gaming mode switches it off and back on.
//   node test/e2e-glass.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-glass-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false, glass: "bubble" }));
const saved = () => { try { return JSON.parse(fs.readFileSync(path.join(userData, "settings.json"), "utf8")).glass; } catch { return null; } };

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_LOCK_HELLO: "0" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra !== "") console.log(`   ${JSON.stringify(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };

const connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  const connect = async () => connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  await connect();
  const find = async (test) => { for (const p of connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()))) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => { // a view made since the last connection only shows up in a new one
    for (let i = 0; i < 4; i++) { const p = await until(() => find(test), 3000); if (p) return p; await connect(); }
    return null;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  const href = () => work.evaluate(() => location.href);
  const go = async (url) => {
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    await until(async () => (await href()).startsWith(url));
    await work.waitForLoadState("load").catch(() => {});
  };
  const tier = (p) => p.evaluate(() => document.documentElement.dataset.glass ?? null);
  const engine = (p) => p.evaluate(() => !!window.GpGlass);

  // ---------- Auto ----------
  const auto = await until(() => tier(ui));
  check("a value from an older version means Auto, which settles in the main window", ["full", "frosted", "solid"].includes(auto) && (await ui.evaluate(() => GpGlass.quality)) === "auto", [auto, saved()]);
  await go("ghost://history");
  check("the browser's own pages follow it", (await tier(work)) === auto && (await engine(work)), await tier(work));

  // ---------- A choice ----------
  await go("ghost://settings");
  for (const glass of ["full", "frosted"]) {
    await work.locator('.hs-sel[data-id="glass"]').selectOption(glass);
    check(`Settings: ${glass} is drawn in the window and saved`, !!(await until(async () => (await tier(ui)) === glass && saved() === glass)), [await tier(ui), saved()]);
    check(`and the page itself follows`, !!(await until(async () => (await tier(work)) === glass)), await tier(work));
  }
  await go("ghost://vault");
  check("a page about passwords has frosted glass and no glass script", (await tier(work)) === "frosted" && !(await engine(work)) && (await work.evaluate(() => getComputedStyle(document.body).getPropertyValue("--lg-calm").trim())) === "", await tier(work));
  await ui.locator("#new-tab").click();
  const fresh = await pageWhere((h) => h.includes("newtab.html"));
  check("a new tab is told in its address", /#night[^#]*\.lg-frosted\b/.test(await fresh.evaluate(() => location.href)), (await fresh.evaluate(() => location.href)).replace(/k=[^#]*/, "k=…"));
  await ui.bringToFront();
  await ui.locator("#address").click();
  await ui.keyboard.press("Control+k");
  const palette = await pageWhere((h) => h.endsWith("ui/palette.html"));
  if (await engine(palette)) check("the command palette draws the same", !!(await until(async () => (await tier(palette)) === "frosted")), await tier(palette));
  await palette.locator("input").fill("liquid glass off");
  await palette.keyboard.press("Enter");
  check("and can change it", !!(await until(async () => (await tier(ui)) === "solid" && saved() === "solid")), [await tier(ui), saved()]);

  // ---------- Gaming mode ----------
  await go("ghost://settings");
  await work.locator('.hs-sel[data-id="glass"]').selectOption("full");
  await until(async () => (await tier(ui)) === "full");
  await ui.evaluate(() => window.api.send("gaming:set", { on: true }));
  check("gaming mode switches the glass off", !!(await until(async () => (await ui.evaluate(() => document.body.classList.contains("gaming"))) && (await tier(ui)) === "solid")), await tier(ui));
  await ui.evaluate(() => window.api.send("gaming:set", { on: false }));
  check("and back on afterwards, without forgetting the choice", !!(await until(async () => (await tier(ui)) === "full")) && saved() === "full", [await tier(ui), saved()]);
} catch (e) {
  check("the test ran to the end", false, e.message + appLog.join("").slice(-400));
} finally {
  for (const c of connections) await c.close().catch(() => {});
  await new Promise((done) => { app.once("exit", done); app.kill(); setTimeout(() => app.kill("SIGKILL"), 8000).unref(); }); // it still writes while it closes
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `\n${failures} failed` : "\nAll passed");
process.exit(failures ? 1 : 0);
