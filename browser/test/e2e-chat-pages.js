// End-to-end test of chats remembering their page (electron/chats.js setPage, main.js chats:list/continue,
// ui/app.js chatRow) in the real app, with a scripted stand-in for the AI: a chat whose agent worked on a page
// shows that page in the history; while the page is open in a tab it's under "Your open tabs" with
// "Continue in this tab", which goes to that tab and opens the chat there.
//   node test/e2e-chat-pages.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-chatpages-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "auto", showMeMuted: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

let web = "";
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/recipes") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>Pancake recipes</title><h1>Pancakes</h1>"); }
  if (u.pathname === "/start") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<!doctype html><title>Start</title><p>start</p>"); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const n = msgs.slice(at + 1).filter((m) => m.role === "tool").length;
  if (n === 0) return reply(res, { content: "", tool_calls: [{ id: `c${Date.now()}`, type: "function", function: { name: "navigate", arguments: JSON.stringify({ url: `${web}/recipes` }) } }] });
  return reply(res, { content: "Found three pancake recipes." });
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
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/start`);
  await sleep(1200);
  await ui.fill("#prompt", "Find me pancake recipes");
  await ui.press("#prompt", "Enter");
  check("the agent's run finishes on the recipes page", !!(await until(async () => (await ui.locator("#log").innerText()).includes("Found three pancake recipes"), 20000)));
  await sleep(1200);
  const saved = () => fs.readdirSync(path.join(userData, "chats")).map((f) => JSON.parse(fs.readFileSync(path.join(userData, "chats", f), "utf8")))[0];
  check("the chat remembers the page the agent was last on", saved()?.page?.url === `${web}/recipes` && saved()?.page?.title === "Pancake recipes", JSON.stringify(saved()?.page));

  // A new tab: the history lists the chat under "Your open tabs", with its page and "Continue in this tab".
  await ui.evaluate(() => window.api.send("tab:new"));
  await sleep(1200);
  await ui.click("#chat-history");
  const row = ui.locator("#chats-list .gp-chat-row.is-open-tab");
  check("the history shows it under \"Your open tabs\"", !!(await until(async () => (await row.count()) === 1 && /your open tabs/i.test(await ui.locator("#chats-list").innerText()), 8000)), await ui.locator("#chats-list").innerText().catch(() => ""));
  check("…with its page (the site and the title)", /127\.0\.0\.1/.test(await row.innerText()) && /Pancake recipes/.test(await row.innerText()), await row.innerText().catch(() => ""));
  await row.locator(".gp-chat-cont").click();
  const activeTitle = () => ui.evaluate(() => document.querySelector(".gp-tab.is-active")?.innerText ?? "");
  check("Continue in this tab goes back to the recipes tab", !!(await until(async () => /Pancake recipes/.test(await activeTitle()), 8000)), await activeTitle());
  check("…and the chat is there", !!(await until(async () => (await ui.locator("#log").innerText()).includes("Find me pancake recipes"), 8000)));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
