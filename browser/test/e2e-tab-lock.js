// End-to-end test of the tab lock (electron/tab-lock.js) in the real app, with a scripted stand-in for the AI:
// while a sidebar run works in a tab, the agent's own typing (over the DevTools protocol) still lands, but a
// person's clicks and keys (native input, sent with GP_TEST_INPUT) are held; after the run, or with the setting
// off, they reach the page again.
// Also while the agent is in the middle of typing: a click elsewhere and other keys are held, its typing isn't.
//   node test/e2e-tab-lock.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-tablock-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "auto", showMeMuted: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// A form: the agent types into #a; "the user" clicks #b and types. The page counts trusted clicks and keys.
const PAGE = `<!doctype html><title>Form</title><body style="font:20px sans-serif;padding:40px">
<input id="a" placeholder="agent" style="display:block;width:400px;height:40px;margin:20px 0">
<input id="b" placeholder="user" style="display:block;width:400px;height:40px;margin:20px 0">
<button id="go" onclick="this.textContent='clicked by agent'" style="padding:10px 20px">Save draft</button>
<script>window.got = { clicks: 0, keys: 0 }; addEventListener("mousedown", (e) => { if (e.isTrusted) got.clicks++; }, true); addEventListener("keydown", (e) => { if (e.isTrusted) got.keys++; }, true);</script></body>`;
let gate = null; // the agent's next step waits here while the test plays "the user"
let release = null;
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const LONG = "agent typed this " + "a ".repeat(150);
const call = (name, args) => ({ content: "", tool_calls: [{ id: `c_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/form") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const tools = msgs.slice(at + 1).filter((m) => m.role === "tool");
  const n = tools.length;
  if (n === 0) return reply(res, call("snapshot", {}));
  if (n === 1) { const ref = (typeof tools[0].content === "string" ? tools[0].content : JSON.stringify(tools[0].content)).match(/\[(e\d+)\][^\n]*"agent"/)?.[1]; return reply(res, call("type", { ref, text: LONG })); }
  if (n === 2) return reply(res, call("snapshot", {}));
  if (n === 3) { const ref = (typeof tools[2].content === "string" ? tools[2].content : JSON.stringify(tools[2].content)).match(/\[(e\d+)\][^\n]*"Save draft"/)?.[1]; return reply(res, call("click", { ref })); }
  if (n === 4) { gate = new Promise((r) => (release = r)); await gate; return reply(res, { content: "DONE" }); } // holds the run while "the user" tries
  return reply(res, { content: "DONE" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0", GP_TEST_INPUT: "1", GP_CUSTOM_BASE: `${web}/v1`, DISCORD_BOT_TOKEN: "" },
});
const log = [];
app.stderr.on("data", (d) => log.push(String(d)));
let browser = null;
try {
  const portFile = path.join(userData, "DevToolsActivePort");
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
  check("app starts", !!ui, log.join("").slice(-500));
  await until(async () => (await ui.locator("#prompt").count()) > 0);
  await sleep(1200);
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/form`);
  const form = await until(async () => pages().find((p) => p.url().startsWith(`${web}/form`)));
  await sleep(1000);
  // "The user": a click on #b and a few keys, as native input at #b's place in the tab.
  const userTries = async () => {
    const r = await form.evaluate(() => { window.got = { clicks: 0, keys: 0 }; const b = document.getElementById("b").getBoundingClientRect(); return { x: Math.round(b.x + 20), y: Math.round(b.y + b.height / 2) }; }); // count only these
    await ui.evaluate((ev) => window.api.send("test:input", ev), [
      { type: "mouseDown", x: r.x, y: r.y, button: "left", clickCount: 1 }, { type: "mouseUp", x: r.x, y: r.y, button: "left", clickCount: 1 },
      { type: "keyDown", keyCode: "X" }, { type: "char", keyCode: "X" }, { type: "keyUp", keyCode: "X" }]);
    await sleep(700);
    return form.evaluate(() => ({ ...window.got, b: document.getElementById("b").value, a: document.getElementById("a").value, focus: document.activeElement?.id ?? null }));
  };

  await ui.fill("#prompt", "Fill in the form");
  await ui.press("#prompt", "Enter");
  await until(async () => (await form.evaluate(() => document.getElementById("a").value)).length > 10, 20000);
  const mid = await userTries(); // the agent is mid-typing: "the user" clicks #b and presses X
  check("while the agent types, the user's click elsewhere and keys are held", mid.b === "" && mid.focus === "a" && !/x/i.test(mid.a), JSON.stringify(mid));
  check("the agent's own typing lands while the tab is locked", !!(await until(async () => (await form.evaluate(() => document.getElementById("a").value)) === LONG, 30000)));
  check("the agent's own click lands while the tab is locked", !!(await until(async () => (await form.evaluate(() => document.getElementById("go").textContent)) === "clicked by agent", 20000)));
  await until(async () => !!gate, 10000);
  const during = await userTries();
  check("during the run, the user's click and keys are held (nothing reaches the page)", during.clicks === 0 && during.keys === 0 && during.b === "", JSON.stringify(during));
  check("…and the field the agent was in keeps its text", during.a === LONG, JSON.stringify(during));
  check("a note says why", !!(await until(async () => /working in this tab/i.test(await ui.locator("body").innerText()), 4000)));
  release();
  await until(async () => !(await ui.evaluate(() => document.body.classList.contains("is-running"))), 15000);
  await sleep(600);
  const after = await userTries();
  check("after the run, the user's click and keys reach the page again", after.clicks >= 1 && after.keys >= 1, JSON.stringify(after));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
