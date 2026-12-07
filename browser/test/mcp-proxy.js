// mcp/ghost-browser-mcp.mjs: the stdio bridge Claude Code and Claude Desktop launch.
// Talks MCP to it over stdin/stdout; behind it is a real McpHost with fake tools.  node test/mcp-proxy.js
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { McpHost, connectionFile } from "../electron/mcp-server.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-proxy-"));
const appData = path.join(dir, "appData");
const host = new McpHost({ appData, userData: path.join(dir, "u"), port: 0,
  getTools: async () => [{ name: "echo", description: "Echo.", inputSchema: { text: z.string() }, handler: async ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }) }] });

const proxy = (env = {}) => {
  const child = spawn(process.execPath, [new URL("../mcp/ghost-browser-mcp.mjs", import.meta.url).pathname], { env: { ...process.env, GHOST_MCP_FILE: connectionFile(appData), ...env }, stdio: ["pipe", "pipe", "pipe"] });
  const lines = []; let buf = "";
  child.stdout.on("data", (d) => { buf += d; let i; while ((i = buf.indexOf("\n")) >= 0) { lines.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); } });
  const send = (o) => child.stdin.write(JSON.stringify(o) + "\n");
  const reply = async (id) => { for (let i = 0; i < 100; i++) { const r = lines.find((l) => l.id === id); if (r) return r; await new Promise((r) => setTimeout(r, 50)); } throw new Error(`no reply to ${id}`); };
  return { child, send, reply, lines };
};

try {
  // Before the browser offers MCP (never connected yet): the handshake still works, there are no tools yet, and a
  // tool call says to open the browser. The client's connection doesn't fail.
  const a = proxy();
  a.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  const hello = await a.reply(1);
  assert.equal(hello.result.capabilities.tools.listChanged, true);
  assert.equal(hello.result.protocolVersion, "2025-06-18");
  a.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual((await a.reply(2)).result.tools, []);
  a.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { text: "x" } } });
  const closed = (await a.reply(3)).result;
  assert.equal(closed.isError, true); assert.match(closed.content[0].text, /isn't open/);
  a.send({ jsonrpc: "2.0", id: 4, method: "ping" });
  assert.deepEqual((await a.reply(4)).result, {});
  console.log("ok   browser closed at the start: the handshake works, a tool call says to open it");

  // The browser opens: the client is told its tools changed, and they come through.
  await host.start();
  for (let i = 0; i < 100 && !a.lines.some((l) => l.method === "notifications/tools/list_changed"); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(a.lines.some((l) => l.method === "notifications/tools/list_changed"), "tools/list_changed after the browser opened");
  a.send({ jsonrpc: "2.0", id: 5, method: "tools/list" });
  assert.deepEqual((await a.reply(5)).result.tools.map((t) => t.name), ["echo"]);
  a.child.stdin.end();
  console.log("ok   the browser opens: tools/list_changed, then its tools");

  const p = proxy();
  p.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  const init = await p.reply(1);
  assert.equal(init.result.serverInfo.name, "ghost-prime-browser");
  p.send({ jsonrpc: "2.0", method: "notifications/initialized" }); // a notification: nothing comes back, nothing breaks
  p.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual((await p.reply(2)).result.tools.map((t) => t.name), ["echo"]);
  p.send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { text: "via stdio" } } });
  assert.equal((await p.reply(3)).result.content[0].text, "echo: via stdio");
  console.log("ok   initialize, tools/list, tools/call through stdio");

  // A reset token is picked up without restarting the client (the file is read on every message).
  host.resetToken();
  p.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "echo", arguments: { text: "after reset" } } });
  assert.equal((await p.reply(4)).result.content[0].text, "echo: after reset");
  console.log("ok   a reset token is picked up");

  // The browser closes: the tools stay listed (from the copy kept), a call says it's closed, and nothing secret is kept.
  await host.stop();
  p.send({ jsonrpc: "2.0", id: 5, method: "tools/list" });
  assert.deepEqual((await p.reply(5)).result.tools.map((t) => t.name), ["echo"]);
  p.send({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "echo", arguments: { text: "x" } } });
  const shut = (await p.reply(6)).result;
  assert.equal(shut.isError, true); assert.match(shut.content[0].text, /isn't open|Can't reach/);
  const kept = fs.readFileSync(path.join(path.dirname(connectionFile(appData)), "browser-mcp-tools.json"), "utf8");
  assert.ok(kept.includes('"echo"') && !kept.includes(host.token()) && !/token/i.test(kept), "the kept copy has the tools, never the token");
  p.child.stdin.end();
  console.log("ok   browser closed: tools still listed, a call says so, no token kept");

  // A client starting while the browser is closed gets the remembered server details and tools.
  const r = proxy();
  r.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } } });
  assert.equal((await r.reply(1)).result.serverInfo.name, "ghost-prime-browser");
  r.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.deepEqual((await r.reply(2)).result.tools.map((t) => t.name), ["echo"]);
  r.child.stdin.end();
  console.log("ok   a client started while the browser is closed: remembered tools");

  // The env override works without any file.
  await host.start();
  const q = proxy({ GHOST_MCP_FILE: path.join(dir, "missing.json"), GHOST_MCP_URL: host.url, GHOST_MCP_TOKEN: host.token() });
  q.send({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal((await q.reply(1)).result.tools.length, 1);
  q.child.stdin.end();
  console.log("ok   GHOST_MCP_URL / GHOST_MCP_TOKEN");
  console.log("\nmcp-proxy: all checks passed");
} finally {
  await host.stop().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
}
