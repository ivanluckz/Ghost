import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

/**
 * three.js source files for the Show me scene frames (electron/showme.js, electron/screen-overlay.js).
 * The packaged app has no node_modules/three/examples: electron-builder leaves out every "examples"
 * folder by default. So scripts/build.js copies the few example modules we use into
 * electron/vendor/three/ (kept in the build), and this reads from there first, then from
 * node_modules (running from source). A file that's still missing never throws: optional helpers
 * get a small stand-in, so a scene renders without them instead of crashing the main process.
 */
const require = createRequire(import.meta.url);
const VENDOR = path.join(path.dirname(fileURLToPath(import.meta.url)), "vendor", "three");

/** The example modules scripts/build.js copies into electron/vendor/three. */
export const THREE_EXAMPLES = [
  "examples/jsm/controls/OrbitControls.js",
  "examples/jsm/loaders/GLTFLoader.js",
  "examples/jsm/utils/BufferGeometryUtils.js",
  "examples/jsm/utils/SkeletonUtils.js",
  // The 3D ghost buddy (ui/ghost-buddy-3d.js, ui/ghost-addons.js), with everything they import.
  // test/three-vendor-check.js walks the imports and fails if one is missing here.
  "examples/jsm/environments/RoomEnvironment.js",
  "examples/jsm/postprocessing/EffectComposer.js",
  "examples/jsm/postprocessing/RenderPass.js",
  "examples/jsm/postprocessing/UnrealBloomPass.js",
  "examples/jsm/postprocessing/ShaderPass.js",
  "examples/jsm/postprocessing/MaskPass.js",
  "examples/jsm/postprocessing/Pass.js",
  "examples/jsm/shaders/CopyShader.js",
  "examples/jsm/shaders/LuminosityHighPassShader.js",
];

// Stand-ins: the scene still draws (no dragging; models fall back to the AI-built scene).
const STUBS = {
  "examples/jsm/controls/OrbitControls.js": "export class OrbitControls { constructor(c) { this.object = c; this.enabled = false; this.target = { set() {}, copy() {} }; } update() {} dispose() {} addEventListener() {} }",
  "examples/jsm/loaders/GLTFLoader.js": "export class GLTFLoader { parse(d, p, ok, fail) { fail?.(new Error('3D model loader unavailable')); } load(u, ok, p, fail) { fail?.(new Error('3D model loader unavailable')); } }",
  "examples/jsm/utils/BufferGeometryUtils.js": "export {};",
  "examples/jsm/utils/SkeletonUtils.js": "export {};",
};

let threeDir = null;
const nodeModulesDir = () => (threeDir ??= path.resolve(path.dirname(require.resolve("three")), ".."));

/**
 * Running from source, electron/vendor/three only has what the last build copied: tops it up from
 * node_modules (the ghost buddy's page loads its modules from there by file URL). In the packaged app
 * everything is already there and node_modules/three/examples isn't, so this does nothing.
 */
export function ensureThreeExamples() {
  let copied = 0;
  for (const f of THREE_EXAMPLES) {
    const to = path.join(VENDOR, f);
    if (fs.existsSync(to)) continue;
    try { const from = path.join(nodeModulesDir(), f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); copied++; } catch {}
  }
  return copied;
}

/** The text of a three.js file (e.g. "build/three.module.js"), from the vendor copy or node_modules. */
export function readThree(file) {
  for (const base of [VENDOR, nodeModulesDir()]) {
    try { return fs.readFileSync(path.join(base, file), "utf8"); } catch {}
  }
  if (STUBS[file] != null) {
    console.warn(`[three] ${file} is missing; using a stand-in`);
    return STUBS[file];
  }
  throw new Error(`three.js file missing: ${file}`);
}
