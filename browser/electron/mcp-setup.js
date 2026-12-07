// Letting Claude control this browser over MCP: the switch, the palette commands that hand out the
// connection, and the host itself (mcp-server.js). Off by default; Settings → AI & agent turns it on.
import { app, clipboard } from "electron";
import fs from "node:fs";
import path from "node:path";
import { McpHost, DEFAULT_PORT } from "./mcp-server.js";
import { S } from "./state.js";
import { ROOT, saveSettings, settings } from "./main.js";
import { mcpTools } from "./agent-run.js";
import { notify } from "./tasks-flow.js";

// The stdio bridge (mcp/ghost-browser-mcp.mjs) for Claude Code and Claude Desktop. The app's own copy moves with
// every update (it lives in the installed version's folder), so the commands point at a copy kept up to date in
// <appData>/Ghost-Prime Link/, next to the connection file it reads: the client's setting keeps working.
const bundledProxy = () => path.join(ROOT, "mcp", "ghost-browser-mcp.mjs");
const stableProxy = () => path.join(process.env.GP_MCP_APPDATA || app.getPath("appData"), "Ghost-Prime Link", "ghost-browser-mcp.mjs");
export function proxyPath() {
  const to = stableProxy();
  try {
    const src = fs.readFileSync(bundledProxy());
    let same = false;
    try { same = fs.readFileSync(to).equals(src); } catch {}
    if (!same) { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, src, { mode: 0o644 }); }
    return to;
  } catch { return bundledProxy(); }
}

export function setupMcp() {
  S.mcpHost = new McpHost({
    appData: process.env.GP_MCP_APPDATA || app.getPath("appData"), userData: app.getPath("userData"), // GP_MCP_APPDATA: tests keep the connection file out of the real one
    // Refused only while the tab it acts on (the active one) has a sidebar run: runs in other tabs don't
    // block it, and it can't switch to or close their tabs (agent-run.js mcpTabs).
    getTools: mcpTools, isBusy: () => !!S.tabChats?.busy(S.tabs?.activeId),
    port: process.env.GP_MCP_PORT !== undefined ? Number(process.env.GP_MCP_PORT) : DEFAULT_PORT, version: app.getVersion(),
    onEvent: (e) => { if (e.type === "call") S.lastMcpCall = { name: e.name, ok: e.ok, at: Date.now() }; },
  });
  app.on("will-quit", () => { S.mcpHost?.stop(); }); // removes the connection file at once
  try { proxyPath(); } catch {} // the bridge's stable copy, refreshed after an update
  if (settings.mcpServer) S.mcpHost.start().catch((e) => { settings.mcpServer = false; saveSettings(); console.warn("[mcp] could not start:", e.message); });
}

/** The switch (Settings, palette). Resolves to what is true afterwards. */
export async function setMcp(on) {
  settings.mcpServer = !!on;
  saveSettings();
  try { on ? await S.mcpHost.start() : await S.mcpHost.stop(); }
  catch (e) { settings.mcpServer = false; saveSettings(); notify("Couldn't start the Claude connection", e.message); }
  return !!settings.mcpServer;
}

export const mcpUrl = () => S.mcpHost?.url ?? null;

// What a user pastes into a terminal: Claude Code runs the bridge, which reads the address and token itself, so
// nothing secret is in the command, and it keeps working after a restart, a new port or a token reset (and
// while the browser is closed it says so instead of failing the connection).
export const claudeCodeCommand = () => `claude mcp add ghost-prime-browser -- node ${JSON.stringify(proxyPath())}`;
export const claudeDesktopConfig = () => JSON.stringify({ mcpServers: { "ghost-prime-browser": { command: "node", args: [proxyPath()] } } }, null, 2);

export function mcpCommands() {
  const on = !!settings.mcpServer && !!S.mcpHost?.listening;
  const copy = (text, what) => { clipboard.writeText(text); notify("Copied", what); };
  return [
    { id: "mcp-toggle", title: on ? "Stop letting Claude control this browser" : "Let Claude control this browser", group: "ai", icon: "code",
      sub: on ? `Listening on ${mcpUrl()}` : "Starts a local MCP server, only reachable from this computer, with a token",
      run: () => setMcp(!on), keywords: "claude mcp control browser server connect code desktop" },
    ...(on ? [
      { id: "mcp-copy-code", title: "Copy the Claude Code command for this browser", group: "ai", icon: "code", sub: "claude mcp add … (no token in it; works after restarts)",
        run: () => copy(claudeCodeCommand(), "Paste it into a terminal to connect Claude Code."), keywords: "claude code mcp connect command copy" },
      { id: "mcp-copy-desktop", title: "Copy the Claude Desktop config for this browser", group: "ai", icon: "code", sub: "claude_desktop_config.json entry (no token in it)",
        run: () => copy(claudeDesktopConfig(), "Add it to claude_desktop_config.json, then restart Claude Desktop."), keywords: "claude desktop mcp config copy json" },
      { id: "mcp-reset", title: "Reset the Claude connection token", group: "ai", icon: "code", sub: "Disconnects every client until it is given the new one",
        run: () => { S.mcpHost.resetToken(); notify("Token reset", "Clients using the bridge pick up the new token by themselves; others must be given it."); }, keywords: "claude mcp token reset revoke disconnect" },
    ] : []),
  ];
}
