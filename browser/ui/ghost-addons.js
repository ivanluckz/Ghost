// Buddy add-ons (README "Buddy add-ons"): extra animations for the ghost buddy, loaded at start from
// ui/buddy-addons/ (built-in examples) and <userData>/buddy-addons/ (yours). electron/ghost-buddy.js
// reads the files and sends them here; nothing is fetched.
//
//   *.js    a code add-on. It runs in its own Web Worker made from a blob: no DOM, no Node, no network
//           (the page's CSP and the buddy's session block it), no eval, no access to the buddy's IPC. It
//           calls registerAnimation(name, { duration, loop, fadeIn, fadeOut, update(t, rig, ctx) }) and
//           its update() is run there every frame on a copy of the pose (the rig documented in
//           ui/ghost-anim.js); the changed rig comes back and is drawn (one frame later). An add-on that
//           throws is reported and stopped; one that hangs (> 1.5 s without an answer) is terminated.
//   *.glb   a glTF animation file. Every animation in it becomes a clip (named after the file, or
//           file-animation when it has several); tracks on nodes named body, head, arm_l / arm_r and
//           eyes are mapped onto the rig (position → body.x/y/z or eyes.x/y; rotation → body/head rot,
//           arm raise (Z) and swing (X); scale → body.scale and squash).
//
// window.GhostBuddy.registerAnimation(name, clip) also works from the page itself (tests, built-ins).

const WORKER_PRELUDE = `"use strict";
const __clips = Object.create(null);
const __ease = {
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2), out: (t) => 1 - Math.pow(1 - t, 3), in: (t) => t * t * t,
  sine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t), outBack: (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  hump: (t) => Math.sin(Math.PI * Math.min(1, Math.max(0, t)))
};
function registerAnimation(name, clip) {
  if (!clip || typeof clip.update !== "function") throw new Error("registerAnimation(name, { update(t, rig, ctx) }) needs an update function");
  __clips[name] = clip;
  postMessage({ type: "register", name: String(name), duration: Number(clip.duration) || 2, loop: !!clip.loop, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut });
}
function registerAccessory() {} // (the wardrobe's worker runs those: ui/ghost-accessories.js)
self.GhostBuddy = Object.freeze({ registerAnimation });
self.onmessage = (e) => {
  const m = e.data, clip = __clips[m.name];
  if (!clip) return postMessage({ type: "pose", id: m.id, error: "no such clip" });
  const emits = [], onces = __onces[m.play] || (__onces = { [m.play]: new Set() })[m.play];
  const ctx = Object.assign({}, m.ctx, { ease: __ease, lerp: (a, b, t) => a + (b - a) * t, clamp: (x, a = 0, b = 1) => Math.min(b, Math.max(a, x)),
    emit: (kind, n) => emits.push([String(kind), Number(n) || 0]), once: (k) => (onces.has(k) ? false : (onces.add(k), true)) });
  try { clip.update(m.t, m.rig, ctx); postMessage({ type: "pose", id: m.id, rig: m.rig, emits }); }
  catch (err) { postMessage({ type: "pose", id: m.id, error: String(err && err.message || err) }); }
};
let __onces = {};
`;

const MAX_SOURCE = 256 * 1024;
const NODE_MAP = { body: "body", root: "body", ghost: "body", head: "head", arm_l: "armL", arml: "armL", left_arm: "armL", leftarm: "armL", arm_r: "armR", armr: "armR", right_arm: "armR", rightarm: "armR", eyes: "eyes" };

