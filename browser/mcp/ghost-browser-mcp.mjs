#!/usr/bin/env node
// stdio bridge to the Ghost-Prime Browser's MCP server, for clients that launch local commands (Claude Code,
// Claude Desktop). It holds no secrets: it reads where the browser listens, and the token, from
// <appData>/Ghost-Prime Link/browser-mcp.json, which the browser writes (mode 0600) while
// "Let Claude control this browser" is on. No dependencies, Node 18+.
//
// It keeps working while the browser is closed: it answers the client's handshake itself, lists the tools from
// the last time the browser was reachable (a copy it keeps in browser-mcp-tools.json next to the connection
// file: names and descriptions, nothing secret), and a tool call says to open the browser. When the browser
// comes back it tells the client the tools changed, so the client picks them up again without reconnecting.
//
//   Claude Code:     claude mcp add ghost-prime-browser -- node <this file>
//   Claude Desktop:  { "mcpServers": { "ghost-prime-browser": { "command": "node", "args": ["<this file>"] } } }
//   GHOST_MCP_FILE=/path/to/browser-mcp.json overrides where it looks; GHOST_MCP_URL + GHOST_MCP_TOKEN bypass the file.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const appData = () => process.platform === "win32" ? (process.env.APPDATA || join(homedir(), "AppData", "Roaming"))
  : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : (process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));
const file = process.env.GHOST_MCP_FILE || join(appData(), "Ghost-Prime Link", "browser-mcp.json");
const cacheFile = join(dirname(file), "browser-mcp-tools.json");
const CLOSED = "The Ghost-Prime Browser isn't open, or \"Let Claude control this browser\" is off (Settings → AI & agent). Ask the user to open it; the tools work again as soon as it is.";

// Read on every message, so a restarted browser (new port) or a reset token is picked up without restarting the client.
function target() {
  if (process.env.GHOST_MCP_URL && process.env.GHOST_MCP_TOKEN) return { url: process.env.GHOST_MCP_URL, token: process.env.GHOST_MCP_TOKEN };
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    if (c.url && c.token) return c;
  } catch {}
  return null;
}

// The last tool list and handshake details the browser gave (so the client has them while it's closed).
const cache = (() => { try { return JSON.parse(readFileSync(cacheFile, "utf8")) || {}; } catch { return {}; } })();
function remember(patch) {
  Object.assign(cache, patch, { at: new Date().toISOString() });
  try { mkdirSync(dirname(cacheFile), { recursive: true }); writeFileSync(cacheFile, JSON.stringify(cache)); } catch {}
}

const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const fail = (id, message) => { if (id !== undefined && id !== null) out({ jsonrpc: "2.0", id, error: { code: -32000, message } }); else process.stderr.write(message + "\n"); };
let initialized = false; // the client has done its handshake (so a "tools changed" note means something to it)

// Answers while the browser can't be reached, so the client's connection never fails.
function answerLocally(msg, why = CLOSED) {
  const { id, method } = msg;
  if (id === undefined || id === null) return; // notifications (initialized, cancelled…): nothing to answer
  const result = (r) => out({ jsonrpc: "2.0", id, result: r });
  switch (method) {
    case "initialize":
      initialized = true;
      return result({
        protocolVersion: msg.params?.protocolVersion || "2025-06-18",
        capabilities: { tools: { listChanged: true } },
        serverInfo: cache.serverInfo || { name: "ghost-prime-browser", version: "0" },
        ...(cache.instructions ? { instructions: cache.instructions } : {}),
      });
    case "ping": return result({});
    case "tools/list": return result({ tools: cache.tools || [] });
    case "tools/call": return result({ content: [{ type: "text", text: why }], isError: true });
    case "resources/list": return result({ resources: [] });
    case "prompts/list": return result({ prompts: [] });
    default: return out({ jsonrpc: "2.0", id, error: { code: -32601, message: `${method}: not available while the browser is closed` } });
  }
}

async function forward(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, "ghost-browser-mcp: not JSON"); }
  const id = msg.id;
  const t = target();
  if (!t) return answerLocally(msg);
  let res;
  try {
    res = await fetch(t.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${t.token}` }, body: line });
  } catch (e) { return answerLocally(msg, `Can't reach the Ghost-Prime Browser at ${t.url}: it may have just closed (${e.cause?.code ?? e.message}). Ask the user to open it.`); }
  if (res.status === 401) return fail(id, "The browser refused the token (it was reset). Reconnect.");
  if (res.status === 202 || res.status === 204) return; // a notification: nothing comes back
  const text = await res.text();
  if (!text.trim()) return;
  // JSON responses are the norm; if an event stream ever comes back, relay its data lines.
  const lines = (res.headers.get("content-type") || "").includes("text/event-stream")
    ? text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim())
    : [text.trim()];
  for (const l of lines) {
    process.stdout.write(l + "\n");
    // Keep a copy of the tool list and the handshake's details for when the browser is closed.
    try {
      const r = JSON.parse(l).result;
      if (msg.method === "tools/list" && Array.isArray(r?.tools)) remember({ tools: r.tools });
      if (msg.method === "initialize" && r) { initialized = true; remember({ serverInfo: r.serverInfo, instructions: r.instructions }); }
    } catch {}
  }
}

// The browser opening (or closing): tell the client its tools changed, so it lists them again.
let reachable = !!target();
setInterval(() => {
  const now = !!target();
  if (now !== reachable) { reachable = now; if (initialized) out({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }); }
}, 3000).unref();

// Requests are handled one at a time per line but may overlap (a slow tool must not block `ping`).
const rl = createInterface({ input: process.stdin });
const pending = new Set();
rl.on("line", (line) => { if (!line.trim()) return; const p = forward(line).catch((e) => fail(null, String(e))).finally(() => pending.delete(p)); pending.add(p); });
rl.on("close", async () => { await Promise.allSettled([...pending]); process.exit(0); });
