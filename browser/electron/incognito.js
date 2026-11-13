// Incognito windows (Ctrl+Shift+N, the app menu, the palette): a separate browser window whose whole data
// folder is a throwaway one in the temp folder, deleted when it closes. Nothing it does is kept: history,
// cookies and logins, cache, downloads list, the sidebar's chats, the agent's memory, settings changed there.
// It also keeps out of what the normal window shares with other apps: no CLI socket, no MCP server, no link to
// the PC app, no session restore (those write to <appData>/Ghost-Prime Link or would reach the real profile).
// Downloaded files themselves stay in Downloads, as in Chrome. The look (theme, accent, layout) is copied over.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const INCOGNITO_ARG = "--incognito";
export const isIncognito = (argv = process.argv) => argv.includes(INCOGNITO_ARG);
const PREFIX = "ghost-incognito-";

// What carries over from the normal settings: how it looks and types, nothing that remembers or connects.
const KEEP = ["theme", "accent", "accentVars", "reduceMotion", "tabLayout", "verticalTabs", "adblock", "darkPages", "chromebookKeys", "chromebookLayout",
  "typing", "startupAnimation", "sounds", "agentAuth", "agentMode", "planMode"];
const FORCED = { restoreTabs: false, cliServer: false, mcpServer: false, appLink: false, sidebarAtStart: "closed", incognito: true };

/** Removes incognito folders left behind by a crash (their process is gone). */
export function cleanStale(tmp = os.tmpdir()) {
  let names = [];
  try { names = fs.readdirSync(tmp).filter((n) => n.startsWith(PREFIX)); } catch { return; }
  for (const n of names) {
    const dir = path.join(tmp, n);
    let pid = 0;
    try { pid = Number(fs.readFileSync(path.join(dir, "pid"), "utf8")); } catch {}
    let alive = false;
    if (pid) try { process.kill(pid, 0); alive = true; } catch {}
    if (!alive) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
}

/** The throwaway data folder for this incognito process, with the look copied from the normal settings. */
export function prepare(baseDir, tmp = os.tmpdir()) {
  cleanStale(tmp);
  const dir = fs.mkdtempSync(path.join(tmp, PREFIX));
  try { fs.chmodSync(dir, 0o700); } catch {}
  fs.writeFileSync(path.join(dir, "pid"), String(process.pid));
  let base = {};
  try { base = JSON.parse(fs.readFileSync(path.join(baseDir, "settings.json"), "utf8")); } catch {}
  const settings = { ...Object.fromEntries(KEEP.filter((k) => base[k] !== undefined).map((k) => [k, base[k]])), ...FORCED };
  fs.writeFileSync(path.join(dir, "settings.json"), JSON.stringify(settings, null, 2), { mode: 0o600 });
  return dir;
}

/** Deletes the folder (on quit). */
export function wipe(dir) {
  if (!dir || !path.basename(dir).startsWith(PREFIX)) return; // never anything but an incognito folder
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}

/**
 * A tiny watcher that deletes the folder once this process has really gone, however it ends (quit, crash,
 * killed): Chromium writes its last files after the app's own quit handlers, which would bring it back.
 * On Windows the next normal start cleans up instead (cleanStale).
 */
export function wipeAfterExit(dir, pid = process.pid) {
  if (process.platform === "win32" || !dir || !path.basename(dir).startsWith(PREFIX)) return;
  try {
    const w = spawn("/bin/sh", ["-c", 'while kill -0 "$1" 2>/dev/null; do sleep 0.5; done; sleep 0.5; rm -rf -- "$2"', "ghost-incognito-wipe", String(pid), dir],
      { detached: true, stdio: "ignore" });
    w.unref();
  } catch {}
}

/** Opens a new incognito window: another process of this app with --incognito. */
export function openIncognito() {
  const args = [...process.argv.slice(1).filter((a) => !a.startsWith("--profile=") && a !== INCOGNITO_ARG && a !== "--ghost-link"), INCOGNITO_ARG];
  // CHROME_DESKTOP is set by Chromium in this process; inherited, it stops the new one's GPU process starting.
  const { GP_PROFILE: _p, CHROME_DESKTOP: _c, ...env } = process.env;
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env });
  child.on("error", (e) => console.warn("[incognito] couldn't open:", e.message));
  child.unref();
}
