// The ghost buddy's wardrobe in 3D (README "Ghost wardrobe"): hats, glasses, things to hold, scarves,
// capes, orbiting effects and colour skins, modelled procedurally in three.js (nothing to download), all
// free and there from the start. The catalogue (ids, slots, default colours) is ui/ghost-accessories-catalog.js.
//
//   anchors    named groups on the rig that every animation already moves, so idle, wave, celebrate,
//              point and flights carry the accessories along:
//                head       the dome's centre, turning with the head (≈ the body shader's top bend)
//                head-top   the dome's apex          face   the front surface at eye level (turns with the face)
//                left-hand / right-hand   the tips of the nub arms (they follow raise, swing and reach)
//                neck       around the body below the mouth      back   the middle of the back
//                hem        under the hem             orbit  around the ghost (follows it, doesn't spin with it)
//   items      one per slot (orbit allows several). Each item gets offset/rotation/scale from its entry,
//              shares geometries and materials through a ref-counted kit (one geometry and one material
//              per look, released and disposed when the last wearer is taken off)
//   motion     "physics-ish" secondary motion: Dangle springs (tassels, pom-poms, scarf tails, charms) lag
//              behind the rig's movement and the window's flights (the hem's trail); cloth (cape, flag)
//              sways per vertex. Quality Low: no secondary motion and no particles.
//   skins      the ghost's own colours (body/limb uniforms); "galaxy" adds an animated starfield to the
//              body's shader (injected once, on first use).
//   add-ons    <userData>/buddy-addons/*.js (and ui/buddy-addons) may call registerAccessory({ id, name,
//              slot, anchor?, offset?, rotation?, scale?, build(THREE) → Object3D, update?(t, obj, ctx) }). They
//              run in a Web Worker with a safe subset of three.js (Group, Mesh, the basic geometries,
//              Standard/Physical/Basic materials, Color, Vector3); the model is rebuilt here from that
//              description, and update() moves its parts there (transforms come back one frame later).
//
// The buddy page attaches this to its 3D ghost (attachWardrobe, called by ui/ghost-buddy-3d.js); the
// ghost://wardrobe page uses createWardrobe on its own preview ghost.

import * as THREE from "three";
import { ITEMS, SKINS, ITEM_BY_ID, SLOT_IDS, ADDON_ID, normalizeOutfit, normalizeColors, emptyOutfit } from "./ghost-accessories-catalog.js";

const TAU = Math.PI * 2;
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
const _up = v3(0, 1, 0), _p = v3(), _t = v3(), _d = v3(), _a = v3(), _q = new THREE.Quaternion(), _v2 = new THREE.Vector2();

// ---------- The kit: shared, ref-counted geometries, materials and textures ----------
function createKit(rig) {
  const caches = { geo: new Map(), mat: new Map(), tex: new Map() };
  const stats = { built: 0, disposed: 0, freed: 0 };
  let rec = null;
  const env = () => rig.scene.environment;
  function use(kind, key, make) {
    const m = caches[kind];
    let e = m.get(key);
    if (!e) { e = { res: make(), refs: 0 }; m.set(key, e); }
    e.refs++;
    rec?.refs.push([kind, key]);
    return e.res;
  }
  function material(kind, color, o) {
    const c = new THREE.Color(color), envMap = env(), white = new THREE.Color(1, 1, 1);
    let m;
    switch (kind) {
      case "fabric": m = new THREE.MeshPhysicalMaterial({ color: c, roughness: o.rough ?? 0.88, sheen: 1, sheenRoughness: 0.45, sheenColor: c.clone().lerp(white, 0.55), envMap, envMapIntensity: 0.45 }); break;
      case "gloss": m = new THREE.MeshPhysicalMaterial({ color: c, roughness: o.rough ?? 0.2, clearcoat: 1, clearcoatRoughness: 0.06, envMap, envMapIntensity: 1.1 }); break;
      case "metal": m = new THREE.MeshStandardMaterial({ color: c, metalness: 1, roughness: o.rough ?? 0.24, envMap, envMapIntensity: 1.7 }); break;
      case "glass": m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.03, transparent: true, opacity: o.opacity ?? 0.2, clearcoat: 1, envMap, envMapIntensity: 1.8, depthWrite: false, side: THREE.DoubleSide }); break;
      case "mirror": m = new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.9, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.02, iridescence: o.irid ?? 0.6, iridescenceIOR: 1.7, envMap, envMapIntensity: 2.6 }); break;
      case "gem": m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.02, metalness: 0.1, clearcoat: 1, emissive: c, emissiveIntensity: 0.35, envMap, envMapIntensity: 2.4, flatShading: true }); break;
      case "glow": m = new THREE.MeshStandardMaterial({ color: c.clone().multiplyScalar(0.3), emissive: c, emissiveIntensity: o.i ?? 2.2, roughness: 0.45, envMap, envMapIntensity: 0.4 }); break;
      case "neon": m = new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(o.i ?? 2.4), transparent: !!o.add, opacity: o.opacity ?? 1, blending: o.add ? THREE.AdditiveBlending : THREE.NormalBlending, depthWrite: !o.add }); break;
      case "ghostly": m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.25, transparent: true, opacity: o.opacity ?? 0.86, clearcoat: 1, clearcoatRoughness: 0.1, sheen: 0.7, sheenColor: white, iridescence: 0.7, iridescenceIOR: 1.5,
        emissive: c, emissiveIntensity: 0.22, envMap, envMapIntensity: 1.3, side: THREE.DoubleSide }); break;
      case "rubber": m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.75, metalness: 0, envMap, envMapIntensity: 0.4 }); break;
      case "wood": m = new THREE.MeshStandardMaterial({ color: c, roughness: 0.62, metalness: 0, envMap, envMapIntensity: 0.4 }); break;
      default: m = new THREE.MeshPhysicalMaterial({ color: c, roughness: o.rough ?? 0.36, clearcoat: 0.8, clearcoatRoughness: 0.16, envMap, envMapIntensity: 0.95 }); // plastic
    }
    if (o.side === "double") m.side = THREE.DoubleSide;
    if (o.flat) m.flatShading = true;
    return m;
  }
  const K = {
    THREE, rig, stats,
    geo: (key, make) => use("geo", key, make),
    tex: (key, make) => use("tex", key, make),
    /** A shared material: kind (plastic, gloss, fabric, metal, glass, mirror, gem, glow, neon, ghostly, rubber, wood), colour, options. */
    mat: (kind, color = "#ffffff", o = {}) => use("mat", `${kind}|${color}|${JSON.stringify(o)}`, () => material(kind, color, o)),
    raw: (kind, key, make) => use(kind, key, make),
    /** A resource only this item uses (disposed with it). */
    own(res) { rec?.own.push(res); return res; },
    /** Secondary motion for a pivot (see Dangle). */
    dangle(pivot, o) { const d = new Dangle(pivot, o); rec?.dangles.push(d); return d; },
    begin() { rec = { refs: [], own: [], dangles: [] }; },
    end() { const r = rec; rec = null; return r; },
    release(r) {
      if (!r) return;
      for (const [kind, key] of r.refs) {
        const e = caches[kind].get(key);
        if (e && --e.refs <= 0) { e.res.dispose?.(); caches[kind].delete(key); stats.freed++; }
      }
      for (const x of r.own) { x.dispose?.(); stats.freed++; }
      r.refs.length = 0; r.own.length = 0;
    },
    counts: () => ({ geometries: caches.geo.size, materials: caches.mat.size, textures: caches.tex.size, ...stats }),
  };
  return K;
}

// ---------- Secondary motion ----------
// A pivot that hangs (or stands) from its parent: a point mass on a spring towards the rest direction (in
// the parent's frame, plus a little gravity), so it lags behind every movement and swings back. The
// window's flights come in as the hem's trail (uDrag): things blow back the way the hem does.
class Dangle {
  constructor(pivot, { dir = [0, -1, 0], len = 0.1, k = 60, damp = 7, grav = 0, trail = 2.5 } = {}) {
    Object.assign(this, { pivot, len, k, damp, grav, trail });
    this.dir = v3(...dir).normalize();
    this.x = v3(); this.v = v3(); this.init = false;
  }
  step(dt, drag) {
    const par = this.pivot.parent;
    if (!par) return;
    this.pivot.getWorldPosition(_p);
    par.getWorldQuaternion(_q);
    _t.copy(this.dir).applyQuaternion(_q);
    if (this.grav) { _t.y -= this.grav; _t.normalize(); }
    _t.multiplyScalar(this.len).add(_p);
    if (drag) { _t.x -= drag.x * this.trail; _t.y -= drag.y * this.trail; }
    if (!this.init || _d.subVectors(this.x, _p).length() > this.len * 5) { this.x.copy(_t); this.v.set(0, 0, 0); this.init = true; }
    const n = Math.min(12, Math.max(1, Math.ceil(dt * 120))), h = dt / n;
    for (let i = 0; i < n; i++) {
      _a.subVectors(_t, this.x).multiplyScalar(this.k).addScaledVector(this.v, -this.damp);
      this.v.addScaledVector(_a, h); this.x.addScaledVector(this.v, h);
    }
    _d.subVectors(this.x, _p);
    const L = _d.length() || 1e-6;
    this.x.copy(_p).addScaledVector(_d, this.len / L);
    _d.multiplyScalar(1 / L).applyQuaternion(_q.invert());
    this.pivot.quaternion.setFromUnitVectors(this.dir, _d);
    this.pivot.updateMatrixWorld(true);
  }
  rest() { this.pivot.quaternion.identity(); this.init = false; }
}

// ---------- Modelling helpers ----------
const G = (K, type, ...args) => K.geo(`${type}:${args.join(",")}`, () => new THREE[type](...args));
function mesh(geo, mat, x = 0, y = 0, z = 0) { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); return m; }
function group(...kids) { const g = new THREE.Group(); if (kids.length) g.add(...kids); return g; }
/** A thin cylinder from a to b. */
function rod(K, mat, a, b, r, seg = 8) {
  const d = v3().subVectors(b, a), m = new THREE.Mesh(K.geo(`rod:${r}:${seg}`, () => new THREE.CylinderGeometry(r, r, 1, seg)), mat);
  m.scale.y = d.length(); m.position.copy(a).addScaledVector(d, 0.5); m.quaternion.setFromUnitVectors(_up, d.normalize());
  return m;
}
function roundedRect(w, h, r, s = new THREE.Shape()) {
  const x = -w / 2, y = -h / 2;
  s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r); s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h); s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
  return s;
}
function starShape(ro, ri, n = 5) {
  const s = new THREE.Shape();
  for (let i = 0; i <= n * 2; i++) { const a = (i / (n * 2)) * TAU, r = i % 2 ? ri : ro; const x = Math.sin(a) * r, y = Math.cos(a) * r; if (i) s.lineTo(x, y); else s.moveTo(x, y); }
  return s;
}
function extrude(shape, depth, bevel = depth * 0.4, segs = 2, curve = 14) {
  const g = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelSegments: segs, curveSegments: curve });
  g.translate(0, 0, -depth / 2);
  return g;
}
function tube(points, r, { segs = 32, rad = 8, line = false } = {}) {
  let curve;
  if (line) { curve = new THREE.CurvePath(); for (let i = 1; i < points.length; i++) curve.add(new THREE.LineCurve3(v3(...points[i - 1]), v3(...points[i]))); }
  else curve = new THREE.CatmullRomCurve3(points.map((p) => v3(...p)), false, "catmullrom", 0.5);
  return new THREE.TubeGeometry(curve, segs, r, rad, false);
}
/** A canvas texture. */
function canvasTex(w, h, draw, { repeat = null } = {}) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  draw(c.getContext("2d"), w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  if (repeat) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(...repeat); }
  return t;
}
const shade = (hex, k) => `#${new THREE.Color(hex).lerp(new THREE.Color(k > 0 ? 1 : 0, k > 0 ? 1 : 0, k > 0 ? 1 : 0), Math.abs(k)).getHexString()}`;

// The body's outline (ui/ghost-buddy-3d.js bodyGeometry): its radius at a height (root space).
function bodyR(y) {
  const R = 0.4, YS = 0.13;
  if (y >= YS) return Math.sqrt(Math.max(0, R * R - (y - YS) ** 2));
  const u = Math.min(1, (YS - y) / 0.53);
  return R * (1 + 0.035 * Math.sin(u * Math.PI) + 0.085 * u * u) + Math.max(0, -0.4 - y) * 0.3;
}
// A point on the dome (head anchor space: the dome's centre), th from the top, ph around (0 = front).
const domeP = (th, ph, r = 0.4) => v3(r * Math.sin(th) * Math.sin(ph), r * Math.cos(th), 0.84 * r * Math.sin(th) * Math.cos(ph));
/** Puts o on the dome at (th, ph), pointing out (mixed with up by k). */
function onDome(o, th, ph, k = 0.5, sink = 0.97) {
  const p = domeP(th, ph); o.position.copy(p).multiplyScalar(sink);
  const n = p.clone().normalize().lerp(_up, k).normalize();
  o.quaternion.setFromUnitVectors(_up, n);
  return o;
}
/** Held items stand upright at rest: undoes the arm's resting angle (ghost-buddy-3d.js apply: arms). */
function upright(g, side) { g.rotation.set(0, side * 0.25, -side * 0.5, "YZX"); return g; }

// Soft round particles (steam) and twinkling stars (aura), sized in world units.
function puffMaterial({ additive = false, star = false } = {}) {
  return new THREE.ShaderMaterial({
    uniforms: { uPx: { value: 300 }, uTime: { value: 0 }, uTw: { value: star ? 1 : 0 } },
    vertexShader: `attribute float size; attribute float alpha; attribute vec3 color; uniform float uPx, uTime, uTw; varying vec3 vC; varying float vA;
void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = uPx * size / -mv.z; vC = color;
  float s = fract(sin(dot(position.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vA = alpha * mix(1.0, 0.5 + 0.5 * sin(uTime * (2.0 + s * 4.0) + s * 40.0), uTw); }`,
    fragmentShader: `varying vec3 vC; varying float vA; uniform float uTw;
void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0; float a = exp(-r * r * 4.0);
  float st = (max(0.0, 1.0 - abs(d.x) * 12.0) * max(0.0, 1.0 - abs(d.y) * 2.2) + max(0.0, 1.0 - abs(d.y) * 12.0) * max(0.0, 1.0 - abs(d.x) * 2.2)) * uTw;
  a = (a + st * 0.7) * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC * (1.0 + uTw * 1.4) * a, a); }`,
    transparent: true, depthWrite: false, blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
  });
}
function points(n, mat) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
  g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3).fill(1), 3));
  g.setAttribute("size", new THREE.BufferAttribute(new Float32Array(n).fill(0.03), 1));
  g.setAttribute("alpha", new THREE.BufferAttribute(new Float32Array(n).fill(1), 1));
  const p = new THREE.Points(g, mat); p.frustumCulled = false; p.renderOrder = 6; p.userData.particles = true;
  return p;
}

