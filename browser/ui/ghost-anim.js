// The ghost buddy's animation engine (ui/ghost-buddy-3d.js draws what it computes). No three.js here:
// every clip works on a plain "rig" pose object, so code add-ons can run in a worker (ui/ghost-addons.js)
// and the renderer maps the pose onto the 3D model.
//
//   base clips   one looping state at a time, crossfaded (0.45 s): idle · think · wave · doze · sleep ·
//                mini (gaming: tiny, still) · point (while it points at something)
//   actions      one-shot clips layered on top of the base, faded in and out: celebrate · cheer · peek ·
//                yawn · oops · wake · launch · spin · fly (a flight's squash/scale/tilt) · nod · shiver
//                + every registered add-on (registerAnimation)
//   overlays     always on: blink (random rhythm, sometimes a double blink) · lookAt (eyes and head
//                follow the cursor; off while thinking, asleep, pointing or flying)
//
// THE RIG (what update(t, rig, ctx) may change; README "Buddy add-ons"). Units: the ghost is ~1 tall,
// centred on 0; angles in radians; most others are 0..1 or multipliers where 1 = normal.
//   body     { x, y, z, rotX, rotY, rotZ, scale, squash }   squash > 1: taller and thinner (volume kept)
//   head     { rotX, rotY, rotZ }                           bends the top of the body (and the face)
//   eyes     { x, y, scale, happy, glow }                   x/y: look -1..1 · happy: ^^ eyes
//   eyelids  { close }                                      0 open … 1 shut
//   mouth    { open, smile }
//   arms     { left: { raise, swing, reach, show }, right: {…} }   raise: up from hanging · swing: forward
//                                                                   · reach: 0..1 stretched (pointing)
//   hem      { amp, speed, flare }                          the cloth ripple at the bottom
//   glow     { intensity, pulse }                           rim/inner glow · pulse: extra flash 0..1
//   dim, blush, shadow, badge                               0..1
//   particles{ sparkle, zzz, orbit }                        ambient sparkles · Zzz · orbiting sparks
// ctx = { dt, time, duration, p (0..1), reduced, k (motion scale: 0.35 with Reduce motion), params,
//         emit(kind, n) ("sparkles" | "confetti"), once(key) (true the first time per play), ease, lerp, clamp, mood }

export const rest = () => ({
  body: { x: 0, y: 0, z: 0, rotX: 0, rotY: 0, rotZ: 0, scale: 1, squash: 1 },
  head: { rotX: 0, rotY: 0, rotZ: 0 },
  eyes: { x: 0, y: 0, scale: 1, happy: 0, glow: 1 },
  eyelids: { close: 0 },
  mouth: { open: 0, smile: 0 },
  arms: { left: { raise: 0, swing: 0, reach: 0, show: 1 }, right: { raise: 0, swing: 0, reach: 0, show: 1 } },
  hem: { amp: 1, speed: 1, flare: 0 },
  glow: { intensity: 1, pulse: 0 },
  dim: 0, blush: 0, shadow: 1, badge: 0,
  particles: { sparkle: 1, zzz: 0, orbit: 0 },
});