export async function loadAddons(GB, anim) {
  GB.registerAnimation = (name, clip) => { const err = anim.register(name, clip, "page"); if (err) throw new Error(err); GB.clipsChanged?.(); return true; };
  const list = await GB.addonsReady; // [{ file, kind: "js" | "glb", source? , data? (base64), origin: "builtin" | "user" }]
  const report = GB.test.addons = { loaded: [], errors: [] };
  for (const a of list ?? []) {
    try {
      // Accessory add-ons (registerAccessory only) are the wardrobe's (ui/ghost-accessories.js).
      if (a.kind === "js" && /\bregisterAccessory\s*\(/.test(a.source ?? "") && !/\bregisterAnimation\s*\(/.test(a.source ?? "")) continue;
      if (a.kind === "js") await loadCode(a, anim, report);
      else if (a.kind === "glb") await loadGlb(a, anim, report);
    } catch (err) { report.errors.push(`${a.file}: ${err?.message ?? err}`); console.warn(`[ghost] add-on ${a.file}:`, err?.message ?? err); }
  }
  GB.clipsChanged?.();
  return report;
}

function loadCode(a, anim, report) {
  if (typeof a.source !== "string" || a.source.length > MAX_SOURCE) throw new Error("missing or too big");
  return new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([WORKER_PRELUDE, "\n", a.source, "\n;postMessage({ type: 'loaded' });"], { type: "text/javascript" }));
    const w = new Worker(url, { name: `buddy-addon:${a.file}` });
    URL.revokeObjectURL(url);
    const names = [];
    let seq = 0, pending = null, last = null, play = 0, dead = false, settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const kill = (why) => {
      if (dead) return; dead = true; w.terminate();
      report.errors.push(`${a.file}: ${why}`);
      for (const n of names) anim.unregister(n);
      if (names.includes(anim.action?.name)) anim.stop();
      done();
    };
    w.onerror = (e) => { e.preventDefault?.(); kill(e.message || "error"); };
    w.onmessage = ({ data: m }) => {
      if (m.type === "register") {
        const clip = {
          duration: m.duration, loop: m.loop, fadeIn: m.fadeIn, fadeOut: m.fadeOut, remote: true,
          update(t, rig, ctx) {
            if (dead) return;
            if (ctx.playId !== this._pid) { this._pid = ctx.playId; play++; last = null; pending = null; }
            if (pending && performance.now() - pending.at > 1500) return kill("didn't answer for 1.5 s (stopped)");
            if (!pending) {
              pending = { id: ++seq, at: performance.now() };
              w.postMessage({ id: pending.id, play, name: m.name, t, rig: JSON.parse(JSON.stringify(rig)), ctx: { dt: ctx.dt, time: ctx.time, duration: ctx.duration, p: ctx.p, reduced: ctx.reduced, k: ctx.k, params: ctx.params, mood: ctx.mood } });
            }
            if (last?.rig) deepAssign(rig, last.rig);
            if (last?.emits?.length) { for (const [k, n] of last.emits) ctx.emit(k, n); last.emits = null; }
          },
        };
        const err = anim.register(m.name, clip, a.origin === "user" ? "user" : "addon");
        if (err) report.errors.push(`${a.file}: ${err}`); else { names.push(m.name); report.loaded.push(m.name); }
      } else if (m.type === "pose") {
        if (pending?.id === m.id) pending = null;
        if (m.error) { report.errors.push(`${a.file}: ${m.error}`); if (names.includes(anim.action?.name)) anim.stop(); return; }
        last = { rig: m.rig, emits: m.emits };
        report.poses = (report.poses ?? 0) + 1; // (tests: the worker really drives the pose)
      } else if (m.type === "loaded") done();
    };
    setTimeout(() => { if (!names.length && !settled) kill("didn't register anything within 3 s"); else done(); }, 3000);
  });
}

function deepAssign(into, from) {
  for (const k in into) {
    const v = from?.[k];
    if (typeof into[k] === "object") deepAssign(into[k], v);
    else if (typeof v === "number" && Number.isFinite(v)) into[k] = v;
  }
}

async function loadGlb(a, anim, report) {
  const { GLTFLoader } = await import("three/addons/loaders/GLTFLoader.js");
  const THREE = await import("three");
  const bin = Uint8Array.from(atob(a.data), (c) => c.charCodeAt(0)).buffer;
  const gltf = await new Promise((res, rej) => new GLTFLoader().parse(bin, "", res, rej));
  const base = a.file.replace(/\.glb$/i, "").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").slice(0, 24);
  const q = new THREE.Quaternion(), e = new THREE.Euler();
  for (const clip of gltf.animations ?? []) {
    const name = gltf.animations.length > 1 ? `${base}-${clip.name.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}`.slice(0, 32) : base;
    const tracks = clip.tracks.map((tr) => {
      const [node, prop] = tr.name.split(/\.(?=[^.]+$)/);
      const part = NODE_MAP[node.toLowerCase()];
      return part && ["position", "quaternion", "scale"].includes(prop) ? { part, prop, interp: tr.createInterpolant() } : null;
    }).filter(Boolean);
    if (!tracks.length) { report.errors.push(`${a.file}: animation "${clip.name}" has no tracks on body/head/arm_l/arm_r/eyes`); continue; }
    const err = anim.register(name, {
      duration: clip.duration, loop: false,
      update(t, r) {
        for (const tk of tracks) {
          const v = tk.interp.evaluate(Math.min(t, clip.duration));
          if (tk.prop === "position") {
            if (tk.part === "body") { r.body.x += v[0]; r.body.y += v[1]; r.body.z += v[2]; }
            else if (tk.part === "eyes") { r.eyes.x += v[0] * 10; r.eyes.y -= v[1] * 10; }
          } else if (tk.prop === "quaternion") {
            e.setFromQuaternion(q.set(v[0], v[1], v[2], v[3]), "ZXY");
            if (tk.part === "body") { r.body.rotX += e.x; r.body.rotY += e.y; r.body.rotZ += e.z; }
            else if (tk.part === "head") { r.head.rotX += e.x; r.head.rotY += e.y; r.head.rotZ += e.z; }
            else { const arm = tk.part === "armL" ? r.arms.left : r.arms.right; arm.raise += tk.part === "armL" ? -e.z : e.z; arm.swing += -e.x; }
          } else if (tk.prop === "scale" && tk.part === "body") { r.body.scale *= (v[0] + v[2]) / 2; r.body.squash *= v[1] / Math.max(0.01, (v[0] + v[2]) / 2); }
        }
      },
    }, a.origin === "user" ? "user" : "addon");
    if (err) report.errors.push(`${a.file}: ${err}`); else report.loaded.push(name);
  }
}
