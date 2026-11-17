// The ghost CLI's way into this browser (electron/cli-server.js): the switch, and what each frame does here.
import { app } from "electron";
import { CliServer } from "./cli-server.js";
import { S } from "./state.js";
import { saveSettings, settings } from "./main.js";
import { authReady, currentAuth, resolvePending, runTask, stopTask } from "./agent-run.js";

const studioTab = () => S.tabs.list().find((t) => t.url.startsWith("ghost://studio"));
const studioWc = () => { const t = studioTab(); return t ? S.tabs.tabs.get(t.id)?.wc : null; };

/** Studio's page: the open files with unsaved changes (0 when no Studio tab is open). */
async function unsaved() {
  const wc = studioWc();
  if (!wc || wc.isDestroyed()) return 0;
  return Number(await wc.executeJavaScript("window.__studio?.dirty?.().length ?? 0").catch(() => 0)) || 0;
}

export function setupCli() {
  const host = {
    version: app.getVersion(),
    get studio() {
      const st = S.studio;
      return st && { get root() { return st.root; }, open: (dir) => st.open(dir) };
    },
    // `ghost ask` runs in the active tab's sidebar chat (busy: that chat is); `ghost attach` follows the shown chat.
    running: () => !!S.tabChats?.busy(S.tabs.activeId),
    run: (text) => { if (!authReady(currentAuth())) return false; runTask(text, { via: "cli" }); return true; },
    stop: () => stopTask(S.tabChats?.running().find((s) => s.via === "cli") ?? undefined), // the run it asked for, wherever it is; else the shown one
    answer: (id, ok) => resolvePending(id, ok),
    unsaved,
    // Shows Studio (its tab, or a new one), on a file and line when given.
    showStudio: ({ file = null, line = null } = {}) => {
      const t = studioTab();
      if (!t) {
        const q = new URLSearchParams({ ...(file ? { file } : {}), ...(line ? { line: String(line) } : {}) }).toString();
        S.tabs.create(`ghost://studio${q ? `?${q}` : ""}`);
      } else {
        S.tabs.activate(t.id);
        S.tabs.tabs.get(t.id)?.wc.executeJavaScript(`window.__studio?.sync?.(${JSON.stringify({ file, line })})`).catch(() => {});
      }
      S.win?.show(); S.win?.focus();
    },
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
