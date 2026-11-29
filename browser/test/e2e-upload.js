// End-to-end test of upload_file's retries and drop_file (src/tools.js) in the real app, with a scripted stand-in
// for the AI: a menu item that ignores its first click (as a re-rendering menu does) still opens the file picker
// on a retry and the file arrives; drop_file drops a file onto a drop zone and the page gets it, no picker.
//   node test/e2e-upload.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-upload-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "full", showMeMuted: true }));
const file = path.join(dir, "cat.png");
fs.writeFileSync(file, Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082", "hex"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// "Upload from computer" ignores its first click (the menu "re-rendering"); later clicks open a hidden file input.
const PAGE = `<!doctype html><title>Editor</title><body style="font:18px sans-serif;padding:30px">
<div role="menuitem" id="up" style="display:inline-block;padding:10px 16px;background:#eee;cursor:pointer">Upload from computer</div>
<input type="file" id="f" style="display:none">
<div id="zone" style="margin-top:30px;width:400px;height:160px;border:2px dashed #888;display:grid;place-items:center">Drop images here</div>
<p id="got"></p><p id="dropped"></p>
<script>
let clicks = 0;
document.getElementById("up").addEventListener("click", () => { clicks++; if (clicks > 1) document.getElementById("f").click(); });
document.getElementById("f").addEventListener("change", (e) => { document.getElementById("got").textContent = "uploaded " + [...e.target.files].map((f) => f.name + ":" + f.size).join(","); });
const z = document.getElementById("zone");
z.addEventListener("dragover", (e) => e.preventDefault());
z.addEventListener("drop", (e) => { e.preventDefault(); document.getElementById("dropped").textContent = "dropped " + [...e.dataTransfer.files].map((f) => f.name + ":" + f.type + ":" + f.size).join(","); });
</script></body>`;
let web = "";
const results = [];
const reply = (res, message) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ choices: [{ message: { role: "assistant", ...message } }] })); };
const call = (name, args) => ({ content: "", tool_calls: [{ id: `c_${name}_${Date.now()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] });
const textOf = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content ?? ""));
const server = http.createServer(async (req, res) => {
  let body = "";
  for await (const c of req) body += c;
  const u = new URL(req.url, "http://x");
  if (u.pathname === "/editor") { res.writeHead(200, { "content-type": "text/html" }); return res.end(PAGE); }
  if (u.pathname === "/v1/models") { res.writeHead(200, { "content-type": "application/json" }); return res.end(JSON.stringify({ data: [{ id: "fake-model" }] })); }
  const b = JSON.parse(body || "{}");
  if (!b.tools) return reply(res, { content: "ok" });
  const msgs = b.messages;
  const at = msgs.findLastIndex((m) => m.role === "user" && typeof m.content === "string");
  const tools = msgs.slice(at + 1).filter((m) => m.role === "tool");
  const snap = textOf(tools[0]);
  if (tools.length === 0) return reply(res, call("snapshot", {}));
  if (tools.length === 1) return reply(res, call("upload_file", { ref: snap.match(/\[(e\d+)\][^\n]*Upload from computer/)?.[1], paths: [file] }));
  if (tools.length === 2) { results.push(textOf(tools[1])); return reply(res, call("drop_file", { ref: snap.match(/\[(e\d+)\][^\n]*Drop images here/)?.[1] ?? undefined, x: 230, y: 160, paths: [file] })); }
  results.push(textOf(tools[2]));
  return reply(res, { content: "DONE" });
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
  const pages = () => browser.contexts().flatMap((c) => c.pages());
  const ui = await until(async () => pages().find((p) => p.url().endsWith("ui/index.html")));
  check("app starts", !!ui, log.join("").slice(-500));
  await until(async () => (await ui.locator("#prompt").count()) > 0);
  await sleep(1200);
  await ui.evaluate((u) => window.api.send("nav", { action: "go", value: u }), `${web}/editor`);
  const page = await until(async () => pages().find((p) => p.url().startsWith(`${web}/editor`)));
  await sleep(1000);
  await ui.fill("#prompt", "Upload my picture, then drop it on the editor");
  await ui.press("#prompt", "Enter");
  await until(async () => results.length >= 2, 60000);
  const got = await page.evaluate(() => ({ up: document.getElementById("got").textContent, drop: document.getElementById("dropped").textContent }));
  check("upload_file retries past a menu item that ignores the first click, and the file arrives", got.up === "uploaded cat.png:67" && /try [23]/.test(results[0] ?? ""), JSON.stringify({ got, result: (results[0] ?? "").slice(0, 200) }));
  check("drop_file drops the file onto the zone: the page gets it, with its name and type", got.drop === "dropped cat.png:image/png:67", JSON.stringify(got));
  check("…and says the page took it", /Dropped cat\.png on/.test(results[1] ?? "") && !/didn't take/.test(results[1] ?? ""), (results[1] ?? "").slice(0, 200));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
