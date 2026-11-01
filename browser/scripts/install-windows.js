// Installs the packaged app on Windows so it opens like any other app: a desktop shortcut and a
// Start Menu entry. Run after `electron-builder --win dir` (npm run build does both).
//
// Like the Linux launcher (install-launcher.js), each build gets its own folder,
// %LOCALAPPDATA%\ghost-prime-browser\versions\<stamp>, and the `current` junction is switched to
// it; the shortcuts open `current`. So the next start runs the new build, and a browser that is
// already open keeps running from its own folder, notices the switch, and offers to restart
// (electron/updater.js). The newest three builds are kept, plus any that is still running.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const { productName, executableName } = pkg.build;
const exe = `${executableName}.exe`;
const KEEP = 3;

const built = path.join(root, "dist", "win-unpacked");
if (!fs.existsSync(path.join(built, exe))) {
  console.error(`Packaged app not found at ${built}; run electron-builder --win dir first.`);
  process.exit(1);
}
const ps = (script) => spawnSync("powershell", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8" });

const home = path.join(process.env.LOCALAPPDATA, executableName);
const versions = path.join(home, "versions");
const stamp = `${pkg.version}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}`;
const target = path.join(versions, stamp);
fs.mkdirSync(versions, { recursive: true });
fs.cpSync(built, target, { recursive: true });

// Builds a running browser was started from, kept below (their files are in use). Found before
// `current` moves: a browser opened by a shortcut reports its path through `current`.
const runningOut = ps(`Get-Process ${executableName} -ErrorAction SilentlyContinue | ForEach-Object { $_.Path }`).stdout ?? "";
const running = new Set(runningOut.split(/\r?\n/).filter(Boolean).map((p) => {
  try { return fs.realpathSync(path.dirname(p)).toLowerCase(); } catch { return path.dirname(p).toLowerCase(); }
}));

// Switch `current`: a new junction under a temp name, then swapped in. (Windows can't rename over
// an existing folder, so the old junction goes first; rmdirSync removes only the link itself.)
const current = path.join(home, "current");
const tmp = `${current}.${process.pid}`;
fs.symlinkSync(target, tmp, "junction");
try { fs.rmdirSync(current); } catch (err) { if (err.code !== "ENOENT") throw err; }
fs.renameSync(tmp, current);

// Prune old builds, never a running one.
const old = fs.readdirSync(versions).filter((d) => d !== stamp).sort().reverse().slice(KEEP - 1);
for (const d of old) {
  const dir = path.join(versions, d);
  if (!running.has(dir.toLowerCase())) fs.rmSync(dir, { recursive: true, force: true });
}

// Shortcuts on the desktop and in the Start Menu, both opening `current`.
const app = path.join(current, exe);
const shortcut = (where) => `$s = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ${where} '${productName}.lnk'));
  $s.TargetPath = '${app}'; $s.WorkingDirectory = '${current}'; $s.IconLocation = '${app},0'; $s.Description = '${pkg.description.replace(/'/g, "''")}'; $s.Save()`;
const made = ps(`${shortcut("([Environment]::GetFolderPath('Desktop'))")}
  ${shortcut("(Join-Path ([Environment]::GetFolderPath('Programs')) '')")}
  'ok'`);
if (!made.stdout?.includes("ok")) console.warn(`[install] couldn't make the shortcuts: ${made.stderr || made.error?.message}`);

console.log(`Installed ${stamp} → ${target}`);
console.log(`Shortcuts: Desktop and Start Menu → ${app}`);
