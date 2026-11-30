// End-to-end test of the clipboard and resize_image tools (src/tools.js) in the real app, with a scripted AI:
// copy a selected field's text and read it back; write text and paste it into another field; cut empties a field;
// resize_image makes a copy at the asked size (and a cover crop at exact size).
//   node test/e2e-clipboard.js
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import zlib from "node:zlib";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-clip-"));
const userData = path.join(dir, "profile");
fs.mkdirSync(userData, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ agentAuth: "custom", providers: { custom: { model: "fake-model" } }, restoreTabs: false, planMode: "never", agentMode: "full", showMeMuted: true }));
const file = path.join(dir, "cat.png");
{ // a valid 8×4 PNG
  const ch = (t, d) => { const b = Buffer.alloc(8 + d.length + 4); b.writeUInt32BE(d.length); Buffer.from(t).copy(b, 4); d.copy(b, 8); b.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(t), d])), 8 + d.length); return b; };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(8, 0); ihdr.writeUInt32BE(4, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  const raw = Buffer.concat(Array.from({ length: 4 }, () => Buffer.from([0, ...Array(8).fill([255, 0, 0, 255]).flat()])));
  fs.writeFileSync(file, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), ch("IHDR", ihdr), ch("IDAT", zlib.deflateSync(raw)), ch("IEND", Buffer.alloc(0))]));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn().catch(() => null); if (v) return v; await sleep(150); } return null; };
let failures = 0;
const check = (label, cond, extra = "") => { console.log(`${cond ? "PASS" : "FAIL"} ${label}`); if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); } };

// "Upload from computer" ignores its first click (the menu "re-rendering"); later clicks open a hidden file input.
const PAGE = `<!doctype html><title>Editor</title><body style="font:18px sans-serif;padding:30px">
<input id="src" value="secret-pass-42"><input id="dst"><input id="cutme" value="cut this">
<script>document.getElementById("src").select();</script></body>`;
const OLD = `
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
  const steps = [
    ["clipboard", { action: "copy" }], ["clipboard", { action: "read" }],
    ["clipboard", { action: "write", text: "pasted by agent" }], ["evaluate", { script: "document.getElementById('dst').focus(); return true" }], ["clipboard", { action: "paste" }],
    ["evaluate", { script: "const c = document.getElementById('cutme'); c.focus(); c.select(); return true" }], ["clipboard", { action: "cut" }],
    ["resize_image", { path: file, width: 40 }], ["resize_image", { path: file, width: 30, height: 10, fit: "cover", format: "jpeg" }],
  ];
  if (tools.length) results.push(textOf(tools.at(-1)));
  if (tools.length < steps.length) return reply(res, call(...steps[tools.length]));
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
  await ui.fill("#prompt", "Clipboard things");
  await ui.press("#prompt", "Enter");
  await until(async () => results.length >= 9, 60000);
  const got = await page.evaluate(() => ({ dst: document.getElementById("dst").value, cut: document.getElementById("cutme").value }));
  check("copy then read: the selected field's text comes back", /secret-pass-42/.test(results[1] ?? ""), results.slice(0, 2).join(" | "));
  check("write then paste: the text lands in the focused field", got.dst === "pasted by agent", JSON.stringify({ got, r: results[4] }));
  check("cut empties the selected field", got.cut === "", JSON.stringify({ got, r: results[6] }));
  check("resize_image keeps proportions (40×20 from 8×4)", /Saved 40×20 PNG/.test(results[7] ?? "") && fs.existsSync(path.join(dir, "cat-40x20.png")), results[7]);
  check("resize_image cover gives the exact size as JPEG", /Saved 30×10 JPEG/.test(results[8] ?? "") && fs.existsSync(path.join(dir, "cat-30x10.jpg")), results[8]);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
