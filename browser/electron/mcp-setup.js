// Letting Claude control this browser over MCP: the switch, the palette commands that hand out the
// connection, and the host itself (mcp-server.js). Off by default; Settings → AI & agent turns it on.
import { app, clipboard } from "electron";
import path from "node:path";
import { McpHost, DEFAULT_PORT } from "./mcp-server.js";
import { S } from "./state.js";
import { ROOT, saveSettings, settings } from "./main.js";
import { mcpTools } from "./agent-run.js";
import { notify } from "./tasks-flow.js";

// The stdio bridge for clients that only speak stdio (Claude Desktop): mcp/ghost-browser-mcp.mjs.
export const proxyPath = () => path.join(ROOT, "mcp", "ghost-browser-mcp.mjs");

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

// What a user pastes into a terminal. The token is in it, so it is only ever copied on request.
export const claudeCodeCommand = () => `claude mcp add --transport http ghost-prime-browser ${mcpUrl()} --header "Authorization: Bearer ${S.mcpHost.token()}"`;
export const claudeDesktopConfig = () => JSON.stringify({ mcpServers: { "ghost-prime-browser": { command: "node", args: [proxyPath()] } } }, null, 2);

export function mcpCommands() {
  const on = !!settings.mcpServer && !!S.mcpHost?.listening;
  const copy = (text, what) => { clipboard.writeText(text); notify("Copied", what); };
  return [
    { id: "mcp-toggle", title: on ? "Stop letting Claude control this browser" : "Let Claude control this browser", group: "ai", icon: "code",
      sub: on ? `Listening on ${mcpUrl()}` : "Starts a local MCP server, only reachable from this computer, with a token",
      run: () => setMcp(!on), keywords: "claude mcp control browser server connect code desktop" },
    ...(on ? [
      { id: "mcp-copy-code", title: "Copy the Claude Code command for this browser", group: "ai", icon: "code", sub: "claude mcp add … (contains the token)",
        run: () => copy(claudeCodeCommand(), "Paste it into a terminal to connect Claude Code."), keywords: "claude code mcp connect command copy" },
      { id: "mcp-copy-desktop", title: "Copy the Claude Desktop config for this browser", group: "ai", icon: "code", sub: "claude_desktop_config.json entry (no token in it)",
        run: () => copy(claudeDesktopConfig(), "Add it to claude_desktop_config.json, then restart Claude Desktop."), keywords: "claude desktop mcp config copy json" },
      { id: "mcp-reset", title: "Reset the Claude connection token", group: "ai", icon: "code", sub: "Disconnects every client until it is given the new one",
        run: () => { S.mcpHost.resetToken(); notify("Token reset", "Clients must reconnect with the new token."); }, keywords: "claude mcp token reset revoke disconnect" },
    ] : []),
  ];
}
