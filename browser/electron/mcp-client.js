import { spawn, execFile } from "node:child_process";

// A small MCP client, just enough for ghost://connectors' "Test": connect to a server over
// stdio, Streamable HTTP or the older HTTP+SSE transport, do the handshake and list its tools.
// The agent itself talks to connectors through the Agent SDK (electron/connectors.js); this
// only checks that a server starts and says what it offers. No dependencies: MCP is JSON-RPC.

const PROTOCOL = "2025-06-18";
const CLIENT = { name: "ghost-prime-browser", version: "1.0.0" };

/**
 * On Windows, package runners (npx, uvx…) are .cmd scripts that can't be spawned directly:
 * they run through `cmd /c`, the same way Claude Code expects them. Elsewhere unchanged.
 */
export function spawnable(command, args = [], platform = process.platform) {
  if (platform === "win32" && /^(npx|npm|pnpm|pnpx|yarn|bunx|uvx|uv)$/i.test(command)) return { command: "cmd", args: ["/c", command, ...args] };
  return { command, args };
}

class Rpc {
  constructor(send) {
    this.send = send;
    this.next = 1;
    this.waiting = new Map();
  }

  request(method, params) {
    const id = this.next++;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      Promise.resolve(this.send({ jsonrpc: "2.0", id, method, ...(params && { params }) })).catch((err) => {
        this.waiting.delete(id);
        reject(err);
      });
    });
  }

  notify(method, params) { return this.send({ jsonrpc: "2.0", method, ...(params && { params }) }); }

  /** A message from the server: a reply to one of ours, or a request we politely decline. */
  receive(msg) {
    if (!msg || typeof msg !== "object") return;
    if (Array.isArray(msg)) { for (const m of msg) this.receive(m); return; }
    if (msg.id != null && (msg.result !== undefined || msg.error) && this.waiting.has(msg.id)) {
      const w = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (msg.error) w.reject(new Error(msg.error.message || `Error ${msg.error.code}`));
      else w.resolve(msg.result);
      return;
    }
    if (msg.method && msg.id != null) {
      // ping is answered; roots, sampling and elicitation aren't offered (we didn't advertise them).
      const reply = msg.method === "ping" ? { result: {} } : { error: { code: -32601, message: "Not supported" } };
      Promise.resolve(this.send({ jsonrpc: "2.0", id: msg.id, ...reply })).catch(() => {});
    }
  }

  failAll(err) {
    for (const w of this.waiting.values()) w.reject(err);
    this.waiting.clear();
  }
}

// Reads text/event-stream from a fetch body, calling onEvent({ event, data }) per event.
async function readSse(body, onEvent, signal) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (!signal?.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        let event = "message";
        const data = [];
        for (const line of block.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
        }
        if (data.length) onEvent({ event, data: data.join("\n") });
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}

const parse = (s) => { try { return JSON.parse(s); } catch { return null; } };

function stdioTransport({ command, args = [], env = {} }, rpcRef) {
  const run = spawnable(command, args);
  let child;
  let stderr = "";
  let exited = null;
  const opened = new Promise((resolve, reject) => {
    child = spawn(run.command, run.args, { env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.once("spawn", resolve);
    child.once("error", (err) => reject(new Error(err.code === "ENOENT" ? `Couldn't find the command "${command}". Is it installed and on your PATH?` : err.message)));
  });
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    out += d;
    let i;
    while ((i = out.indexOf("\n")) >= 0) {
      const line = out.slice(0, i).trim();
      out = out.slice(i + 1);
      if (line) rpcRef.rpc.receive(parse(line));
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-2000); });
  child.once("exit", (code) => {
    exited = code;
    const tail = stderr.trim().split("\n").slice(-3).join(" ").slice(-400);
    rpcRef.rpc.failAll(new Error(`The server stopped (exit code ${code})${tail ? `: ${tail}` : "."}`));
  });
  return {
    opened,
    send: async (msg) => {
      if (exited != null || !child.stdin.writable) throw new Error("The server isn't running.");
      child.stdin.write(`${JSON.stringify(msg)}\n`);
    },
    close: () => {
      if (exited != null || !child.pid) return;
      // `cmd /c npx …` leaves its children behind on a plain kill: end the whole tree we started.
      if (process.platform === "win32") execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
      else child.kill();
    },
  };
}