/** Deep copy of a pose (only the rig's shape; unknown keys an add-on adds are dropped). */
export function copyPose(src, out = rest()) {
  for (const k in out) {
    const o = out[k], s = src?.[k];
    if (typeof o === "object") copyPose(s, o);
    else if (typeof s === "number" && Number.isFinite(s)) out[k] = s;
  }
  return out;
}
/** out = a + (b - a) * w, leaf by leaf. */
export function blendPose(a, b, w, out = rest()) {
  for (const k in out) {
    if (typeof out[k] === "object") blendPose(a[k], b[k], w, out[k]);
    else out[k] = a[k] + (b[k] - a[k]) * w;
  }
  return out;
}

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
export const ease = {
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  out: (t) => 1 - Math.pow(1 - t, 3),
  in: (t) => t * t * t,
  sine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  outBack: (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  hump: (t) => Math.sin(Math.PI * clamp(t)), // 0 → 1 → 0
};
const TAU = Math.PI * 2;

// ---------- Built-in clips ----------
const sin = Math.sin;
const BUILTIN = {
  // Base states (loop)
  idle: { loop: true, duration: 3.6, update(t, r, c) {
    const k = c.k;
    r.body.y += sin(t * 1.75) * 0.035 * k;
    r.body.squash *= 1 + sin(t * 1.2) * 0.018 * k; // breathing
    r.body.rotZ += sin(t * 0.9) * 0.035 * k;
    r.body.rotY += sin(t * 0.47) * 0.09 * k;
    r.head.rotZ += sin(t * 0.7 + 1) * 0.045 * k;
    r.arms.left.raise += 0.12 + sin(t * 1.75 + 0.6) * 0.1 * k;
    r.arms.right.raise += 0.12 + sin(t * 1.75 + 1.4) * 0.1 * k;
    r.arms.left.swing += sin(t * 0.9) * 0.15 * k;
    r.arms.right.swing -= sin(t * 0.9 + 0.5) * 0.15 * k;
  } },
  think: { loop: true, duration: 2.8, update(t, r, c) {
    const k = c.k;
    r.body.rotY += sin(t * 2.2) * 0.55 * k;
    r.body.rotZ += sin(t * 3.7) * 0.11 * k;
    r.body.y += 0.03 + sin(t * 3.1) * 0.025 * k;
    r.body.squash *= 1 + sin(t * 4.4) * 0.025 * k;
    r.head.rotX -= 0.1; r.head.rotZ += sin(t * 1.6) * 0.08 * k;
    r.eyes.x = sin(t * 1.8) * 0.65; r.eyes.y = -0.45;
    r.arms.right.raise += 1.0 + sin(t * 3) * 0.12 * k; r.arms.right.swing += 0.9; // a hand to its chin
    r.arms.left.raise += 0.25 + sin(t * 2.2) * 0.2 * k;
    r.hem.amp *= 1.4; r.hem.speed *= 1.7;
    r.glow.intensity *= 1.18; r.glow.pulse += c.reduced ? 0 : 0.5 + 0.5 * sin(t * 4.2);
    r.particles.orbit = 1; r.particles.sparkle = 1.4;
  } },
  wave: { loop: true, duration: 1.8, update(t, r, c) {
    const k = c.k, hop = Math.abs(sin(t * 3.5));
    r.body.y += hop * 0.09 * k;
    r.body.squash *= 1 + (hop - 0.5) * 0.08 * k;
    r.body.rotZ += sin(t * 3.5) * 0.06 * k;
    r.head.rotZ += sin(t * 3.5 + 0.8) * 0.07 * k;
    r.arms.right.raise += 1.9 + sin(t * 14) * 0.32 * (c.reduced ? 0.3 : 1); r.arms.right.swing += 0.25;
    r.arms.left.raise += 0.2;
    r.eyes.scale *= 1.12; r.eyes.y -= 0.15;
    r.glow.intensity *= 1.15; r.glow.pulse += c.reduced ? 0 : 0.35 + 0.35 * sin(t * 4.5);
    r.badge = 1;
  } },
  doze: { loop: true, duration: 6, update(t, r, c) {
    r.body.y += sin(t * 1.05) * 0.02 * c.k - 0.01;
    r.body.squash *= 1 + sin(t * 1.05) * 0.025 * c.k;
    r.head.rotX += 0.12 + sin(t * 0.5) * 0.04 * c.k; r.head.rotZ += 0.08;
    r.eyelids.close = 1; r.dim = Math.max(r.dim, 0.12);
    r.arms.left.raise -= 0.1; r.arms.right.raise -= 0.1;
    r.particles.zzz = 0.45; r.particles.sparkle = 0.5;
    r.hem.amp *= 0.7; r.hem.speed *= 0.6;
  } },
  sleep: { loop: true, duration: 4.6, update(t, r, c) {
    const b = sin(t * 1.36);
    r.body.y += -0.035 + b * 0.015 * c.k;
    r.body.squash *= 1 + b * 0.03 * c.k;
    r.head.rotX += 0.2; r.head.rotZ += 0.16;
    r.body.rotZ += 0.04;
    r.eyelids.close = 1; r.dim = Math.max(r.dim, 0.32); r.blush = Math.max(r.blush, 0.5);
    r.glow.intensity *= 0.7; r.arms.left.raise -= 0.15; r.arms.right.raise -= 0.15;
    r.particles.zzz = 1; r.particles.sparkle = 0;
    r.hem.amp *= 0.5; r.hem.speed *= 0.45;
  } },
  mini: { loop: true, duration: 1, update(t, r) { // gaming: tiny and perfectly still
    r.hem.amp = 0; r.particles.sparkle = 0; r.shadow = 0; r.glow.intensity *= 0.9;
    r.arms.left.raise = 0.1; r.arms.right.raise = 0.1;
  } },
  point: { loop: true, duration: 2.2, update(t, r, c) {
    const s = c.params?.side === "left" ? -1 : 1, arm = s > 0 ? r.arms.right : r.arms.left, other = s > 0 ? r.arms.left : r.arms.right;
    r.body.rotY += 0.38 * s; r.body.rotZ -= 0.07 * s;
    r.body.y += sin(t * 2.85) * 0.025 * c.k;
    arm.raise += 1.5; arm.swing += 0.35; arm.reach = 0.9 + (c.reduced ? 0 : sin(t * 9) * 0.1);
    other.raise += 0.15;
    r.eyes.x = 0.85 * s; r.eyes.scale *= 1.06; r.head.rotZ -= 0.05 * s;
    r.glow.intensity *= 1.1;
  } },

  // Actions (one-shot)
  celebrate: { duration: 1.5, update(t, r, c) {
    const p = c.p, k = c.k;
    if (c.once("burst") && !c.reduced) c.emit("sparkles", 34);
    r.body.rotY += TAU * ease.inOut(clamp(p / 0.72)) * (c.reduced ? 0 : 1);
    r.body.y += 0.32 * ease.hump(p / 0.78) * k;
    const land = clamp((p - 0.74) / 0.18);
    r.body.squash *= 1 + ease.hump(p / 0.25) * 0.08 * k - ease.hump(land) * 0.12 * k;
    r.eyes.happy = 1; r.mouth.smile = 1; r.blush = Math.max(r.blush, 0.75);
    r.arms.left.raise += 1.95 + sin(t * 18) * 0.2 * k; r.arms.right.raise += 1.95 + sin(t * 18 + 1) * 0.2 * k;
    r.glow.intensity *= 1.3; r.glow.pulse += c.reduced ? 0 : ease.hump(p) * 0.8;
    r.hem.amp *= 1.8; r.particles.sparkle = 2;
  } },
  cheer: { duration: 1.7, update(t, r, c) {
    const k = c.k, j = (t % 0.55) / 0.55;
    if (c.once("burst") && !c.reduced) c.emit("sparkles", 22);
    r.body.y += 0.2 * ease.hump(j) * k;
    r.body.squash *= 1 + (ease.hump(j) * 0.07 - (j > 0.85 ? 0.1 : 0)) * k;
    r.arms.left.raise += 2.0 + sin(t * 11) * 0.3 * k; r.arms.right.raise += 2.0 - sin(t * 11) * 0.3 * k;
    r.eyes.happy = 1; r.mouth.smile = 1; r.blush = Math.max(r.blush, 0.75);
    r.glow.intensity *= 1.2; r.particles.sparkle = 1.8;
  } },
  peek: { duration: 2.7, update(t, r, c) {
    const p = c.p, inn = ease.outBack(clamp(p / 0.22)), out = ease.inOut(clamp((p - 0.82) / 0.18));
    const lean = (1 - inn) * 1 + out * 0;
    r.body.x += (0.45 * (1 - inn) - 0.06 * inn * (1 - out)) * c.k;
    r.body.rotZ += (0.5 * lean - 0.24 * inn * (1 - out)) * c.k;
    r.body.scale *= 0.75 + 0.25 * inn;
    r.eyes.scale *= 1 + 0.25 * inn * (1 - out); r.eyes.x = 0.9 * inn * (1 - out); r.eyes.y -= 0.2;
    r.blush = Math.max(r.blush, 0.75 * (1 - out)); r.arms.right.raise += 0.9 * inn * (1 - out);
  } },
  yawn: { duration: 2.9, update(t, r, c) {
    const h = ease.hump(clamp((c.p - 0.05) / 0.75));
    r.body.squash *= 1 + h * 0.1 * c.k; r.body.rotZ -= h * 0.07 * c.k; r.head.rotX -= h * 0.15;
    r.mouth.open = h; r.eyelids.close = Math.max(r.eyelids.close, h * 0.92);
    r.arms.left.raise += h * 2.05; r.arms.right.raise += h * 2.05;
  } },
  oops: { duration: 1.1, update(t, r, c) {
    const d = 1 - c.p;
    r.body.rotZ += sin(t * 28) * 0.12 * d * c.k; r.body.x += sin(t * 28) * 0.04 * d * c.k;
    r.eyes.x = sin(t * 20) * 0.5 * d; r.mouth.open = 0.35 * d; r.glow.intensity *= 0.85;
  } },
  wake: { duration: 1.0, update(t, r, c) {
    const h = ease.hump(c.p);
    r.body.squash *= 1 + h * 0.12 * c.k - ease.hump(c.p * 3) * 0.05 * c.k;
    r.eyes.scale *= 1 + h * 0.15; r.arms.left.raise += h * 1.6; r.arms.right.raise += h * 1.6;
  } },
  launch: { duration: 0.24, update(t, r, c) {
    const h = ease.out(c.p);
    r.body.squash *= 1 - 0.12 * h * c.k; r.body.y -= 0.04 * h * c.k; r.arms.left.raise -= 0.3 * h; r.arms.right.raise -= 0.3 * h;
  } },
  spin: { duration: 0.95, update(t, r, c) { r.body.rotY += TAU * ease.inOut(c.p) * (c.reduced ? 0 : 1); r.body.y += 0.08 * ease.hump(c.p) * c.k; } },
  fly: { duration: 0.9, update(t, r, c) { // a flight (the window moves; this is the squash, scale and tilt)
    const p = c.p, dir = c.params?.dir || 1;
    const sc = p < 0.45 ? lerp(1, 1.36, ease.sine(p / 0.45)) : p < 0.85 ? lerp(1.36, 1.08, ease.sine((p - 0.45) / 0.4)) : lerp(1.08, 1, ease.sine((p - 0.85) / 0.15));
    const tilt = p < 0.45 ? lerp(0, 0.19, ease.sine(p / 0.45)) : p < 0.85 ? lerp(0.19, -0.07, ease.sine((p - 0.45) / 0.4)) : lerp(-0.07, 0, ease.sine((p - 0.85) / 0.15));
    r.body.scale *= c.reduced ? 1 : sc; r.body.rotZ -= tilt * dir * c.k; r.body.rotY += 0.3 * dir * ease.hump(p) * c.k;
    r.arms.left.swing -= 0.8 * ease.hump(p); r.arms.right.swing -= 0.8 * ease.hump(p);
    r.arms.left.raise += 0.5 * ease.hump(p); r.arms.right.raise += 0.5 * ease.hump(p);
    r.eyes.x = 0.6 * dir * ease.hump(p); r.hem.amp *= 1 + 1.5 * ease.hump(p); r.hem.speed *= 1.6; r.shadow = 1 - ease.hump(Math.min(1, p * 1.3));
  } },
  nod: { duration: 0.9, update(t, r, c) { r.head.rotX += sin(c.p * TAU * 2) * 0.18 * c.k; r.eyes.happy = Math.max(r.eyes.happy, 0.6 * ease.hump(c.p)); } },
  shiver: { duration: 1.0, update(t, r, c) { r.body.x += sin(t * 60) * 0.012 * (1 - c.p) * c.k; r.body.squash *= 1 - 0.04 * ease.hump(c.p); r.eyes.scale *= 1.15; } },
};
/** The states a mood can put it in, and clips that aren't meant to be played on their own. */
export const BASE_STATES = ["idle", "think", "wave", "doze", "sleep", "mini", "point"];
const INTERNAL = ["fly", "launch"]; // driven by flights, not offered by name
// Moods (electron/ghost-events.js) as expressions on the idle pose: (rig, weight, time, motion scale).
const EXPRESSIONS = {
  happy: (r, w, t, k) => { r.mouth.smile = Math.max(r.mouth.smile, 0.7 * w); r.blush = Math.max(r.blush, 0.45 * w); r.eyes.happy = Math.max(r.eyes.happy, 0.35 * w); r.body.y += Math.abs(Math.sin(t * 2.4)) * 0.025 * w * k; },
  proud: (r, w) => { r.body.squash *= 1 + 0.05 * w; r.head.rotX -= 0.1 * w; r.mouth.smile = Math.max(r.mouth.smile, 0.55 * w); r.glow.intensity *= 1 + 0.12 * w; r.arms.left.raise -= 0.2 * w; r.arms.right.raise -= 0.2 * w; },
  sleepy: (r, w, t) => { r.eyelids.close = Math.max(r.eyelids.close, (0.58 + 0.1 * Math.sin(t * 0.8)) * w); r.dim = Math.max(r.dim, 0.12 * w); r.head.rotZ += 0.08 * w; r.hem.speed *= 1 - 0.4 * w; },
  focused: (r, w) => { r.eyelids.close = Math.max(r.eyelids.close, 0.32 * w); r.eyes.scale *= 1 - 0.06 * w; r.head.rotX += 0.05 * w; r.glow.intensity *= 1 + 0.08 * w; },
  excited: (r, w, t, k) => { r.body.y += Math.abs(Math.sin(t * 5)) * 0.04 * w * k; r.eyes.scale *= 1 + 0.12 * w; r.particles.sparkle = Math.max(r.particles.sparkle, 1 + 0.8 * w); r.arms.left.raise += (0.5 + Math.sin(t * 10) * 0.2) * w; r.arms.right.raise += (0.5 - Math.sin(t * 10) * 0.2) * w; },
};
export const RESERVED = new Set([...Object.keys(BUILTIN)]);
const NAME_OK = /^[a-z0-9][a-z0-9 _-]{0,31}$/i;

export class Animator {
  constructor() {
    this.clips = new Map();
    for (const [n, c] of Object.entries(BUILTIN)) this.clips.set(n, { ...c, name: n, source: "builtin" });
    this.time = 0;
    this.reduced = false;
    this.base = { name: "idle", t: 0, params: {} };
    this.prev = null; // the base being faded out: { name, t, params, w }
    this.action = null; // { name, t, clip, params, dur, done, onces }
    this.lastAction = null; // fading out: { pose, w }
    this.blink = { next: 1.5 + Math.random() * 2.5, t: -1, double: false };
    this.lookT = { x: 0, y: 0 }; this.lookV = { x: 0, y: 0 }; this.lookW = 1; this.lookMoved = 0;
    this.emits = [];
    this.mood = null; this.exprW = {};
    this.voice = { state: null, level: 0, lv: 0, lw: 0, sw: 0, tw: 0 };
    this.stats = { blinks: 0, played: [], base: "idle", action: null, frames: 0, errors: [] };
    this.onEnd = null;
    this._a = rest(); this._b = rest(); this._c = rest(); this._out = rest();
  }

  /** Adds a clip: { duration (s), loop, fadeIn, fadeOut, update(t, rig, ctx) }. Returns an error string or null. */
  register(name, clip, source = "page") {
    if (typeof name !== "string" || !NAME_OK.test(name)) return `bad name "${name}"`;
    if (RESERVED.has(name)) return `"${name}" is a built-in animation`;
    if (!clip || typeof clip.update !== "function") return `"${name}" has no update(t, rig, ctx)`;
    const duration = Math.min(30, Math.max(0.1, Number(clip.duration) || 2));
    this.clips.set(name, { duration, loop: !!clip.loop, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, update: clip.update, name, source, remote: !!clip.remote });
    return null;
  }
  unregister(name) { if (!RESERVED.has(name)) this.clips.delete(name); }
  has(name) { return this.clips.has(name); }
  /** Clips you can play by name (not the base states). */
  playable() { return [...this.clips.values()].filter((c) => !BASE_STATES.includes(c.name) && !INTERNAL.includes(c.name)).map((c) => ({ name: c.name, source: c.source, duration: c.duration, loop: c.loop })); }

  setBase(name, params = {}) {
    if (!this.clips.has(name)) name = "idle";
    const same = this.base.name === name && JSON.stringify(this.base.params) === JSON.stringify(params);
    if (same) return;
    this.prev = { ...this.base, w: 1 };
    this.base = { name, t: 0, params };
    this.stats.base = name;
  }
  /** Plays a one-shot clip on top of the base. params.seconds: how long a looping clip plays (default 6). */
  play(name, params = {}) {
    const clip = this.clips.get(name);
    if (!clip || BASE_STATES.includes(name)) return false;
    if (this.action) this.lastAction = { pose: copyPose(this._out, rest()), w: 1 };
    const dur = Number(params.dur) > 0 ? params.dur / 1000 : clip.loop ? Math.min(30, Number(params.seconds) || 6) : clip.duration;
    this.action = { name, t: 0, clip, params, dur, onces: new Set(), id: (this.playSeq = (this.playSeq ?? 0) + 1) };
    this.stats.action = name;
    this.stats.played.push(name); if (this.stats.played.length > 30) this.stats.played.shift();
    return true;
  }
  stop() { if (this.action) { this.lastAction = { pose: copyPose(this._out, rest()), w: 1 }; this.endAction(); } }
  endAction() { const a = this.action; this.action = null; this.stats.action = null; if (a) this.onEnd?.(a.name); }
  look(dx, dy) {
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
    const x = (dx / d) * k, y = (dy / d) * k;
    if (Math.abs(x - this.lookT.x) + Math.abs(y - this.lookT.y) > 0.01) this.lookMoved = this.time;
    this.lookT = { x, y };
  }
  /** Is anything moving that needs full frame rate? */
  get busy() { return !!(this.action || this.prev || this.lastAction || this.time - this.lookMoved < 1.2 || this.exprBusy); } // (a blink alone doesn't need 60 fps)
  get settled() { return !this.action && !this.prev && !this.lastAction; }

  #ctx(clip, t, dur, params, onces) {
    return { playId: this.action?.clip === clip ? this.action.id : 0, dt: this.dt, time: this.time, duration: dur, p: clamp(t / dur), reduced: this.reduced, k: this.reduced ? 0.35 : 1, params: params ?? {},
      emit: (kind, n) => { if (!this.reduced) this.emits.push([kind, n]); }, once: (key) => (onces && !onces.has(key) ? (onces.add(key), true) : false),
      ease, lerp, clamp, mood: this.base.name };
  }
  #run(clip, t, dur, params, onces, into) {
    try { clip.update(clip.loop ? t : Math.min(t, dur), into, this.#ctx(clip, t, dur, params, onces)); }
    catch (err) { this.stats.errors.push(`${clip.name}: ${err?.message ?? err}`); if (this.action?.clip === clip) this.endAction(); }
    return into;
  }

  /** Advances by dt seconds and returns the pose to draw. */
  update(dt) {
    dt = Math.min(0.1, Math.max(0, dt));
    this.dt = dt; this.time += dt; this.stats.frames++;
    // Base (with the crossfade from the previous state)
    this.base.t += dt;
    const baseClip = this.clips.get(this.base.name);
    let pose = this.#run(baseClip, this.base.t, baseClip.duration, this.base.params, null, copyPose(rest(), this._a));
    if (this.prev) {
      this.prev.t += dt; this.prev.w -= dt / 0.45;
      if (this.prev.w <= 0) this.prev = null;
      else {
        const pc = this.clips.get(this.prev.name);
        const pp = this.#run(pc, this.prev.t, pc.duration, this.prev.params, null, copyPose(rest(), this._b));
        pose = blendPose(pp, pose, ease.sine(1 - this.prev.w), this._c);
        copyPose(pose, this._a); pose = this._a;
      }
    }
    // Action on top, faded in and out
    let out = pose;
    if (this.action) {
      const a = this.action; a.t += dt;
      const fi = a.clip.fadeIn ?? Math.min(0.15, a.dur / 4), fo = a.clip.fadeOut ?? Math.min(0.25, a.dur / 3);
      const ap = this.#run(a.clip, a.t, a.dur, a.params, a.onces, copyPose(pose, this._b));
      const w = Math.min(fi ? clamp(a.t / fi) : 1, fo ? clamp((a.dur - a.t) / fo) : 1);
      out = blendPose(pose, ap, ease.sine(w), this._c);
      if (a.t >= a.dur && this.action === a) this.endAction();
    }
    if (this.lastAction) { // the action that was cut short fades out instead of popping
      this.lastAction.w -= dt / 0.2;
      if (this.lastAction.w <= 0) this.lastAction = null;
      else out = blendPose(out, this.lastAction.pose, ease.sine(this.lastAction.w), this._b === out ? this._a : this._b);
    }
    out = copyPose(out, this._out);
    this.#expressions(out, dt);
    this.#overlays(out, dt);
    return out;
  }

  #overlays(r, dt) {
    // Look at the cursor (eased), not while thinking/asleep/pointing/flying.
    const noLook = ["think", "sleep", "doze", "mini", "point"].includes(this.base.name) || this.action?.name === "fly";
    this.lookW += ((noLook ? 0 : 1) - this.lookW) * Math.min(1, dt * 5);
    const f = Math.min(1, dt * 7);
    this.lookV.x += (this.lookT.x - this.lookV.x) * f; this.lookV.y += (this.lookT.y - this.lookV.y) * f;
    const lx = this.lookV.x * this.lookW, ly = this.lookV.y * this.lookW;
    r.eyes.x = clamp(r.eyes.x + lx * 0.9, -1, 1); r.eyes.y = clamp(r.eyes.y + ly * 0.8, -1, 1);
    r.head.rotY += lx * 0.28 * (this.reduced ? 0.5 : 1); r.head.rotX += ly * 0.14 * (this.reduced ? 0.5 : 1);
    this.stats.look = { x: +lx.toFixed(3), y: +ly.toFixed(3) };
    // Blink: a random rhythm, sometimes twice.
    const b = this.blink;
    if (b.t < 0) { b.next -= dt; if (b.next <= 0) { b.t = 0; b.double = Math.random() < 0.18; this.stats.blinks++; } }
    if (b.t >= 0) {
      b.t += dt;
      const len = 0.15, n = b.double ? 2 : 1;
      const local = b.t % (len + 0.06), close = local < len ? ease.hump(local / len) : 0;
      r.eyelids.close = Math.max(r.eyelids.close, close * (1 - r.eyes.happy));
      if (b.t >= n * (len + 0.06)) { b.t = -1; b.next = 2.2 + Math.random() * 4.2; }
    }
  }

  /** A mood from electron/ghost-events.js (happy | proud | sleepy | focused | excited | null): an expression on the idle pose. */
  // (Only a real change wakes it to full frame rate: features may repeat the same mood or voice state.)
  setMood(mood) { const m = EXPRESSIONS[mood] ? mood : null; if (m === this.mood) return; this.mood = m; this.stats.expr = m; this.lookMoved = this.time; }
  /** Voice (electron/voice-events.js): { state: "listening" | "thinking" | "speaking" | null, level 0..1 }. */
  setVoice(state, level) {
    const changed = state !== undefined && state !== this.voice.state;
    if (state !== undefined) this.voice.state = state;
    if (Number.isFinite(level)) this.voice.level = level;
    this.stats.voice = this.voice.state;
    if (changed) this.lookMoved = this.time;
  }

  #expressions(r, dt) {
    // Mood: eased in and out, only on the calm states.
    const calm = this.base.name === "idle" && !this.action;
    for (const [m, e] of Object.entries(EXPRESSIONS)) {
      const target = calm && this.mood === m ? 1 : 0;
      this.exprW[m] = (this.exprW[m] ?? 0) + (target - (this.exprW[m] ?? 0)) * Math.min(1, dt * 4);
      if (this.exprW[m] > 0.002) e(r, this.exprW[m], this.time, this.reduced ? 0.35 : 1);
    }
    // Voice: listening perks up (eyes wide, arms up like ears, glow follows the mic level);
    // speaking flaps the mouth and pulses the glow; thinking looks up with orbiting sparks.
    const v = this.voice;
    v.lw += ((v.state === "listening" ? 1 : 0) - v.lw) * Math.min(1, dt * 8);
    v.sw += ((v.state === "speaking" ? 1 : 0) - v.sw) * Math.min(1, dt * 8);
    v.tw += ((v.state === "thinking" ? 1 : 0) - v.tw) * Math.min(1, dt * 5);
    v.lv += (v.level - v.lv) * Math.min(1, dt * 14);
    if (v.lw > 0.002) {
      const w = v.lw;
      r.eyes.scale *= 1 + 0.16 * w; r.eyes.y -= 0.12 * w; r.head.rotZ += 0.1 * w; r.eyelids.close *= 1 - w;
      r.arms.left.raise += 0.75 * w; r.arms.right.raise += 0.75 * w;
      r.glow.intensity *= 1 + (0.1 + v.lv * 0.6) * w; r.body.squash *= 1 + v.lv * 0.04 * w;
    }
    if (v.sw > 0.002) {
      const w = v.sw, talk = 0.35 + 0.35 * Math.abs(Math.sin(this.time * 11)) + 0.3 * Math.abs(Math.sin(this.time * 17.3));
      r.mouth.open = Math.max(r.mouth.open, talk * w); r.mouth.smile *= 1 - w;
      r.glow.intensity *= 1 + 0.15 * w; r.glow.pulse += this.reduced ? 0 : talk * 0.35 * w;
      r.body.squash *= 1 + Math.sin(this.time * 11) * 0.012 * w;
    }
    if (v.tw > 0.002) { const w = v.tw; r.eyes.y -= 0.4 * w; r.eyes.x += Math.sin(this.time * 1.8) * 0.4 * w; r.particles.orbit = Math.max(r.particles.orbit, w); r.head.rotX -= 0.08 * w; }
  }
  get exprBusy() { const v = this.voice; return !!v.state || v.lw + v.sw + v.tw > 0.01 || Object.values(this.exprW).some((w) => w > 0.03 && w < 0.97); }

  /** Effects emitted since the last call ([kind, n]). */
  takeEmits() { return this.emits.splice(0); }
}
