// Code add-on clips for the 2D ghost (README "Buddy add-ons"). An add-on's update(t, rig, ctx) runs in
// its worker (ui/ghost-addons.js) on a plain pose, "the rig"; this plays one clip at a time and maps the
// pose onto the figure's layers (ui/ghost-figure.js). It's the only per-frame JavaScript the ghost has,
// and it runs only while a clip plays.
//
// THE RIG (units: the ghost is ~1 tall; angles in radians; most others 0..1 or multipliers, 1 = normal)
//   body     { x, y, z, rotX, rotY, rotZ, scale, squash }  x/y move it (y up) · rotZ tilts · rotY turns it
//                                                          (drawn as a horizontal squeeze, so a full turn
//                                                          reads as a spin) · squash > 1: taller and thinner
//   head     { rotX, rotY, rotZ }                          nods (rotX > 0: down), turns, tilts the face
//   eyes     { x, y, scale, happy, glow }                  x/y: look -1..1 · happy > .5: ^^ eyes
//   eyelids  { close }   mouth { open, smile }             0..1
//   arms     { left: { raise, swing, reach, show }, right: {…} }   raise: up from hanging (≈2: straight up)
//                                                                   · reach: 0..1 stretched out
//   hem      { amp, speed, flare }  glow { intensity, pulse }  dim, blush, shadow, badge  (0..1)
//   particles{ sparkle, zzz, orbit }                       orbit > .5: the thinking sparks
// (z, swing, hem and sparkle are kept for add-ons written for the old 3D ghost; they draw nothing.)
// ctx = { dt, time, duration, p (0..1), reduced, k (0.35 with reduced motion), params,
//         emit(kind, n) ("sparkles" | "confetti"), once(key), ease, lerp, clamp, mood }

import { CSS_CLIPS, TEMP_MOODS } from "./ghost-figure.js";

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
function blend(a, b, w, out) { for (const k in out) { if (typeof out[k] === "object") blend(a[k], b[k], w, out[k]); else out[k] = a[k] + (b[k] - a[k]) * w; } return out; }
const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const ease = {
  inOut: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2), out: (t) => 1 - Math.pow(1 - t, 3), in: (t) => t * t * t,
  sine: (t) => 0.5 - 0.5 * Math.cos(Math.PI * t),
  outBack: (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); },
  hump: (t) => Math.sin(Math.PI * clamp(t)),
};
const NAME_OK = /^[a-z0-9][a-z0-9 _-]{0,31}$/i;
export const RESERVED = new Set([...CSS_CLIPS, ...Object.keys(TEMP_MOODS), "point", "launch", "fly", "idle", "mini"]);
const deg = (r) => `${((r * 180) / Math.PI).toFixed(2)}deg`;