function httpTransport({ url, headers = {} }, rpcRef, signal) {
  let session = null;
  let initialized = false;
  return {
    opened: Promise.resolve(),
    send: async (msg) => {
      const r = await fetch(url, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json", accept: "application/json, text/event-stream",
          ...(session && { "mcp-session-id": session }), ...(initialized && { "mcp-protocol-version": PROTOCOL }) },
        body: JSON.stringify(msg), signal,
      });
      if (msg.method === "initialize") { session = r.headers.get("mcp-session-id"); initialized = true; }
      if (r.status === 401 || r.status === 403) throw new Error(`The server refused the connection (${r.status}). Check the token or headers.`);
      if (!r.ok) throw new Error(`The server answered ${r.status} ${r.statusText}`.trim());
      if (r.status === 202 || !r.body) return;
      if ((r.headers.get("content-type") ?? "").includes("text/event-stream")) {
        readSse(r.body, ({ data }) => rpcRef.rpc.receive(parse(data)), signal).catch(() => {});
      } else {
        const text = await r.text();
        if (text.trim()) rpcRef.rpc.receive(parse(text));
      }
    },
    close: () => {
      if (session) fetch(url, { method: "DELETE", headers: { ...headers, "mcp-session-id": session } }).catch(() => {});
    },
  };
}

// The older transport: a GET event stream that names where to POST, with replies on the stream.
function sseTransport({ url, headers = {} }, rpcRef, signal) {
  let endpoint = null;
  const opened = (async () => {
    const r = await fetch(url, { headers: { ...headers, accept: "text/event-stream" }, signal });
    if (r.status === 401 || r.status === 403) throw new Error(`The server refused the connection (${r.status}). Check the token or headers.`);
    if (!r.ok || !r.body) throw new Error(`The server answered ${r.status} ${r.statusText}`.trim());
    await new Promise((resolve, reject) => {
      readSse(r.body, ({ event, data }) => {
        if (event === "endpoint") { endpoint = new URL(data, url).href; resolve(); } else rpcRef.rpc.receive(parse(data));
      }, signal).then(() => reject(new Error("The server closed the event stream.")), reject);
    });
  })();
  return {
    opened,
    send: async (msg) => {
      const r = await fetch(endpoint, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(msg), signal });
      if (!r.ok) throw new Error(`The server answered ${r.status} ${r.statusText}`.trim());
    },
    close: () => {},
  };
}

/**
 * Connects to a server, lists its tools and disconnects.
 * config: { type: "stdio", command, args, env } | { type: "http" | "sse", url, headers }
 * Returns { server: { name, version }, tools: [{ name, description }] }; throws a readable Error.
 */
export async function listTools(config, { timeoutMs = 60_000 } = {}) {
  const ac = new AbortController();
  const rpcRef = {};
  const make = { stdio: stdioTransport, http: httpTransport, sse: sseTransport }[config.type ?? "stdio"];
  if (!make) throw new Error(`Unknown connection type "${config.type}".`);
  let transport;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer from the server after ${Math.round(timeoutMs / 1000)}s.`)), timeoutMs);
  });
  try {
    const work = (async () => {
      transport = make(config, rpcRef, ac.signal);
      rpcRef.rpc = new Rpc(transport.send);
      await transport.opened;
      const init = await rpcRef.rpc.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT });
      await rpcRef.rpc.notify("notifications/initialized");
      const tools = [];
      let cursor;
      for (let page = 0; page < 20; page++) {
        const res = await rpcRef.rpc.request("tools/list", cursor ? { cursor } : undefined);
        for (const t of res?.tools ?? []) if (t?.name) tools.push({ name: String(t.name), description: String(t.description ?? "").slice(0, 300) });
        cursor = res?.nextCursor;
        if (!cursor) break;
      }
      return { server: { name: init?.serverInfo?.name ?? "", version: init?.serverInfo?.version ?? "" }, tools };
    })();
    return await Promise.race([work, timeout]);
  } catch (err) {
    if (err?.cause?.code === "ECONNREFUSED") throw new Error("Couldn't connect: nothing is listening at that address.");
    if (err?.name === "TypeError" && /fetch/i.test(err.message)) throw new Error(`Couldn't reach the server${err.cause?.message ? ` (${err.cause.message})` : ""}.`);
    throw err;
  } finally {
    clearTimeout(timer);
    try { transport?.close(); } catch {}
    ac.abort();
  }
}
