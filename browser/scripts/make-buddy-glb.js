// Writes ui/buddy-addons/bow.glb: the example glTF buddy add-on (README "Buddy add-ons").
// A glTF add-on is just nodes named body / head / arm_l / arm_r / eyes with an animation on them;
// any 3D tool can export one. This builds it by hand so the repo has no binary without a source.
//   node scripts/make-buddy-glb.js
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Euler, Quaternion } from "three";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const times = [0, 0.35, 0.9, 1.35, 1.8];
const quat = (x, y, z) => { const q = new Quaternion().setFromEuler(new Euler(x, y, z, "ZXY")); return [q.x, q.y, q.z, q.w]; };
const tracks = [
  { node: 1, path: "rotation", keys: [quat(0, 0, 0), quat(0.34, 0, 0), quat(0.36, 0, 0), quat(-0.05, 0, 0), quat(0, 0, 0)] }, // body bows
  { node: 1, path: "translation", keys: [[0, 0, 0], [0, -0.04, 0.02], [0, -0.05, 0.03], [0, 0.02, 0], [0, 0, 0]] },
  { node: 2, path: "rotation", keys: [quat(0, 0, 0), quat(0.2, 0, 0), quat(0.3, 0, 0.05), quat(-0.06, 0, 0), quat(0, 0, 0)] }, // head nods
  { node: 3, path: "rotation", keys: [quat(0, 0, 0), quat(-0.7, 0, -0.4), quat(-0.8, 0, -0.5), quat(0, 0, -0.2), quat(0, 0, 0)] }, // left arm sweeps back
  { node: 4, path: "rotation", keys: [quat(0, 0, 0), quat(-1.0, 0, 0.7), quat(-1.1, 0, 0.75), quat(0, 0, 0.3), quat(0, 0, 0)] }, // right hand to the chest
];

const chunks = [], views = [], accessors = [];
let offset = 0;
function add(values, type, count, minmax) {
  const buf = Buffer.from(new Float32Array(values.flat()).buffer);
  views.push({ buffer: 0, byteOffset: offset, byteLength: buf.length });
  chunks.push(buf); offset += buf.length;
  accessors.push({ bufferView: views.length - 1, componentType: 5126, count, type, ...(minmax ? { min: [Math.min(...values)], max: [Math.max(...values)] } : {}) });
  return accessors.length - 1;
}
const input = add(times, "SCALAR", times.length, true);
const samplers = [], channels = [];
for (const t of tracks) {
  const output = add(t.keys, t.path === "rotation" ? "VEC4" : "VEC3", t.keys.length);
  samplers.push({ input, output, interpolation: "LINEAR" });
  channels.push({ sampler: samplers.length - 1, target: { node: t.node, path: t.path } });
}
const bin = Buffer.concat(chunks);
const json = {
  asset: { version: "2.0", generator: "Ghost-Prime scripts/make-buddy-glb.js" },
  scene: 0, scenes: [{ nodes: [0] }],
  nodes: [{ name: "rig", children: [1] }, { name: "body", children: [2, 3, 4] }, { name: "head" }, { name: "arm_l" }, { name: "arm_r" }],
  buffers: [{ byteLength: bin.length }], bufferViews: views, accessors,
  animations: [{ name: "bow", samplers, channels }],
};
const pad = (b, fill) => (b.length % 4 ? Buffer.concat([b, Buffer.alloc(4 - (b.length % 4), fill)]) : b);
const j = pad(Buffer.from(JSON.stringify(json)), 0x20), b = pad(bin, 0);
const header = Buffer.alloc(12); header.write("glTF", 0); header.writeUInt32LE(2, 4); header.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
const ch = (len, type) => { const h = Buffer.alloc(8); h.writeUInt32LE(len, 0); h.write(type, 4, "latin1"); return h; };
const out = path.join(root, "ui", "buddy-addons", "bow.glb");
fs.writeFileSync(out, Buffer.concat([header, ch(j.length, "JSON"), j, ch(b.length, "BIN\0"), b]));
console.log(`wrote ${out} (${12 + 16 + j.length + b.length} bytes)`);
