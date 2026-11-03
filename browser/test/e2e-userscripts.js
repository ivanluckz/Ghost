// End-to-end test of userscripts (electron/userscripts.js, userscripts-page.js, userscripts-preload.cjs)
// in the real app, with a local web server for the pages and the .user.js (no model calls):
// off by default (a saved script doesn't run, a .user.js shows as a file) · turning it on from
// ghost://userscripts · a @grant none document-start script runs before the page's own scripts ·
// opening a .user.js (typed or clicked) shows the install card and saves nothing until Install ·
// @require is fetched at install · GM_setValue survives a reload · GM_xmlhttpRequest reaches a
// @connect host and is refused elsewhere (and on a redirect elsewhere) · the page can't see the
// GM bridge · Check for updates · a script turned off stops · remove · the master switch off stops all.
//   node test/e2e-userscripts.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { UserScripts } from "../electron/userscripts.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-userscripts-"));
const userData = path.join(dir, "profile");
const agentDir = path.join(userData, "ghost-prime-agent");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(agentDir, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));

let version = "1.0";
const hits = [];
const COUNTER = (web) => `// ==UserScript==
// @name         Counter
// @namespace    gp-test
// @version      ${version}
// @description  Counts visits and fetches things
// @match        http://127.0.0.1/page*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      localhost
// @require      ${web}/lib.js
// @run-at       document-end
// ==/UserScript==
const n = GM_getValue("n", 0) + 1;
GM_setValue("n", n);
const b = document.body.dataset;
b.n = String(n);
b.lib = typeof libValue === "number" ? "yes" : "no";
b.bridgeHere = typeof window.__gpGM;
b.version = GM_info.script.version;
b.noGrant = typeof GM_openInTab;
const port = location.port;
GM_xmlhttpRequest({ url: "http://localhost:" + port + "/data", onload: (r) => { b.allowed = r.status + ":" + r.responseText; }, onerror: (e) => { b.allowed = "error:" + e.error; } });
GM_xmlhttpRequest({ url: "http://blocked.invalid/data", onload: () => { b.blocked = "loaded"; }, onerror: (e) => { b.blocked = "refused:" + e.error; } });
GM_xmlhttpRequest({ url: "http://localhost:" + port + "/hop", onload: () => { b.hop = "loaded"; }, onerror: (e) => { b.hop = "refused:" + e.error; } });
`;

const server = http.createServer((req, res) => {
  hits.push(req.url);
  const web = `http://127.0.0.1:${server.address().port}`;
  if (req.url === "/new.user.js") { res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" }); return res.end(COUNTER(web)); }
  if (req.url === "/lib.js") { res.writeHead(200, { "content-type": "text/javascript" }); return res.end("var libValue = 42;"); }
  if (req.url === "/data") { res.writeHead(200, { "content-type": "text/plain" }); return res.end("data-ok"); }
  if (req.url === "/hop") { res.writeHead(302, { location: "http://blocked.invalid/after-hop" }); return res.end(); }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(`<!doctype html><html><head><title>Plain</title><script>document.documentElement.dataset.saw = typeof window.__usEarly;</script></head>
    <body><h1>Hello</h1><a id="ulink" href="/new.user.js">Get the script</a></body></html>`);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

// A script already saved while the feature is off: a @grant none one that runs at document-start.
const seeded = new UserScripts(agentDir).install(`// ==UserScript==
// @name         Early
// @namespace    gp-test
// @version      1
// @match        http://127.0.0.1/page*
// @grant        none
// @run-at       document-start
// ==/UserScript==
window.__usEarly = true;
`);
// And a sandboxed one at document-start, before <html> exists, whose style still lands.
new UserScripts(agentDir).install(`// ==UserScript==
// @name         Early style
// @namespace    gp-test
// @match        http://127.0.0.1/page*
// @grant        GM_addStyle
// @run-at       document-start
// ==/UserScript==
GM_addStyle("h1 { color: rgb(1, 2, 3) !important; }");
`);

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
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900).replace(/\n/g, "\n   ")}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000, step = 200) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(step); }
  return null;
};
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const scripts = () => readJson(path.join(agentDir, "userscripts.json")) ?? [];
const settingsOn = () => readJson(path.join(userData, "settings.json"))?.userscripts === true;

