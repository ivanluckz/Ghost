// ghost://palace (electron/knowledge.js): the memory palace. A walkable 3D hall in Ghost-Prime's glass and
// neon look, built from the study knowledge graph: a round hall in the middle with a slowly turning core,
// a wing per MYP subject behind a glowing arch, a pedestal per unit, and each concept as a floating orb
// (colour = mastery, size = sources) with faint light threads between related ones. The 3D ghost buddy
// (ui/ghost-buddy-3d.js createView, dressed by ui/ghost-accessories.js in your current outfit) floats
// alongside as a guide and leads you to the weak ones. Click an orb: a glass card with its notes,
// flashcards that flip in 3D, its sources (open in a tab) and Quiz me.
//
//   controls   walk: WASD / arrows (Shift runs), drag to look, click the floor to walk there (trackpads),
//              wheel steps; orbit: drag to turn around the hall, wheel to zoom. Esc closes the card.
//   speed      orbs and halos are two InstancedMeshes, threads one LineSegments, labels are a few DOM
//              chips placed only for the nearest orbs (LOD); frames are capped at 60 fps while moving,
//              ~20 fps when idle, and stop after 40 s without input (or when the tab is hidden);
//              Low quality drops bloom, dust and pixel ratio.
//   fallback   no WebGL → the list view (also a toggle: "List view"), keyboard friendly.
//   tests      window.__palace: { ready, gl, orbs, clickOrb(id), openCard(id), card, list, fps, frames, idle }

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const boot = JSON.parse($("#pl-boot").textContent);
let ST = boot.state;
const P = window.__palace = { ready: false, gl: false, error: null, orbs: [], card: null, list: false, fps: 0, frames: 0, idle: false, mode: "walk", posts: 0 };
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };
const reduced = () => document.body.classList.contains("gp-rm");

// ---------- Colours ----------
const STOPS = [[0.15, [255, 59, 92]], [0.5, [255, 176, 46]], [0.85, [46, 230, 160]]];
function masteryRgb(m) {
  const v = Math.max(0, Math.min(1, m));
  if (v <= STOPS[0][0]) return STOPS[0][1];
  if (v >= STOPS[2][0]) return STOPS[2][1];
  const [a, b] = v > STOPS[1][0] ? [STOPS[1], STOPS[2]] : [STOPS[0], STOPS[1]];
  const t = (v - a[0]) / (b[0] - a[0]);
  return a[1].map((x, i) => Math.round(x + (b[1][i] - x) * t));
}
const hex = (c) => `#${c.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
const masteryHex = (m) => hex(masteryRgb(m));
const pct = (m) => `${Math.round(m * 100)}%`;
const LEVEL = { strong: "Strong", ok: "Getting there", weak: "Weak" };
const KIND = { page: "Page", highlight: "Highlight", library: "Library", flashcard: "Cards", watchalong: "Video", quiz: "Quiz", note: "Note" };
function cssColor(v, fallback) {
  const c = document.createElement("canvas").getContext("2d");
  c.fillStyle = fallback; c.fillStyle = v || fallback;
  return new THREE.Color(c.fillStyle);
}
const ACCENT = cssColor(getComputedStyle(document.body).getPropertyValue("--gp-accent").trim(), "#ff2a55");
const hueColor = (h, s = 0.85, l = 0.6) => new THREE.Color().setHSL(((h ?? 345) % 360) / 360, s, l);

// ---------- Server ----------
async function post(op, data = {}) {
  P.posts++;
  const r = await fetch("ghost://palace/api", { method: "POST", body: new URLSearchParams({ t: boot.token, data: JSON.stringify({ op, ...data }) }) });
  const j = await r.json();
  if (j?.state) applyState(j.state);
  return j;
}
async function poll() {
  try {
    const r = await fetch(`ghost://palace/state?t=${boot.token}&v=${ST.version}`);
    const j = await r.json();
    if (j?.state) applyState(j.state);
  } catch {}
  setTimeout(poll, document.hidden ? 5000 : 2000);
}
function applyState(s) {
  ST = s;
  if (gl) { build(); wake(); }
  renderList();
  if (P.card) { const c = ST.concepts.find((x) => x.id === P.card); if (c) drawCard(c); else closeCard(); }
  subline();
}
function subline() {
  const n = ST.concepts.length, weak = ST.concepts.filter((c) => c.level === "weak" || c.due).length;
  $("#pl-sub").textContent = n ? `${n} concept${n === 1 ? "" : "s"} in ${ST.units.length} unit${ST.units.length === 1 ? "" : "s"} · ${weak} to review` : "An empty hall, for now";
  const ob = $("#pl-onboard");
  ob.hidden = n > 0 || P.list;
  if (!n) ob.innerHTML = `<b>Your palace is empty</b><p>${ST.enabled ? "Study as usual: pages on school sites, highlights, Library saves and Watch-along notes become glowing orbs here, one wing per subject." : "Turn on the study graph and study as usual: every idea you meet becomes a glowing orb here, one wing per subject."}</p><a class="gp-btn gp-btn-primary sm" href="ghost://concepts">${ST.enabled ? "Open the concept map" : "Turn on the study graph"}</a>`;
}

// ---------- The world ----------
let gl = null, scene, camera, composer = null, bloom = null, clock = new THREE.Clock();
let world = null; // the rebuilt part: wings, pedestals, orbs, threads
const U = { uTime: { value: 0 }, uAccent: { value: ACCENT.clone() } };
let quality = store.get("pl.quality") || (boot.quality === "low" ? "low" : "high");
const Q = () => (quality === "low" ? { dpr: 1, bloom: false, dust: 120, stars: 300 } : { dpr: Math.min(window.devicePixelRatio || 1, 1.5), bloom: true, dust: 520, stars: 900 });
const canvas = $("#pl-canvas");
const keys = new Set();
const cam = { pos: new THREE.Vector3(0, 1.7, 7.5), yaw: 0, pitch: -0.06, orbit: { yaw: 0.5, pitch: 0.62, dist: 30, target: new THREE.Vector3(0, 1.2, -4) } };
let orbData = [], orbMesh = null, haloMesh = null, tween = null, hovered = null, selected = null;