// ---------- The items ----------
// BUILD[id](K, o) → Object3D in its anchor's space (o.color: the chosen colour). obj.userData.tick(t, ctx)
// animates it; ctx: { dt, low, camera, px, music, sleeping, preview, drag, pose }.
const BUILD = {
  // ----- Hats (anchor "head": the dome's centre; the dome is 0.4 across, 0.336 deep) -----
  "grad-cap"(K, o) {
    const cloth = K.mat("fabric", o.color, { rough: 0.8 }), board = K.mat("plastic", o.color, { rough: 0.55 }), gold = K.mat("fabric", "#f6c445", { rough: 0.6 }), goldM = K.mat("metal", "#f2c14e", { rough: 0.3 });
    const cap = mesh(G(K, "SphereGeometry", 0.414, 44, 14, 0, TAU, 0, 0.86), cloth); cap.scale.z = 0.87;
    const tilt = new THREE.Group(); tilt.position.y = 0.414; tilt.rotation.x = -0.1;
    const b = mesh(K.geo("gc-board", () => extrude(roundedRect(0.6, 0.6, 0.02), 0.018, 0.006).rotateX(Math.PI / 2)), board); b.rotation.y = Math.PI / 4;
    const button = mesh(G(K, "CylinderGeometry", 0.03, 0.032, 0.016, 20), gold, 0, 0.018, 0);
    const cord = mesh(G(K, "BoxGeometry", 0.4, 0.006, 0.01), gold, 0.2, 0.016, 0);
    tilt.add(b, button, cord);
    // The tassel hangs off the corner on a spring.
    const piv = new THREE.Group(); piv.position.set(0.415, 0.012, 0);
    piv.add(mesh(G(K, "CylinderGeometry", 0.005, 0.005, 0.085, 6), gold, 0, -0.042, 0), mesh(G(K, "SphereGeometry", 0.016, 12, 8), goldM, 0, -0.088, 0),
      mesh(G(K, "CylinderGeometry", 0.014, 0.032, 0.075, 16), gold, 0, -0.13, 0));
    tilt.add(piv);
    K.dangle(piv, { dir: [0, -1, 0], len: 0.12, k: 40, damp: 3.2, grav: 0.4 });
    return group(cap, tilt);
  },
  beanie(K, o) {
    const knit = K.mat("fabric", o.color), cuffM = K.mat("fabric", shade(o.color, -0.18)), pomM = K.mat("fabric", shade(o.color, 0.6), { rough: 1 });
    const g = new THREE.Group(); g.rotation.x = -0.1;
    const cap = mesh(G(K, "SphereGeometry", 0.422, 48, 18, 0, TAU, 0, 1.06), knit); cap.scale.z = 0.86;
    const cuff = new THREE.Group(); cuff.scale.z = 0.86; cuff.position.y = 0.206;
    cuff.add(mesh(G(K, "CylinderGeometry", 0.378, 0.384, 0.085, 56, 1, true), cuffM),
      mesh(K.geo("beanie-rim", () => new THREE.TorusGeometry(0.379, 0.022, 10, 56).rotateX(Math.PI / 2)), cuffM, 0, 0.042, 0),
      mesh(K.geo("beanie-rim2", () => new THREE.TorusGeometry(0.385, 0.022, 10, 56).rotateX(Math.PI / 2)), cuffM, 0, -0.042, 0));
    // Knit ribs on the cuff.
    const rib = K.geo("beanie-rib", () => new THREE.CapsuleGeometry(0.008, 0.07, 3, 6));
    for (let i = 0; i < 28; i++) { const a = (i / 28) * TAU, m = mesh(rib, cuffM, Math.sin(a) * 0.386, 0, Math.cos(a) * 0.386); cuff.add(m); }
    const piv = new THREE.Group(); piv.position.y = 0.415;
    piv.add(mesh(G(K, "IcosahedronGeometry", 0.078, 3), pomM, 0, 0.06, 0));
    K.dangle(piv, { dir: [0, 1, 0], len: 0.06, k: 70, damp: 4 });
    g.add(cap, cuff, piv);
    return g;
  },
  "cap-forward"(K, o) { return baseballCap(K, o, false); },
  "cap-backward"(K, o) { return baseballCap(K, o, true); },
  "wizard-hat"(K, o) {
    const felt = K.mat("fabric", o.color), band = K.mat("metal", "#f2c14e", { rough: 0.3 }), starM = K.mat("glow", "#ffd86b", { i: 2.4 });
    const g = new THREE.Group(); g.rotation.set(-0.06, 0, 0.1);
    const brim = mesh(K.geo("wiz-brim", () => new THREE.LatheGeometry([[0.62, 0.06], [0.64, 0.045], [0.61, 0.018], [0.3, 0], [0.29, 0.03], [0.6, 0.065]].map(([x, y]) => new THREE.Vector2(x, y)).reverse(), 56)), felt, 0, 0.255, 0);
    brim.scale.z = 0.9;
    const H = 0.74, bend = (p) => { const h = Math.max(0, p.y / H); return v3(p.x + 0.05 * h ** 3, p.y - 0.04 * h ** 2, p.z - 0.24 * h ** 2.4); };
    const cone = mesh(K.geo("wiz-cone", () => {
      const pts = []; for (let i = 0; i <= 18; i++) { const u = i / 18; pts.push(new THREE.Vector2(Math.max(0.002, 0.315 * Math.pow(1 - u, 1.25)), u * H)); }
      const geo = new THREE.LatheGeometry(pts, 48), p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) { const q = bend(v3(p.getX(i), p.getY(i), p.getZ(i))); p.setXYZ(i, q.x, q.y, q.z); }
      geo.computeVertexNormals(); return geo;
    }), felt, 0, 0.28, 0);
    cone.scale.z = 0.92;
    const ring = mesh(K.geo("wiz-band", () => new THREE.TorusGeometry(0.3, 0.024, 10, 56).rotateX(Math.PI / 2)), band, 0, 0.3, 0); ring.scale.z = 0.92;
    g.add(brim, cone, ring);
    const starGeo = K.geo("star-sm", () => extrude(starShape(0.042, 0.018), 0.012, 0.005));
    for (const [u, ph] of [[0.22, 0.25], [0.45, -0.55], [0.12, -1.3], [0.6, 0.9]]) {
      const r = 0.315 * Math.pow(1 - u, 1.25) + 0.008, q = bend(v3(Math.sin(ph) * r, u * H, Math.cos(ph) * r));
      const s = mesh(starGeo, starM, q.x, q.y + 0.28, q.z * 0.92); s.rotation.y = ph; s.scale.setScalar(1 - u * 0.5); g.add(s);
    }
    // A little star on a string at the tip.
    const tip = bend(v3(0, H, 0)), piv = new THREE.Group(); piv.position.set(tip.x, tip.y + 0.28, tip.z * 0.92);
    piv.add(mesh(G(K, "CylinderGeometry", 0.003, 0.003, 0.05, 5), band, 0, -0.025, 0), mesh(starGeo, starM, 0, -0.07, 0));
    K.dangle(piv, { dir: [0, -1, 0], len: 0.07, k: 30, damp: 2.5, grav: 0.5 });
    g.add(piv);
    return g;
  },
  crown(K, o) {
    const gold = K.mat("metal", o.color, { rough: 0.18, side: "double" });
    const g = new THREE.Group(); g.rotation.set(-0.05, 0, 0.12);
    const band = mesh(G(K, "CylinderGeometry", 0.35, 0.338, 0.11, 56, 1, true), gold, 0, 0.28, 0); band.scale.z = 0.87;
    const rimGeo = K.geo("crown-rim", () => new THREE.TorusGeometry(0.338, 0.012, 8, 56).rotateX(Math.PI / 2));
    const rim = mesh(rimGeo, gold, 0, 0.225, 0); rim.scale.z = 0.87;
    const rimT = mesh(K.geo("crown-rim2", () => new THREE.TorusGeometry(0.35, 0.01, 8, 56).rotateX(Math.PI / 2)), gold, 0, 0.335, 0); rimT.scale.z = 0.87;
    g.add(band, rim, rimT);
    const spike = K.geo("crown-spike", () => new THREE.ConeGeometry(0.05, 0.13, 4).rotateY(Math.PI / 4)), ball = G(K, "SphereGeometry", 0.019, 14, 10);
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU, x = Math.sin(a) * 0.352, z = Math.cos(a) * 0.352 * 0.87;
      const s = mesh(spike, gold, x, 0.4, z); s.rotation.y = a; s.scale.z = 0.35; s.rotation.x = 0.12; g.add(s, mesh(ball, gold, x * 1.04, 0.475, z * 1.04));
    }
    const gems = [["#ff2a5f", 0], ["#2a7bff", 0.62], ["#21d07a", -0.62]];
    for (const [c, a] of gems) {
      const m = mesh(G(K, "OctahedronGeometry", 0.03, 0), K.mat("gem", c), Math.sin(a) * 0.36, 0.28, Math.cos(a) * 0.36 * 0.87);
      m.scale.set(1, 1.25, 0.55); m.rotation.y = a; g.add(m);
    }
    return g;
  },
  halo(K, o) {
    const g = new THREE.Group(); g.position.y = 0.12; g.rotation.x = -0.18;
    const ring = mesh(K.geo("halo", () => new THREE.TorusGeometry(0.2, 0.02, 16, 80).rotateX(Math.PI / 2)), K.mat("glow", o.color, { i: 2.8 }));
    const soft = mesh(K.geo("halo-soft", () => new THREE.TorusGeometry(0.2, 0.05, 12, 64).rotateX(Math.PI / 2)), K.mat("neon", o.color, { i: 0.35, add: true }));
    g.add(ring, soft);
    g.userData.tick = (t) => { g.position.y = 0.12 + Math.sin(t * 2.1) * 0.012; g.rotation.z = Math.sin(t * 0.9) * 0.06; };
    return g;
  },
  headphones(K, o) {
    const shell = K.mat("gloss", "#20222b", { rough: 0.3 }), pad = K.mat("fabric", "#15161c"), metal = K.mat("metal", "#b9c0cc", { rough: 0.3 });
    const glow = K.own(new THREE.MeshStandardMaterial({ color: new THREE.Color(o.color).multiplyScalar(0.3), emissive: new THREE.Color(o.color), emissiveIntensity: 2.2 }));
    const g = new THREE.Group();
    const band = mesh(K.geo("hp-band", () => new THREE.TorusGeometry(0.44, 0.024, 12, 64, Math.PI)), shell, 0, 0.0, 0);
    const cushion = mesh(K.geo("hp-pad", () => new THREE.TorusGeometry(0.432, 0.034, 12, 28, 1.0)), pad); cushion.rotation.z = Math.PI / 2 - 0.5;
    g.add(band, cushion);
    for (const s of [-1, 1]) {
      const cup = new THREE.Group(); cup.position.set(s * 0.445, -0.01, 0); cup.rotation.z = s * Math.PI / 2;
      const body = mesh(G(K, "CylinderGeometry", 0.118, 0.11, 0.07, 40), shell);
      const cush = mesh(K.geo("hp-cush", () => new THREE.TorusGeometry(0.092, 0.03, 12, 40).rotateX(Math.PI / 2)), pad, 0, s * 0.04, 0);
      const ring = mesh(K.geo("hp-ring", () => new THREE.TorusGeometry(0.084, 0.011, 10, 48).rotateX(Math.PI / 2)), glow, 0, -s * 0.037, 0);
      const cap = mesh(G(K, "CylinderGeometry", 0.06, 0.06, 0.012, 32), metal, 0, -s * 0.038, 0);
      cup.add(body, cush, ring, cap); g.add(cup);
      g.add(rod(K, metal, v3(s * 0.44, 0.04, 0), v3(s * 0.44, -0.0, 0), 0.012));
    }
    g.userData.tick = (t, c) => { glow.emissiveIntensity = c.low ? 2 : 1.8 + 0.7 * Math.sin(t * 2.4); };
    return g;
  },
  "cat-ears"(K, o) {
    const fur = K.mat("fabric", o.color), inner = K.mat("fabric", "#ff9ab8");
    const g = new THREE.Group();
    const ear = K.geo("ear", () => new THREE.ConeGeometry(0.115, 0.21, 28, 1).translate(0, 0.1, 0)), inn = K.geo("ear-in", () => new THREE.ConeGeometry(0.075, 0.15, 24, 1).translate(0, 0.075, 0));
    const ears = [];
    for (const s of [-1, 1]) {
      const e = onDome(new THREE.Group(), 0.6, s * 0.62, 0.45, 0.95);
      const flap = new THREE.Group(); e.add(flap);
      const outer = mesh(ear, fur); outer.scale.z = 0.42;
      const i = mesh(inn, inner, 0, 0.012, 0.03); i.scale.z = 0.25;
      flap.add(outer, i); g.add(e); ears.push(flap);
    }
    g.userData.tick = (t, c) => { if (c.low) return; const tw = Math.max(0, Math.sin(t * 0.7) - 0.92) * 6; ears[0].rotation.z = tw * 0.3; ears[1].rotation.z = -Math.max(0, Math.sin(t * 0.7 + 2) - 0.92) * 1.8; };
    return g;
  },
  "devil-horns"(K, o) {
    const m = K.mat("gloss", o.color, { rough: 0.15 }), tipM = K.mat("glow", "#ff3b3b", { i: 1.2 });
    const horn = K.geo("horn", () => {
      const curve = new THREE.CubicBezierCurve3(v3(0, 0, 0), v3(0.07, 0.05, 0), v3(0.1, 0.14, 0.01), v3(0.05, 0.21, 0.02));
      const geo = new THREE.TubeGeometry(curve, 24, 0.048, 16, false), p = geo.attributes.position, c = v3();
      for (let i = 0; i <= 24; i++) {
        const u = i / 24; curve.getPointAt(u, c);
        for (let j = 0; j <= 16; j++) { const k = i * 17 + j; p.setXYZ(k, c.x + (p.getX(k) - c.x) * (1 - 0.94 * u), c.y + (p.getY(k) - c.y) * (1 - 0.94 * u), c.z + (p.getZ(k) - c.z) * (1 - 0.94 * u)); }
      }
      geo.computeVertexNormals(); return geo;
    });
    const g = new THREE.Group();
    for (const s of [-1, 1]) {
      const h = onDome(new THREE.Group(), 0.56, s * 0.5, 0.3, 0.95);
      const hm = mesh(horn, m); hm.scale.x = s; h.add(hm, mesh(G(K, "SphereGeometry", 0.048, 16, 10), m));
      h.add(mesh(G(K, "SphereGeometry", 0.006, 8, 6), tipM, s * 0.05, 0.21, 0.02));
      g.add(h);
    }
    return g;
  },
  "party-hat"(K, o) {
    const tex = K.tex(`party:${o.color}`, () => canvasTex(128, 128, (c, w, h) => {
      c.fillStyle = o.color; c.fillRect(0, 0, w, h);
      c.fillStyle = "rgba(255,255,255,.92)";
      for (let i = -4; i < 8; i++) { c.beginPath(); c.moveTo(i * 32, 0); c.lineTo(i * 32 + 14, 0); c.lineTo(i * 32 + 14 + 64, h); c.lineTo(i * 32 + 64, h); c.fill(); }
      c.fillStyle = "#ffd23f"; for (let i = 0; i < 9; i++) { c.beginPath(); c.arc((i * 47) % w, (i * 71) % h, 5, 0, TAU); c.fill(); }
    }, { repeat: [3, 1] }));
    const m = K.own(new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.32, clearcoat: 1, clearcoatRoughness: 0.1, envMap: K.rig.scene.environment, envMapIntensity: 0.9, side: THREE.DoubleSide }));
    const fluff = K.mat("fabric", "#fff6e8", { rough: 1 }), pomM = K.mat("fabric", "#ffd23f", { rough: 1 });
    const g = new THREE.Group(); g.position.set(0.08, -0.04, 0.0); g.rotation.z = -0.32;
    g.add(mesh(K.geo("party-cone", () => new THREE.ConeGeometry(0.15, 0.36, 48, 1, true).translate(0, 0.18, 0)), m));
    g.add(mesh(K.geo("party-rim", () => new THREE.TorusGeometry(0.15, 0.022, 10, 40).rotateX(Math.PI / 2)), fluff, 0, 0.005, 0));
    const piv = new THREE.Group(); piv.position.y = 0.355;
    piv.add(mesh(G(K, "IcosahedronGeometry", 0.042, 2), pomM, 0, 0.03, 0));
    K.dangle(piv, { dir: [0, 1, 0], len: 0.03, k: 60, damp: 3.5 });
    g.add(piv);
    return g;
  },
  "pirate-hat"(K, o) {
    const felt = K.mat("fabric", o.color), gold = K.mat("metal", "#e8b54a", { rough: 0.3 }), bone = K.mat("plastic", "#f4efe2", { rough: 0.5 });
    const g = new THREE.Group(); g.rotation.x = -0.08;
    const crown = mesh(G(K, "SphereGeometry", 0.43, 44, 16, 0, TAU, 0, 1.02), felt); crown.scale.set(1, 1.0, 0.88);
    const brim = mesh(K.geo("pirate-brim", () => {
      const geo = new THREE.LatheGeometry([[0.3, 0.03], [0.52, 0.012], [0.52, 0], [0.3, 0]].map(([x, y]) => new THREE.Vector2(x, y)), 72);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i), ph = Math.atan2(x, z), r = Math.hypot(x, z);
        const corner = Math.pow(0.5 + 0.5 * Math.cos(3 * ph), 4), t = Math.max(0, (r - 0.3) / 0.22);
        const r2 = 0.3 + (r - 0.3) * (1 + 0.35 * corner), y2 = y + t * 0.09 * (1 - 0.5 * corner) + t * t * 0.04;
        p.setXYZ(i, Math.sin(ph) * r2, y2, Math.cos(ph) * r2);
      }
      geo.computeVertexNormals(); return geo;
    }), K.mat("plastic", o.color, { rough: 0.62, side: "double" }), 0, 0.17, 0);
    brim.scale.z = 0.9;
    const trim = mesh(K.geo("pirate-trim", () => new THREE.TorusGeometry(0.372, 0.014, 8, 56).rotateX(Math.PI / 2)), gold, 0, 0.19, 0); trim.scale.set(1, 1, 0.88);
    const emblem = new THREE.Group(); emblem.position.set(0, 0.28, 0.315); emblem.rotation.x = -0.45;
    for (const s of [-1, 1]) { const b = mesh(K.geo("bone", () => new THREE.CapsuleGeometry(0.009, 0.075, 4, 8)), bone); b.rotation.z = s * 0.8; emblem.add(b); for (const e of [-1, 1]) emblem.add(mesh(G(K, "SphereGeometry", 0.012, 10, 8), bone, e * s * 0.03, e * 0.03, 0)); }
    emblem.add(mesh(G(K, "SphereGeometry", 0.026, 16, 12), bone, 0, 0.005, 0.006));
    g.add(crown, brim, trim, emblem);
    return g;
  },
  "propeller-cap"(K) {
    const cols = ["#ff4b5c", "#ffd23f", "#3a86ff", "#2ec27e"];
    const g = new THREE.Group(); g.rotation.x = -0.06;
    const cap = new THREE.Group(); cap.scale.z = 0.87;
    cols.forEach((c, i) => cap.add(mesh(G(K, "SphereGeometry", 0.422, 14, 16, i * Math.PI / 2, Math.PI / 2, 0, 1.04), K.mat("plastic", c))));
    const brim = mesh(K.geo("cap-brim", capBrim), K.mat("plastic", "#ff4b5c"), 0, 0.2, 0); brim.scale.setScalar(0.85); brim.rotation.x = 0.1;
    const metal = K.mat("metal", "#cfd5df", { rough: 0.25 });
    const stem = mesh(G(K, "CylinderGeometry", 0.012, 0.012, 0.07, 10), metal, 0, 0.44, 0);
    const prop = new THREE.Group(); prop.position.y = 0.48;
    prop.add(mesh(G(K, "SphereGeometry", 0.022, 14, 10), K.mat("plastic", "#ffd23f")));
    for (const s of [-1, 1]) { const b = mesh(K.geo("blade", () => new THREE.CapsuleGeometry(0.022, 0.15, 4, 10).rotateZ(Math.PI / 2)), K.mat("plastic", s > 0 ? "#3a86ff" : "#ff4b5c"), s * 0.1, 0, 0); b.scale.set(1, 0.22, 1); b.rotation.x = s * 0.35; prop.add(b); }
    g.add(cap, brim, stem, prop);
    g.userData.tick = (t, c) => { prop.rotation.y += c.dt * (c.low ? 5 : 11 + (c.pose?.particles?.sparkle ?? 0) * 6); };
    return g;
  },

  // ----- Face (anchor "face": at eye level on the front surface; +z out of the face) -----
  "round-glasses"(K, o) {
    const frame = K.mat("metal", o.color, { rough: 0.25 }), lens = K.mat("glass", "#d6ecff", { opacity: 0.16 });
    const g = new THREE.Group();
    for (const s of [-1, 1]) {
      const l = new THREE.Group(); l.position.set(s * 0.128, 0.0, 0.03); l.rotation.y = s * 0.2;
      const gl = mesh(G(K, "CircleGeometry", 0.106, 40), lens); gl.renderOrder = 3;
      l.add(mesh(G(K, "TorusGeometry", 0.112, 0.011, 10, 56), frame), gl); g.add(l);
      g.add(rod(K, frame, v3(s * 0.235, 0.012, 0.0), v3(s * 0.392, 0.03, -0.2), 0.008));
    }
    g.add(mesh(K.geo("bridge", () => new THREE.TorusGeometry(0.026, 0.008, 8, 16, Math.PI)), frame, 0, 0.022, 0.05));
    return g;
  },
  "nerd-glasses"(K, o) {
    const frame = K.mat("gloss", o.color), lens = K.mat("glass", "#e8f4ff", { opacity: 0.14 }), tape = K.mat("fabric", "#f6f2e6");
    const rimGeo = K.geo("nerd-rim", () => { const s = roundedRect(0.26, 0.205, 0.055); s.holes.push(roundedRect(0.212, 0.158, 0.038, new THREE.Path())); return extrude(s, 0.02, 0.007, 2, 10); });
    const g = new THREE.Group();
    for (const s of [-1, 1]) {
      const l = new THREE.Group(); l.position.set(s * 0.135, 0.005, 0.034); l.rotation.y = s * 0.2;
      const gl = mesh(K.geo("nerd-lens", () => new THREE.ShapeGeometry(roundedRect(0.212, 0.158, 0.038), 8)), lens); gl.renderOrder = 3;
      l.add(mesh(rimGeo, frame), gl); g.add(l);
      g.add(rod(K, frame, v3(s * 0.258, 0.03, 0.0), v3(s * 0.395, 0.04, -0.2), 0.013));
    }
    g.add(mesh(G(K, "BoxGeometry", 0.05, 0.026, 0.02), frame, 0, 0.025, 0.05), mesh(G(K, "BoxGeometry", 0.026, 0.05, 0.034), tape, 0, 0.022, 0.052));
    return g;
  },
  sunglasses(K, o) {
    const lensM = K.mat("mirror", o.color, { irid: 0.75 }), frame = K.mat("gloss", "#101117", { rough: 0.18 });
    const shape = new THREE.Shape();
    shape.moveTo(-0.118, 0.062); shape.lineTo(0.112, 0.07); shape.quadraticCurveTo(0.13, 0.068, 0.122, 0.0);
    shape.quadraticCurveTo(0.11, -0.07, 0.04, -0.078); shape.quadraticCurveTo(-0.06, -0.082, -0.1, -0.045); shape.quadraticCurveTo(-0.128, -0.01, -0.118, 0.062);
    const lensGeo = K.geo("sun-lens", () => extrude(shape, 0.01, 0.005, 2, 16));
    const g = new THREE.Group();
    for (const s of [-1, 1]) {
      const l = mesh(lensGeo, lensM, s * 0.128, 0.0, 0.036); l.rotation.y = s * 0.2; l.scale.x = s; g.add(l);
      g.add(rod(K, frame, v3(s * 0.25, 0.058, 0.0), v3(s * 0.395, 0.045, -0.2), 0.011));
    }
    const bar = mesh(K.geo("sun-bar", () => { const geo = new THREE.BoxGeometry(0.52, 0.026, 0.026, 16, 1, 1), p = geo.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) - p.getX(i) ** 2 * 0.8); geo.computeVertexNormals(); return geo; }), frame, 0, 0.066, 0.045);
    g.add(bar);
    return g;
  },
  "vr-visor"(K, o) {
    const shell = K.mat("gloss", "#eef0f6", { rough: 0.22 }), strap = K.mat("fabric", "#22232b");
    const glow = K.own(new THREE.MeshStandardMaterial({ color: new THREE.Color(o.color).multiplyScalar(0.2), emissive: new THREE.Color(o.color), emissiveIntensity: 2.4, side: THREE.DoubleSide }));
    const g = new THREE.Group(); g.position.z = -0.336;
    const body = mesh(K.geo("vr-shell", () => {
      const s = new THREE.Shape(), a0 = -1.05, a1 = 1.05;
      s.absarc(0, 0, 0.398, Math.PI / 2 - a1, Math.PI / 2 - a0, false); s.absarc(0, 0, 0.34, Math.PI / 2 - a0, Math.PI / 2 - a1, true);
      return extrude(s, 0.17, 0.018, 3, 32).rotateX(Math.PI / 2);
    }), shell); body.scale.z = 0.92;
    const strip = mesh(K.geo("vr-strip", () => new THREE.CylinderGeometry(0.419, 0.419, 0.05, 48, 1, true, -0.95, 1.9)), glow, 0, 0.0, 0); strip.scale.z = 0.92;
    const band = mesh(K.geo("vr-strap", () => new THREE.TorusGeometry(0.37, 0.024, 10, 56).rotateX(Math.PI / 2)), strap, 0, 0.0, 0); band.scale.z = 0.88;
    g.add(body, strip, band);
    g.userData.tick = (t, c) => { glow.emissiveIntensity = c.low ? 2.2 : 1.9 + 0.8 * (0.5 + 0.5 * Math.sin(t * 3)); };
    return g;
  },
  monocle(K) {
    const gold = K.mat("metal", "#e9c068", { rough: 0.2 }), lens = K.mat("glass", "#f2f8ff", { opacity: 0.16 });
    const l = new THREE.Group(); l.position.set(0.128, 0.0, 0.03); l.rotation.y = 0.2;
    const gl = mesh(G(K, "CircleGeometry", 0.106, 40), lens); gl.renderOrder = 3;
    l.add(mesh(G(K, "TorusGeometry", 0.112, 0.014, 12, 56), gold), gl);
    const chain = mesh(K.geo("mono-chain", () => tube([[0.2, -0.08, 0.02], [0.26, -0.17, 0.0], [0.28, -0.27, -0.02], [0.24, -0.34, 0.02]], 0.005, { segs: 40, rad: 6 })), gold);
    return group(l, chain);
  },
  mustache(K, o) {
    const m = K.mat("gloss", o.color, { rough: 0.45 });
    const geo = K.geo("mustache", () => {
      const s = new THREE.Shape(); s.moveTo(0, 0.012);
      s.bezierCurveTo(0.03, 0.045, 0.08, 0.04, 0.115, 0.005); s.bezierCurveTo(0.13, -0.01, 0.148, 0.005, 0.142, 0.032);
      s.bezierCurveTo(0.17, 0.01, 0.155, -0.04, 0.11, -0.03); s.bezierCurveTo(0.07, -0.022, 0.03, -0.035, 0, -0.014);
      s.bezierCurveTo(-0.03, -0.035, -0.07, -0.022, -0.11, -0.03); s.bezierCurveTo(-0.155, -0.04, -0.17, 0.01, -0.142, 0.032);
      s.bezierCurveTo(-0.148, 0.005, -0.13, -0.01, -0.115, 0.005); s.bezierCurveTo(-0.08, 0.04, -0.03, 0.045, 0, 0.012);
      const g = extrude(s, 0.018, 0.012, 3, 20), p = g.attributes.position;
      for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) - p.getX(i) ** 2 * 1.5);
      g.computeVertexNormals(); return g;
    });
    const g = mesh(geo, m, 0, -0.13, 0.02); g.scale.setScalar(1.55);
    return group(g);
  },
  "headset-mic"(K, o) {
    const shell = K.mat("gloss", "#1c1d24"), foam = K.mat("fabric", "#121318"), glow = K.mat("glow", o.color, { i: 2.4 });
    const g = new THREE.Group();
    const ear = new THREE.Group(); ear.position.set(-0.41, -0.01, -0.336); ear.rotation.z = Math.PI / 2;
    ear.add(mesh(G(K, "CylinderGeometry", 0.08, 0.075, 0.05, 32), shell), mesh(K.geo("mic-ring", () => new THREE.TorusGeometry(0.062, 0.009, 8, 40).rotateX(Math.PI / 2)), glow, 0, 0.026, 0));
    const boom = mesh(K.geo("mic-boom", () => tube([[-0.43, -0.05, -0.31], [-0.4, -0.13, -0.16], [-0.3, -0.18, -0.02], [-0.16, -0.18, 0.035], [-0.085, -0.17, 0.05]], 0.008, { segs: 40, rad: 6 })), shell);
    const mic = mesh(K.geo("mic-head", () => new THREE.CapsuleGeometry(0.02, 0.035, 6, 12).rotateZ(Math.PI / 2)), foam, -0.07, -0.17, 0.05);
    g.add(ear, boom, mic, mesh(G(K, "SphereGeometry", 0.007, 8, 6), glow, -0.11, -0.163, 0.062));
    return g;
  },

  // ----- Held items (anchors at the arms' tips; upright() makes them stand straight at rest) -----
  book(K, o) {
    const cover = K.mat("plastic", o.color, { rough: 0.5 }), pages = K.mat("fabric", "#f4ecd6"), gold = K.mat("metal", "#f0c25a", { rough: 0.3 });
    const g = upright(new THREE.Group(), -1), b = new THREE.Group(); b.position.set(0.02, 0.05, 0.07); b.rotation.set(-0.08, 0.38, 0.05); g.add(b);
    const cv = G(K, "BoxGeometry", 0.2, 0.27, 0.012);
    b.add(mesh(cv, cover, 0, 0, 0.025), mesh(cv, cover, 0, 0, -0.025), mesh(G(K, "BoxGeometry", 0.188, 0.256, 0.038), pages, 0.006, 0, 0), mesh(G(K, "BoxGeometry", 0.016, 0.27, 0.062), cover, -0.098, 0, 0));
    b.add(mesh(G(K, "BoxGeometry", 0.12, 0.016, 0.004), gold, 0.01, 0.07, 0.032), mesh(G(K, "BoxGeometry", 0.08, 0.01, 0.004), gold, 0.01, 0.045, 0.032), mesh(K.geo("star-sm", () => extrude(starShape(0.042, 0.018), 0.012, 0.005)), gold, 0.01, -0.03, 0.032));
    return g;
  },
  pencil(K) {
    const g = upright(new THREE.Group(), 1), p = new THREE.Group(); p.rotation.z = -0.4; p.position.set(0, 0.0, 0.03); g.add(p);
    p.add(mesh(G(K, "CylinderGeometry", 0.02, 0.02, 0.22, 6), K.mat("plastic", "#ffc21a", { rough: 0.4, flat: true }), 0, 0.04, 0),
      mesh(G(K, "ConeGeometry", 0.02, 0.05, 6), K.mat("wood", "#e9c08f", { flat: true }), 0, 0.175, 0),
      mesh(G(K, "ConeGeometry", 0.0068, 0.017, 8), K.mat("gloss", "#2b2b30"), 0, 0.192, 0),
      mesh(G(K, "CylinderGeometry", 0.021, 0.021, 0.03, 16), K.mat("metal", "#cfd4dc", { rough: 0.3 }), 0, -0.085, 0),
      mesh(G(K, "CapsuleGeometry", 0.02, 0.02, 4, 16), K.mat("rubber", "#ff8fa8"), 0, -0.11, 0));
    return g;
  },
  laptop(K) {
    const alu = K.mat("metal", "#a9b1c2", { rough: 0.38 }), keys = K.mat("rubber", "#1e2129"), pad = K.mat("plastic", "#8d95a6", { rough: 0.4 });
    const tex = K.tex("laptop-code", () => canvasTex(256, 192, (c, w, h) => {
      c.fillStyle = "#0b0f17"; c.fillRect(0, 0, w, h);
      const cols = ["#7cff6b", "#5ad1ff", "#ff7ad9", "#ffd166", "#c3c8d4", "#9b7bff"]; let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
      for (let y = 8; y < h; y += 12) { let x = 8 + Math.floor(rnd() * 4) * 12; while (x < w - 20) { const len = 10 + rnd() * 46; c.fillStyle = cols[Math.floor(rnd() * cols.length)]; c.globalAlpha = 0.85; c.fillRect(x, y, Math.min(len, w - 8 - x), 5); x += len + 7; if (rnd() < 0.25) break; } }
      c.globalAlpha = 1;
    }, { repeat: [1, 1] }));
    const screenM = K.own(new THREE.MeshBasicMaterial({ map: tex, color: new THREE.Color(1.5, 1.5, 1.5) }));
    const g = upright(new THREE.Group(), 1), l = new THREE.Group(); l.position.set(-0.13, 0.0, 0.14); l.rotation.set(0.2, -0.45, 0); g.add(l);
    l.add(mesh(G(K, "BoxGeometry", 0.3, 0.014, 0.2), alu));
    const kb = mesh(G(K, "PlaneGeometry", 0.26, 0.1), keys, 0, 0.0075, -0.025); kb.rotation.x = -Math.PI / 2;
    const tp = mesh(G(K, "PlaneGeometry", 0.08, 0.05), pad, 0, 0.0076, 0.06); tp.rotation.x = -Math.PI / 2;
    const lid = new THREE.Group(); lid.position.set(0, 0.007, -0.1); lid.rotation.x = -0.28;
    const screen = mesh(G(K, "PlaneGeometry", 0.27, 0.172), screenM, 0, 0.1, 0.0068);
    lid.add(mesh(G(K, "BoxGeometry", 0.3, 0.2, 0.012), alu, 0, 0.1, 0), screen);
    l.add(kb, tp, lid);
    g.userData.tick = (t, c) => { if (!c.low) tex.offset.y = -((t * 0.04) % 1); };
    return g;
  },
  controller(K, o) {
    const shell = K.mat("gloss", o.color, { rough: 0.25 }), rub = K.mat("rubber", "#15161c"), led = K.mat("glow", "#5ad1ff", { i: 2.2 });
    const shape = new THREE.Shape();
    shape.moveTo(-0.07, 0.05); shape.lineTo(0.07, 0.05); shape.bezierCurveTo(0.12, 0.055, 0.15, 0.02, 0.16, -0.03);
    shape.bezierCurveTo(0.17, -0.075, 0.15, -0.1, 0.12, -0.095); shape.bezierCurveTo(0.095, -0.09, 0.08, -0.055, 0.05, -0.045); shape.lineTo(-0.05, -0.045);
    shape.bezierCurveTo(-0.08, -0.055, -0.095, -0.09, -0.12, -0.095); shape.bezierCurveTo(-0.15, -0.1, -0.17, -0.075, -0.16, -0.03); shape.bezierCurveTo(-0.15, 0.02, -0.12, 0.055, -0.07, 0.05);
    const g = upright(new THREE.Group(), 1), c = new THREE.Group(); c.position.set(-0.13, 0.02, 0.13); c.rotation.set(-0.55, -0.3, 0.05); c.scale.setScalar(1.1); g.add(c);
    c.add(mesh(K.geo("ctrl-body", () => extrude(shape, 0.035, 0.016, 4, 18)), shell));
    const f = 0.035;
    for (const [x, y] of [[-0.05, -0.012], [0.035, -0.032]]) {
      const st = mesh(G(K, "CylinderGeometry", 0.016, 0.02, 0.02, 20), rub, x, y, f); st.rotation.x = Math.PI / 2; c.add(st);
      const cap = mesh(G(K, "SphereGeometry", 0.02, 16, 10, 0, TAU, 0, 1.2), rub, x, y, f + 0.004); cap.rotation.x = Math.PI / 2; c.add(cap);
    }
    c.add(mesh(G(K, "BoxGeometry", 0.046, 0.014, 0.012), rub, -0.098, 0.014, f), mesh(G(K, "BoxGeometry", 0.014, 0.046, 0.012), rub, -0.098, 0.014, f));
    [["#2ee6c5", 0, 0.022], ["#ff6b6b", 0.022, 0], ["#ffd166", 0, -0.022], ["#9b7bff", -0.022, 0]].forEach(([col, dx, dy]) => c.add(mesh(G(K, "SphereGeometry", 0.011, 14, 10), K.mat("glow", col, { i: 0.7 }), 0.098 + dx, 0.014 + dy, f)));
    c.add(mesh(G(K, "BoxGeometry", 0.06, 0.008, 0.02), led, 0, 0.066, 0));
    return g;
  },
  mug(K, o) {
    const cer = K.mat("gloss", o.color, { rough: 0.22, side: "double" }), coffee = K.mat("gloss", "#3d2416", { rough: 0.12 }), band = K.mat("plastic", "#ff3d5a", { rough: 0.3 });
    const g = upright(new THREE.Group(), 1), m = new THREE.Group(); m.position.set(-0.075, -0.075, 0.05); m.rotation.y = -0.5; g.add(m);
    m.add(mesh(K.geo("mug", () => new THREE.LatheGeometry([[0, 0.016], [0.056, 0.016], [0.057, 0.12], [0.06, 0.123], [0.066, 0.12], [0.066, 0.006], [0.06, 0], [0, 0]].map(([x, y]) => new THREE.Vector2(x, y)), 40)), cer));
    m.add(mesh(K.geo("mug-band", () => new THREE.CylinderGeometry(0.0668, 0.0668, 0.018, 40, 1, true)), band, 0, 0.085, 0));
    const h = mesh(K.geo("mug-handle", () => new THREE.TorusGeometry(0.034, 0.011, 10, 24, Math.PI * 1.2).rotateZ(-Math.PI * 0.6)), cer, 0.066, 0.06, 0); m.add(h);
    const c = mesh(G(K, "CircleGeometry", 0.056, 32), coffee, 0, 0.104, 0); c.rotation.x = -Math.PI / 2; m.add(c);
    // Steam: soft puffs rising and fading.
    const N = 14, steam = points(N, K.own(puffMaterial()));
    steam.position.set(0, 0.11, 0); m.add(steam);
    const pos = steam.geometry.attributes.position, al = steam.geometry.attributes.alpha, sz = steam.geometry.attributes.size;
    g.userData.tick = (t, ctx) => {
      steam.material.uniforms.uPx.value = ctx.px;
      for (let i = 0; i < N; i++) {
        const life = (t * 0.32 + i / N) % 1;
        pos.setXYZ(i, Math.sin(life * 7 + i * 1.7) * 0.022 * (0.3 + life), life * 0.24, Math.cos(life * 5 + i) * 0.012);
        al.setX(i, Math.sin(Math.PI * life) * 0.32); sz.setX(i, 0.035 + life * 0.06);
      }
      pos.needsUpdate = al.needsUpdate = sz.needsUpdate = true;
    };
    return g;
  },
  "glow-stick"(K, o) {
    const hilt = K.mat("metal", "#c9ced8", { rough: 0.28 }), grip = K.mat("rubber", "#1a1b22");
    const core = K.mat("neon", `#${new THREE.Color(o.color).lerp(new THREE.Color(1, 1, 1), 0.75).getHexString()}`, { i: 2.2 }), aura = K.mat("neon", o.color, { i: 1.1, add: true, opacity: 0.85 });
    const g = upright(new THREE.Group(), 1), s = new THREE.Group(); s.rotation.set(0.25, 0, -0.3); s.position.z = 0.03; g.add(s);
    s.add(mesh(G(K, "CylinderGeometry", 0.02, 0.023, 0.12, 20), hilt), mesh(G(K, "CylinderGeometry", 0.027, 0.022, 0.02, 20), hilt, 0, 0.07, 0));
    for (const y of [-0.035, -0.012, 0.011, 0.034]) s.add(mesh(K.geo("grip-ring", () => new THREE.TorusGeometry(0.022, 0.0055, 6, 20).rotateX(Math.PI / 2)), grip, 0, y, 0));
    const blade = new THREE.Group(); blade.position.y = 0.29; s.add(blade);
    blade.add(mesh(G(K, "CapsuleGeometry", 0.012, 0.4, 6, 12), core), mesh(G(K, "CapsuleGeometry", 0.026, 0.41, 6, 16), aura));
    g.userData.tick = (t, c) => { if (c.low) return; const f = 1 + Math.sin(t * 47) * 0.03 + Math.sin(t * 13) * 0.02; blade.scale.set(f, 1, f); };
    return g;
  },
  flag(K, o) {
    const pole = K.mat("metal", "#e8ecf2", { rough: 0.25 }), ball = K.mat("metal", "#f2c14e", { rough: 0.25 });
    const tex = K.tex(`flag:${o.color}`, () => canvasTex(128, 84, (c, w, h) => {
      c.fillStyle = o.color; c.fillRect(0, 0, w, h);
      c.fillStyle = "rgba(255,255,255,.95)"; c.save(); c.translate(w * 0.5, h * 0.5);
      c.beginPath(); for (let i = 0; i <= 10; i++) { const a = (i / 10) * TAU, r = i % 2 ? 9 : 22; c.lineTo(Math.sin(a) * r, -Math.cos(a) * r); } c.fill(); c.restore();
      c.fillStyle = "rgba(255,255,255,.35)"; c.fillRect(0, h - 10, w, 4); c.fillRect(0, 6, w, 4);
    }));
    const cloth = K.own(new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.85, sheen: 1, sheenRoughness: 0.5, sheenColor: new THREE.Color(1, 1, 1), side: THREE.DoubleSide, envMap: K.rig.scene.environment, envMapIntensity: 0.4 }));
    const W = 0.26, H = 0.17, geo = K.own(new THREE.PlaneGeometry(W, H, 14, 7)); geo.translate(W / 2, 0, 0);
    const base = Float32Array.from(geo.attributes.position.array);
    const g = upright(new THREE.Group(), 1), f = new THREE.Group(); f.position.z = 0.03; f.rotation.y = -0.35; g.add(f);
    f.add(mesh(G(K, "CylinderGeometry", 0.008, 0.008, 0.52, 10), pole, 0, 0.14, 0), mesh(G(K, "SphereGeometry", 0.017, 14, 10), ball, 0, 0.405, 0));
    const c = mesh(geo, cloth, 0.006, 0.31, 0); f.add(c);
    const wave = (t) => {
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const x = base[i * 3], y = base[i * 3 + 1], k = x / W;
        p.setXYZ(i, x - k * k * 0.01, y - k * k * 0.012, Math.sin(x * 22 - t * 7) * 0.02 * k + Math.sin(x * 9 - t * 3.1 + y * 6) * 0.01 * k);
      }
      p.needsUpdate = true; geo.computeVertexNormals();
    };
    wave(0.3);
    g.userData.tick = (t, ctx) => { if (!ctx.low) wave(t); };
    return g;
  },
  trophy(K) {
    const gold = K.mat("metal", "#ffcf4a", { rough: 0.16, side: "double" }), base = K.mat("gloss", "#2a2232"), star = K.mat("glow", "#fff1b8", { i: 1.6 });
    const g = upright(new THREE.Group(), 1), tr = new THREE.Group(); tr.position.set(-0.04, 0.03, 0.05); tr.scale.setScalar(1.15); g.add(tr);
    tr.add(mesh(K.geo("trophy", () => new THREE.LatheGeometry([[0, 0], [0.05, 0], [0.05, 0.016], [0.03, 0.022], [0.016, 0.034], [0.012, 0.068], [0.02, 0.082], [0.058, 0.098], [0.074, 0.14], [0.08, 0.186], [0.076, 0.19], [0.068, 0.15], [0.05, 0.112], [0, 0.104]].map(([x, y]) => new THREE.Vector2(x, y)), 40)), gold, 0, 0.0, 0));
    for (const s of [-1, 1]) { const h = mesh(K.geo("trophy-h", () => new THREE.TorusGeometry(0.03, 0.007, 8, 20, Math.PI)), gold, s * 0.076, 0.15, 0); h.rotation.z = -s * Math.PI / 2; tr.add(h); }
    tr.add(mesh(G(K, "BoxGeometry", 0.11, 0.036, 0.08), base, 0, -0.018, 0), mesh(G(K, "BoxGeometry", 0.05, 0.014, 0.004), gold, 0, -0.018, 0.041));
    tr.add(mesh(K.geo("star-sm", () => extrude(starShape(0.042, 0.018), 0.012, 0.005)), star, 0, 0.148, 0.074));
    return g;
  },

  // ----- Neck (anchor at y -0.19, around the body) & back (anchor on the back's surface) -----
  scarf(K, o) {
    const knitTex = K.tex("knit", () => canvasTex(64, 16, (c, w, h) => { c.fillStyle = "#fff"; c.fillRect(0, 0, w, h); c.fillStyle = "rgba(0,0,0,.13)"; for (let x = 0; x < w; x += 4) c.fillRect(x, 0, 1.5, h); }, { repeat: [24, 2] }));
    const knit = K.own(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(o.color), map: knitTex, roughness: 0.9, sheen: 1, sheenRoughness: 0.45, sheenColor: new THREE.Color(o.color).lerp(new THREE.Color(1, 1, 1), 0.5), envMap: K.rig.scene.environment, envMapIntensity: 0.4 }));
    const stripe = K.mat("fabric", shade(o.color, 0.75));
    const g = new THREE.Group();
    const wrap = mesh(K.geo("scarf-wrap", () => new THREE.TorusGeometry(0.437, 0.052, 16, 72).rotateX(Math.PI / 2)), knit); wrap.scale.z = 0.86; g.add(wrap);
    const knot = mesh(G(K, "SphereGeometry", 0.058, 20, 14), knit, 0.19, -0.01, 0.37); knot.scale.set(1, 0.85, 0.7); g.add(knot);
    const seg1 = K.geo("scarf-tail", () => new THREE.BoxGeometry(0.078, 0.13, 0.024, 1, 4, 1).translate(0, -0.065, 0)), seg2 = K.geo("scarf-tail2", () => new THREE.BoxGeometry(0.072, 0.1, 0.022, 1, 3, 1).translate(0, -0.05, 0));
    const fringe = K.geo("scarf-fringe", () => new THREE.BoxGeometry(0.074, 0.016, 0.026).translate(0, -0.1, 0));
    for (const [x, z, rz] of [[0.2, 0.39, 0.12], [0.15, 0.405, -0.1]]) {
      const p1 = new THREE.Group(); p1.position.set(x, -0.035, z); p1.rotation.z = rz;
      const p2 = new THREE.Group(); p2.position.y = -0.13;
      p1.add(mesh(seg1, knit), p2); p2.add(mesh(seg2, knit), mesh(fringe, stripe));
      g.add(p1);
      K.dangle(p1, { dir: [0, -1, 0], len: 0.13, k: 32, damp: 4.5, grav: 0.5 });
      K.dangle(p2, { dir: [0, -1, 0], len: 0.1, k: 28, damp: 4, grav: 0.5 });
    }
    return g;
  },
  "bow-tie"(K, o) {
    const satin = K.own(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(o.color), roughness: 0.32, sheen: 1, sheenRoughness: 0.3, sheenColor: new THREE.Color(o.color).lerp(new THREE.Color(1, 1, 1), 0.6), clearcoat: 0.6, envMap: K.rig.scene.environment, envMapIntensity: 1 }));
    const wing = K.geo("bow-wing", () => {
      const s = new THREE.Shape(); s.moveTo(0.012, 0.014); s.quadraticCurveTo(0.05, 0.055, 0.088, 0.048); s.quadraticCurveTo(0.104, 0, 0.088, -0.048); s.quadraticCurveTo(0.05, -0.055, 0.012, -0.014);
      const g = extrude(s, 0.022, 0.01, 3, 16), p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) - p.getX(i) ** 2 * 2.2); g.computeVertexNormals(); return g;
    });
    const g = new THREE.Group(); g.position.set(0, 0.005, 0.372); g.rotation.x = -0.18;
    for (const s of [-1, 1]) { const w = mesh(wing, satin); w.scale.x = s; g.add(w); }
    const knot = mesh(G(K, "SphereGeometry", 0.024, 16, 12), satin, 0, 0, 0.006); knot.scale.set(0.9, 1.15, 0.8); g.add(knot);
    return g;
  },
  cape(K, o) {
    const cloth = K.own(new THREE.MeshPhysicalMaterial({ color: new THREE.Color(o.color), roughness: 0.6, sheen: 1, sheenRoughness: 0.35, sheenColor: new THREE.Color(o.color).lerp(new THREE.Color(1, 1, 1), 0.45), side: THREE.DoubleSide, envMap: K.rig.scene.environment, envMapIntensity: 0.6 }));
    const gold = K.mat("metal", "#f2c14e", { rough: 0.25 });
    const NX = 12, NY = 14, geo = K.own(new THREE.PlaneGeometry(1, 1, NX, NY)), p = geo.attributes.position;
    const uv = []; for (let i = 0; i < p.count; i++) uv.push([p.getX(i) + 0.5, 0.5 - p.getY(i)]); // u 0..1 across, v 0 (top) → 1 (bottom)
    const c = mesh(geo, cloth, 0, 0.02, 0.34); // root space
    let flow = { x: 0, y: 0, vx: 0, vy: 0 }, lastRoot = null;
    const drape = (t, sway, fx, fy) => {
      for (let i = 0; i < p.count; i++) {
        const [u, v] = uv[i], y = 0.1 - v * 0.6, w = Math.pow(v, 1.5), x = (u - 0.5) * 0.74 * (1 + v * 0.35);
        const r = bodyR(y) + 0.04, xc = THREE.MathUtils.clamp(x, -r * 0.98, r * 0.98);
        const z = -Math.sqrt(Math.max(0, r * r - xc * xc)) * 0.84;
        const out = w * (0.05 + sway * (0.025 * Math.sin(t * 1.6 + u * 4) + 0.012 * Math.sin(t * 2.7 + u * 9 + v * 3)) + Math.max(0, fy) * 0.6);
        const fold = Math.sin(u * Math.PI * 6) * 0.016 * (0.25 + v); // soft vertical folds, deeper towards the hem
        p.setXYZ(i, xc + w * fx * 0.6, y - w * Math.max(0, -fy) * 0.05, z - out - fold - 0.016 * (0.25 + v));
      }
      p.needsUpdate = true; geo.computeVertexNormals();
    };
    drape(0, 0, 0, 0);
    const g = group(c, mesh(G(K, "SphereGeometry", 0.022, 14, 10), gold, -0.33, 0.01, 0.34 + 0.2), mesh(G(K, "SphereGeometry", 0.022, 14, 10), gold, 0.33, 0.01, 0.34 + 0.2));
    g.userData.tick = (t, ctx) => {
      if (ctx.low) { if (!g.userData.still) { drape(0, 0, 0, 0); g.userData.still = true; } return; }
      g.userData.still = false;
      // The cloth's lag: a spring towards the trail of the movement (the hem's drag + the body's own motion).
      const rp = ctx.root.position, dt = Math.max(1e-3, ctx.dt);
      const vx = lastRoot ? (rp.x - lastRoot.x) / dt : 0, vy = lastRoot ? (rp.y - lastRoot.y) / dt : 0; lastRoot = { x: rp.x, y: rp.y };
      const tx = -ctx.drag.x * 3 - vx * 0.12, ty = -ctx.drag.y * 3 - vy * 0.12 + Math.abs(vx) * 0.08;
      flow.vx += ((tx - flow.x) * 30 - flow.vx * 6) * dt; flow.vy += ((ty - flow.y) * 30 - flow.vy * 6) * dt;
      flow.x += flow.vx * dt; flow.y += flow.vy * dt;
      drape(t, 1, THREE.MathUtils.clamp(flow.x, -0.3, 0.3), THREE.MathUtils.clamp(flow.y, -0.3, 0.3));
    };
    return g;
  },
  backpack(K, o) {
    const nylon = K.mat("plastic", o.color, { rough: 0.55 }), dark = K.mat("plastic", shade(o.color, -0.3), { rough: 0.6 }), metal = K.mat("metal", "#d7dce4", { rough: 0.3 }), charm = K.mat("glow", "#ffd86b", { i: 1.8 });
    const g = new THREE.Group(); g.position.set(0, -0.07, 0);
    g.add(mesh(K.geo("pack", () => extrude(roundedRect(0.3, 0.34, 0.08), 0.12, 0.035, 3, 10)), nylon, 0, 0, -0.1));
    g.add(mesh(K.geo("pack-pocket", () => extrude(roundedRect(0.22, 0.14, 0.045), 0.04, 0.016, 2, 8)), dark, 0, -0.07, -0.19));
    g.add(mesh(G(K, "BoxGeometry", 0.19, 0.006, 0.006), metal, 0, -0.003, -0.215));
    const handle = mesh(K.geo("pack-handle", () => new THREE.TorusGeometry(0.04, 0.009, 8, 16, Math.PI)), dark, 0, 0.17, -0.1); g.add(handle);
    for (const s of [-1, 1]) g.add(mesh(K.geo("pack-strap", () => new THREE.TorusGeometry(0.07, 0.014, 8, 20, Math.PI * 0.7).rotateY(Math.PI / 2)), dark, s * 0.1, 0.13, -0.02));
    // A charm on the zipper, on a spring.
    const piv = new THREE.Group(); piv.position.set(0.09, -0.003, -0.22);
    piv.add(mesh(G(K, "TorusGeometry", 0.012, 0.003, 6, 14), metal, 0, -0.014, 0), mesh(K.geo("star-sm", () => extrude(starShape(0.042, 0.018), 0.012, 0.005)), charm, 0, -0.05, 0));
    K.dangle(piv, { dir: [0, -1, 0], len: 0.05, k: 40, damp: 2.5, grav: 0.6 });
    g.add(piv);
    return g;
  },
  wings(K, o) {
    const m = K.mat("ghostly", o.color);
    const geo = K.geo("wing", () => {
      const s = new THREE.Shape(); s.moveTo(0, 0);
      s.bezierCurveTo(0.06, 0.12, 0.2, 0.22, 0.33, 0.18); s.bezierCurveTo(0.31, 0.12, 0.28, 0.08, 0.26, 0.065);
      s.quadraticCurveTo(0.25, 0.0, 0.2, 0.02); s.quadraticCurveTo(0.18, -0.045, 0.13, -0.012); s.quadraticCurveTo(0.1, -0.065, 0.055, -0.03); s.quadraticCurveTo(0.03, -0.045, 0, 0);
      return extrude(s, 0.012, 0.008, 2, 14);
    });
    const g = new THREE.Group(), pivs = [];
    for (const s of [-1, 1]) {
      const piv = new THREE.Group(); piv.position.set(s * 0.12, 0.05, -0.02);
      const w = mesh(geo, m); w.scale.set(s * 1.55, 1.55, 1.55); w.rotation.z = s * 0.12; w.renderOrder = 3;
      piv.add(w); g.add(piv); pivs.push([piv, s]);
    }
    const flap = (t, a) => { for (const [p, s] of pivs) p.rotation.y = s * (0.22 + a * Math.sin(t * 2.3)); };
    flap(0, 0);
    g.userData.tick = (t, c) => flap(t, c.low ? 0 : 0.26);
    return g;
  },

  // ----- Feet (anchor at the hem) -----
  "hover-ring"(K, o) {
    const glow = K.own(new THREE.MeshStandardMaterial({ color: new THREE.Color(o.color).multiplyScalar(0.25), emissive: new THREE.Color(o.color), emissiveIntensity: 2.4 }));
    const g = new THREE.Group(); g.position.y = -0.09;
    const ring = mesh(K.geo("hover", () => new THREE.TorusGeometry(0.36, 0.017, 12, 96).rotateX(Math.PI / 2)), glow); ring.scale.z = 0.86;
    const inner = mesh(K.geo("hover2", () => new THREE.TorusGeometry(0.25, 0.008, 8, 72).rotateX(Math.PI / 2)), glow, 0, -0.012, 0); inner.scale.z = 0.86;
    const disc = mesh(K.geo("hover-disc", () => new THREE.CircleGeometry(0.36, 48).rotateX(-Math.PI / 2)), K.mat("neon", o.color, { i: 0.25, add: true, opacity: 0.6 }), 0, -0.004, 0); disc.scale.z = 0.86;
    g.add(ring, inner, disc);
    g.userData.tick = (t, c) => { glow.emissiveIntensity = c.low ? 2.2 : 1.8 + Math.sin(t * 3.2) * 0.7; g.position.y = -0.09 + Math.sin(t * 2) * 0.008; };
    return g;
  },
  skateboard(K, o) {
    const deck = K.mat("gloss", o.color, { rough: 0.25 }), grip = K.mat("rubber", "#1b1b20"), metal = K.mat("metal", "#cfd5df", { rough: 0.3 }), wheel = K.mat("glow", "#7cf7ff", { i: 1.2 });
    const bend = (geo) => { const p = geo.attributes.position; for (let i = 0; i < p.count; i++) { const x = Math.abs(p.getX(i)); if (x > 0.21) p.setY(i, p.getY(i) + ((x - 0.21) / 0.1) ** 2 * 0.04); } geo.computeVertexNormals(); return geo; };
    const g = new THREE.Group(); g.position.y = -0.13; g.rotation.y = 0.25;
    g.add(mesh(K.geo("deck", () => bend(extrude(roundedRect(0.62, 0.17, 0.08), 0.016, 0.006, 2, 12).rotateX(Math.PI / 2))), deck));
    g.add(mesh(K.geo("deck-grip", () => bend(new THREE.ShapeGeometry(roundedRect(0.6, 0.155, 0.075), 12).rotateX(-Math.PI / 2).translate(0, 0.0145, 0))), grip));
    for (const s of [-1, 1]) {
      g.add(mesh(G(K, "BoxGeometry", 0.04, 0.02, 0.13), metal, s * 0.2, -0.022, 0));
      for (const z of [-1, 1]) { const w = mesh(G(K, "CylinderGeometry", 0.026, 0.026, 0.022, 18), wheel, s * 0.2, -0.042, z * 0.068); w.rotation.x = Math.PI / 2; g.add(w); }
    }
    return g;
  },

  // ----- Orbit & effects (anchor "orbit": around the ghost, following it but not its spins) -----
  "code-brackets"(K, o) {
    const m = K.mat("neon", o.color, { i: 2.2 });
    const brace = K.geo("brace", () => tube([[0.03, 0.06, 0], [0.008, 0.055, 0], [0.002, 0.035, 0], [0.002, 0.014, 0], [-0.02, 0, 0], [0.002, -0.014, 0], [0.002, -0.035, 0], [0.008, -0.055, 0], [0.03, -0.06, 0]], 0.0075, { segs: 64, rad: 8 }));
    const lt = K.geo("lt", () => tube([[0.028, 0.04, 0], [-0.022, 0, 0], [0.028, -0.04, 0]], 0.0075, { segs: 16, rad: 8, line: true }));
    const sl = K.geo("slash", () => tube([[0.014, 0.05, 0], [-0.014, -0.05, 0]], 0.0075, { segs: 4, rad: 8, line: true }));
    const glyphs = [];
    const open = group(mesh(brace, m)), close = group(mesh(brace, m)); close.children[0].scale.x = -1;
    const tag = group(mesh(lt, m, -0.05, 0, 0), mesh(sl, m), mesh(lt, m, 0.05, 0, 0)); tag.children[2].scale.x = -1;
    const g = group(open, close, tag); glyphs.push(open, close, tag);
    g.userData.tick = (t, c) => glyphs.forEach((q, i) => {
      const a = t * 0.6 + (i * TAU) / 3; q.position.set(Math.sin(a) * 0.62, 0.08 + Math.sin(t * 1.3 + i * 2) * 0.04, Math.cos(a) * 0.42);
      q.quaternion.copy(c.camera.quaternion); q.scale.setScalar(1.15);
    });
    return g;
  },
  planets(K) {
    const banded = K.tex("planet-bands", () => canvasTex(64, 32, (c, w, h) => { const cols = ["#ffcf8a", "#e8a25a", "#ffe2b5", "#c98544", "#f7c27a"]; for (let y = 0; y < h; y += 4) { c.fillStyle = cols[(y / 4) % cols.length]; c.fillRect(0, y, w, 4); } }));
    const sphere = G(K, "SphereGeometry", 1, 28, 18);
    const gas = K.own(new THREE.MeshStandardMaterial({ map: banded, roughness: 0.7, emissive: new THREE.Color("#ffb347"), emissiveIntensity: 0.25 }));
    const ringM = K.mat("plastic", "#ffe0b0", { side: "double", rough: 0.6 });
    const defs = [{ r: 0.045, m: gas, R: 0.6, sp: 0.5, tilt: 0.3, ring: true }, { r: 0.03, m: K.mat("glow", "#4dd2ff", { i: 0.5 }), R: 0.5, sp: 0.85, tilt: -0.25 }, { r: 0.036, m: K.mat("glow", "#b388ff", { i: 0.45 }), R: 0.7, sp: 0.36, tilt: 0.15 }];
    const ps = defs.map((d, i) => {
      const p = mesh(sphere, d.m); p.scale.setScalar(d.r);
      const holder = group(p);
      if (d.ring) { const r = mesh(K.geo("planet-ring", () => new THREE.RingGeometry(1.45, 2.1, 48).rotateX(-Math.PI / 2)), ringM); r.scale.setScalar(d.r); r.rotation.set(0.45, 0, 0.2); holder.add(r); }
      return { holder, p, d, ph: i * 2.1 };
    });
    const g = group(...ps.map((x) => x.holder));
    g.userData.tick = (t) => ps.forEach(({ holder, p, d, ph }) => {
      const a = t * d.sp + ph; holder.position.set(Math.sin(a) * d.R, 0.08 + Math.cos(a) * d.R * Math.sin(d.tilt), Math.cos(a) * d.R * 0.7); p.rotation.y = t * 0.8;
    });
    return g;
  },
  "sparkle-aura"(K, o) {
    const n = K.rig.quality === "high" ? 46 : 30, pts = points(n, K.own(puffMaterial({ additive: true, star: true })));
    const pos = pts.geometry.attributes.position, col = pts.geometry.attributes.color, sz = pts.geometry.attributes.size;
    const a = new THREE.Color(o.color), b = new THREE.Color(1, 1, 1);
    for (let i = 0; i < n; i++) {
      const th = Math.random() * TAU, y = -0.35 + Math.random() * 0.95, r = 0.5 + Math.random() * 0.2;
      pos.setXYZ(i, Math.sin(th) * r, y, Math.cos(th) * r * 0.8); const c = i % 3 ? a : b; col.setXYZ(i, c.r, c.g, c.b); sz.setX(i, 0.02 + Math.random() * 0.03);
    }
    const g = group(pts);
    g.userData.tick = (t, c) => { pts.material.uniforms.uPx.value = c.px; pts.material.uniforms.uTime.value = t; pts.rotation.y = t * 0.15; };
    return g;
  },
  "music-notes"(K, o) {
    const m = K.mat("glow", o.color, { i: 2.2 });
    const head = K.geo("note-head", () => new THREE.SphereGeometry(0.022, 16, 12).scale(1.3, 1, 0.6).rotateZ(0.4)), stem = G(K, "BoxGeometry", 0.007, 0.075, 0.007);
    const flagG = K.geo("note-flag", () => tube([[0.026, 0.075, 0], [0.04, 0.06, 0], [0.05, 0.04, 0], [0.045, 0.02, 0]], 0.0055, { segs: 16, rad: 6 }));
    const eighth = () => group(mesh(head, m), mesh(stem, m, 0.026, 0.038, 0), mesh(flagG, m));
    const beamed = () => group(mesh(head, m), mesh(stem, m, 0.026, 0.038, 0), mesh(head, m, 0.06, 0.012, 0), mesh(stem, m, 0.086, 0.05, 0), mesh(G(K, "BoxGeometry", 0.066, 0.012, 0.008), m, 0.056, 0.08, 0));
    const notes = [eighth(), beamed(), eighth()];
    const g = group(...notes);
    g.userData.tick = (t, c) => {
      g.visible = !!(c.music || c.preview);
      notes.forEach((q, i) => {
        const life = (t * 0.22 + i / 3) % 1, a = i * 2.1 + t * 0.7;
        q.position.set(Math.sin(a) * 0.56, -0.12 + life * 0.62, Math.cos(a) * 0.4); q.quaternion.copy(c.camera.quaternion);
        q.rotateZ(Math.sin(t * 3 + i) * 0.2); q.scale.setScalar(Math.max(0.001, Math.sin(Math.PI * life) * 1.25));
      });
    };
    return g;
  },
  "zzz-cloud"(K) {
    const cloud = K.mat("fabric", "#f4f6ff", { rough: 1 }), zM = K.mat("neon", "#b9c6ff", { i: 2 });
    const c = new THREE.Group(); c.position.set(0.42, 0.44, 0.04);
    for (const [x, y, z, r] of [[0, 0, 0, 0.07], [0.07, -0.01, 0, 0.055], [-0.07, -0.012, 0, 0.052], [0.03, 0.04, -0.01, 0.055], [-0.035, 0.03, 0.01, 0.05], [0, -0.02, 0.03, 0.05]]) c.add(mesh(G(K, "IcosahedronGeometry", r, 3), cloud, x, y, z));
    const zG = K.geo("z", () => tube([[-0.022, 0.024, 0], [0.022, 0.024, 0], [-0.022, -0.024, 0], [0.022, -0.024, 0]], 0.006, { segs: 12, rad: 6, line: true }));
    const zs = [0, 1, 2].map(() => mesh(zG, zM));
    const g = group(c, ...zs);
    g.userData.tick = (t, ctx) => {
      c.position.y = 0.44 + Math.sin(t * 1.4) * 0.015;
      const k = ctx.sleeping ? 1.25 : 0.85;
      zs.forEach((z, i) => {
        const life = (t * 0.3 + i / 3) % 1;
        z.position.set(0.47 + life * 0.12 + Math.sin(life * 6 + i) * 0.015, 0.5 + life * 0.22, 0.06); z.quaternion.copy(ctx.camera.quaternion);
        z.scale.setScalar(Math.max(0.001, (0.6 + life * 0.6) * Math.sin(Math.PI * life) * k));
      });
    };
    return g;
  },
  "pixel-hearts"(K, o) {
    const PAT = [" XX XX ", "XXXXXXX", "XXXXXXX", " XXXXX ", "  XXX  ", "   X   "];
    const cells = []; PAT.forEach((row, y) => [...row].forEach((ch, x) => { if (ch === "X") cells.push([x - 3, 2.5 - y]); }));
    const box = G(K, "BoxGeometry", 0.0125, 0.0125, 0.0125), m = K.mat("glow", o.color, { i: 1.5 });
    const hearts = [0, 1, 2].map(() => {
      const im = K.own(new THREE.InstancedMesh(box, m, cells.length)), mx = new THREE.Matrix4();
      cells.forEach(([x, y], i) => im.setMatrixAt(i, mx.makeTranslation(x * 0.0142, y * 0.0142, 0)));
      im.instanceMatrix.needsUpdate = true; im.computeBoundingSphere();
      return group(im);
    });
    const g = group(...hearts);
    g.userData.tick = (t, c) => hearts.forEach((h, i) => {
      const a = -t * 0.5 + (i * TAU) / 3; h.position.set(Math.sin(a) * 0.6, 0.12 + Math.sin(t * 1.7 + i * 2.4) * 0.06, Math.cos(a) * 0.44);
      h.quaternion.copy(c.camera.quaternion); const beat = 1 + Math.max(0, Math.sin(t * 5 + i)) ** 6 * 0.18; h.scale.setScalar(1.05 * beat);
    });
    return g;
  },
};

