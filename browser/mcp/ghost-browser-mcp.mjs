#!/usr/bin/env node
// stdio bridge to the Ghost-Prime Browser's MCP server, for clients that only launch local commands
// (Claude Desktop). It holds no secrets: it reads where the browser listens, and the token, from
// <appData>/Ghost-Prime Link/browser-mcp.json, which the browser writes (mode 0600) while
// "Let Claude control this browser" is on. No dependencies, Node 18+.
//
//   claude_desktop_config.json:  { "mcpServers": { "ghost-prime-browser": { "command": "node", "args": ["<this file>"] } } }
//   GHOST_MCP_FILE=/path/to/browser-mcp.json overrides where it looks; GHOST_MCP_URL + GHOST_MCP_TOKEN bypass the file.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

const appData = () => process.platform === "win32" ? (process.env.APPDATA || join(homedir(), "AppData", "Roaming"))
  : process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : (process.env.XDG_CONFIG_HOME || join(homedir(), ".config"));
const file = process.env.GHOST_MCP_FILE || join(appData(), "Ghost-Prime Link", "browser-mcp.json");

// Read on every message, so a restarted browser (new port) or a reset token is picked up without restarting the client.
function target() {
  if (process.env.GHOST_MCP_URL && process.env.GHOST_MCP_TOKEN) return { url: process.env.GHOST_MCP_URL, token: process.env.GHOST_MCP_TOKEN };
  try {
    const c = JSON.parse(readFileSync(file, "utf8"));
    if (c.url && c.token) return c;
  } catch {}
  return null;
}

const out = (obj) => process.stdout.write(JSON.stringify(obj) + "\n");
const fail = (id, message) => { if (id !== undefined && id !== null) out({ jsonrpc: "2.0", id, error: { code: -32000, message } }); else process.stderr.write(message + "\n"); };

async function forward(line) {
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, "ghost-browser-mcp: not JSON"); }
  const id = msg.id;
  const t = target();
  if (!t) return fail(id, "The Ghost-Prime Browser is not offering MCP. Open it and turn on Settings → AI & agent → \"Let Claude control this browser\".");
  let res;
  try {
    res = await fetch(t.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${t.token}` }, body: line });
  } catch (e) { return fail(id, `Can't reach the Ghost-Prime Browser at ${t.url}: it may have closed. (${e.cause?.code ?? e.message})`); }
  if (res.status === 401) return fail(id, "The browser refused the token (it was reset). Reconnect.");
  if (res.status === 202 || res.status === 204) return; // a notification: nothing comes back
  const text = await res.text();
  if (!text.trim()) return;
  // JSON responses are the norm; if an event stream ever comes back, relay its data lines.
  if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
    for (const l of text.split("\n")) if (l.startsWith("data:")) process.stdout.write(l.slice(5).trim() + "\n");
  } else process.stdout.write(text.trim() + "\n");
}

// Requests are handled one at a time per line but may overlap (a slow tool must not block `ping`).
const rl = createInterface({ input: process.stdin });
const pending = new Set();
rl.on("line", (line) => { if (!line.trim()) return; const p = forward(line).catch((e) => fail(null, String(e))).finally(() => pending.delete(p)); pending.add(p); });
rl.on("close", async () => { await Promise.allSettled([...pending]); process.exit(0); });
