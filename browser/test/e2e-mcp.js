// The Ghost-Prime Browser as an MCP server, in the real app: an MCP client connects, sees the tabs,
// drives a local page and takes a screenshot. Nothing leaves this computer.  node test/e2e-mcp.js
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const root = path.resolve(".");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mcp-e2e-"));
const ud = path.join(dir, "p"), appData = path.join(dir, "appData");
fs.mkdirSync(ud, { recursive: true });
fs.writeFileSync(path.join(ud, "settings.json"), JSON.stringify({ mcpServer: true })); // as if the user had switched it on
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${!ok && extra ? ` — ${String(extra).slice(0, 300)}` : ""}`); ok ? pass++ : fail++; };

// A page the client will drive. /hit records the button press so the test can see it from outside.
let clicked = 0;
const web = http.createServer((req, res) => {
  if (req.url === "/hit") { clicked++; res.end("ok"); return; }
  res.setHeader("content-type", "text/html");
  res.end(`<!doctype html><title>MCP test page</title><body style="font:20px sans-serif">
    <h1>Hello from the test page</h1><input id="name" placeholder="your name" aria-label="Name">
    <button id="go" onclick="fetch('/hit');document.getElementById('out').textContent='pressed '+document.getElementById('name').value">Press me</button>
    <p id="out">not pressed</p></body>`);
}).listen(0, "127.0.0.1");
await new Promise((r) => web.once("listening", r));
const base = `http://127.0.0.1:${web.address().port}`;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/.test(k)));
const app = spawn(path.join(root, "node_modules/electron/dist/", process.platform === "win32" ? "electron.exe" : "electron"), ["."], {
  cwd: root, stdio: "ignore", env: { ...env, GP_USER_DATA: ud, GP_OFFLINE: "1", GP_NO_INTRO: "1", GP_MCP_APPDATA: appData, GP_MCP_PORT: "0" } });
let client;
try {
  const connFile = path.join(appData, "Ghost-Prime Link", "browser-mcp.json");
  let conn = null;
  for (let i = 0; i < 120 && !conn; i++) { await sleep(500); try { conn = JSON.parse(fs.readFileSync(connFile, "utf8")); } catch {} }
  check("the browser writes where its MCP server listens (setting was on)", !!conn?.url && !!conn?.token, JSON.stringify(conn));
  if (!conn) throw new Error("no connection file");
  if (process.platform !== "win32") check("…readable only by this user", (fs.statSync(connFile).mode & 0o777) === 0o600);

  // Not without the token.
  const noTok = await fetch(conn.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  check("a request without the token is refused", noTok.status === 401, noTok.status);

  client = new Client({ name: "e2e", version: "1" });
  const tHello = Date.now();
  await client.connect(new StreamableHTTPClientTransport(new URL(conn.url), { requestInit: { headers: { authorization: `Bearer ${conn.token}` } } }));
  const tools = (await client.listTools()).tools.map((t) => t.name);
  // The handshake and the tool list don't wait for the browser to attach to its tabs (that happens on the first call).
  check("connecting and listing tools is quick (no waiting on the browser's attach)", Date.now() - tHello < 3000, `${Date.now() - tHello} ms`);
  const want = ["navigate", "history", "snapshot", "screenshot", "get_text", "read_article", "click", "type", "press_key", "hover", "select_option", "select_text", "scroll", "drag", "wait", "evaluate", "tabs", "read_tabs"];
  check("the web-driving tools are offered", want.every((n) => tools.includes(n)), tools.join(","));
  check("…and nothing else (no vault, upload, memory)", tools.length === want.length && !tools.some((n) => /vault|saved_login|upload|remember|boost|ask_user|request_approval/.test(n)), tools.join(","));
  check("the server tells Claude what it is controlling", /real Ghost-Prime Browser/.test(client.getInstructions() ?? ""));

  const call = async (name, args = {}) => { const r = await client.callTool({ name, arguments: args }); return { r, text: (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("\n") }; };

  const t0 = await call("tabs", { action: "list" });
  check("tabs: lists the browser's tabs", !t0.r.isError && /\[0\]/.test(t0.text), t0.text);

  const nav = await call("navigate", { url: `${base}/` });
  check("navigate: opens the page", !nav.r.isError && /Press me/.test(nav.text), nav.text);
  const snap = await call("snapshot");
  const press = /\[?(e\d+)\]?[^\n]*Press me/i.exec(snap.text) ?? /(e\d+)[^\n]*button[^\n]*Press me/i.exec(snap.text);
  const field = /(e\d+)[^\n]*(?:Name|your name)/i.exec(snap.text);
  check("snapshot: shows the button and the field with refs", !!press && !!field, snap.text);
  const txt = await call("get_text");
  check("get_text: reads the page", /Hello from the test page/.test(txt.text) && /not pressed/.test(txt.text), txt.text);

  const shot = await call("screenshot");
  const img = shot.r.content.find((c) => c.type === "image");
  check("screenshot: a real PNG comes back", img?.mimeType === "image/png" && Buffer.from(img.data, "base64").subarray(0, 4).toString("hex") === "89504e47" && img.data.length > 2000, shot.text);

  if (press && field) {
    const typed = await call("type", { ref: field[1], text: "Claude" });
    check("type: fills the field", !typed.r.isError, typed.text);
    const clk = await call("click", { ref: press[1] });
    check("click: presses the button", !clk.r.isError, clk.text);
    await sleep(500);
    check("…the page really received the click", clicked === 1, `clicked=${clicked}`);
    const after = await call("get_text");
    check("…and the page changed with what was typed", /pressed Claude/.test(after.text), after.text);
  }

  const ev = await call("evaluate", { script: "document.title" });
  check("evaluate: runs in the page", /MCP test page/.test(ev.text), ev.text);
  const t1 = await call("tabs", { action: "list" });
  check("tabs: shows the page that was opened", /MCP test page|127\.0\.0\.1/.test(t1.text), t1.text);
} catch (e) {
  check("no unexpected error", false, e?.stack ?? e);
} finally {
  await client?.close().catch(() => {});
  app.kill();
  web.close();
  await sleep(1500);
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); } catch {}
}
console.log(fail ? `\n${fail} check(s) failed` : "\nAll MCP checks passed");
process.exit(fail ? 1 : 0);
