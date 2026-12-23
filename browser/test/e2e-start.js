// End-to-end test of the first seconds after the start. The window is there before its tabs are, on a slow computer for long
// enough to type an address or to close it again: neither the address nor the tabs of the last time may get lost.
// The tabs come only when this test says so (GP_TEST_HOLD_TABS). And the first picture: it waits for the last script, except
// for the startup animation, which is there at once, plays to its end and then leaves the window to the page.
//   node test/e2e-start.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-start-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
const session = path.join(userData, "session.json");
const go = path.join(dir, "go");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: true }));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 800)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000, step = 50) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn().catch(() => null);
    if (v) return v;
    await sleep(step);
  }
  return null;
};

let app, browser, ui;
const tabs = () => ui.evaluate(() => tabList.map((t) => ({ url: t.url, active: !!t.active })));
const bar = () => ui.evaluate(() => { const a = document.querySelector("#address"); return { text: a.value, here: document.activeElement === a, marked: a.selectionEnd - a.selectionStart }; });

/** Starts the app and types into the address bar while there is no tab yet (tabsMayCome). */
async function start(text, extra = {}) {
  fs.rmSync(portFile, { force: true });
  fs.rmSync(go, { force: true });
  app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
    env: { ...process.env, GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_HOLD_TABS: go, ...extra }, stdio: "ignore",
  });
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 60000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  await ui.focus("#address");
  await ui.keyboard.insertText(text);
  return (await tabs()).length === 0;
}
const tabsMayCome = () => fs.writeFileSync(go, "");
async function quit() {
  await browser?.close().catch(() => {});
  if (!app || app.exitCode !== null) return;
  const gone = new Promise((r) => app.once("exit", r));
  app.kill();
  await Promise.race([gone, sleep(8000)]);
}

try {
  // ---------- Still typing when the first tab comes ----------
  check("the window is there before its first tab", await start("ghost://down"));
  tabsMayCome();
  check("the first tab comes", await until(async () => (await tabs()).length === 1));
  await sleep(1500); // everything that comes with it
  check("what was typed is still there, and the cursor behind it", JSON.stringify(await bar()) === '{"text":"ghost://down","here":true,"marked":0}', JSON.stringify(await bar()));
  await ui.keyboard.insertText("loads");
  await ui.keyboard.press("Enter");
  check("typing on and Enter opens it", await until(async () => /^ghost:\/\/downloads/.test((await tabs())[0].url)), JSON.stringify([await bar(), await tabs()]));
  await sleep(1500); // a change is saved after a second
  await quit();

  // ---------- Already entered when the tabs of the last time come back ----------
  check("again, with an address that is entered at once", await start("ghost://history"));
  await ui.keyboard.press("Enter");
  await sleep(500);
  tabsMayCome();
  const both = await until(async () => { const t = await tabs(); return t.length === 2 && /^ghost:\/\/history/.test(t[1].url) && t; });
  check("it opens as soon as there are tabs, in one of its own", !!both, JSON.stringify([await bar(), await tabs()]));
  check("the tab from last time is still what it was", !!both && /^ghost:\/\/downloads/.test(both[0].url) && both[1].active, JSON.stringify(both));
  await sleep(1500); // a change is saved after a second
  await quit();

  // ---------- Closed again before the tabs are back ----------
  const saved = () => JSON.parse(fs.readFileSync(session, "utf8")).tabs.length;
  const before = saved();
  await start("");
  const gone = new Promise((r) => app.once("exit", r));
  await ui.click("#win-close").catch(() => {});
  await Promise.race([gone, sleep(8000)]);
  check("closing the window before the tabs are back doesn't lose them", before === 2 && saved() === 2, `${before} before, ${saved()} after`);
  await quit();

  // ---------- The same without tabs to come back ----------
  fs.rmSync(session);
  await start("ghost://bookmarks");
  await ui.keyboard.press("Enter");
  await sleep(500);
  tabsMayCome();
  check("without any it is the only tab", await until(async () => { const t = await tabs(); return t.length === 1 && /^ghost:\/\/bookmarks/.test(t[0].url); }), JSON.stringify([await bar(), await tabs()]));

  // ---------- The first picture ----------
  const first = () => ui.evaluate(() => ({ picture: performance.getEntriesByName("first-paint")[0]?.startTime, scripts: performance.getEntriesByType("navigation")[0].domInteractive, intro: document.documentElement.dataset.intro }));
  const plain = await until(async () => { const f = await first(); return f.picture && f; });
  check("the first picture waits for the last script", plain?.intro === "skipped" && plain.picture >= plain.scripts, JSON.stringify(plain));
  await quit();
  await start("", { GP_NO_INTRO: "0" });
  tabsMayCome();
  const over = await until(async () => { const f = await first(); return f.intro === "played" && await ui.evaluate(() => !document.querySelector(".gp-intro")) && f; }, 8000);
  check("the startup animation plays, waits for nothing and is over by itself", !!over && await ui.evaluate(() => !document.querySelector('link[rel="expect"]')), JSON.stringify(await first()));
  const page = await until(async () => { const p = browser.contexts().flatMap((c) => c.pages()).find((x) => /^ghost:\/\/bookmarks/.test(x.url())); return p && await p.evaluate(() => innerWidth > 400 && innerHeight > 300); }, 8000);
  check("then the page has its place", !!page);
} catch (err) {
  check(err.message.slice(0, 300), false, err.stack);
} finally {
  await quit();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failure(s)` : "\nall passed");
process.exit(failures ? 1 : 0);
