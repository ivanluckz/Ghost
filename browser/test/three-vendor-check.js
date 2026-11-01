// Packaging check for the 3D ghost buddy (no build needed): electron-builder drops every node_modules
// "examples" folder, so each three/examples module the buddy page imports must be in THREE_EXAMPLES
// (electron/three-files.js), which scripts/build.js copies into electron/vendor/three. This does that
// copy into a temp folder (the packaged layout), then follows every import from ui/ghost-buddy-3d.js
// (static and dynamic, through the page's import map) and fails on anything that wouldn't resolve.
//   node test/three-vendor-check.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { THREE_EXAMPLES } from "../electron/three-files.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const threeRoot = path.join(root, "node_modules", "three");
let failures = 0;
const check = (label, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) { failures++; if (extra) console.log(`   ${extra}`); } };

// 1. The build's copy step, into a stand-in for resources/app (only what electron-builder keeps).
const pkg = fs.mkdtempSync(path.join(os.tmpdir(), "gp-three-vendor-"));
const vendor = path.join(pkg, "electron", "vendor", "three");
for (const f of THREE_EXAMPLES) { const to = path.join(vendor, f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(threeRoot, f), to); }
fs.cpSync(path.join(root, "ui"), path.join(pkg, "ui"), { recursive: true, filter: (s) => !/node_modules/.test(s) });
fs.cpSync(path.join(threeRoot, "build"), path.join(pkg, "node_modules", "three", "build"), { recursive: true }); // a production dependency: kept

// 2. The page's import map (its CSP hash must match it, too).
const html = fs.readFileSync(path.join(root, "ui", "ghost-buddy.html"), "utf8");
const mapText = html.match(/<script type="importmap">([\s\S]*?)<\/script>/)?.[1];
const map = mapText ? JSON.parse(mapText).imports : {};
check("ghost-buddy.html has an import map for three and three/addons/", !!map.three && !!map["three/addons/"], mapText);
const { createHash } = await import("node:crypto");
const hash = mapText && createHash("sha256").update(mapText).digest("base64");
check("…allowed by the page's CSP (sha256 of the exact text)", !!hash && html.includes(`'sha256-${hash}'`), `sha256-${hash}`);
check("…three/addons/ points at electron/vendor/three (kept in the build)", map["three/addons/"] === "../electron/vendor/three/examples/jsm/", map["three/addons/"]);

// 3. Follow every import.
const pageDir = path.join(pkg, "ui");
const resolve = (spec, fromFile) => {
  if (spec === "three" || spec.startsWith("three/")) {
    const key = spec === "three" ? "three" : "three/addons/";
    if (!map[key]) return null;
    return path.resolve(pageDir, spec === "three" ? map.three : map[key] + spec.slice("three/addons/".length));
  }
  if (spec.startsWith(".")) return path.resolve(path.dirname(fromFile), spec);
  return null; // a bare name the map doesn't know: unresolvable in the page
};
const seen = new Set(), missing = [], unknown = [];
const walk = (file) => {
  if (seen.has(file)) return;
  seen.add(file);
  if (!fs.existsSync(file)) { missing.push(path.relative(pkg, file)); return; }
  const src = fs.readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const specs = [...src.matchAll(/(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]/g), ...src.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g), ...src.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)].map((m) => m[1]);
  for (const s of new Set(specs)) { const r = resolve(s, file); if (r) walk(r); else unknown.push(`${s} (in ${path.relative(pkg, file)})`); }
};
walk(path.join(pageDir, "ghost-buddy-3d.js"));
// The memory palace (ghost://palace, electron/knowledge.js) serves the same three/examples files from THREE_EXAMPLES.
walk(path.join(pageDir, "palace-page.js"));
const examples = [...seen].filter((f) => f.includes(`${path.sep}examples${path.sep}`)).map((f) => path.relative(vendor, f).split(path.sep).join("/"));
check(`every module the 3D ghost imports resolves in the packaged layout (${seen.size} files, ${examples.length} from three/examples)`, !missing.length && !unknown.length,
  [...missing.map((m) => `missing: ${m}`), ...unknown.map((u) => `unresolved: ${u}`)].join("\n   "));
const notListed = examples.filter((f) => !THREE_EXAMPLES.includes(f));
check("…and each three/examples module is listed in THREE_EXAMPLES", !notListed.length, notListed.join(", "));
console.log(`   examples used: ${examples.sort().join(", ")}`);
try { fs.rmSync(pkg, { recursive: true, force: true }); } catch {}
console.log(failures ? `\n${failures} check(s) failed` : "\nThree.js vendor files: all good");
process.exit(failures ? 1 : 0);
