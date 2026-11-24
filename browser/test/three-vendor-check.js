// Packaging check for three.js (no build needed): electron-builder drops every node_modules "examples"
// folder, so each three/examples module Show me's scene frames read (electron/showme.js and
// electron/screen-overlay.js, through readThree) must be in THREE_EXAMPLES (electron/three-files.js),
// which scripts/build.js copies into electron/vendor/three. This does that copy into a temp folder (the
// packaged layout), then follows every import from those modules and fails on anything that wouldn't
// resolve, or on a THREE_EXAMPLES entry nothing uses.
// It also checks the ghost stays 2D: no three.js and no import map on the buddy page.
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

// 2. The ghost page has no three.js (the ghost is 2D: ui/ghost-figure.js).
for (const page of ["ghost-buddy.html"]) {
  const html = fs.readFileSync(path.join(root, "ui", page), "utf8");
  check(`${page} loads no three.js (the ghost is 2D)`, !/importmap|three/i.test(html));
}

// 3. What Show me reads: every read("examples/…") in the files that build its scene frames. Their bare
// "three" import is the frame's import map, i.e. three/build/three.module.js.
const readers = ["electron/showme.js", "electron/screen-overlay.js"];
const entries = [...new Set(readers.flatMap((f) => [...fs.readFileSync(path.join(root, f), "utf8").matchAll(/read\(\s*"(examples\/[^"]+)"\s*\)/g)].map((m) => m[1])))];
check(`Show me reads three/examples modules (${entries.join(", ")})`, entries.length > 0);

// 4. Follow every import.
const resolve = (spec, fromFile) => {
  if (spec === "three") return path.join(pkg, "node_modules", "three", "build", "three.module.js");
  if (spec.startsWith(".")) return path.resolve(path.dirname(fromFile), spec);
  return null; // a bare name the frame's import map doesn't know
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
for (const f of entries) walk(path.join(vendor, f));
const examples = [...seen].filter((f) => f.includes(`${path.sep}examples${path.sep}`)).map((f) => path.relative(vendor, f).split(path.sep).join("/"));
check(`every module Show me reads resolves in the packaged layout (${seen.size} files, ${examples.length} from three/examples)`, !missing.length && !unknown.length,
  [...missing.map((m) => `missing: ${m}`), ...unknown.map((u) => `unresolved: ${u}`)].join("\n   "));
const notListed = examples.filter((f) => !THREE_EXAMPLES.includes(f));
check("…and each three/examples module is listed in THREE_EXAMPLES", !notListed.length, notListed.join(", "));
const unused = THREE_EXAMPLES.filter((f) => !examples.includes(f));
check("…and THREE_EXAMPLES lists nothing else", !unused.length, unused.join(", "));
console.log(`   examples used: ${examples.sort().join(", ")}`);
try { fs.rmSync(pkg, { recursive: true, force: true }); } catch {}
console.log(failures ? `\n${failures} check(s) failed` : "\nThree.js vendor files: all good");
process.exit(failures ? 1 : 0);
