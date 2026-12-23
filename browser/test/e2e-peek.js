// End-to-end test of link peek and mini windows in the real app (a scripted stand-in AI, no model calls).
//   node test/e2e-peek.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-peek-"));
const userData = path.join(dir, "profile");
const portFile = path.join(userData, "DevToolsActivePort");
fs.mkdirSync(userData, { recursive: true });
// The peek's summary goes to a fake OpenAI-style server (as a custom provider), like test/e2e-features.js.
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false }));

const asked = [];
const LONG = "Bees are flying insects closely related to wasps and ants, known for their role in pollination. ".repeat(4);
const pages = {
  "/a": `<!doctype html><title>Page A</title><p style="font-size:20px;margin:60px">
    <a id=peek href="/b">Bee page</a> · <a id=hold href="/b?hold">Hold me</a> · <a id=plain href="/c">Plain C</a></p>`,
  "/b": `<!doctype html><title>Bee page</title><h1>Bees</h1><p>${LONG}</p>`,
  "/c": "<!doctype html><title>Page C</title><p>Plain page</p>",
};
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  if (req.url === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  if (req.url.startsWith("/v1/")) {
    asked.push(JSON.parse(body));
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "FAKE SUMMARY: a page about bees and pollination." } }] }));
  }
  const p = pages[req.url.split("?")[0]];
  res.writeHead(p ? 200 : 404, { "content-type": "text/html; charset=utf-8" });
  res.end(p ?? "not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const appLog = [];
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const electron = process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron");
const appEnv = { ...env, ELECTRON_ENABLE_LOGGING: "1", GP_USER_DATA: userData, GP_DOWNLOADS: path.join(dir, "dl"), GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_CUSTOM_BASE: `${web}/v1` };
const app = spawn(electron, ["."], { env: appEnv });
app.stderr.on("data", (d) => appLog.push(String(d)));
app.stdout.on("data", (d) => appLog.push(String(d)));

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 15000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(200); } return null; };

let browser, ui;
const all = () => browser.contexts().flatMap((c) => c.pages());
const pageWhere = (test, ms) => until(async () => all().find((p) => test(p.url())), ms);
const count = (test) => all().filter((p) => test(p.url())).length;
const tabCount = () => ui.locator(".gp-tab").count();
const cardShown = (frame) => frame.evaluate(() => !document.getElementById("card").hidden);

