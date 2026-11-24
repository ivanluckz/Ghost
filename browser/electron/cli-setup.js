// The ghost CLI's way into this browser (electron/cli-server.js): the switch, and what each frame does here.
import { app } from "electron";
import { CliServer } from "./cli-server.js";
import { S } from "./state.js";
import { saveSettings, settings } from "./main.js";
import { authReady, currentAuth, resolvePending, runTask, stopTask } from "./agent-run.js";

export function setupCli() {
  const host = {
    version: app.getVersion(),
    // `ghost ask` runs in the active tab's sidebar chat (busy: that chat is); `ghost attach` follows the shown chat.
    running: () => !!S.tabChats?.busy(S.tabs.activeId),
    run: (text) => { if (!authReady(currentAuth())) return false; runTask(text, { via: "cli" }); return true; },
    stop: () => stopTask(S.tabChats?.running().find((s) => s.via === "cli") ?? undefined), // the run it asked for, wherever it is; else the shown one
    answer: (id, ok) => resolvePending(id, ok),
    browse: (url) => S.tabs.create(url),
    tabs: () => S.tabs.list().length,
  };
  S.cliServer = new CliServer({ userData: app.getPath("userData"), appData: process.env.GP_MCP_APPDATA || app.getPath("appData"), host });
  app.on("will-quit", () => { S.cliServer?.stop(); });
  if (settings.cliServer !== false) S.cliServer.start().catch((e) => console.warn("[cli] not available:", e.message));
}

/** Settings → "Let the ghost CLI use this browser". */
export async function setCli(on) {
  settings.cliServer = !!on;
  saveSettings();
  try { on ? await S.cliServer.start() : await S.cliServer.stop(); } catch (e) { console.warn("[cli]", e.message); }
  return !!settings.cliServer;
}