const connections = [];
try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  check("app starts", !!cdp, appLog.join("").slice(-600));
  connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`));
  const allPages = () => connections.flatMap((b) => b.contexts().flatMap((c) => c.pages()));
  const find = async (test) => { for (const p of allPages()) if (test(await p.evaluate(() => location.href).catch(() => ""))) return p; return null; };
  const pageWhere = async (test) => {
    let p = await until(() => find(test), 8000);
    for (let i = 0; !p && i < 2; i++) { connections.push(await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`)); p = await until(() => find(test), 5000); }
    return p;
  };
  const ui = await pageWhere((href) => href.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);
  const work = await pageWhere((href) => href.includes("newtab.html"));
  check("the first tab is there", !!work);
  // ghost://userscripts?x comes back as ghost://userscripts/?x (a standard scheme), so compare without that slash.
  const href = () => work.evaluate(() => location.href.replace(/^(ghost:\/\/[^/?#]+)\//, "$1"));
  const go = async (url, expect = url) => {
    await ui.mouse.move(4, 400);
    await ui.locator(".gp-tab").first().click();
    await ui.fill("#address", url);
    await ui.press("#address", "Enter");
    const ok = await until(async () => (await href()).startsWith(expect));
    await work.waitForLoadState("domcontentloaded").catch(() => {});
    return ok;
  };
  const data = (k) => work.evaluate((key) => document.body?.dataset[key] ?? null, k);
  const saw = () => work.evaluate(() => document.documentElement.dataset.saw);

  // ---------- Off by default ----------
  await go(`${web}/page`);
  check("off: a saved script doesn't run", (await saw()) === "undefined", await saw());
  await go(`${web}/new.user.js`);
  await sleep(800);
  check("off: a .user.js shows as a file", (await href()) === `${web}/new.user.js` && /==UserScript==/.test(await work.textContent("body")), await href());
  await go("ghost://settings");
  check("Settings has a Userscripts switch, off, that says it's like Tampermonkey", (await work.getAttribute('.hs-sw[data-id="userscripts"]', "aria-checked")) === "false"
    && /Tampermonkey/.test(await work.textContent("body")) && (await work.locator('a[href="ghost://userscripts"]').count()) > 0);
  await ui.click("#address");
  await ui.keyboard.press("Escape");
  await ui.keyboard.press("Control+k");
  const pal = await pageWhere((h) => h.endsWith("ui/palette.html"));
  await pal?.fill("#q", "Manage userscripts");
  check("the palette offers Manage userscripts", !!(await until(async () => (await pal.textContent("#list")).includes("Manage userscripts"))));
  await pal?.press("#q", "Escape");
  await go("ghost://userscripts");
  check("ghost://userscripts says they're off, with a way to turn them on", (await work.getAttribute(".master", "data-on")) === "0" && (await work.locator(".master .switch").isVisible()));
  check("it lists the saved script", (await work.textContent(".us .sn")).includes("Early"));

  // ---------- On ----------
  await work.click(".master .switch");
  check("the switch turns userscripts on", !!(await until(async () => settingsOn() && (await work.getAttribute(".master", "data-on")) === "1")));
  check("the page says turning them off takes effect on the next load", /next page load/.test(await work.textContent(".master")));
  await go(`${web}/page?2`);
  check("a @grant none document-start script runs before the page's own scripts", !!(await until(async () => (await saw()) === "boolean")), await saw());
  const h1Color = () => work.evaluate(() => getComputedStyle(document.querySelector("h1")).color);
  check("a sandboxed document-start script's GM_addStyle applies", !!(await until(async () => (await h1Color()) === "rgb(1, 2, 3)")), await h1Color());

  // ---------- Installing from a .user.js ----------
  await go(`${web}/new.user.js`, "ghost://userscripts?install=");
  check("opening a .user.js shows the install card instead", !!(await until(() => work.locator(".confirm.install").isVisible())), await href());
  const card = await work.textContent(".confirm.install");
  check("the card shows the name, version and description", /Counter/.test(card) && /1\.0/.test(card) && /Counts visits/.test(card), card);
  check("the card shows where it runs, its grants, @connect and @require", card.includes("http://127.0.0.1/page*") && card.includes("GM_xmlhttpRequest") && card.includes("GM_setValue")
    && (await work.textContent(".install .connect")).includes("localhost") && card.includes(`${web}/lib.js`), card);
  check("the card shows where it came from", (await work.textContent(".install .src")).includes(`${web}/new.user.js`));
  check("nothing is saved before Install", !scripts().some((s) => s.meta.name === "Counter") && !hits.includes("/lib.js"));
  await go(`${web}/page?3`);
  await work.click("#ulink");
  check("clicking a .user.js link shows the card too", !!(await until(async () => (await href()).startsWith("ghost://userscripts?install=") && (await work.locator(".confirm.install").isVisible()))), await href());
  await work.click(".install .allow");
  const counter = await until(async () => scripts().find((s) => s.meta.name === "Counter"));
  check("Install saves it", !!counter && counter.enabled && counter.source === `${web}/new.user.js`, JSON.stringify(scripts().map((s) => s.meta.name)));
  check("@require is fetched at install and kept with it", hits.includes("/lib.js") && counter?.requires?.[0]?.code === "var libValue = 42;", JSON.stringify(counter?.requires));
  check("the page says it's installed", !!(await until(async () => (await work.getAttribute("[data-note]", "data-note")) === "installed")));

  // ---------- A GM script ----------
  const libHits = hits.filter((h) => h === "/lib.js").length;
  await go(`${web}/page?4`);
  check("a GM script runs, with its @require", !!(await until(async () => (await data("n")) === "1")) && (await data("lib")) === "yes", JSON.stringify(await work.evaluate(() => ({ ...document.body.dataset }))));
  check("@require isn't fetched as pages load", hits.filter((h) => h === "/lib.js").length === libHits);
  check("GM_info has the script's header", (await data("version")) === "1.0");
  check("functions it didn't @grant aren't there", (await data("noGrant")) === "undefined");
  check("GM_xmlhttpRequest reaches a @connect host", (await until(() => data("allowed"))) === "200:data-ok", await data("allowed"));
  check("GM_xmlhttpRequest to another host is refused", /^refused:.*@connect/.test(await until(() => data("blocked")) ?? ""), await data("blocked"));
  check("a redirect to another host is refused too", /^refused:.*blocked\.invalid/.test(await until(() => data("hop")) ?? ""), await data("hop"));
  check("the page world can't see the GM bridge or GM functions", await work.evaluate(() => typeof window.__gpGM === "undefined" && typeof window.GM_setValue === "undefined" && typeof window.GM === "undefined"));
  check("…while the script's sandbox could", (await data("bridgeHere")) === "object");
  await work.reload();
  await work.waitForLoadState("domcontentloaded");
  check("GM_setValue persists across a reload", !!(await until(async () => (await data("n")) === "2")), await data("n"));
  check("values are saved to userscripts-values.json", !!(await until(async () => readJson(path.join(agentDir, "userscripts-values.json"))?.[counter.id]?.n === 2)));

  // ---------- Updates ----------
  version = "1.1";
  await go("ghost://userscripts");
  await work.click(`.us[data-name="Counter"] .check`);
  check("Check for updates finds a newer version and asks first", !!(await until(async () => /from 1\.0 to 1\.1/.test(await work.textContent(".confirm.install").catch(() => "")))));
  check("the update isn't saved before confirming", scripts().find((s) => s.meta.name === "Counter")?.meta.version === "1.0");
  await work.click(".install .allow");
  check("Update saves it, keeping its values", !!(await until(async () => scripts().find((s) => s.meta.name === "Counter")?.meta.version === "1.1"))
    && readJson(path.join(agentDir, "userscripts-values.json"))?.[counter.id]?.n === 2 && scripts().filter((s) => s.meta.name === "Counter").length === 1);
  await work.click(`.us[data-name="Counter"] .check`);
  check("checking again says it's up to date", !!(await until(async () => (await work.getAttribute("[data-note]", "data-note").catch(() => "")) === "uptodate")));

  // ---------- Turning a script off ----------
  await work.click(`.us[data-name="Counter"] .toggle`);
  check("a script turns off", !!(await until(async () => scripts().find((s) => s.meta.name === "Counter")?.enabled === false)));
  await go(`${web}/page?5`);
  await until(async () => (await saw()) === "boolean");
  await sleep(1500);
  check("a script that's off doesn't run (the other still does)", (await data("n")) === null && (await saw()) === "boolean", JSON.stringify(await work.evaluate(() => ({ ...document.body.dataset }))));

  // ---------- Remove, with a confirmation ----------
  await go(`ghost://userscripts?remove=${seeded.id}`);
  check("Remove asks first", /Remove the userscript/.test(await work.textContent(".confirm")) && scripts().some((s) => s.id === seeded.id));
  await work.click(".confirm .remove");
  check("Remove deletes it", !!(await until(async () => !scripts().some((s) => s.id === seeded.id))));

  // ---------- The master switch off ----------
  await work.click(`.us[data-name="Counter"] .toggle`);
  await until(async () => scripts().find((s) => s.meta.name === "Counter")?.enabled === true);
  await work.click(".master .switch");
  check("the switch turns userscripts off", !!(await until(async () => !settingsOn())));
  await go(`${web}/page?6`);
  await sleep(1500);
  check("off again: nothing runs on the next load", (await data("n")) === null);
  await go(`${web}/new.user.js`);
  await sleep(800);
  check("off again: a .user.js shows as a file", (await href()) === `${web}/new.user.js`);
} catch (err) {
  check("no errors", false, err.stack);
} finally {
  for (const b of connections) await b?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(600);
  // Windows can hold the profile's files a moment after the app exits.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); } catch {}
}
if (failures && process.env.GP_SHOW_LOG) console.log(`--- app log ---\n${appLog.join("").slice(-4000)}`);
console.log(failures ? `\n${failures} check(s) failed` : "\nAll userscripts checks passed");
process.exit(failures ? 1 : 0);