try {
  const cdp = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim());
  check("app starts", !!cdp, appLog.join("").slice(-500));
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`);
  ui = await pageWhere((u) => u.endsWith("ui/index.html"));
  await until(async () => (await tabCount()) >= 1);

  await ui.fill("#address", `${web}/a`);
  await ui.press("#address", "Enter");
  const a = await pageWhere((u) => u === `${web}/a`);
  check("the test page opens in a tab", !!a);
  await a.waitForLoadState();
  const tabs0 = await tabCount();

  // Shift+click: the link opens in a peek card, not a tab or a window.
  await a.click("#peek", { modifiers: ["Shift"] });
  const frame = await pageWhere((u) => u.endsWith("ui/peek.html"));
  check("Shift+click opens the peek frame", !!frame);
  check("…showing the card", await until(() => cardShown(frame)));
  let b = await pageWhere((u) => u === `${web}/b`);
  check("…with the linked page in it", !!b);
  check("…and no new tab", (await tabCount()) === tabs0, await tabCount());
  check("the page behind stays put", a.url() === `${web}/a`, a.url());
  check("the header shows the title", !!(await until(async () => (await frame.textContent("#title")) === "Bee page")), await frame.textContent("#title"));
  check("…and the host", (await frame.textContent("#host")).startsWith("127.0.0.1"));
  check("the AI summary strip fills in", !!(await until(async () => (await frame.textContent("#sum-text")).includes("FAKE SUMMARY"), 10000)), await frame.textContent("#sum-text"));
  check("…from the page's text", asked.some((r) => JSON.stringify(r.messages).includes("pollination")));
  await frame.click("#sum-toggle");
  check("the summary collapses", await frame.evaluate(() => document.getElementById("sum").classList.contains("closed")));

  // Esc closes it.
  await b.keyboard.press("Escape").catch(() => {}); // the page closes under the key press
  check("Esc closes the peek", !!(await until(async () => !(await cardShown(frame)))));
  check("…and its page", !!(await until(async () => count((u) => u === `${web}/b`) === 0)));

  // Ctrl+Enter keeps the same page as a tab.
  await a.click("#peek", { modifiers: ["Shift"] });
  b = await pageWhere((u) => u === `${web}/b`);
  await b.waitForLoadState();
  await b.evaluate(() => { window.__peekMarker = 42; });
  await until(() => frame.evaluate(() => !document.getElementById("card").matches(".ov-open"))); // the page joins its card once the glass is there
  await b.keyboard.press("Control+Enter");
  check("Ctrl+Enter makes it a tab", !!(await until(async () => (await tabCount()) === tabs0 + 1)), await tabCount());
  check("…the active one", !!(await until(() => ui.evaluate(() => document.querySelector(".gp-tab.is-active")?.textContent.includes("Bee page")))));
  check("…keeping the same page (not reloaded)", (await b.evaluate(() => window.__peekMarker).catch(() => null)) === 42);
  check("…and the card is gone", !(await cardShown(frame)));

  // Back to page A: a long press peeks too, and the click after it doesn't navigate.
  await ui.evaluate(() => [...document.querySelectorAll(".gp-tab")].find((t) => t.textContent.includes("Page A"))?.querySelector(".gp-tab-hit").click());
  await until(async () => !(await b.evaluate(() => document.hasFocus()).catch(() => true)), 2000);
  const box = await a.locator("#hold").boundingBox();
  await a.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await a.mouse.down();
  await sleep(700);
  await a.mouse.up();
  check("a long press opens the peek", !!(await until(() => cardShown(frame))));
  check("…without following the link", (await sleep(400), a.url()) === `${web}/a`, a.url());
  // A click on the dimmed backdrop closes it.
  await frame.mouse.click(8, 200);
  check("clicking the backdrop closes it", !!(await until(async () => !(await cardShown(frame)))));

  // Plain clicks are untouched.
  const tabs1 = await tabCount();
  await a.click("#plain");
  check("a normal click still navigates", !!(await until(async () => a.url() === `${web}/c`)), a.url());
  check("…with no peek", !(await cardShown(frame)) && (await tabCount()) === tabs1);

  // "Split view" puts the peeked page beside this one.
  await a.goBack();
  await until(async () => a.url() === `${web}/a`);
  await a.click("#peek", { modifiers: ["Shift"] });
  await until(() => cardShown(frame));
  await frame.click("#split");
  check("Split view opens it beside the page", !!(await until(() => ui.evaluate(() => document.body.classList.contains("is-split")))));
  check("…as a tab", (await tabCount()) === tabs1 + 1, await tabCount());
  await ui.keyboard.press("Control+Shift+\\");
  await until(() => ui.evaluate(() => !document.body.classList.contains("is-split")), 3000);
  const tabs2 = await tabCount();

  // Mini window: a second launch with a link (another app opening it) hands it over.
  const second = spawn(electron, [".", `${web}/b?mini`], { env: appEnv });
  const exited = await Promise.race([new Promise((r) => second.on("exit", () => r(true))), sleep(15000).then(() => false)]);
  check("a second launch hands over and quits", exited);
  if (!exited) second.kill();
  const miniUi = await pageWhere((u) => u.endsWith("ui/mini.html"));
  check("…opening a mini window", !!miniUi);
  const miniPage = await pageWhere((u) => u === `${web}/b?mini`);
  check("…with the link in it", !!miniPage);
  check("…not as a tab", (await tabCount()) === tabs2);
  check("its toolbar shows the host", !!(await until(async () => (await miniUi.inputValue("#addr")).startsWith("127.0.0.1"))));
  await miniPage.evaluate(() => { window.__miniMarker = 7; });
  await miniUi.click("#promote");
  check("Open in Ghost-Prime makes it a tab", !!(await until(async () => (await tabCount()) === tabs2 + 1)), await tabCount());
  check("…keeping the same page", (await miniPage.evaluate(() => window.__miniMarker).catch(() => null)) === 7);
  check("…and closes the mini window", !!(await until(async () => count((u) => u.endsWith("ui/mini.html")) === 0)));
} catch (err) {
  failures++;
  console.log("FAIL", err.stack || err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
  if (failures) console.log(appLog.join("").split("\n").filter((l) => /peek|mini|Error|error/i.test(l)).slice(-20).join("\n"));
  console.log(failures ? `\n${failures} check(s) failed` : "\nAll peek checks passed");
  process.exit(failures ? 1 : 0);
}
