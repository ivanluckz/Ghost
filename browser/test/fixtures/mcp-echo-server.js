#!/usr/bin/env node
// A tiny MCP server over stdio for the connector tests (newline-delimited JSON-RPC, no
// dependencies): two tools, "echo" and "add_numbers". With MCP_ECHO_NEED set, it refuses to
// start unless that environment variable arrived (to check secrets reach the server).
import readline from "node:readline";

if (process.env.MCP_ECHO_NEED && !process.env[process.env.MCP_ECHO_NEED]) {
  process.stderr.write(`missing ${process.env.MCP_ECHO_NEED}\n`);
  process.exit(3);
}

const TOOLS = [
  { name: "echo", description: "Repeats the text back.", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } },
  { name: "add_numbers", description: "Adds two numbers.", inputSchema: { type: "object", properties: { a: { type: "number" }, b: { type: "number" } }, required: ["a", "b"] } },
];

const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const rl = readline.createInterface({ input: process.stdin });
rl.on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id == null) return; // notifications
  const ok = (result) => send({ jsonrpc: "2.0", id: msg.id, result });
  switch (msg.method) {
    case "initialize":
      return ok({ protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "echo-fixture", version: "1.2.3" } });
    case "ping": return ok({});
    case "tools/list": return ok({ tools: TOOLS });
    case "tools/call": {
      const { name, arguments: a = {} } = msg.params ?? {};
      if (name === "echo") return ok({ content: [{ type: "text", text: String(a.text ?? "") }] });
      if (name === "add_numbers") return ok({ content: [{ type: "text", text: String(Number(a.a) + Number(a.b)) }] });
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: `Unknown tool ${name}` } });
    }
    default:
      return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
  }
});
rl.on("close", () => process.exit(0));
