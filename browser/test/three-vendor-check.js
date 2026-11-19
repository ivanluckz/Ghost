// Packaging check for three.js (no build needed): electron-builder drops every node_modules "examples"
// folder, so each three/examples module the app reads must be in THREE_EXAMPLES (electron/three-files.js),
// which scripts/build.js copies into electron/vendor/three. This does that copy into a temp folder (the
// packaged layout) and checks that
//   - every examples file the Show me scene frames read (electron/showme.js, electron/screen-overlay.js)
//     and the Ghost Render gallery loads (ui/ghost-render-gallery.js) is in the list,
//   - every import inside the listed modules resolves in the packaged layout,
//   - nothing is listed that the app no longer uses,
//   - the ghosts stay 2D: no three.js and no import map on the buddy or crew pages (ui/ghost-figure.js).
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
fs.cpSync(path.join(threeRoot, "build"), path.join(pkg, "node_modules", "three", "build"), { recursive: true }); // a production dependency: kept

// 2. The ghost pages load no three.js (the ghost is 2D).
for (const page of ["ghost-buddy.html", "ghost-crew.html"]) {
  const html = fs.readFileSync(path.join(root, "ui", page), "utf8");
  check(`${page} loads no three.js (the ghost is 2D)`, !/importmap|three/i.test(html));
}

// 3. What the app reads from three/examples: readThree("examples/…") in the main process, and the
// gallery's own import map (which points into electron/vendor/three).
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const used = new Set();
for (const rel of ["electron/showme.js", "electron/screen-overlay.js"]) for (const m of read(rel).matchAll(/read\(\s*["'](examples\/jsm\/[^"']+\.js)["']\s*\)/g)) used.add(m[1]);
for (const m of read("ui/ghost-render-gallery.js").matchAll(/electron\/vendor\/three\/(examples\/jsm\/[^"'`]+\.js)/g)) used.add(m[1]);
check(`the app reads ${used.size} three/examples modules`, used.size >= 1, "found none: has the way they are read changed?");
const notListed = [...used].filter((f) => !THREE_EXAMPLES.includes(f));
check("…and each one is listed in THREE_EXAMPLES", !notListed.length, notListed.join(", "));

// 4. Follow every import of the listed modules in the packaged layout. Show me serves them as data:
// modules and rewrites the two relative imports of the GLTF loader, so "resolves" here means: three
// itself, or another listed module.
const resolve = (spec, fromFile) => {
  if (spec === "three") return path.join(pkg, "node_modules", "three", "build", "three.module.js");
  if (spec.startsWith(".")) return path.resolve(path.dirname(fromFile), spec);
  return null; // a bare name nothing provides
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
for (const f of used) walk(path.join(vendor, f));
const examples = [...seen].filter((f) => f.startsWith(vendor + path.sep)).map((f) => path.relative(vendor, f).split(path.sep).join("/"));
check(`every import of those modules resolves in the packaged layout (${seen.size} files, ${examples.length} from three/examples)`, !missing.length && !unknown.length,
  [...missing.map((m) => `missing: ${m}`), ...unknown.map((u) => `unresolved: ${u}`)].join("\n   "));
const extra = THREE_EXAMPLES.filter((f) => !examples.includes(f));
check("…and THREE_EXAMPLES lists nothing the app no longer uses", !extra.length, extra.join(", "));
console.log(`   examples used: ${examples.sort().join(", ")}`);
try { fs.rmSync(pkg, { recursive: true, force: true }); } catch {}
console.log(failures ? `\n${failures} check(s) failed` : "\nThree.js vendor files: all good");
process.exit(failures ? 1 : 0);