const OutShader = {
  uniforms: { tDiffuse: { value: null } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; varying vec2 vUv;
vec3 aces(vec3 x){ x *= 0.9; return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 srgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main(){ vec4 t = texture2D(tDiffuse, vUv); vec2 d = vUv - 0.5; float vig = 1.0 - dot(d, d) * 0.9;
  gl_FragColor = vec4(srgb(aces(t.rgb)) * vig, 1.0); }`,
};

function floorMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U, extensions: {},
    vertexShader: "varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `uniform vec3 uAccent; uniform float uTime; varying vec3 vW;
float grid(vec2 p, float s){ vec2 q = p / s; vec2 g = abs(fract(q - 0.5) - 0.5) / fwidth(q); return 1.0 - min(min(g.x, g.y), 1.0); }
void main(){
  vec2 p = vW.xz; float d = length(p);
  vec3 col = vec3(0.016, 0.008, 0.013);
  float fade = exp(-d * 0.03);
  col += uAccent * (grid(p, 2.0) * 0.07 + grid(p, 8.0) * 0.12) * fade;
  col += uAccent * 0.16 * exp(-d * 0.22);
  for (int i = 0; i < 3; i++) { float r = 3.0 + float(i) * 2.2; col += uAccent * smoothstep(0.07, 0.0, abs(d - r)) * (0.9 - float(i) * 0.22); }
  float a = atan(p.y, p.x); col += uAccent * smoothstep(0.05, 0.0, abs(d - 7.6)) * (0.5 + 0.5 * sin(a * 24.0 + uTime * 0.6)) * 0.6;
  col *= 0.25 + 0.75 * fade;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`,
  });
}
const ORB_V = `attribute vec3 aColor; attribute float aPulse; attribute float aSeed; uniform float uTime; uniform float uBob;
varying vec3 vN; varying vec3 vV; varying vec3 vC; varying float vP;
void main(){
  vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.0);
  w.y += sin(uTime * 1.1 + aSeed * 6.283) * 0.05 * uBob;
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal); vV = normalize(cameraPosition - w.xyz);
  vC = aColor; vP = aPulse * (0.5 + 0.5 * sin(uTime * 3.2 + aSeed * 6.283));
  gl_Position = projectionMatrix * viewMatrix * w; }`;
function orbMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uBob: { value: reduced() ? 0 : 1 } }, vertexShader: ORB_V,
    fragmentShader: `varying vec3 vN; varying vec3 vV; varying vec3 vC; varying float vP;
void main(){ float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
  vec3 core = mix(vC * 1.25, vec3(1.0, 0.96, 0.94) * 1.5, pow(f, 7.0) * 0.45);
  vec3 col = mix(vC * 1.9, core, f) * (1.0 + vP * 0.6);
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}` });
}
function haloMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uBob: { value: reduced() ? 0 : 1 } }, vertexShader: ORB_V, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    fragmentShader: `varying vec3 vN; varying vec3 vV; varying vec3 vC; varying float vP;
void main(){ float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
  float a = pow(f, 2.2) * (0.2 + vP * 0.45);
  gl_FragColor = vec4(vC * a * 1.2, a);
  #include <colorspace_fragment>
}` });
}
function threadMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: "attribute vec3 aColor; attribute float aT; attribute float aAlpha; varying vec3 vC; varying float vT; varying float vA; void main(){ vC = aColor; vT = aT; vA = aAlpha; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: `uniform float uTime; varying vec3 vC; varying float vT; varying float vA;
void main(){ float pulse = smoothstep(0.12, 0.0, abs(fract(vT - uTime * 0.18) - 0.5)); gl_FragColor = vec4(vC * (0.35 + pulse * 1.4) * vA, 1.0);
  #include <colorspace_fragment>
}` });
}
function pointsMaterial(size, color) {
  return new THREE.ShaderMaterial({
    uniforms: { ...U, uSize: { value: size }, uColor: { value: color }, uDrift: { value: reduced() ? 0 : 1 } }, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `attribute float aSeed; uniform float uTime; uniform float uSize; uniform float uDrift; varying float vA;
void main(){ vec3 p = position; p.y = mod(p.y + uTime * 0.12 * uDrift * (0.4 + aSeed), 7.0); p.x += sin(uTime * 0.3 + aSeed * 20.0) * 0.3 * uDrift;
  vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_PointSize = uSize * (0.5 + aSeed) * (60.0 / -mv.z); vA = (0.35 + 0.65 * aSeed) * smoothstep(0.0, 1.0, p.y) * smoothstep(7.0, 5.5, p.y);
  gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform vec3 uColor; varying float vA; void main(){ vec2 d = gl_PointCoord - 0.5; float a = smoothstep(0.5, 0.0, length(d)) * vA; gl_FragColor = vec4(uColor * a, a);
  #include <colorspace_fragment>
}` });
}
const glow = (color, k = 1.8) => new THREE.MeshBasicMaterial({ color: color.clone().multiplyScalar(k), toneMapped: false });

function setupGl() {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance", stencil: false });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050208);
  scene.fog = new THREE.FogExp2(0x050208, 0.018);
  camera = new THREE.PerspectiveCamera(62, 1, 0.05, 220);
  scene.add(new THREE.HemisphereLight(0xffe4ec, 0x14040a, 0.55));
  const key = new THREE.DirectionalLight(0xffffff, 0.6); key.position.set(4, 10, 6); scene.add(key);
  const rim = new THREE.PointLight(ACCENT, 30, 30, 1.6); rim.position.set(0, 4.5, 0); scene.add(rim);

  // The floor, the rotunda's ceiling ring and columns, the core.
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), floorMaterial()); floor.rotation.x = -Math.PI / 2; floor.name = "floor"; scene.add(floor);
  const halo = new THREE.Mesh(new THREE.TorusGeometry(7.6, 0.035, 8, 160), glow(ACCENT, 1.5)); halo.rotation.x = Math.PI / 2; halo.position.y = 5.4; scene.add(halo);
  const halo2 = new THREE.Mesh(new THREE.TorusGeometry(5.2, 0.03, 8, 120), glow(ACCENT, 1.6)); halo2.rotation.x = Math.PI / 2; halo2.position.y = 6.0; scene.add(halo2);
  const coreG = new THREE.Group(); coreG.position.set(0, 3.2, 0); scene.add(coreG);
  const wire = new THREE.LineSegments(new THREE.WireframeGeometry(new THREE.IcosahedronGeometry(1.05, 1)), new THREE.LineBasicMaterial({ color: ACCENT.clone().multiplyScalar(2.2), transparent: true, opacity: 0.85, toneMapped: false }));
  const inner = new THREE.Mesh(new THREE.IcosahedronGeometry(0.55, 3), glow(ACCENT, 1.4));
  const shell = new THREE.Mesh(new THREE.SphereGeometry(1.45, 32, 20), haloMaterialSingle());
  coreG.add(wire, inner, shell);
  const pedestal = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 1.4, 0.5, 48), new THREE.MeshStandardMaterial({ color: 0x150a10, metalness: 0.7, roughness: 0.3 }));
  pedestal.position.y = 0.25; scene.add(pedestal);
  const pedRing = new THREE.Mesh(new THREE.TorusGeometry(1.12, 0.025, 8, 80), glow(ACCENT, 2)); pedRing.rotation.x = Math.PI / 2; pedRing.position.y = 0.5; scene.add(pedRing);

  // Dust motes in the air, stars far above.
  const dust = makeDust(Q().dust); scene.add(dust);
  const stars = makeStars(Q().stars); scene.add(stars);
  gl = { renderer, floor, coreG, wire, inner, dust, stars };
  buildComposer();
  P.gl = true;
}
function haloMaterialSingle() {
  return new THREE.ShaderMaterial({
    uniforms: U, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.FrontSide,
    vertexShader: "varying vec3 vN; varying vec3 vV; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vN = normalize(mat3(modelMatrix) * normal); vV = normalize(cameraPosition - w.xyz); gl_Position = projectionMatrix * viewMatrix * w; }",
    fragmentShader: `uniform vec3 uAccent; varying vec3 vN; varying vec3 vV; void main(){ float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0); float a = pow(f, 3.0) * 0.5; gl_FragColor = vec4(uAccent * a, a);
  #include <colorspace_fragment>
}` });
}
function makeDust(n) {
  const g = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), seed = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * 40; pos.set([Math.cos(a) * r, Math.random() * 7, Math.sin(a) * r], i * 3); seed[i] = Math.random(); }
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  const p = new THREE.Points(g, pointsMaterial(2.4, ACCENT.clone().lerp(new THREE.Color(1, 0.9, 0.9), 0.5))); p.frustumCulled = false; return p;
}
function makeStars(n) {
  const g = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), seed = new Float32Array(n);
  for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, e = 0.12 + Math.random() * 1.2, r = 150; pos.set([Math.cos(a) * Math.cos(e) * r, Math.sin(e) * r, Math.sin(a) * Math.cos(e) * r], i * 3); seed[i] = Math.random(); }
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
  const m = new THREE.PointsMaterial({ size: 1.1, sizeAttenuation: false, color: 0xffd6e2, transparent: true, opacity: 0.7, depthWrite: false, fog: false });
  const p = new THREE.Points(g, m); p.frustumCulled = false; return p;
}
function buildComposer() {
  composer?.dispose?.(); composer = null; bloom = null;
  const q = Q();
  gl.renderer.setPixelRatio(q.dpr);
  gl.renderer.toneMapping = q.bloom ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
  if (q.bloom) {
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
    composer = new EffectComposer(gl.renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(256, 256), 0.7, 0.5, 0.72);
    composer.addPass(bloom);
    composer.addPass(new ShaderPass(OutShader));
  }
  resize();
}
function resize() {
  if (!gl) return;
  const w = canvas.clientWidth || innerWidth, h = canvas.clientHeight || innerHeight;
  gl.renderer.setSize(w, h, false);
  composer?.setPixelRatio(Q().dpr); composer?.setSize(w, h);
  camera.aspect = w / h; camera.updateProjectionMatrix();
  wake();
}

// ---------- Layout: wings, pedestals, orbs ----------
const R0 = 11; // where the wings start
function layout() {
  const subjects = ST.subjects.filter((s) => ST.units.some((u) => u.subject === s.id));
  const demo = !subjects.length; // an empty hall still has its four main wings, dim, waiting
  const wings = (demo ? ST.subjects.filter((s) => ["sciences", "maths", "is", "langlit"].includes(s.id)) : subjects).map((s, i, all) => {
    const n = all.length;
    const a = n >= 3 ? (i / n) * Math.PI * 2 : (i - (n - 1) / 2) * 0.95;
    const dir = new THREE.Vector3(Math.sin(a), 0, -Math.cos(a)), side = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    const units = demo ? [] : ST.units.filter((u) => u.subject === s.id);
    const rows = Math.max(1, Math.ceil(units.length / 2));
    return { s, a, dir, side, units, rows, len: 7 + rows * 5.2, demo };
  });
  const orbs = [], peds = [];
  for (const w of wings) {
    w.units.forEach((u, j) => {
      const row = Math.floor(j / 2), lone = w.units.length % 2 === 1 && j === w.units.length - 1;
      const lat = lone ? 0 : j % 2 ? 2.9 : -2.9;
      const at = w.dir.clone().multiplyScalar(R0 + 5 + row * 5.2).add(w.side.clone().multiplyScalar(lat));
      peds.push({ u, w, at });
      const cs = ST.concepts.filter((c) => c.unitId === u.id);
      cs.forEach((c, i) => {
        const r = cs.length === 1 ? 0 : 0.5 + 0.34 * Math.sqrt(i), th = i * 2.39996;
        const p = new THREE.Vector3(at.x + Math.cos(th) * r, 2.05 + (i % 3) * 0.32 + Math.sin(i * 1.7) * 0.12, at.z + Math.sin(th) * r);
        const size = Math.min(0.36, 0.13 + 0.055 * Math.sqrt(c.sourceCount || 1));
        orbs.push({ c, p, size, ped: at, color: masteryRgb(c.mastery) });
      });
    });
  }
  return { wings, orbs, peds, demo };
}

const disposeTree = (o) => o.traverse((x) => { x.geometry?.dispose?.(); if (x.material && !x.material.__shared) (Array.isArray(x.material) ? x.material : [x.material]).forEach((m) => m.dispose?.()); });
const glass = new THREE.MeshStandardMaterial({ color: 0x2a0d18, metalness: 0.2, roughness: 0.05, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }); glass.__shared = true;
const stone = new THREE.MeshStandardMaterial({ color: 0x140910, metalness: 0.75, roughness: 0.28 }); stone.__shared = true;
let labels = [];
function build() {
  if (world) { scene.remove(world); disposeTree(world); }
  world = new THREE.Group();
  scene.add(world);
  const L = layout();
  // Wings
  for (const w of L.wings) {
    const hue = hueColor(w.s.hue), k = w.demo ? 0.45 : 1;
    const g = new THREE.Group(); g.rotation.y = -w.a; world.add(g); // local: the wing runs along -z
    const arch = new THREE.Mesh(new THREE.TorusGeometry(3.3, 0.07, 10, 90, Math.PI), glow(hue, 2.4 * k)); arch.position.set(0, 0, -R0); g.add(arch);
    const arch2 = new THREE.Mesh(new THREE.TorusGeometry(3.6, 0.025, 8, 90, Math.PI), glow(hue, 1.2 * k)); arch2.position.set(0, 0, -R0 - 0.25); g.add(arch2);
    const len = w.len, mid = -R0 - len / 2;
    for (const sx of [-1, 1]) {
      const wall = new THREE.Mesh(new THREE.PlaneGeometry(len, 4.4), glass); wall.position.set(sx * 4.8, 2.2, mid); wall.rotation.y = Math.PI / 2; g.add(wall);
      const edge = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, len), glow(hue, 1.3 * k)); edge.position.set(sx * 4.8, 4.4, mid); g.add(edge);
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.06, len), glow(hue, 1.0 * k)); base.position.set(sx * 4.8, 0.03, mid); g.add(base);
      for (let z = 0; z <= len; z += 5.2) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(0.16, 4.4, 0.16), stone); col.position.set(sx * 4.8, 2.2, -R0 - z); g.add(col);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.05, 0.2), glow(hue, 2 * k)); cap.position.set(sx * 4.8, 4.42, -R0 - z); g.add(cap);
      }
    }
    const back = new THREE.Mesh(new THREE.PlaneGeometry(9.6, 4.4), glass); back.position.set(0, 2.2, -R0 - len); g.add(back);
    const backLine = new THREE.Mesh(new THREE.BoxGeometry(9.6, 0.04, 0.04), glow(hue, 1.3 * k)); backLine.position.set(0, 4.4, -R0 - len); g.add(backLine);
    const pool = new THREE.Mesh(new THREE.PlaneGeometry(9.4, len), new THREE.MeshBasicMaterial({ color: hue.clone().multiplyScalar(0.06 * k), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    pool.rotation.x = -Math.PI / 2; pool.position.set(0, 0.012, mid); g.add(pool);
    const runner = new THREE.Mesh(new THREE.PlaneGeometry(0.08, len), glow(hue, 1.2 * k)); runner.rotation.x = -Math.PI / 2; runner.position.set(0, 0.014, mid); g.add(runner);
  }
  // Pedestals
  for (const pd of L.peds) {
    const hue = hueColor(pd.w.s.hue);
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.8, 1.05, 40), stone); m.position.set(pd.at.x, 0.525, pd.at.z); world.add(m);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.63, 0.022, 8, 64), glow(hue, 2.2)); ring.rotation.x = Math.PI / 2; ring.position.set(pd.at.x, 1.06, pd.at.z); world.add(ring);
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.62, 1.6, 32, 1, true), new THREE.MeshBasicMaterial({ color: hue.clone().multiplyScalar(0.08), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    beam.position.set(pd.at.x, 1.85, pd.at.z); world.add(beam);
  }
  // Orbs: two instanced meshes (the core and its halo).
  orbData = L.orbs;
  orbMesh = haloMesh = null;
  if (orbData.length) {
    const n = orbData.length, col = new Float32Array(n * 3), pulse = new Float32Array(n), seed = new Float32Array(n);
    orbMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 28, 18), orbMaterial(), n);
    haloMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 20, 12), haloMaterial(), n);
    const m4 = new THREE.Matrix4();
    orbData.forEach((o, i) => {
      const lin = new THREE.Color(hex(o.color));
      col.set([lin.r, lin.g, lin.b], i * 3); pulse[i] = o.c.due ? 1 : 0; seed[i] = (i * 0.618) % 1;
      o.i = i;
      m4.makeScale(o.size, o.size, o.size).setPosition(o.p); orbMesh.setMatrixAt(i, m4);
      m4.makeScale(o.size * 2.2, o.size * 2.2, o.size * 2.2).setPosition(o.p); haloMesh.setMatrixAt(i, m4);
    });
    for (const mesh of [orbMesh, haloMesh]) {
      mesh.geometry.setAttribute("aColor", new THREE.InstancedBufferAttribute(col, 3));
      mesh.geometry.setAttribute("aPulse", new THREE.InstancedBufferAttribute(pulse, 1));
      mesh.geometry.setAttribute("aSeed", new THREE.InstancedBufferAttribute(seed, 1));
      mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere(); mesh.frustumCulled = false;
    }
    haloMesh.renderOrder = 3;
    world.add(orbMesh, haloMesh);
    // Threads: related concepts, and each orb down to its pedestal.
    const byId = new Map(orbData.map((o) => [o.c.id, o]));
    const pos = [], cols = [], ts = [], al = [];
    const seg = (a, b, ca, cb, alpha) => { pos.push(a.x, a.y, a.z, b.x, b.y, b.z); cols.push(...ca, ...cb); ts.push(0, 1); al.push(alpha, alpha); };
    const lin = (o) => { const c = new THREE.Color(hex(o.color)); return [c.r, c.g, c.b]; };
    for (const l of ST.links) { const a = byId.get(l.a), b = byId.get(l.b); if (a && b) seg(a.p, b.p, lin(a), lin(b), 0.55); }
    for (const o of orbData) seg(o.p, new THREE.Vector3(o.ped.x, 1.08, o.ped.z), lin(o), lin(o), 0.16);
    if (pos.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("aColor", new THREE.Float32BufferAttribute(cols, 3));
      g.setAttribute("aT", new THREE.Float32BufferAttribute(ts, 1)); g.setAttribute("aAlpha", new THREE.Float32BufferAttribute(al, 1));
      const lines = new THREE.LineSegments(g, threadMaterial()); lines.frustumCulled = false; world.add(lines);
    }
  }
  // Labels (DOM chips placed per frame for what's near: LOD).
  const box = $("#pl-labels");
  box.replaceChildren();
  labels = [];
  const chip = (text, cls, at, extra = {}) => { const e = document.createElement("div"); e.className = `pl-lab ${cls}`; e.textContent = text; box.append(e); const l = { e, at, ...extra }; labels.push(l); return l; };
  for (const w of L.wings) { const l = chip(w.s.name, "subj", w.dir.clone().multiplyScalar(R0).setY(3.9), { far: 70, near: 0 }); l.e.style.setProperty("--hue", `hsl(${w.s.hue} 90% 60%)`); if (w.demo) l.e.style.opacity = ".55"; }
  for (const pd of L.peds) chip(pd.u.name, "unit", new THREE.Vector3(pd.at.x, 1.35, pd.at.z), { far: 26 });
  for (const o of orbData) chip(o.c.name, "orb", o.p.clone().setY(o.p.y + o.size + 0.12), { far: 11, orb: o });
  P.orbs = orbData.map((o) => ({ id: o.c.id, name: o.c.name, color: hex(o.color), level: o.c.level, due: o.c.due, size: o.size, pos: o.p.toArray().map((v) => Math.round(v * 100) / 100) }));
  P.wings = L.wings.map((w) => w.s.name);
  P.demo = L.demo;
}

// ---------- Camera, input ----------
function applyCamera() {
  if (P.mode === "orbit") {
    const o = cam.orbit;
    camera.position.set(o.target.x + Math.sin(o.yaw) * Math.cos(o.pitch) * o.dist, o.target.y + Math.sin(o.pitch) * o.dist, o.target.z + Math.cos(o.yaw) * Math.cos(o.pitch) * o.dist);
    camera.lookAt(o.target);
  } else {
    camera.position.copy(cam.pos);
    camera.rotation.set(cam.pitch, cam.yaw, 0, "YXZ");
  }
}
const forward = () => new THREE.Vector3(-Math.sin(cam.yaw), 0, -Math.cos(cam.yaw));
function step(dt) {
  if (tween) {
    tween.t = Math.min(1, tween.t + dt / tween.dur);
    const e = tween.t < 0.5 ? 2 * tween.t * tween.t : 1 - Math.pow(-2 * tween.t + 2, 2) / 2;
    if (tween.pos) cam.pos.lerpVectors(tween.from, tween.pos, e);
    if (tween.yaw != null) { cam.yaw = tween.yaw0 + angleDelta(tween.yaw0, tween.yaw) * e; cam.pitch = tween.pitch0 + (tween.pitch - tween.pitch0) * e; }
    if (tween.t >= 1) { const done = tween.done; tween = null; done?.(); }
    return true;
  }
  if (P.mode !== "walk" || !keys.size) return false;
  const speed = (keys.has("shift") ? 7 : 3.6) * dt, f = forward(), r = new THREE.Vector3(-f.z, 0, f.x), v = new THREE.Vector3();
  if (keys.has("w") || keys.has("arrowup")) v.add(f);
  if (keys.has("s") || keys.has("arrowdown")) v.sub(f);
  if (keys.has("d") || keys.has("arrowright")) v.add(r);
  if (keys.has("a") || keys.has("arrowleft")) v.sub(r);
  if (v.lengthSq()) { cam.pos.addScaledVector(v.normalize(), speed); clampPos(); return true; }
  return false;
}
const angleDelta = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };
function clampPos() { const r = Math.hypot(cam.pos.x, cam.pos.z); if (r > 75) { cam.pos.x *= 75 / r; cam.pos.z *= 75 / r; } if (Math.hypot(cam.pos.x, cam.pos.z) < 1.9) { const a = Math.atan2(cam.pos.z, cam.pos.x); cam.pos.x = Math.cos(a) * 1.9; cam.pos.z = Math.sin(a) * 1.9; } }
function walkTo(point, look = null, dur = null) {
  const to = new THREE.Vector3(point.x, 1.7, point.z);
  const d = to.distanceTo(cam.pos);
  const lookAt = look ?? to.clone().add(to.clone().sub(cam.pos).setY(0).normalize());
  const dir = lookAt.clone().sub(to);
  const yaw = Math.atan2(-dir.x, -dir.z), pitch = Math.atan2(dir.y, Math.hypot(dir.x, dir.z)) * 0.9;
  if (reduced()) { cam.pos.copy(to); cam.yaw = yaw; cam.pitch = pitch; wake(); return Promise.resolve(); }
  return new Promise((res) => { tween = { t: 0, dur: dur ?? Math.min(3.2, 0.6 + d / 5), from: cam.pos.clone(), pos: to, yaw0: cam.yaw, yaw, pitch0: cam.pitch, pitch, done: res }; wake(); });
}
// Where to stand to look at an orb: in front of its pedestal, on the hall side.
function standFor(o) {
  const toHall = new THREE.Vector3(-o.ped.x, 0, -o.ped.z).normalize();
  return o.ped.clone().add(toHall.multiplyScalar(4.3)).setY(1.7);
}

const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
function pick(x, y) {
  const r = canvas.getBoundingClientRect();
  ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
  camera.updateMatrixWorld();
  ray.setFromCamera(ndc, camera);
  if (orbMesh) {
    // The halo is easier to hit than the core: test against a slightly enlarged sphere per orb.
    let best = null, bestD = Infinity;
    const sph = new THREE.Sphere(), hit = new THREE.Vector3();
    for (const o of orbData) { sph.set(o.p, Math.max(o.size * 1.6, 0.22)); if (ray.ray.intersectSphere(sph, hit)) { const d = hit.distanceTo(ray.ray.origin); if (d < bestD) { bestD = d; best = o; } } }
    if (best) return { orb: best };
  }
  const f = ray.intersectObject(gl.floor, false)[0];
  return f ? { floor: f.point } : null;
}
let drag = null;
canvas.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, moved: 0, yaw: cam.yaw, pitch: cam.pitch, oy: cam.orbit.yaw, op: cam.orbit.pitch }; canvas.setPointerCapture(e.pointerId); canvas.classList.add("drag"); canvas.focus(); wake(); });
canvas.addEventListener("pointermove", (e) => {
  if (!drag) { hover(e.clientX, e.clientY); return; }
  const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  drag.moved = Math.max(drag.moved, Math.hypot(dx, dy));
  if (P.mode === "orbit") { cam.orbit.yaw = drag.oy - dx * 0.006; cam.orbit.pitch = Math.max(0.08, Math.min(1.35, drag.op + dy * 0.004)); }
  else { cam.yaw = drag.yaw - dx * 0.0042; cam.pitch = Math.max(-1.1, Math.min(1.1, drag.pitch - dy * 0.0036)); }
  tween = null; wake();
});
canvas.addEventListener("pointerup", (e) => {
  const d = drag; drag = null; canvas.classList.remove("drag");
  if (!d || d.moved > 5) return;
  const hit = pick(e.clientX, e.clientY);
  if (hit?.orb) openCard(hit.orb.c.id, { fly: true });
  else if (hit?.floor && P.mode === "walk") walkTo(hit.floor);
});
canvas.addEventListener("pointercancel", () => { drag = null; canvas.classList.remove("drag"); });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  if (P.mode === "orbit") cam.orbit.dist = Math.max(6, Math.min(70, cam.orbit.dist * (e.deltaY > 0 ? 1.1 : 0.9)));
  else { cam.pos.addScaledVector(forward(), e.deltaY > 0 ? -0.8 : 0.8); clampPos(); }
  wake();
}, { passive: false });
function hover(x, y) {
  if (!gl || !orbMesh) return;
  const h = pick(x, y)?.orb ?? null;
  if (h !== hovered) { hovered = h; canvas.classList.toggle("hot", !!h); wake(); }
}
addEventListener("keydown", (e) => {
  if (e.target.closest?.("input, textarea, select, button, a") && e.key !== "Escape") return;
  const k = e.key.toLowerCase();
  if (k === "escape") { if (P.card) closeCard(); return; }
  if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "shift"].includes(k)) {
    if (P.mode === "orbit" && k !== "shift") setMode("walk");
    keys.add(k); tween = null; wake(); if (k.startsWith("arrow")) e.preventDefault();
  }
});
addEventListener("keyup", (e) => { keys.delete(e.key.toLowerCase()); });
addEventListener("blur", () => keys.clear());
function setMode(m) {
  P.mode = m; store.set("pl.mode", m);
  $("#pl-mode").setAttribute("aria-pressed", String(m === "orbit"));
  $("#pl-mode").textContent = m === "orbit" ? "Walk" : "Orbit";
  $("#pl-help").textContent = m === "orbit" ? "Drag to turn the hall · wheel to zoom · click an orb to open it · WASD to walk" : "WASD / arrows to walk · drag to look · click the floor to walk there · click an orb to open it";
  tween = null; wake();
}

// ---------- Frames: capped, idle-aware ----------
let running = false, lastInput = performance.now(), lastFrame = 0, fpsAcc = { n: 0, t: performance.now() };
function wake() { lastInput = performance.now(); P.idle = false; if (!running && gl && !P.list) { running = true; requestAnimationFrame(frame); } }
const v3 = new THREE.Vector3();
function frame(now) {
  if (document.hidden || P.list) { running = false; return; }
  const idleMs = now - lastInput;
  const active = !!tween || keys.size > 0 || !!drag;
  const budget = active || idleMs < 2500 ? 1000 / 60 - 1 : 1000 / 20;
  if (now - lastFrame < budget) { requestAnimationFrame(frame); return; }
  const dt = Math.min(0.05, (now - (lastFrame || now)) / 1000);
  lastFrame = now;
  if (step(dt)) lastInput = now;
  U.uTime.value = clock.getElapsedTime();
  if (!reduced()) { gl.coreG.rotation.y += dt * 0.25; gl.wire.rotation.x += dt * 0.08; }
  applyCamera();
  (composer ?? gl.renderer).render(scene, camera);
  placeLabels();
  placeGhost();
  P.frames++; fpsAcc.n++;
  if (now - fpsAcc.t > 1000) { P.fps = Math.round((fpsAcc.n * 1000) / (now - fpsAcc.t)); fpsAcc = { n: 0, t: now }; }
  // Idle pause: nothing has moved for 40 s → stop drawing until the next input or data change.
  if (idleMs > 40_000 && !active) { running = false; P.idle = true; return; }
  requestAnimationFrame(frame);
}
function placeLabels() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  // LOD: only the nearest orb labels (and the hovered / selected one) are shown.
  const orbLabels = labels.filter((l) => l.orb).map((l) => ({ l, d: l.at.distanceTo(camera.position) })).sort((a, b) => a.d - b.d);
  const allowed = new Set(orbLabels.slice(0, 28).map((x) => x.l));
  for (const l of labels) {
    const d = l.at.distanceTo(camera.position);
    v3.copy(l.at).project(camera);
    const vis = v3.z < 1 && v3.z > -1 && Math.abs(v3.x) < 1.15 && Math.abs(v3.y) < 1.15 && d < (P.mode === "orbit" && l.orb ? 45 : l.far) && (!l.orb || allowed.has(l) || l.orb === hovered || l.orb.c.id === P.card);
    if (!vis) { if (l.e.style.display !== "none") l.e.style.display = "none"; continue; }
    l.e.style.display = "";
    const x = (v3.x * 0.5 + 0.5) * w, y = (-v3.y * 0.5 + 0.5) * h;
    const fade = l.orb ? Math.max(0.25, 1 - d / l.far) : 1;
    l.e.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%) scale(${l.orb ? Math.max(0.75, Math.min(1.1, 4 / d)).toFixed(2) : 1})`;
    l.e.style.opacity = (l.orb === hovered || (l.orb && l.orb.c.id === P.card) ? 1 : fade).toFixed(2);
  }
}
function screenOf(o) {
  applyCamera(); camera.updateMatrixWorld();
  v3.copy(o.p).project(camera);
  const r = canvas.getBoundingClientRect();
  return { x: r.left + (v3.x * 0.5 + 0.5) * r.width, y: r.top + (-v3.y * 0.5 + 0.5) * r.height, onScreen: v3.z < 1 && Math.abs(v3.x) < 1 && Math.abs(v3.y) < 1 };
}

