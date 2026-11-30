// End-to-end test of clicks on menus that apps draw themselves (src/tools.js menuClick) and exact typing, in the real
// app with a scripted AI. The page acts like Google Docs: Insert opens on mousedown and slides in; Image opens its
// submenu on hover; "Upload from computer" acts only on a mouseup after the pointer came over it (a plain click()
// does nothing). Then double spaces typed into a find box stay double, and the snapshot shows them as typed.
//   node test/e2e-menus.js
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

const PAGE = `<!doctype html><title>Doc</title><style>
body{font:16px sans-serif;padding:20px} [role=menu]{position:absolute;background:#fff;border:1px solid #999;box-shadow:0 2px 8px #0003;transition:transform .3s,opacity .3s;min-width:200px}
[role=menu].in{transform:none!important;opacity:1!important} [role=menuitem]{padding:8px 14px;cursor:default} [role=menuitem].hl{background:#def}
</style><body>
<div id="bar"><span role="menuitem" aria-haspopup="true" id="insert" style="display:inline-block">Insert</span></div>
<input id="find" placeholder="Find in document" style="margin-top:300px;width:300px">
<p id="out"></p>
<script>
const out = document.getElementById("out");
const menu = (items, x, y) => { const m = document.createElement("div"); m.setAttribute("role", "menu"); m.style.cssText = "left:" + x + "px;top:" + y + "px;transform:translateY(-30px);opacity:0"; for (const [label, attrs] of items) { const i = document.createElement("div"); i.setAttribute("role", "menuitem"); i.textContent = label; for (const k in attrs) i.setAttribute(k, attrs[k]); m.append(i); } document.body.append(m); requestAnimationFrame(() => requestAnimationFrame(() => m.classList.add("in"))); return m; };
let main = null, sub = null;
const closeAll = () => { main?.remove(); sub?.remove(); main = sub = null; };
document.getElementById("insert").addEventListener("mousedown", (e) => { e.preventDefault(); if (main) return closeAll();
  main = menu([["Table", {}], ["Image", { "aria-haspopup": "true", id: "image" }], ["Drawing", {}]], 20, 50);
  const img = main.querySelector("#image");
  img.addEventListener("mouseenter", () => { img.classList.add("hl"); setTimeout(() => { if (sub) return; const r = img.getBoundingClientRect();
    sub = menu([["Search the web", {}], ["Upload from computer", { id: "upload" }], ["Drive", {}]], r.right, r.top);
    const up = sub.querySelector("#upload"); let armed = false;
    up.addEventListener("mouseover", () => { armed = true; up.classList.add("hl"); });
    up.addEventListener("mouseup", () => { if (armed) { out.textContent = "upload chosen"; closeAll(); } });
  }, 150); });
});
</script></body>`;
const TYPED = "units  are placed";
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
  if (tools.length === 1) return reply(res, call("click", { ref: refFor(last, "Insert") }));
  if (tools.length === 2) return reply(res, call("click", { ref: refFor(last, "Image") }));
  if (tools.length === 3) return reply(res, call("snapshot", {}));
  if (tools.length === 4) return reply(res, call("click", { ref: refFor(last, "Upload from computer") }));
  if (tools.length === 5) return reply(res, call("snapshot", {}));
  if (tools.length === 6) return reply(res, call("type", { ref: refFor(last, "Find in document"), text: TYPED }));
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
  await ui.fill("#prompt", "Insert an image from my computer, then find the typo");
  await ui.press("#prompt", "Enter");
  await until(async () => results.length >= 7, 90000);
  const got = await page.evaluate(() => ({ out: document.getElementById("out").textContent, find: document.getElementById("find").value }));
  check("the Insert menu opens (on mousedown) and its Image item is clickable", /Upload from computer/.test(results[3] ?? ""), (results[3] ?? results.at(-1) ?? "").slice(0, 400));
  check("a menu item that acts only on a hovered mouseup is chosen by click", got.out === "upload chosen", JSON.stringify({ got, r: (results[4] ?? "").slice(0, 200) }));
  check("typing keeps double spaces", got.find === TYPED, JSON.stringify(got));
  check("the snapshot shows the field's value exactly", (results[6] ?? "").includes(`value=${JSON.stringify(TYPED)}`), (results[6] ?? "").match(/value=[^\n]*/)?.[0]);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  server.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
