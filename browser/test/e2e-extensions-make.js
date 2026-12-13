// End-to-end check of the extension maker (electron/extensions-make.js + Extensions.fromAgent) in the real app, no model calls.
// The agent's make_extension tool ends in `S.extensions.fromAgent(spec, { approve })`; the app has no test hook for main,
// so this reaches it the way a debugger does (test/helpers/inspect-main.js: the app starts with --inspect=0 and the test
// evaluates in the main process, with the app's own S). Nothing in the app was changed for it.
//   node test/e2e-extensions-make.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attachMain } from "./helpers/inspect-main.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-extmake-e2e-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ restoreTabs: false }));

const server = http.createServer((_req, res) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8" }); res.end("<!doctype html><title>Fixture page</title><h1>Fixture</h1>"); });
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["--inspect=0", "."], {
  env: { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1" },
});
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(250); } return null; };

let main;
const inMain = (body) => main(body);

const spec = {
  name: "Fixture Marker",
  description: "Marks the fixture page and has a popup.",
  sites: ["http://127.0.0.1/*"], // a real pattern: a bare IP would become *://*.127.0.0.1/*
  content_js: 'document.documentElement.dataset.gpMade = "1";',
  popup_html: '<p id="hello">Hello from the popup</p>',
  popup_js: 'document.getElementById("hello").textContent += "!";',
};
const make = (s) => inMain(`const asked = []; const out = await S.extensions.fromAgent(${JSON.stringify(s)}, { approve: async (a) => { asked.push(a); return true; } }); return { out, asked };`);

let browser, ui;
const pageWhere = (test) => until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => test(p.url())));

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 60000);
  check("app starts", !!cdp, appLog.join("").slice(-500));
  main = await attachMain(appLog);
  check("the main process is reachable, with the extensions manager up", !!(await until(() => inMain("return !!S.extensions && !!S.win;"), 60000)));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await ui.locator(".gp-tab").count()) >= 1);

  // 1. Make it. The approval card names what it is and where it runs.
  const first = await make(spec);
  check("it is made and loaded (version 1.0.0)", /^Installed the extension "Fixture Marker" \(version 1\.0\.0\)/.test(first.out), first.out);
  check("the user was asked first, with what it does and where", first.asked.length === 1 && /Install the extension "Fixture Marker"/.test(first.asked[0].action) && /127\.0\.0\.1/.test(first.asked[0].details), JSON.stringify(first.asked));
  const listed = await inMain("return S.extensions.list().filter((e) => e.source === 'made').map((e) => ({ id: e.id, name: e.name, version: e.version, loaded: e.loaded, popup: e.popup, error: e.error, path: e.path }));");
  check("it is listed as made and loaded, with its popup", listed.length === 1 && listed[0].loaded && listed[0].popup === "popup.html" && !listed[0].error, JSON.stringify(listed));

  // 2. The content script runs on the fixture page.
  await ui.fill("#address", `${web}/page`);
  await ui.press("#address", "Enter");
  const page = await pageWhere((u) => u.startsWith(`${web}/page`));
  check("the fixture page opens", !!page);
  check("the content script ran on it (dataset.gpMade)", !!(await until(() => page.evaluate(() => document.documentElement.dataset.gpMade === "1"))), await page.evaluate(() => document.documentElement.outerHTML.slice(0, 200)));

  // 3. ghost://extensions lists it as "Made by Ghost-Prime".
  await ui.fill("#address", "ghost://extensions");
  await ui.press("#address", "Enter");
  const exts = await pageWhere((u) => u.startsWith("ghost://extensions"));
  check("ghost://extensions opens", !!exts);
  const text = await until(async () => { const t = await exts.evaluate(() => document.body.innerText); return t.includes("Fixture Marker") ? t : null; });
  check("it shows the extension by name", !!text);
  check("…labelled Made by Ghost-Prime", /Made by Ghost-Prime/.test(text ?? ""), (text ?? "").slice(0, 400));

  // 4. The popup page works.
  if (listed[0]) {
    await ui.fill("#address", `chrome-extension://${listed[0].id}/popup.html`);
    await ui.press("#address", "Enter");
    const pop = await pageWhere((u) => u.startsWith(`chrome-extension://${listed[0].id}/popup.html`));
    check("the popup page opens and its script ran", !!pop && !!(await until(() => pop.evaluate(() => document.getElementById("hello")?.textContent === "Hello from the popup!"))), pop ? await pop.evaluate(() => document.body.innerText) : "no page");
  }

  // 5. The same name again updates it: 1.0.1.
  const second = await make({ ...spec, content_js: 'document.documentElement.dataset.gpMade = "2";' });
  check("the same name updates the extension", /^Updated the extension "Fixture Marker" \(version 1\.0\.1\)/.test(second.out), second.out);
  check("the card says Update", second.asked.length === 1 && /^Update the extension/.test(second.asked[0].action), JSON.stringify(second.asked));
  const after = await inMain("return S.extensions.made();");
  check("still one extension, now at 1.0.1", after.length === 1 && after[0].version === "1.0.1", JSON.stringify(after));
  await ui.fill("#address", `${web}/page2`);
  await ui.press("#address", "Enter");
  const page2 = await pageWhere((u) => u.startsWith(`${web}/page2`));
  check("the updated script runs on the next load", !!page2 && !!(await until(() => page2.evaluate(() => document.documentElement.dataset.gpMade === "2"))), page2 ? await page2.evaluate(() => document.documentElement.dataset.gpMade) : "no page");

  // 6. Declining writes nothing.
  const declined = await inMain(`const out = await S.extensions.fromAgent({ name: "Never Made", content_js: "1", sites: ["http://127.0.0.1/*"] }, { approve: async () => false }); return { out, made: S.extensions.made().map((e) => e.name) };`);
  check("declining installs nothing", /declined/.test(declined.out) && !declined.made.includes("Never Made"), JSON.stringify(declined));
  const bad = await inMain(`return await S.extensions.fromAgent({ name: "Bad", content_js: "1", sites: ["http://127.0.0.1/*"], permissions: ["history"] }, { approve: async () => true });`);
  check("a spec it can't build is explained, not installed", /Can't make that extension/.test(bad), bad);
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
  console.log("--- app log (tail) ---\n" + appLog.join("").split("\n").filter((l) => /extension|error|crash/i.test(l)).slice(-12).join("\n"));
} finally {
  main?.close();
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  await sleep(500);
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