// ---------- The ghost guide ----------
let ghost = null, guideTarget = null, weakQueue = [];
async function setupGhost() {
  try {
    const { createView } = await import("./ghost-buddy-3d.js");
    const T = { quality: quality === "low" ? "low" : "balanced", size: 110, hidden: false, off: false, gaming: false, mood: "idle" };
    const view = createView({ T, test: {}, reduced, moving: () => !!guideTarget, peeking: () => false, fallback: () => {} });
    view.state({ ...T });
    ghost = { view, T };
    if (boot.outfit?.outfit) {
      try {
        const { createWardrobe } = await import("./ghost-accessories.js");
        const wd = createWardrobe(view.rig, { preview: true });
        view.frameHooks.push(wd.frame);
        wd.setOutfit(boot.outfit.outfit, boot.outfit.colors ?? {});
        ghost.wd = wd;
        P.outfit = wd.info?.().worn?.map((w) => w.id) ?? [];
      } catch (err) { P.outfitError = String(err?.message ?? err); }
    }
    view.kick();
    P.ghost = true;
  } catch (err) { P.ghostError = String(err?.message ?? err); $("#ghost").hidden = true; }
}
function placeGhost() {
  const wrap = $("#pl-ghostwrap");
  let x = 26, y = canvas.clientHeight - 230;
  if (guideTarget) { const s = screenOf(guideTarget); if (s.onScreen) { const r = canvas.getBoundingClientRect(); x = s.x - r.left - 190; y = s.y - r.top - 120; } }
  if (P.card && !guideTarget) { x = canvas.clientWidth - 560; y = 90; }
  x = Math.max(6, Math.min(canvas.clientWidth - 180, x)); y = Math.max(60, Math.min(canvas.clientHeight - 180, y));
  const tr = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  if (wrap.style.transform !== tr) wrap.style.transform = tr;
}
function say(html, buttons = []) {
  const b = $("#pl-bubble");
  b.hidden = !html;
  if (!html) return;
  b.innerHTML = `${html}${buttons.length ? `<div class="row">${buttons.map((x, i) => `<button class="gp-btn ${i ? "gp-btn-ghost" : "gp-btn-primary"} sm" data-b="${i}">${esc(x.label)}</button>`).join("")}</div>` : ""}`;
  b.querySelectorAll("[data-b]").forEach((el) => { el.onclick = () => buttons[+el.dataset.b].run(); });
  P.bubble = b.textContent;
}
function weakOnes() { return orbData.filter((o) => o.c.level === "weak" || o.c.due).sort((a, b) => a.c.mastery - b.c.mastery); }
async function leadToWeak() {
  if (!weakQueue.length) weakQueue = weakOnes();
  const o = weakQueue.shift();
  if (!o) { say("Nothing's red right now. Nice work!"); ghost?.view.play("celebrate", { seconds: 2 }); return; }
  if (P.mode !== "walk") setMode("walk");
  closeCard();
  guideTarget = o;
  ghost?.view.play("fly", { dur: 1.2 });
  say(`This way: <b>${esc(o.c.name)}</b>…`);
  await walkTo(standFor(o), o.p);
  ghost?.view.point({ side: "right" });
  setTimeout(() => ghost?.view.point(null), 2400);
  say(`<b>${esc(o.c.name)}</b> is at ${pct(o.c.mastery)}${o.c.due ? " and due for review" : ""}. Want to look at it?`,
    [{ label: "Open it", run: () => { openCard(o.c.id); } }, { label: weakQueue.length ? "Next weak one" : "Done", run: () => (weakQueue.length ? leadToWeak() : (guideTarget = null, say(""))) }]);
}

