// Which Ghost-Prime app runs the Discord bot. One bot token can only sensibly have one connection (two would
// both answer every message), so the Browser and the PC app agree through a small lock file in the user's own
// runtime folder: the PC app always wins (it can drive this browser too, through Ghost Link); the Browser runs
// the bot only while the PC app doesn't, and steps aside within seconds when it starts. The PC app keeps the
// same code in browser/electron/discord-owner.js: keep the two in step.
//   holder() → "pc" | "browser" | null (another live process holding it)   claim(app)   release()
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function dir() {
  if (process.env.GP_DISCORD_LOCK_DIR) return process.env.GP_DISCORD_LOCK_DIR; // tests
  const r = process.env.XDG_RUNTIME_DIR;
  try { if (r && fs.statSync(r).isDirectory()) return r; } catch {}
  const d = path.join(os.homedir(), ".cache");
  try { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); } catch {}
  return d;
}
export const lockFile = () => path.join(dir(), `ghost-prime-discord-${process.getuid?.() ?? "user"}.lock`);

function read() {
  try {
    const st = fs.lstatSync(lockFile());
    if (!st.isFile() || st.size > 256 || (process.getuid && st.uid !== process.getuid())) return null; // not ours: ignore
    const j = JSON.parse(fs.readFileSync(lockFile(), "utf8"));
    return j && (j.app === "pc" || j.app === "browser") && Number.isInteger(j.pid) ? j : null;
  } catch { return null; }
}
function alive(pid) {
  if (!(pid > 0)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; }
}

/** The app holding the bot, if it's another live process; null when it's free or ours. */
export function holder() {
  const r = read();
  return r && r.pid !== process.pid && alive(r.pid) ? r.app : null;
}
export function claim(app) {
  try { fs.writeFileSync(lockFile(), JSON.stringify({ app, pid: process.pid, at: Date.now() }), { mode: 0o600 }); } catch {}
}
export function release() {
  const r = read();
  if (r?.pid === process.pid) { try { fs.unlinkSync(lockFile()); } catch {} }
}