function capBrim() {
  const s = new THREE.Shape(), N = 24, a0 = 0.12 * Math.PI, a1 = 0.88 * Math.PI;
  for (let i = 0; i <= N; i++) { const a = a1 - (i / N) * (a1 - a0); const x = 0.34 * Math.cos(a), y = 0.33 * Math.sin(a) + 0.25 * Math.pow(Math.sin(a), 1.6); if (i) s.lineTo(x, y); else s.moveTo(x, y); }
  for (let i = 0; i <= N; i++) { const a = a0 + (i / N) * (a1 - a0); s.lineTo(0.385 * Math.cos(a), 0.3 * Math.sin(a)); }
  return extrude(s, 0.016, 0.008, 2, 12).rotateX(Math.PI / 2);
}
function baseballCap(K, o, backward) {
  const cloth = K.mat("fabric", o.color, { rough: 0.75 }), brimM = K.mat("plastic", shade(o.color, -0.2), { rough: 0.5 }), btn = K.mat("plastic", shade(o.color, -0.35));
  const g = new THREE.Group(); g.rotation.set(-0.06, backward ? Math.PI : 0, 0);
  const crown = mesh(G(K, "SphereGeometry", 0.426, 48, 16, 0, TAU, 0, 1.12), cloth); crown.scale.set(1, 0.92, 0.87);
  const brim = mesh(K.geo("cap-brim", capBrim), brimM, 0, 0.168, 0.0); brim.rotation.x = 0.14;
  const seam = K.mat("fabric", shade(o.color, -0.25));
  const seams = new THREE.Group(); seams.scale.set(1, 0.92, 0.87);
  for (let i = 0; i < 6; i++) { const s = mesh(K.geo("cap-seam", () => new THREE.TorusGeometry(0.428, 0.004, 4, 24, 1.1).rotateZ(Math.PI / 2 - 1.12)), seam); s.rotation.y = (i / 6) * TAU + Math.PI / 6; seams.add(s); }
  g.add(crown, brim, seams, mesh(G(K, "SphereGeometry", 0.026, 14, 10), btn, 0, 0.392, 0));
  // An adjuster strap at the back (shows on the backwards cap).
  const strap = mesh(K.geo("cap-strap", () => new THREE.TorusGeometry(0.06, 0.007, 6, 16, Math.PI)), btn, 0, 0.17, -0.335); strap.rotation.z = Math.PI; g.add(strap);
  return g;
}