// ---------- The glass card ----------
let quizState = null;
function openCard(id, { fly = false } = {}) {
  const c = ST.concepts.find((x) => x.id === id);
  if (!c) return false;
  P.card = id;
  selected = orbData.find((o) => o.c.id === id) ?? null;
  if (fly && selected && P.mode === "walk" && selected.p.distanceTo(cam.pos) > 6) walkTo(standFor(selected), selected.p);
  if (fly && selected && P.mode === "orbit") { cam.orbit.target.copy(selected.p); cam.orbit.dist = Math.min(cam.orbit.dist, 12); }
  guideTarget = null;
  quizState = null;
  drawCard(c);
  ghost?.view.play("wave", { seconds: 1.2 });
  say("");
  wake();
  return true;
}
function closeCard() { P.card = null; selected = null; $("#pl-card").hidden = true; wake(); }
function drawCard(c) {
  const el = $("#pl-card");
  el.hidden = false;
  el.style.setProperty("--orb", masteryHex(c.mastery));
  el.innerHTML = `<button class="x" id="pl-x" aria-label="Close">×</button>
    <h2>${esc(c.name)}</h2><div class="unit">${esc(c.subjectName)} – ${esc(c.unit ?? "")}</div>
    <div class="pl-meter"><i style="width:${Math.max(4, c.mastery * 100)}%;background:${masteryHex(c.mastery)};box-shadow:0 0 14px ${masteryHex(c.mastery)}"></i></div>
    <div class="unit" id="pl-mastery">${LEVEL[c.level]} · ${pct(c.mastery)}${c.due ? " · needs review" : ""}</div>
    <h3>Notes</h3><p>${esc(c.summary || "No notes yet.")}</p>
    <div class="pl-acts"><button class="gp-btn gp-btn-primary sm" id="pl-quiz">Quiz me</button><a class="gp-btn gp-btn-glass sm" href="ghost://concepts?c=${encodeURIComponent(c.id)}">On the map</a></div>
    <div id="pl-quizbox"></div>
    ${c.flashcards.length ? `<h3>Flashcards</h3><div class="pl-cards">${c.flashcards.map((f, i) => `<div class="pl-flip" data-card="${i}" tabindex="0" role="button" aria-label="Flashcard: ${esc(f.q)}. Press to flip."><div><b>${esc(f.q)}</b><em>${esc(f.a)}</em></div></div>`).join("")}</div>` : ""}
    <h3>Sources</h3>${c.sources.map((s) => `<button class="pl-src" data-src="${s.id}"><i>${KIND[s.kind] ?? s.kind}</i><span>${esc(s.title || s.url || s.text)}</span></button>`).join("") || "<p>None yet.</p>"}`;
  $("#pl-x").onclick = closeCard;
  for (const f of el.querySelectorAll(".pl-flip")) { const flip = () => f.classList.toggle("on"); f.onclick = flip; f.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } }; }
  for (const b of el.querySelectorAll("[data-src]")) b.onclick = () => post("open", { id: c.id, source: b.dataset.src });
  $("#pl-quiz").onclick = () => quiz(c);
  if (quizState?.id === c.id) drawQuiz(c);
}
async function quiz(c, inPlace = false) {
  const box = $("#pl-quizbox");
  box.innerHTML = "<p>Writing a quick quiz…</p>";
  const j = await post("quiz", { id: c.id, inPlace }).catch((err) => ({ error: String(err) }));
  if (j.handedOff) { box.innerHTML = '<p>The tutor took it from here. <button class="gp-btn gp-btn-ghost sm" id="pl-here">Quiz me here</button></p>'; $("#pl-here").onclick = () => quiz(c, true); return; }
  if (!j.questions) { box.innerHTML = `<p>${esc(j.error ?? "Couldn't make a quiz.")}</p>`; return; }
  quizState = { id: c.id, questions: j.questions, answers: [] };
  drawQuiz(c);
}
function drawQuiz(c) {
  const box = $("#pl-quizbox"), q = quizState;
  if (!box || !q) return;
  box.innerHTML = q.questions.map((x, i) => `<div class="pl-q"><b>${i + 1}. ${esc(x.q)}</b>${x.options.map((o, k) => { const a = q.answers[i]; const cls = a == null ? "" : k === x.answer ? " right" : k === a ? " wrong" : ""; return `<button class="pl-opt${cls}" data-q="${i}" data-o="${k}"${a != null ? " disabled" : ""}>${esc(o)}</button>`; }).join("")}</div>`).join("")
    + (q.done ? `<p><b>${q.right} of ${q.questions.length} right.</b> The orb's colour follows.</p>` : "");
  for (const b of box.querySelectorAll(".pl-opt")) b.onclick = () => {
    const i = +b.dataset.q; if (q.answers[i] != null) return;
    q.answers[i] = +b.dataset.o;
    if (q.answers.filter((x) => x != null).length === q.questions.length && !q.done) {
      q.done = true; q.right = q.questions.filter((x, k) => q.answers[k] === x.answer).length;
      if (q.right === q.questions.length) ghost?.view.play("celebrate", { seconds: 2 });
      post("result", { id: c.id, score: q.right / q.questions.length, kind: "quiz" });
    }
    drawQuiz(c);
  };
}

