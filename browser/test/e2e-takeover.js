// End-to-end test: after the user clicks Take over and hands back, the agent is told (src/control.js, src/tools.js
// handBackNote): for how long, and where the page is now if they moved it. A read step still runs, with the note;
// a step that changes the page isn't performed. Real app, scripted AI.
//   node test/e2e-takeover.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-takeover-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "full", showMeMuted: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 700)}`); } };

const page = (t) => `<!doctype html><title>${t}</title><body><h1>${t}</h1><button onclick="this.textContent='clicked'">Go</button></body>`;
const results = [];
let hold = null, release = null;
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `c_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/one" || u.pathname === "/two") { res.writeHead(200, { "content-type": "text/html" }); return res.end(page(u.pathname === "/one" ? "Page one" : "Page two")); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const tools = msgs.slice(at + 1).filter((m) => m.role === "tool");
  if (tools.length) results.push(textOf(tools.at(-1)));
  if (tools.length === 0) return reply(res, call("snapshot", {}));
  if (tools.length === 1 || tools.length === 2) { hold = new Promise((r) => (release = r)); await hold; hold = null; } // the test takes over here
  if (tools.length === 1) return reply(res, call("snapshot", {}));
  if (tools.length === 2) return reply(res, call("click", { ref: textOf(tools[1]).match(/\[(e\d+)\][^\n]*Go/)?.[1] ?? "e1" }));
  return reply(res, { content: "DONE" });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const web = `http://127.0.0.1:${server.address().port}`;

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
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
  check("app starts", !!ui, log.join("").slice(-500));
  await until(async () => (await ui.locator("#prompt").count()) > 0);
  await sleep(1200);
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/one`);
  await until(async () => pages().find((p) => p.url().startsWith(`${web}/one`)));
  await sleep(800);
  await ui.fill("#prompt", "Do the thing");
  await ui.press("#prompt", "Enter");
  // 1: take over, go to another page, hand back after ~2 s.
  await until(async () => !!hold, 30000);
  await ui.evaluate(() => window.api.send("agent:pause"));
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/two`);
  await sleep(2200);
  release();
  await ui.evaluate(() => window.api.send("agent:resume"));
  await until(async () => results.length >= 2, 20000);
  const r1 = results[1] ?? "";
  check("after Take over, the next step tells the agent the user had the browser, and for how long", /clicked Take over and used the browser themselves for [23] s/.test(r1), r1.slice(0, 400));
  check("…and that they moved it from page one to page two", r1.includes(`from ${web}/one to ${web}/two`) && r1.includes("Page two"), r1.slice(0, 400));
  check("…and the read step still ran (the snapshot is there)", /Page two/.test(r1) && /\[e\d+\]/.test(r1), r1.slice(0, 300));
  // 2: take over again without moving; the click that follows isn't performed.
  await until(async () => !!hold, 20000);
  await ui.evaluate(() => window.api.send("agent:pause"));
  await sleep(1200);
  release();
  await ui.evaluate(() => window.api.send("agent:resume"));
  await until(async () => results.length >= 3, 20000);
  const r2 = results[2] ?? "";
  const two = pages().find((p) => p.url().startsWith(`${web}/two`));
  check("a click right after a take-over isn't performed, and says why", /NOT performed/.test(r2) && /Take over/.test(r2) && /It's on .*\/two/.test(r2) && (await two?.evaluate(() => document.querySelector("button").textContent)) === "Go", r2.slice(0, 400));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