// ---------- Skins ----------
const GALAXY_FRAG_COMMON = `
varying vec3 vGalP; uniform float uGal; uniform float uTime;
float galH(vec3 p){ p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float galN(vec3 x){ vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(galH(i), galH(i + vec3(1,0,0)), f.x), mix(galH(i + vec3(0,1,0)), galH(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(galH(i + vec3(0,0,1)), galH(i + vec3(1,0,1)), f.x), mix(galH(i + vec3(0,1,1)), galH(i + vec3(1,1,1)), f.x), f.y), f.z); }
float galStars(vec3 p, float t){ vec3 c = floor(p), f = fract(p) - 0.5; float h = galH(c);
  vec3 o = vec3(galH(c + 3.1), galH(c + 7.7), galH(c + 1.3)) - 0.5; float d = length(f - o * 0.6);
  return smoothstep(0.13, 0.0, d) * step(0.8, h) * (0.55 + 0.45 * sin(t * (1.5 + h * 4.0) + h * 40.0)); }`;
function installGalaxy(rig, uGal) {
  for (const m of [rig.bodyMat, rig.limbMat]) {
    if (m.userData.galaxy) continue;
    m.userData.galaxy = true;
    const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
    m.onBeforeCompile = (s, r) => {
      prev.call(m, s, r);
      s.uniforms.uGal = uGal;
      s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vGalP;").replace("#include <project_vertex>", "vGalP = position;\n#include <project_vertex>");
      s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>\n${GALAXY_FRAG_COMMON}`)
        .replace("#include <roughnessmap_fragment>", `vec3 galP = vGalP + vec3(0.0, uTime * 0.015, 0.0);
float gn = galN(galP * 3.0) * 0.65 + galN(galP * 7.0 + 3.0) * 0.35;
vec3 galC = mix(vec3(0.015, 0.012, 0.07), vec3(0.16, 0.05, 0.36), smoothstep(0.3, 0.8, gn));
galC = mix(galC, vec3(0.5, 0.1, 0.42), smoothstep(0.62, 0.92, gn) * 0.65);
diffuseColor.rgb = mix(diffuseColor.rgb, galC, uGal);
#include <roughnessmap_fragment>`)
        .replace("#include <lights_physical_fragment>", `#include <lights_physical_fragment>
totalEmissiveRadiance += uGal * (galStars(vGalP * 26.0, uTime) * vec3(1.0, 0.95, 1.2) * 3.0 + galStars(vGalP * 47.0 + 5.0, uTime * 1.3) * vec3(0.8, 0.85, 1.0) * 1.8 + galC * 0.8 * smoothstep(0.55, 0.9, gn));`);
    };
    m.customProgramCacheKey = () => `${prevKey.call(m)}-gal`;
    m.needsUpdate = true;
  }
}

