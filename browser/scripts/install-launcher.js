// Installs the packaged app so it shows up in the app launcher (on ChromeOS: the Linux apps
// folder). Run after electron-builder (npm run build does both).
//
// Each build is copied to its own folder, ~/.local/share/ghost-prime-browser/versions/<stamp>,
// and the `current` link is switched to it in one step. The launcher opens `current`, so the
// next start runs the new build, and a browser that is already open keeps running from its own
// folder (it notices the switch and offers to restart: electron/updater.js). The newest three
// builds are kept, plus any that is still running.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const { productName, executableName } = pkg.build;
const KEEP = 3;

const built = path.join(root, "dist", "linux-unpacked");
if (!fs.existsSync(path.join(built, executableName))) {
  console.error(`Packaged app not found at ${built}; run electron-builder first.`);
  process.exit(1);
}

const home = path.join(os.homedir(), ".local/share", executableName);
const versions = path.join(home, "versions");
const stamp = `${pkg.version}-${new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "")}`;
const target = path.join(versions, stamp);
fs.mkdirSync(versions, { recursive: true });
fs.cpSync(built, target, { recursive: true, verbatimSymlinks: true });

// Swap `current` atomically: a new link under a temp name, renamed over the old one.
const current = path.join(home, "current");
const tmp = `${current}.${process.pid}`;
fs.rmSync(tmp, { force: true });
fs.symlinkSync(target, tmp);
fs.renameSync(tmp, current);

// Prune old builds, never one a running process was started from.
const running = new Set();
for (const pid of fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
  try { running.add(path.dirname(fs.readlinkSync(`/proc/${pid}/exe`))); } catch {}
}
const old = fs.readdirSync(versions).filter((d) => d !== stamp).sort().reverse().slice(KEEP - 1);
for (const d of old) {
  const dir = path.join(versions, d);
  if (!running.has(dir)) fs.rmSync(dir, { recursive: true, force: true });
}

const iconDir = path.join(os.homedir(), ".local/share/icons/hicolor/512x512/apps");
fs.mkdirSync(iconDir, { recursive: true });
const icon = path.join(iconDir, `${executableName}.png`);
fs.copyFileSync(path.join(root, "build", "icon.png"), icon);

const appsDir = path.join(os.homedir(), ".local/share/applications");
fs.mkdirSync(appsDir, { recursive: true });
const desktop = path.join(appsDir, `${executableName}.desktop`);
fs.writeFileSync(desktop, `[Desktop Entry]
Version=1.0
Type=Application
Name=${productName}
GenericName=Web Browser
Comment=${pkg.description}
Exec="${path.join(current, executableName)}" %U
Icon=${icon}
Terminal=false
Categories=Network;WebBrowser;
Keywords=browser;web;AI;agent;Claude;
StartupNotify=true
StartupWMClass=${productName}
`);
console.log(`Installed ${stamp} → ${target}`);
console.log(`Launcher: ${desktop}`);
