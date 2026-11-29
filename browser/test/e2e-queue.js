// End-to-end test of the sidebar's message queue (ui/app.js renderQueue) in the real app, with a scripted
// stand-in for the AI: a message typed while a run goes on is queued (a chip, the run keeps going), it's sent
// by itself when the run ends, × removes one, and after Stop the queue waits until a chip is clicked.
//   node test/e2e-queue.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-queue-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "auto", showMeMuted: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// Tasks: SLOW… waits a few model calls (navigating to a blank page); anything else answers at once.
const tasks = [];
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
let web = "";
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/page") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>p</title><p>page</p>"); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const task = msgs[at]?.content ?? "";
  const n = msgs.slice(at + 1).filter((m) => m.role === "tool").length;
  if (n === 0) tasks.push(task);
  if (/^SLOW/.test(task) && n < 6) { await sleep(500); return reply(res, { content: "", tool_calls: [{ id: `c${Date.now()}`, type: "function", function: { name: "navigate", arguments: JSON.stringify({ url: `${web}/page?n=${n}` }) } }] }); }
  return reply(res, { content: `DONE ${task}` });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
web = `http://127.0.0.1:${server.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(process.env.GP_ELECTRON || path.resolve("node_modules/electron/dist/electron"), ["."], {
  env: { ...env, GP_USER_DATA: userData, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_TEST_SIDEBAR: "1", GP_LOCK_HELLO: "0", GP_CUSTOM_BASE: `${web}/v1`, DISCORD_BOT_TOKEN: "" },
});
const log = [];
app.stderr.on("data", (d) => log.push(String(d)));
let browser = null;
try {
  const portFile = path.join(userData, "DevToolsActivePort");
  const port = await until(async () => fs.existsSync(portFile) && fs.readFileSync(portFile, "utf8").split("\n")[0].trim(), 40000);
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
  const ui = await until(async () => browser.contexts().flatMap((c) => c.pages()).find((p) => p.url().endsWith("ui/index.html")));
  check("app starts", !!ui, log.join("").slice(-500));
  await until(async () => (await ui.locator("#prompt").count()) > 0);
  await sleep(1200);
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/page?n=start`); // a web page, as the agent works on one
  await sleep(1500);
  const running = () => ui.evaluate(() => document.body.classList.contains("is-running"));
  const chips = () => ui.locator("#msg-queue .gp-queue-item").count();
  const type = async (text) => { await ui.fill("#prompt", text); await ui.press("#prompt", "Enter"); };

  await type("SLOW one");
  check("a run starts", !!(await until(running, 10000)));
  await type("second message");
  await type("third message");
  check("typing while it works queues the messages (two chips), the run goes on", (await chips()) === 2 && (await running()) && tasks.length === 1, JSON.stringify(tasks));
  check("the button stays Stop with an empty box", await ui.evaluate(() => document.getElementById("send").classList.contains("is-stop")));
  await ui.locator("#msg-queue .gp-queue-x").last().click();
  check("× removes a queued message", (await chips()) === 1);
  check("when the run ends, the next queued message is sent by itself", !!(await until(async () => tasks.includes("second message"), 25000)), JSON.stringify(tasks));
  check("…and leaves the queue", (await chips()) === 0);
  check("the removed one never went", !tasks.includes("third message"));
  await until(async () => !(await running()), 10000);

  // Stop holds the queue.
  await type("SLOW two");
  await until(running, 10000);
  await type("after stop");
  await ui.click("#send"); // empty box: Stop
  await until(async () => !(await running()), 10000);
  await sleep(1500);
  check("after Stop the queue waits", (await chips()) === 1 && !tasks.includes("after stop"), JSON.stringify(tasks));
  await ui.locator("#msg-queue .gp-queue-text").first().click();
  check("clicking a waiting message sends it", !!(await until(async () => tasks.includes("after stop"), 15000)) && (await chips()) === 0, JSON.stringify(tasks));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
