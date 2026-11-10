// The browser's MCP server (electron/mcp-server.js) with fake tools: who may connect, what a real MCP
// client sees, and the connection file. No Electron needed.  node test/mcp-server.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpHost, connectionFile } from "../electron/mcp-server.js";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mcp-"));
const appData = path.join(dir, "appData"), userData = path.join(dir, "userData");
let busy = false;
const seen = [];
const tools = [
  { name: "echo", description: "Echo text back.", inputSchema: { text: z.string() }, handler: async ({ text }) => ({ content: [{ type: "text", text: `echo: ${text}` }] }) },
  { name: "boom", description: "Always throws.", inputSchema: {}, handler: async () => { throw new Error("it broke\nsecond line"); } },
  { name: "shot", description: "Returns an image.", inputSchema: {}, handler: async () => ({ content: [{ type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" }] }) },
];
const host = new McpHost({ appData, userData, getTools: async () => tools, isBusy: () => busy, onEvent: (e) => seen.push(e), port: 0 });

// Raw request with full control of the headers (fetch refuses to set Host).
const raw = (port, { method = "POST", pathname = "/mcp", headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, method, path: pathname, headers, agent: false }, (res) => {
    let data = ""; res.on("data", (c) => (data += c)); res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, data }));
  });
  req.on("error", reject);
  if (body !== undefined) req.write(typeof body === "string" ? body : JSON.stringify(body));
  req.end();
});
const rpc = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };

try {
  assert.equal(host.listening, false);
  assert.equal(fs.existsSync(connectionFile(appData)), false);

  const { port, url } = await host.start();
  assert.ok(host.listening && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url), url);
  const token = host.token();
  assert.ok(token.length >= 30);
  assert.equal(host.token(), token, "the token is kept");

  // ---- the files ----
  const conn = JSON.parse(fs.readFileSync(connectionFile(appData), "utf8"));
  assert.equal(conn.url, url); assert.equal(conn.token, token); assert.equal(conn.pid, process.pid);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(connectionFile(appData)).mode & 0o777, 0o600, "connection file is owner-only");
    assert.equal(fs.statSync(host.tokenFile).mode & 0o777, 0o600, "token file is owner-only");
  }
  console.log("ok   files: connection file and token file, owner-only");

  // ---- who may connect ----
  const auth = { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
  assert.equal((await raw(port, { headers: { "content-type": "application/json" }, body: rpc })).status, 401, "no token");
  assert.equal((await raw(port, { headers: { ...auth, authorization: "Bearer wrong" }, body: rpc })).status, 401, "wrong token");
  assert.equal((await raw(port, { headers: { ...auth, authorization: `Bearer ${token}x` }, body: rpc })).status, 401, "almost the token");
  assert.match((await raw(port, { headers: { "content-type": "application/json" }, body: rpc })).headers["www-authenticate"], /Bearer/);
  assert.equal((await raw(port, { headers: { ...auth, host: "evil.example" }, body: rpc })).status, 403, "a foreign Host (DNS rebinding)");
  assert.equal((await raw(port, { headers: { ...auth, host: `localhost:${port + 1}` }, body: rpc })).status, 403, "wrong port in Host");
  assert.equal((await raw(port, { headers: { ...auth, origin: "https://evil.example" }, body: rpc })).status, 403, "a web page's Origin");
  assert.equal((await raw(port, { method: "GET", headers: auth })).status, 405, "GET");
  assert.equal((await raw(port, { pathname: "/other", headers: auth, body: rpc })).status, 404, "other paths");
  assert.equal((await raw(port, { headers: auth, body: "not json" })).status, 400, "bad JSON");
  assert.equal((await raw(port, { headers: auth, body: "x".repeat(1_200_000) })).status, 413, "too big");
  assert.equal((await raw(port, { headers: { ...auth, host: `localhost:${port}`, origin: `http://localhost:${port}` }, body: rpc })).status, 200, "localhost name and origin are fine");
  console.log("ok   auth: token, Host, Origin, method, path, size");

  // ---- a real MCP client ----
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  assert.match(client.getInstructions() ?? "", /real Ghost-Prime Browser/);
  const list = await client.listTools();
  assert.deepEqual(list.tools.map((t) => t.name).sort(), ["boom", "echo", "shot"]);
  assert.equal(list.tools.find((t) => t.name === "echo").inputSchema.properties.text.type, "string");
  const echo = await client.callTool({ name: "echo", arguments: { text: "hi" } });
  assert.equal(echo.content[0].text, "echo: hi");
  const img = await client.callTool({ name: "shot", arguments: {} });
  assert.equal(img.content[0].type, "image"); assert.equal(img.content[0].mimeType, "image/png");
  const boom = await client.callTool({ name: "boom", arguments: {} });
  assert.equal(boom.isError, true); assert.equal(boom.content[0].text, "Error: it broke", "one line, no stack");
  assert.ok(seen.some((e) => e.type === "call" && e.name === "echo" && e.ok) && seen.some((e) => e.type === "call" && e.name === "boom" && !e.ok), "calls are reported");
  console.log("ok   client: instructions, tools, text, image, errors");

  // ---- busy ----
  busy = true;
  const refused = await client.callTool({ name: "echo", arguments: { text: "x" } });
  assert.equal(refused.isError, true); assert.match(refused.content[0].text, /working in the browser/);
  busy = false;
  assert.equal((await client.callTool({ name: "echo", arguments: { text: "again" } })).content[0].text, "echo: again");
  await client.close();
  console.log("ok   busy: refused while the browser's own agent works, fine after");

  // ---- tools failing to load ----
  const broken = new McpHost({ appData: path.join(dir, "a2"), userData: path.join(dir, "u2"), getTools: async () => { throw new Error("no browser\nmore"); }, port: 0 });
  const b = await broken.start();
  assert.equal((await raw(b.port, { headers: { ...auth, authorization: `Bearer ${broken.token()}` }, body: rpc })).status, 503);
  await broken.stop();
  console.log("ok   tools not ready: 503, not a crash");

  // ---- token reset ----
  const next = host.resetToken();
  assert.notEqual(next, token);
  assert.equal((await raw(port, { headers: auth, body: rpc })).status, 401, "the old token stops working");
  assert.equal((await raw(port, { headers: { ...auth, authorization: `Bearer ${next}` }, body: rpc })).status, 200);
  assert.equal(JSON.parse(fs.readFileSync(connectionFile(appData), "utf8")).token, next, "the connection file follows");
  console.log("ok   token reset");

  // ---- the usual port is taken: any free one ----
  const squatter = http.createServer().listen(0, "127.0.0.1");
  await new Promise((r) => squatter.once("listening", r));
  const taken = squatter.address().port;
  const other = new McpHost({ appData: path.join(dir, "a3"), userData: path.join(dir, "u3"), getTools: async () => tools, port: taken });
  const o = await other.start();
  assert.notEqual(o.port, taken, "fell back to another port");
  await other.stop(); squatter.close();
  console.log("ok   port in use: falls back");

  // ---- stop ----
  await host.stop();
  assert.equal(host.listening, false);
  assert.equal(fs.existsSync(connectionFile(appData)), false, "the connection file is removed");
  await assert.rejects(raw(port, { headers: auth, body: rpc }), /ECONNREFUSED|ECONNRESET|socket hang up/); // which one depends on the Node version
  assert.ok(seen.some((e) => e.type === "stopped"));
  console.log("ok   stop: closed, file removed");
  console.log("\nmcp-server: all checks passed");
} finally {
  await host.stop().catch(() => {});
  fs.rmSync(dir, { recursive: true, force: true });
}