// ---------- Add-on accessories (run in a worker with a safe subset of three.js) ----------
const ACC_PRELUDE = `"use strict";
const __acc = Object.create(null);
class Vector3 { constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; } set(x, y, z) { this.x = +x || 0; this.y = +y || 0; this.z = +z || 0; return this; } setScalar(s) { return this.set(s, s, s); }
  copy(v) { return this.set(v.x, v.y, v.z); } add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; } multiplyScalar(s) { this.x *= s; this.y *= s; this.z *= s; return this; } clone() { return new Vector3(this.x, this.y, this.z); } toArray() { return [this.x, this.y, this.z]; } }
class Vector2 { constructor(x = 0, y = 0) { this.x = x; this.y = y; } set(x, y) { this.x = x; this.y = y; return this; } toArray() { return [this.x, this.y]; } }
class Color { constructor(c = 0xffffff) { this.set(c); }
  set(c) { if (c instanceof Color) this.hex = c.hex; else if (typeof c === "number") this.hex = c & 0xffffff; else if (typeof c === "string" && /^#?[0-9a-f]{6}$/i.test(c)) this.hex = parseInt(c.replace("#", ""), 16); else this.hex = 0xffffff; return this; }
  setHex(h) { return this.set(h); } getHex() { return this.hex; } getHexString() { return this.hex.toString(16).padStart(6, "0"); }
  setHSL(h, s, l) { h = ((h % 1) + 1) % 1; const f = (n) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); }; this.hex = (f(0) << 16) | (f(8) << 8) | f(4); return this; } }
class Object3D { constructor() { this.position = new Vector3(); this.rotation = new Vector3(); this.scale = new Vector3(1, 1, 1); this.children = []; this.name = ""; this.visible = true; this.userData = {}; this.parent = null; }
  add(...o) { for (const c of o) if (c instanceof Object3D && c !== this) { c.parent = this; this.children.push(c); } return this; }
  traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
  getObjectByName(n) { let r = null; this.traverse((o) => { if (!r && o.name === n) r = o; }); return r; } }
class Group extends Object3D {}
class Mesh extends Object3D { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
const __geo = (type) => class { constructor(...args) { this.type = type; this.args = args.map((a) => Array.isArray(a) ? a.map((p) => (p && typeof p.toArray === "function" ? p.toArray() : p)) : a); this.t = null; } translate(x, y, z) { this.t = [x, y, z]; return this; } };
const __mat = (type) => class { constructor(p = {}) { Object.assign(this, p); this.type = type; this.color = new Color(p.color ?? 0xffffff); this.emissive = new Color(p.emissive ?? 0); } };
const BoxGeometry = __geo("BoxGeometry"), SphereGeometry = __geo("SphereGeometry"), CylinderGeometry = __geo("CylinderGeometry"), ConeGeometry = __geo("ConeGeometry"),
  TorusGeometry = __geo("TorusGeometry"), TorusKnotGeometry = __geo("TorusKnotGeometry"), CapsuleGeometry = __geo("CapsuleGeometry"), IcosahedronGeometry = __geo("IcosahedronGeometry"),
  OctahedronGeometry = __geo("OctahedronGeometry"), DodecahedronGeometry = __geo("DodecahedronGeometry"), TetrahedronGeometry = __geo("TetrahedronGeometry"), PlaneGeometry = __geo("PlaneGeometry"),
  CircleGeometry = __geo("CircleGeometry"), RingGeometry = __geo("RingGeometry"), LatheGeometry = __geo("LatheGeometry");
const MeshStandardMaterial = __mat("MeshStandardMaterial"), MeshPhysicalMaterial = __mat("MeshPhysicalMaterial"), MeshBasicMaterial = __mat("MeshBasicMaterial");
const MathUtils = Object.freeze({ lerp: (a, b, t) => a + (b - a) * t, clamp: (x, a, b) => Math.min(b, Math.max(a, x)), degToRad: (d) => d * Math.PI / 180 });
const THREE = Object.freeze({ Vector3, Vector2, Color, Object3D, Group, Mesh, BoxGeometry, SphereGeometry, CylinderGeometry, ConeGeometry, TorusGeometry, TorusKnotGeometry, CapsuleGeometry,
  IcosahedronGeometry, OctahedronGeometry, DodecahedronGeometry, TetrahedronGeometry, PlaneGeometry, CircleGeometry, RingGeometry, LatheGeometry,
  MeshStandardMaterial, MeshPhysicalMaterial, MeshBasicMaterial, FrontSide: 0, BackSide: 1, DoubleSide: 2, MathUtils });
let __n = 0;
function __ser(o, d) {
  if (d > 12) throw new Error("nested too deep (12 levels max)");
  if (++__n > 300) throw new Error("too many parts (300 max)");
  const n = { k: o instanceof Mesh ? "mesh" : "group", n: String(o.name || "").slice(0, 40), p: o.position.toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z], s: o.scale.toArray(), v: o.visible !== false };
  if (o instanceof Mesh) {
    const m = o.material || {};
    n.g = { type: o.geometry && o.geometry.type, args: o.geometry && o.geometry.args, t: o.geometry && o.geometry.t };
    n.m = { type: m.type, color: m.color ? m.color.hex : 0xffffff, emissive: m.emissive ? m.emissive.hex : 0, emissiveIntensity: m.emissiveIntensity, roughness: m.roughness, metalness: m.metalness,
      opacity: m.opacity, transparent: m.transparent, side: m.side, clearcoat: m.clearcoat, flatShading: m.flatShading };
  }
  n.c = o.children.map((c) => __ser(c, d + 1));
  return n;
}
const __flat = (o, out = []) => { out.push(o); for (const c of o.children) __flat(c, out); return out; };
function registerAnimation() {} // (the animation worker runs those: ui/ghost-addons.js)
function registerAccessory(def) {
  if (!def || typeof def.build !== "function") throw new Error("registerAccessory({ id, name, slot, build(THREE) }) needs a build function");
  const id = String(def.id || "").toLowerCase();
  const obj = def.build(THREE, { color: def.color });
  if (!(obj instanceof Object3D)) throw new Error("build(THREE) must return a THREE.Group or Mesh");
  __n = 0; const tree = __ser(obj, 0);
  __acc[id] = { def, obj, nodes: __flat(obj) };
  postMessage({ type: "accessory", def: { id, name: String(def.name || id).slice(0, 60), slot: String(def.slot || ""), anchor: def.anchor ? String(def.anchor) : null,
    offset: def.offset, rotation: def.rotation, scale: def.scale }, tree, update: typeof def.update === "function" });
}
self.GhostBuddy = Object.freeze({ registerAccessory, registerAnimation });
self.onmessage = (e) => {
  const m = e.data, a = __acc[m.id];
  if (!a) return postMessage({ type: "frame", id: m.id, seq: m.seq, error: "no such accessory" });
  try { a.def.update(m.t, a.obj, m.ctx); postMessage({ type: "frame", id: m.id, seq: m.seq, tf: a.nodes.map((o) => [o.position.x, o.position.y, o.position.z, o.rotation.x, o.rotation.y, o.rotation.z, o.scale.x, o.scale.y, o.scale.z, o.visible !== false ? 1 : 0]) }); }
  catch (err) { postMessage({ type: "frame", id: m.id, seq: m.seq, error: String((err && err.message) || err) }); }
};
`;
const ADDON_GEOS = new Set(["BoxGeometry", "SphereGeometry", "CylinderGeometry", "ConeGeometry", "TorusGeometry", "TorusKnotGeometry", "CapsuleGeometry", "IcosahedronGeometry",
  "OctahedronGeometry", "DodecahedronGeometry", "TetrahedronGeometry", "PlaneGeometry", "CircleGeometry", "RingGeometry", "LatheGeometry"]);