// ---------- The list view (accessible fallback) ----------
function renderList() {
  const el = $("#pl-list");
  el.hidden = !P.list;
  if (!P.list) return;
  const subs = ST.subjects.filter((s) => ST.units.some((u) => u.subject === s.id));
  el.innerHTML = subs.length ? subs.map((s) => `<h2>${esc(s.name)}</h2>${ST.units.filter((u) => u.subject === s.id).map((u) => `<h3>${esc(u.name)}</h3>${ST.concepts.filter((c) => c.unitId === u.id).sort((a, b) => a.mastery - b.mastery).map((c) =>
    `<button class="it" data-id="${c.id}"><span class="dot" style="background:${masteryHex(c.mastery)};box-shadow:0 0 8px ${masteryHex(c.mastery)}"></span>${esc(c.name)}<span class="m">${LEVEL[c.level]} · ${pct(c.mastery)}${c.due ? " · review" : ""}</span></button>`).join("")}`).join("")}`).join("")
    : "<h2>Your palace is empty</h2><p>Turn on the study graph on the concept map and study as usual.</p>";
  for (const b of el.querySelectorAll("[data-id]")) b.onclick = () => openCard(b.dataset.id);
  P.listItems = el.querySelectorAll("[data-id]").length;
}
function setList(on) {
  P.list = !!on; store.set("pl.list", on ? "1" : "0");
  $("#pl-listbtn").setAttribute("aria-pressed", String(P.list));
  $("#pl-listbtn").textContent = P.list ? "3D view" : "List view";
  $("#pl-help").hidden = P.list || !gl; $("#pl-labels").hidden = P.list; canvas.hidden = P.list || !gl; $("#pl-ghostwrap").hidden = P.list;
  renderList(); subline();
  if (!P.list) wake();
}