export class ClipPlayer {
  /** fig: a figure from createFigure; opts: { reduced(), onEmit(kind, n), onEnd(name) }. */
  constructor(fig, { reduced = () => false, onEmit = null, onEnd = null } = {}) {
    this.fig = fig; this.reduced = reduced; this.onEmit = onEmit; this.onEnd = onEnd;
    this.clips = new Map(); this.action = null; this.raf = 0; this.seq = 0; // raf: { r, t } while a frame is booked
    this.stats = { played: [], frames: 0, errors: [], action: null };
  }
  /** { duration (s), loop, fadeIn, fadeOut, update(t, rig, ctx) } → an error string, or null. */
  register(name, clip, source = "page") {
    if (typeof name !== "string" || !NAME_OK.test(name)) return `bad name "${name}"`;
    if (RESERVED.has(name)) return `"${name}" is a built-in animation`;
    if (!clip || typeof clip.update !== "function") return `"${name}" has no update(t, rig, ctx)`;
    this.clips.set(name, { duration: Math.min(30, Math.max(0.1, Number(clip.duration) || 2)), loop: !!clip.loop, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut, update: clip.update, name, source });
    return null;
  }
  unregister(name) { this.clips.delete(name); }
  has(name) { return this.clips.has(name); }
  names() { return [...this.clips.keys()]; }
  play(name, params = {}) {
    const clip = this.clips.get(name);
    if (!clip) return false;
    if (this.action) this.#finish(false);
    const dur = clip.loop ? Math.min(30, Number(params.seconds) || 6) : clip.duration;
    this.action = { name, clip, params, dur, t: 0, onces: new Set(), id: ++this.seq, last: performance.now() };
    this.stats.action = name; this.stats.played.push(name); if (this.stats.played.length > 30) this.stats.played.shift();
    this.fig.el.classList.add("clipping");
    this.#schedule();
    return true;
  }
  stop() { if (this.action) this.#finish(true); }

  // A frame on the next animation frame, or after ~33 ms if that doesn't come (a layer the compositor
  // treats as occluded gets no rAF); whichever fires first.
  #schedule() {
    if (this.raf) return;
    const go = () => { if (!this.raf) return; cancelAnimationFrame(this.raf.r); clearTimeout(this.raf.t); this.raf = 0; this.#frame(performance.now()); };
    this.raf = { r: requestAnimationFrame(go), t: setTimeout(go, 33) };
  }
  #frame = (now) => {
    const a = this.action;
    if (!a) return;
    const dt = Math.min(0.1, Math.max(0, (now - a.last) / 1000));
    a.last = now; a.t += dt; this.stats.frames++;
    const red = this.reduced(), k = red ? 0.35 : 1;
    const ctx = { playId: a.id, dt, time: a.t, duration: a.dur, p: clamp(a.t / a.dur), reduced: red, k, params: a.params ?? {}, ease, lerp: (x, y, t) => x + (y - x) * t, clamp, mood: this.fig.el.dataset.mood ?? "idle",
      emit: (kind, n) => { if (!red) this.onEmit?.(String(kind), Number(n) || 0); }, once: (key) => (a.onces.has(key) ? false : (a.onces.add(key), true)) };
    const pose = rest();
    try { a.clip.update(a.clip.loop ? a.t : Math.min(a.t, a.dur), pose, ctx); }
    catch (err) { this.stats.errors.push(`${a.name}: ${err?.message ?? err}`); this.#finish(true); return; }
    const fi = a.clip.fadeIn ?? Math.min(0.15, a.dur / 4), fo = a.clip.fadeOut ?? Math.min(0.25, a.dur / 3);
    const w = ease.sine(Math.min(fi ? clamp(a.t / fi) : 1, fo ? clamp((a.dur - a.t) / fo) : 1));
    this.#apply(blend(rest(), pose, w, rest()));
    if (a.t >= a.dur) { this.#finish(true); return; }
    this.#schedule();
  };

  #apply(r) {
    const el = this.fig.el, S = el.offsetWidth || 62, clip = el.querySelector(".g-clip"), head = el.querySelector(".g-head"), lid = el.querySelector(".g-lid");
    const n = (x, d = 1) => (Number.isFinite(x) ? x : d);
    let cy = Math.cos(n(r.body.rotY, 0));
    if (Math.abs(cy) < 0.06) cy = cy < 0 ? -0.06 : 0.06;
    const sq = clamp(n(r.body.squash), 0.4, 2.2), sc = clamp(n(r.body.scale), 0.2, 3);
    const sx = sc * cy / Math.sqrt(sq), sy = sc * sq * (1 - 0.1 * Math.abs(Math.sin(n(r.body.rotX, 0))));
    clip.style.transform = `translate(${(n(r.body.x, 0) * S).toFixed(1)}px, ${(-n(r.body.y, 0) * S).toFixed(1)}px) rotate(${deg(-n(r.body.rotZ, 0))}) scale(${sx.toFixed(3)}, ${sy.toFixed(3)})`;
    clip.style.opacity = String(clamp(1 - n(r.dim, 0) * 0.5, 0.2, 1));
    head.style.setProperty("--hx", `${(n(r.head.rotY, 0) * 6).toFixed(2)}%`);
    head.style.setProperty("--hy", `${(n(r.head.rotX, 0) * 6).toFixed(2)}%`);
    head.style.setProperty("--hr", deg(-n(r.head.rotZ, 0)));
    if (Math.abs(n(r.eyes.x, 0)) + Math.abs(n(r.eyes.y, 0)) > 0.02) { head.style.setProperty("--lx", clamp(n(r.eyes.x, 0), -1, 1).toFixed(3)); head.style.setProperty("--ly", clamp(n(r.eyes.y, 0), -1, 1).toFixed(3)); }
    else { head.style.removeProperty("--lx"); head.style.removeProperty("--ly"); }
    lid.style.setProperty("--es", clamp(n(r.eyes.scale), 0.4, 1.8).toFixed(3));
    lid.style.setProperty("--close", clamp(n(r.eyelids.close, 0)).toFixed(3));
    el.classList.toggle("happy", n(r.eyes.happy, 0) > 0.5);
    el.style.setProperty("--mo", clamp(n(r.mouth.open, 0) * 1.1, 0, 1.3).toFixed(3));
    el.style.setProperty("--smile", clamp(n(r.mouth.smile, 0)).toFixed(3));
    el.style.setProperty("--blush", clamp(n(r.blush, 0)).toFixed(3));
    el.style.setProperty("--glow", clamp(n(r.glow.intensity) + n(r.glow.pulse, 0) * 0.5, 0, 2.5).toFixed(3));
    el.style.setProperty("--ra-l", deg(n(r.arms.left.raise, 0)));
    el.style.setProperty("--ra-r", deg(-n(r.arms.right.raise, 0)));
    el.style.setProperty("--rs-l", (1 + clamp(n(r.arms.left.reach, 0)) * 0.3).toFixed(3));
    el.style.setProperty("--rs-r", (1 + clamp(n(r.arms.right.reach, 0)) * 0.3).toFixed(3));
    el.classList.toggle("clip-think", n(r.particles.orbit, 0) > 0.5);
  }
  #finish(notify) {
    const a = this.action;
    this.action = null; this.stats.action = null;
    if (this.raf) { cancelAnimationFrame(this.raf.r); clearTimeout(this.raf.t); this.raf = 0; }
    const el = this.fig.el, clip = el.querySelector(".g-clip"), head = el.querySelector(".g-head"), lid = el.querySelector(".g-lid");
    el.classList.remove("clipping", "happy", "clip-think");
    clip.style.transform = ""; clip.style.opacity = "";
    for (const v of ["--hx", "--hy", "--hr", "--lx", "--ly"]) head.style.removeProperty(v);
    for (const v of ["--es", "--close"]) lid.style.removeProperty(v);
    for (const v of ["--mo", "--smile", "--blush", "--glow", "--ra-l", "--ra-r", "--rs-l", "--rs-r"]) el.style.removeProperty(v);
    if (notify && a) this.onEnd?.(a.name);
  }
}