const ADDON_MATS = new Set(["MeshStandardMaterial", "MeshPhysicalMaterial", "MeshBasicMaterial"]);
const num = (x, lo, hi, d = 0) => (Number.isFinite(+x) ? Math.min(hi, Math.max(lo, +x)) : d);
const ANCHORS = ["head", "head-top", "face", "left-hand", "right-hand", "neck", "back", "hem", "orbit"];
const SLOT_ANCHOR = { hat: "head", face: "face", held: "right-hand", neck: "neck", back: "back", feet: "hem", orbit: "orbit" };

function buildFromTree(K, tree) {
  const nodes = [];
  const make = (n) => {
    let o;
    if (n.k === "mesh" && n.g && ADDON_GEOS.has(n.g.type)) {
      const args = (n.g.type === "LatheGeometry" ? [((Array.isArray(n.g.args?.[0]) ? n.g.args[0] : []).slice(0, 64)).map((p) => new THREE.Vector2(num(p?.[0], 0, 5), num(p?.[1], -5, 5))), num(n.g.args?.[1] ?? 24, 3, 96, 24)]
        : (n.g.args ?? []).slice(0, 10).map((a) => (typeof a === "boolean" ? a : num(a, -128, 128))));
      const t = Array.isArray(n.g.t) ? n.g.t.map((x) => num(x, -5, 5)) : null;
      const geo = K.geo(`addon:${n.g.type}:${JSON.stringify(n.g.args)}:${t}`, () => { const g = new THREE[n.g.type](...args); if (t) g.translate(...t); return g; });
      const m = n.m ?? {}, type = ADDON_MATS.has(m.type) ? m.type : "MeshStandardMaterial";
      const p = { color: new THREE.Color(num(m.color, 0, 0xffffff, 0xffffff)) };
      if (type !== "MeshBasicMaterial") Object.assign(p, { emissive: new THREE.Color(num(m.emissive, 0, 0xffffff)), emissiveIntensity: num(m.emissiveIntensity ?? 1, 0, 6, 1), roughness: num(m.roughness ?? 0.5, 0, 1, 0.5), metalness: num(m.metalness ?? 0, 0, 1), envMap: K.rig.scene.environment, envMapIntensity: 1 });
      if (type === "MeshPhysicalMaterial") p.clearcoat = num(m.clearcoat ?? 0, 0, 1);
      if (m.transparent) { p.transparent = true; p.opacity = num(m.opacity ?? 1, 0, 1, 1); }
      if (m.side === 2) p.side = THREE.DoubleSide;
      if (m.flatShading) p.flatShading = true;
      const mat = K.raw("mat", `addon:${type}:${JSON.stringify(m)}`, () => new THREE[type](p));
      o = new THREE.Mesh(geo, mat);
    } else o = new THREE.Group();
    o.name = String(n.n ?? "");
    o.position.set(...[0, 1, 2].map((i) => num(n.p?.[i], -5, 5)));
    o.rotation.set(...[0, 1, 2].map((i) => num(n.r?.[i], -100, 100)));
    o.scale.set(...[0, 1, 2].map((i) => num(n.s?.[i] ?? 1, -10, 10, 1)));
    o.visible = n.v !== false;
    nodes.push(o);
    for (const c of (n.c ?? []).slice(0, 300)) o.add(make(c));
    return o;
  };
  const root = make(tree);
  root.userData.nodes = nodes;
  return root;
}