// ---------- Start ----------
$("#pl-mode").onclick = () => setMode(P.mode === "orbit" ? "walk" : "orbit");
$("#pl-weak").onclick = () => { weakQueue = []; leadToWeak(); };
$("#pl-listbtn").onclick = () => setList(!P.list);
$("#pl-quality").textContent = quality === "low" ? "Low" : "High";
$("#pl-quality").onclick = () => {
  quality = quality === "low" ? "high" : "low"; store.set("pl.quality", quality);
  $("#pl-quality").textContent = quality === "low" ? "Low" : "High";
  if (gl) { scene.remove(gl.dust, gl.stars); disposeTree(gl.dust); disposeTree(gl.stars); gl.dust = makeDust(Q().dust); gl.stars = makeStars(Q().stars); scene.add(gl.dust, gl.stars); buildComposer(); }
  P.quality = quality;
};
P.quality = quality;
P.clickOrb = (id) => { const o = orbData.find((x) => x.c.id === id); if (!o || !gl) return false; const s = screenOf(o); if (!s.onScreen) return { offscreen: true }; const hit = pick(s.x, s.y); if (hit?.orb?.c.id === id) { openCard(id); return true; } return { missed: hit?.orb?.c.id ?? null }; };
P.openCard = (id) => openCard(id);
P.lookAt = async (id, { instant = true } = {}) => { const o = orbData.find((x) => x.c.id === id); if (!o) return false; if (P.mode !== "walk") setMode("walk"); if (instant) { const s = standFor(o); cam.pos.copy(s); const d = o.p.clone().sub(s); cam.yaw = Math.atan2(-d.x, -d.z); cam.pitch = Math.atan2(d.y, Math.hypot(d.x, d.z)) * 0.9; wake(); } else await walkTo(standFor(o), o.p); return true; };
P.view = (o) => { if (o.mode) setMode(o.mode); if (o.orbit) Object.assign(cam.orbit, o.orbit); if (o.pos) cam.pos.fromArray(o.pos); if (o.yaw != null) cam.yaw = o.yaw; if (o.pitch != null) cam.pitch = o.pitch; wake(); };
P.lead = leadToWeak;
P.setList = setList;
P.colorOf = (id) => P.orbs.find((o) => o.id === id)?.color ?? null;

