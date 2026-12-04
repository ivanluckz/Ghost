// End-to-end test of select_text (src/tools.js) in the real app with a scripted AI: it selects the 2nd "fox" in a
// textarea and replaces it by typing, then "Tuesday" across a <b> in an editable block. (Built on e2e-menus.js.)
//   node test/e2e-select-text.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-menus-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "full", showMeMuted: true }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

const PAGE = `<!doctype html><title>Editor</title><body style="font:16px sans-serif;padding:20px">
<textarea id="field" aria-label="Notes" style="width:400px;height:60px">The quick brown fox jumps over the lazy dog. The fox again.</textarea>
<div id="ed" contenteditable="true" aria-label="Document" style="border:1px solid #888;padding:8px;width:400px">Dear team, the meeting is on <b>Tuesday</b> at noon.</div>
</body>`;
const TYPED = "";
const results = [];
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `c_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
const refFor = (snap, label) => snap.match(new RegExp(`\\[(e\\d+)\\][^\\n]*${label}`))?.[1];
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/doc") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const tools = msgs.slice(at + 1).filter((m) => m.role === "tool");
  const last = textOf(tools.at(-1));
  if (tools.length) results.push(last);
  if (tools.length === 0) return reply(res, call("snapshot", {}));
  if (tools.length === 1) return reply(res, call("select_text", { ref: refFor(last, "Notes"), text: "fox", occurrence: 2 }));
  if (tools.length === 2) return reply(res, call("type", { text: "cat" }));
  if (tools.length === 3) return reply(res, call("select_text", { text: "Tuesday" }));
  if (tools.length === 4) return reply(res, call("type", { text: "Friday" }));
  if (tools.length === 5) return reply(res, call("select_text", { text: "unicorn" }));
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
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/doc`);
  const page = await until(async () => pages().find((p) => p.url().startsWith(`${web}/doc`)));
  await sleep(1000);
  await ui.fill("#prompt", "Fix the words");
  await ui.press("#prompt", "Enter");
  await until(async () => results.length >= 6, 90000);
  const got = await page.evaluate(() => ({ field: document.getElementById("field").value, ed: document.getElementById("ed").textContent }));
  check("select_text picks the 2nd match in a field, and type replaces just it", got.field === "The quick brown fox jumps over the lazy dog. The cat again.", JSON.stringify(got));
  check("...and text across elements in an editable block", got.ed === "Dear team, the meeting is on Friday at noon.", JSON.stringify(got));
  check("it says what it selected", /Selected "fox"/.test(results[1] ?? "") && /in the field/.test(results[1] ?? ""), (results[1] ?? "").slice(0, 200));
  check("text that isn't there: a clear answer", /Couldn't select "unicorn"/.test(results[5] ?? ""), (results[5] ?? "").slice(0, 200));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