/** Starts the accessory add-ons in list ([{ file, kind, source, origin }], electron/ghost-buddy.js readBuddyAddons). */
export async function loadAccessoryAddons(list, wardrobe) {
  const report = wardrobe.addonReport;
  const jobs = (list ?? []).filter((a) => a.kind === "js" && typeof a.source === "string" && /\bregisterAccessory\s*\(/.test(a.source) && a.source.length <= 256 * 1024).map((a) => new Promise((resolve) => {
    const url = URL.createObjectURL(new Blob([ACC_PRELUDE, "\n", a.source, "\n;postMessage({ type: 'loaded' });"], { type: "text/javascript" }));
    const w = new Worker(url, { name: `buddy-accessory:${a.file}` });
    URL.revokeObjectURL(url);
    const ids = [];
    let settled = false;
    const done = () => { if (!settled) { settled = true; resolve(); } };
    const kill = (why) => { w.terminate(); report.errors.push(`${a.file}: ${why}`); for (const id of ids) wardrobe.dropAddon(id); done(); };
    w.onerror = (e) => { e.preventDefault?.(); kill(e.message || "error"); };
    w.onmessage = ({ data: m }) => {
      if (m.type === "accessory") {
        const err = wardrobe.addAddon(m.def, m.tree, m.update ? { worker: w, kill, file: a.file } : null, a.origin);
        if (err) report.errors.push(`${a.file}: ${err}`); else { ids.push(m.def.id); report.loaded.push(m.def.id); }
      } else if (m.type === "frame") wardrobe.addonFrame(m);
      else if (m.type === "loaded") done();
    };
    // (generous: a busy page, e.g. ghost://wardrobe compiling its preview's shaders, starts workers late)
    setTimeout(() => { if (!ids.length && !settled) kill("didn't register anything within 10 s"); else done(); }, 10000);
  }));
  await Promise.all(jobs);
  wardrobe.addonsDone();
  return report;
}

// ---------- The wardrobe on a rig ----------
/**
 * Accessories on a ghost's rig (ui/ghost-buddy-3d.js view.rig). Returns { frame(pose, dt, t) (push it onto
 * view.frameHooks), setOutfit(outfit, colors), setContext({ music }), anchors, info(), worldOf(id),
 * anchorWorld(name), catalog(), addAddon/dropAddon/addonFrame (loadAccessoryAddons), dispose() }.
 */
export function createWardrobe(rig, { preview = false } = {}) {
  const K = createKit(rig);
  const { root, face, arms, scene, U } = rig;
  const A = {};
  const anchor = (name, parent, x, y, z) => { const g = new THREE.Group(); g.name = `anchor:${name}`; g.position.set(x, y, z); parent.add(g); A[name] = g; return g; };
  const headPivot = new THREE.Group(); headPivot.name = "anchor:head-pivot"; headPivot.position.y = rig.pivotY; root.add(headPivot);
  anchor("head", headPivot, 0, rig.Y_SHOULDER - rig.pivotY, 0);
  anchor("head-top", headPivot, 0, rig.TOP - rig.pivotY, 0);
  anchor("face", face, 0, 0.1 - rig.pivotY, rig.surfZ(0));
  const hands = arms.map((a) => anchor(a.s < 0 ? "left-hand" : "right-hand", a.pivot, 0, -0.2, 0));
  anchor("neck", root, 0, -0.19, 0);
  anchor("back", root, 0, -0.02, -0.34);
  anchor("hem", root, 0, rig.Y_HEM, 0);
  anchor("orbit", scene, 0, 0, 0);

  const worn = new Map(); // id → { id, meta, obj, holder, rec, color }
  const addons = new Map(); // id → { def, tree, live: { worker, kill } | null, origin }
  const addonReport = { loaded: [], errors: [] };
  let wanted = emptyOutfit(), colors = {}, skin = "accent", appliedSkin = "accent", context = { music: false }, addonsReady = false, frameErrors = 0;
  const uGal = { value: 0 };
  const skinCols = {};
  for (const s of SKINS) if (s.mid) skinCols[s.id] = { top: new THREE.Color(s.top), mid: new THREE.Color(s.mid), bot: new THREE.Color(s.bot), rim: new THREE.Color(s.rim), sheen: new THREE.Color(s.sheen) };
  let seq = 0;

  const metaOf = (id) => ITEM_BY_ID[id] ?? addons.get(id)?.def ?? null;
  function wear(id) {
    const meta = metaOf(id);
    if (!meta || meta.slot === "skin") return;
    const color = colors[id] ?? meta.color ?? "#ffffff";
    K.begin();
    let obj = null;
    try {
      if (BUILD[id]) obj = BUILD[id](K, { color });
      else if (addons.has(id)) obj = buildFromTree(K, addons.get(id).tree);
    } catch (err) { console.warn(`[ghost] accessory ${id}:`, err?.message ?? err); }
    const rec = K.end();
    if (!obj) { K.release(rec); return; }
    const holder = new THREE.Group(); holder.name = `acc:${id}`;
    if (Array.isArray(meta.offset)) holder.position.set(...[0, 1, 2].map((i) => num(meta.offset[i], -2, 2)));
    if (Array.isArray(meta.rotation)) holder.rotation.set(...[0, 1, 2].map((i) => num(meta.rotation[i], -7, 7)));
    if (meta.scale != null) { const s = Array.isArray(meta.scale) ? meta.scale : [meta.scale, meta.scale, meta.scale]; holder.scale.set(...[0, 1, 2].map((i) => num(s[i] ?? 1, 0.05, 5, 1))); }
    holder.add(obj);
    if (!BUILD[id]) { // an add-on: kept to a sensible size (≈ the ghost's)
      const size = new THREE.Box3().setFromObject(obj).getSize(new THREE.Vector3()), big = Math.max(size.x, size.y, size.z);
      if (big > 1.6) obj.scale.multiplyScalar(1.6 / big);
    }
    const ticks = [];
    obj.traverse((o) => { if (o.isMesh && !o.renderOrder) o.renderOrder = 1; if (o.userData.tick) ticks.push(o.userData.tick); });
    const where = ANCHORS.includes(meta.anchor) ? meta.anchor : SLOT_ANCHOR[meta.slot] ?? "head";
    A[where].add(holder);
    worn.set(id, { id, meta, obj, holder, rec, color, ticks, anchor: where, addon: !BUILD[id] });
    K.stats.built++;
  }
  function unwear(id) {
    const w = worn.get(id);
    if (!w) return;
    w.holder.removeFromParent();
    K.release(w.rec);
    worn.delete(id);
    K.stats.disposed++;
  }
  const wantedIds = () => [...SLOT_IDS.filter((s) => s !== "orbit" && s !== "skin").map((s) => wanted[s]).filter(Boolean), ...wanted.orbit];
  function setOutfit(o, c) {
    wanted = normalizeOutfit(o); colors = normalizeColors(c);
    const ids = new Set(wantedIds());
    for (const [id, w] of [...worn]) if (!ids.has(id) || w.color !== (colors[id] ?? w.meta.color ?? "#ffffff")) unwear(id);
    for (const id of ids) if (!worn.has(id)) wear(id);
    skin = wanted.skin;
    rig.kick?.();
  }

  function applySkin() {
    const c = skinCols[skin];
    if (c) {
      U.uColTop.value.copy(c.top); U.uColMid.value.copy(c.mid); U.uColBot.value.copy(c.bot); U.uRim.value.copy(c.rim);
      rig.bodyMat.sheenColor.copy(c.sheen); rig.limbMat.sheenColor.copy(c.sheen);
    } else if (appliedSkin !== "accent" && rig.colors) { // back to the theme's colours (as applyColors sets them)
      const t = rig.colors;
      U.uColTop.value.copy(t.top); U.uColMid.value.copy(t.mid); U.uColBot.value.copy(t.bot).lerp(t.deep, 0.15);
      U.uRim.value.copy(t.accent).lerp(t.ember, 0.35).multiplyScalar(1.1);
      rig.bodyMat.sheenColor.copy(t.ember); rig.limbMat.sheenColor.copy(t.ember);
    }
    const gal = !!SKINS.find((s) => s.id === skin)?.galaxy;
    if (gal) installGalaxy(rig, uGal);
    uGal.value = gal ? 1 : 0;
    appliedSkin = skin;
  }

  const _sz = new THREE.Vector2();
  function frame(pose, dt, t) {
    try {
      headPivot.rotation.set(pose.head.rotX * 0.88, pose.head.rotY * 0.88, pose.head.rotZ * 0.88, "ZYX");
      arms.forEach((a, i) => { hands[i].position.y = -0.2 * a.m.scale.y; });
      A.orbit.position.copy(root.position); A.orbit.scale.setScalar(pose.body.scale);
      applySkin();
      if (!worn.size) return;
      scene.updateMatrixWorld();
      const low = rig.quality === "low";
      rig.renderer.getDrawingBufferSize(_sz);
      const ctx = { dt, low, camera: rig.camera, px: _sz.y / (2 * Math.tan((rig.camera.fov * Math.PI) / 360)), music: !!context.music, sleeping: (pose.particles?.zzz ?? 0) > 0.3,
        preview, drag: U.uDrag.value, pose, root };
      for (const w of worn.values()) {
        if (low) { for (const d of w.rec.dangles) if (d.init) d.rest(); }
        else for (const d of w.rec.dangles) d.step(dt, ctx.drag);
        if (w.particlesLow !== low) { w.obj.traverse((o) => { if (o.userData.particles) o.visible = !low; }); w.particlesLow = low; }
        for (const f of w.ticks) f(t, ctx);
        if (w.addon) addonTick(w, t, ctx);
      }
    } catch (err) {
      if (++frameErrors < 4) console.warn("[ghost] wardrobe frame:", err?.message ?? err);
    }
  }

  // Add-ons: their update() runs in the worker; the transforms come back for the next frame.
  function addonTick(w, t, ctx) {
    const a = addons.get(w.id), live = a?.live;
    if (!live) return;
    if (w.pending && performance.now() - w.pending > 1500) { live.kill(`${w.id}: update() didn't answer for 1.5 s (stopped)`); return; }
    if (!w.pending) { w.pending = performance.now(); live.worker.postMessage({ id: w.id, seq: ++seq, t, ctx: { dt: ctx.dt, low: ctx.low, music: ctx.music, sleeping: ctx.sleeping } }); }
  }
  function addonFrame(m) {
    const w = worn.get(m.id);
    if (!w) return;
    w.pending = 0;
    if (m.error) { addonReport.errors.push(`${m.id}: ${m.error}`); addons.get(m.id).live = null; return; }
    const nodes = w.obj.userData.nodes ?? [];
    (m.tf ?? []).forEach((tf, i) => { const o = nodes[i]; if (!o || !Array.isArray(tf)) return; o.position.set(num(tf[0], -5, 5), num(tf[1], -5, 5), num(tf[2], -5, 5)); o.rotation.set(num(tf[3], -100, 100), num(tf[4], -100, 100), num(tf[5], -100, 100)); o.scale.set(num(tf[6], -10, 10, 1), num(tf[7], -10, 10, 1), num(tf[8], -10, 10, 1)); o.visible = !!tf[9]; });
    addonReport.frames = (addonReport.frames ?? 0) + 1;
  }
  function addAddon(def, tree, live, origin) {
    const id = String(def?.id ?? "");
    if (!ADDON_ID.test(id)) return `"${id}" isn't a valid id (a-z, 0-9, - and _)`;
    if (ITEM_BY_ID[id]) return `"${id}" is a built-in item`;
    if (!SLOT_IDS.includes(def.slot) || def.slot === "skin") return `slot must be one of ${SLOT_IDS.filter((s) => s !== "skin").join(", ")}`;
    if (!tree) return "no model";
    addons.set(id, { def: { ...def, id, addon: true, origin }, tree, live });
    if (addonsReady && wantedIds().includes(id) && !worn.has(id)) wear(id);
    return null;
  }
  function dropAddon(id) { unwear(id); addons.delete(id); }
  function addonsDone() { addonsReady = true; setOutfit(wanted, colors); }

  const worldOf = (o) => { o.updateWorldMatrix(true, false); const p = new THREE.Vector3().setFromMatrixPosition(o.matrixWorld); return [p.x, p.y, p.z]; };
  return {
    frame, setOutfit, anchors: A, addonReport, addAddon, dropAddon, addonFrame, addonsDone, kit: K,
    setContext(c) { context = { ...context, ...c }; },
    get outfit() { return { ...wanted, orbit: [...wanted.orbit] }; },
    /** The catalogue with the loaded add-ons ([{ id, name, slot, color?, addon? }]). */
    catalog: () => [...ITEMS, ...[...addons.values()].map((a) => ({ id: a.def.id, name: a.def.name, slot: a.def.slot, addon: true })), ...SKINS],
    /** World position of a worn item or an anchor (tests: they follow the animations). */
    worldOf(id) { const w = worn.get(id); return w ? worldOf(w.holder) : null; },
    anchorWorld(name) { return A[name] ? worldOf(A[name]) : null; },
    info: () => ({ skin, worn: [...worn.values()].map((w) => ({ id: w.id, slot: w.meta.slot, anchor: w.anchor, parent: w.holder.parent?.name ?? null, addon: w.addon })),
      kit: K.counts(), addons: { loaded: [...addonReport.loaded], errors: [...addonReport.errors], frames: addonReport.frames ?? 0 }, scene: { children: rig.scene.children.length } }),
    dispose() { for (const id of [...worn.keys()]) unwear(id); for (const a of Object.values(A)) a.removeFromParent(); headPivot.removeFromParent(); },
  };
}

/** The buddy page (ui/ghost-buddy-3d.js): accessories on its ghost, the outfit from electron/ghost-wardrobe.js. */
export function attachWardrobe(GB, view) {
  const bridge = window.ghostBridge, w = createWardrobe(view.rig);
  view.frameHooks.push(w.frame);
  GB.wardrobe = w;
  Object.defineProperty(GB.test, "wardrobe", { get: () => w.info(), enumerable: true, configurable: true });
  bridge?.on("ghost:outfit", (m) => { if (!m) return; w.setContext({ music: !!m.music }); w.setOutfit(m.outfit, m.colors); GB.test.outfitAt = Date.now(); view.kick(); });
  bridge?.send("ghost:wardrobe");
  setTimeout(() => { if (!GB.test.outfitAt) bridge?.send("ghost:wardrobe"); }, 2500);
  Promise.resolve(GB.addonsReady).then((list) => loadAccessoryAddons(list, w)).catch((err) => console.warn("[ghost] accessory add-ons:", err?.message ?? err));
  return w;
}