try {
  setupGl();
  build();
  addEventListener("resize", resize);
  new ResizeObserver(resize).observe(canvas);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
  setMode(store.get("pl.mode") === "orbit" ? "orbit" : "walk");
  P.mode = store.get("pl.mode") === "orbit" ? "orbit" : "walk";
  resize();
  setTimeout(() => { $("#pl-help").style.opacity = "0"; }, 9000);
} catch (err) {
  P.error = String(err?.message ?? err); P.gl = false; gl = null;
  canvas.hidden = true; $("#pl-nogl").hidden = false; $("#pl-mode").hidden = true; $("#pl-quality").hidden = true; $("#pl-weak").hidden = true;
}
subline();
setList(!gl || store.get("pl.list") === "1");
if (gl) {
  setupGhost().then(() => {
    const weak = weakOnes();
    if (weak.length) say(`Want to review the red ones? ${weak.length === 1 ? "There's one" : `There are ${weak.length}`} waiting.`, [{ label: "Lead the way", run: () => { weakQueue = []; leadToWeak(); } }, { label: "Not now", run: () => say("") }]);
    else if (!orbData.length) say("Welcome to your memory palace! It fills up as you study.");
    else say("Everything's looking bright. Walk around, or click an orb to review it.");
    placeGhost();
  });
}
if (boot.focus && gl) setTimeout(() => { P.lookAt(boot.focus); openCard(boot.focus); }, 300);
setTimeout(poll, 2000);
P.ready = true;
