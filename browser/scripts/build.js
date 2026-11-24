// npm run build: packages the app for this computer's system and installs it there.
//   Windows: electron-builder --win dir, then install-windows.js (desktop + Start Menu shortcuts)
//   Linux:   electron-builder --linux dir, then install-launcher.js (app launcher entry)
// Each install is a new version folder that running browsers notice (electron/updater.js).
// npm's postbuild hook (autocommit.js) runs afterwards.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { THREE_EXAMPLES } from "../electron/three-files.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const win = process.platform === "win32";
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: win });
  if (r.status !== 0) process.exit(r.status ?? 1);
};

// electron-builder drops every node_modules "examples" folder, which holds three.js's
// OrbitControls and GLTFLoader (Show me's 3D scenes): copy the ones we use into electron/vendor.
const threeRoot = path.join(root, "node_modules", "three");
if (!fs.existsSync(threeRoot)) {
  console.error("browser/node_modules/three is missing: run `npm install` in browser/ first.");
  process.exit(1);
}
for (const f of THREE_EXAMPLES) {
  const to = path.join(root, "electron", "vendor", "three", f);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(path.join(threeRoot, f), to);
}

// Electron 44 fetches its binary on first use, not on npm install, and electron-builder packages
// that copy (electronDist in package.json). Fetch it now if `npm run app` never has (a no-op if present).
run("node", [path.join("node_modules", "electron", "install.js")]);
run("npx", ["electron-builder", win ? "--win" : "--linux", "dir"]);
// The packaged app must have them (the crash this guards against: ENOENT …OrbitControls.js).
const outDir = path.join(root, "dist", win ? "win-unpacked" : "linux-unpacked", "resources", "app", "electron", "vendor", "three");
const missing = THREE_EXAMPLES.filter((f) => !fs.existsSync(path.join(outDir, f)));
if (missing.length) { console.error(`Packaged app is missing three.js files: ${missing.join(", ")}`); process.exit(1); }
run("node", [path.join("scripts", win ? "install-windows.js" : "install-launcher.js")]);
