// Incognito windows (Ctrl+Shift+N, the app menu, the palette): a separate browser window whose whole data
// folder is a throwaway one in the temp folder, deleted when it closes. Nothing it does is kept: history,
// cookies and logins, cache, downloads list, the sidebar's chats, the agent's memory, settings changed there.
// It also keeps out of what the normal window shares with other apps: no CLI socket, no MCP server, no link to
// the PC app, no session restore (those write to <appData>/Ghost-Prime Link or would reach the real profile).
// Downloaded files themselves stay in Downloads, as in Chrome. It has its own look: the night theme in violet, a
// badge and strip, and a new-tab page saying what is and isn't kept (ui/incognito.html).
// The agent: uses the same AI sign-in as every profile (the Claude login token and API keys, copied in encrypted as
// they are), but starts with no memory, chats or skills, and whatever it learns goes with the folder.
// Settings → Privacy → "Ghost-Prime in incognito windows" turns it off.
// Links open in incognito from the right-click menu; the normal window can close every incognito window it opened.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const INCOGNITO_ARG = "--incognito";
export const isIncognito = (argv = process.argv) => argv.includes(INCOGNITO_ARG);
const PREFIX = "ghost-incognito-";

// What carries over from the normal settings: how it looks and types, nothing that remembers or connects.
const KEEP = ["reduceMotion", "tabLayout", "verticalTabs", "adblock", "darkPages", "chromebookKeys", "chromebookLayout",
  "typing", "startupAnimation", "sounds", "agentAuth", "agentMode", "planMode", "providers"];
// Its own look, and nothing that remembers or connects.
const FORCED = { theme: "night", accent: "violet", restoreTabs: false, cliServer: false, mcpServer: false, appLink: false, sidebarAtStart: "closed", incognito: true };
// The AI's sign-in, when the agent is allowed in incognito: the key files only (no memory, chats or skills).
const AGENT_DIR = "ghost-prime-agent";
const agentFiles = (src) => {
  let names = [];
  try { names = fs.readdirSync(src).filter((n) => /^(api-key|login-token|gemini-key|provider-[\w-]+)\.bin$/.test(n)); } catch {}
  return [...names, ...(fs.existsSync(path.join(src, "claude", ".credentials.json")) ? ["claude/.credentials.json"] : [])];
};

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
  if (base.incognitoAgent !== false) { // on unless turned off: the same AI sign-in as every profile
    const src = path.join(baseDir, AGENT_DIR), dst = path.join(dir, AGENT_DIR);
    for (const f of agentFiles(src)) {
      try { fs.mkdirSync(path.dirname(path.join(dst, f)), { recursive: true, mode: 0o700 }); fs.copyFileSync(path.join(src, f), path.join(dst, f)); fs.chmodSync(path.join(dst, f), 0o600); } catch {}
    }
  }
  return dir;
}

/** The address an incognito window was opened with ("Open link in incognito window"): http(s) only. */
export function startUrl(argv = process.argv) {
  const a = argv.find((x) => x.startsWith("--incognito-url="));
  const url = a ? a.slice("--incognito-url=".length) : "";
  return /^https?:\/\//i.test(url) ? url : null;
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

const opened = new Set(); // the incognito windows this window opened (their processes), for "Close all"

/** Opens a new incognito window: another process of this app with --incognito (on url, when given). */
export function openIncognito(url = null) {
  const args = [...process.argv.slice(1).filter((a) => !a.startsWith("--profile=") && !a.startsWith("--incognito-url=") && a !== INCOGNITO_ARG && a !== "--ghost-link"),
    INCOGNITO_ARG, ...(url && /^https?:\/\//i.test(url) ? [`--incognito-url=${url}`] : [])];
  // CHROME_DESKTOP is set by Chromium in this process; inherited, it stops the new one's GPU process starting.
  const { GP_PROFILE: _p, CHROME_DESKTOP: _c, ...env } = process.env;
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env });
  child.on("error", (e) => console.warn("[incognito] couldn't open:", e.message));
  if (child.pid) { opened.add(child.pid); child.on("exit", () => opened.delete(child.pid)); }
  child.unref();
}

/** How many incognito windows this window opened are still open. */
export function openCount() {
  for (const pid of opened) { try { process.kill(pid, 0); } catch { opened.delete(pid); } }
  return opened.size;
}

/** Closes every incognito window this window opened (they quit, and their folders are deleted). */
export function closeAll() {
  for (const pid of opened) { try { process.kill(pid, "SIGTERM"); } catch {} }
  opened.clear();
}
