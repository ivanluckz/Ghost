// The ghost buddy in 3D (ui/ghost-buddy.html): Ghost-Prime's ghost built procedurally in three.js and
// animated by ui/ghost-anim.js. ui/ghost-buddy.js (the page's classic script: IPC, bubble, menu) hands
// it moods, reactions, flights and the cursor through window.GhostBuddy; if anything here fails (no
// WebGL, a software-only GPU, a lost context, a missing file) the page keeps its CSS/SVG ghost.
//
//   model      a lathe body (dome head, gently flared sides, a scalloped hem) with a sculpted
//              cross-section; the hem ripples like cloth in the vertex shader (noise + travelling
//              waves, trailing behind when it moves); the top bends for head turns and nods
//   look       MeshPhysicalMaterial (clearcoat, sheen) lit by a RoomEnvironment PMREM + key light, a
//              logo gradient (mk-1 → mk-3) and a fresnel rim/inner glow in the accent colour; emissive
//              slanted eyes with lids (blink), happy ^^ eyes, mouth, blush, nub arms; soft contact
//              shadow; sparkles, bursts, orbiting sparks and Zzz; bloom + ACES tone mapping
//   frames     only while visible: ~60 fps while something moves, ~15 fps when idle for a few seconds,
//              stopped when hidden, parked, or tiny in gaming mode (one still frame); quality
//              High / Balanced / Low (settings) sets pixel ratio, MSAA, bloom and particle counts
//   modules    three from node_modules/three/build; the examples (RoomEnvironment, EffectComposer…)
//              from electron/vendor/three, which scripts/build.js fills from THREE_EXAMPLES
//              (electron/three-files.js) because electron-builder drops node_modules "examples".

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { ShaderPass } from "three/addons/postprocessing/ShaderPass.js";
import { Animator } from "./ghost-anim.js";
import { loadAddons } from "./ghost-addons.js";

const GB = window.GhostBuddy;
const QUALITY = {
  high: { dpr: 1.5, samples: 4, bloom: true, sparkles: 46, burst: 70, segs: 160, rings: 72 },
  balanced: { dpr: 1.25, samples: 2, bloom: true, sparkles: 26, burst: 48, segs: 120, rings: 56 },
  low: { dpr: 1, samples: 0, bloom: false, sparkles: 10, burst: 24, segs: 72, rings: 40 },
};
const CANVAS_K = 2.6; // canvas size / ghost size (room for flights' scale-up, jumps, bloom and sparkles)
const MODEL_H = 0.98; // the model's height in world units (top of the dome to the hem's tips)
const PX_K = 0.84 / MODEL_H; // ghost px per world unit, per px of S (the SVG ghost's body is 0.84·S tall)
const FOV = 24;

// ---------- Geometry ----------
const TOP = 0.53, R = 0.4, ZS = 0.84, Y_SHOULDER = 0.13, Y_HEM = -0.4, NOTCH = 0.11, TIPS = 8;
function bodyGeometry(segs, rings) {
  // The profile, top → bottom: a dome, sides flaring a little, denser towards the hem.
  const pts = [];
  const domeN = Math.round(rings * 0.38), sideN = rings - domeN;
  for (let i = 0; i <= domeN; i++) {
    const a = (i / domeN) * Math.PI / 2;
    pts.push(new THREE.Vector2(Math.max(1e-4, Math.sin(a) * R), Y_SHOULDER + Math.cos(a) * (TOP - Y_SHOULDER)));
  }
  for (let i = 1; i <= sideN; i++) {
    const u = Math.pow(i / sideN, 0.8);
    const y = Y_SHOULDER + (Y_HEM - Y_SHOULDER) * u;
    const r = R * (1 + 0.035 * Math.sin(u * Math.PI) + 0.085 * u * u); // a soft belly, a flared hem
    pts.push(new THREE.Vector2(r, y));
  }
  pts.reverse(); // lathe winds bottom → top so the outside faces out
  const g = new THREE.LatheGeometry(pts, segs);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const th = Math.atan2(x, z); // 0 = front
    // Scallops: the hem's edge pulled up between the tips (the logo's zig-zag, softened).
    const w = 1 - THREE.MathUtils.smoothstep(y, Y_HEM, Y_HEM + 0.24); // 0 above the hem band, 1 at the edge
    const notch = Math.pow(0.5 + 0.5 * Math.cos(th * TIPS), 1.6);
    y += NOTCH * notch * w * w;
    z *= ZS;
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}
const surfZ = (x, r = R) => ZS * Math.sqrt(Math.max(0, r * r - x * x));

// ---------- Materials ----------
const NOISE = `
float gbHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gbNoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gbHash(i), gbHash(i + vec2(1, 0)), u.x), mix(gbHash(i + vec2(0, 1)), gbHash(i + vec2(1, 1)), u.x), u.y); }
mat3 gbRot(vec3 a){ float cx = cos(a.x), sx = sin(a.x), cy = cos(a.y), sy = sin(a.y), cz = cos(a.z), sz = sin(a.z);
  return mat3(cy*cz, cy*sz, -sy, sx*sy*cz - cx*sz, sx*sy*sz + cx*cz, sx*cy, cx*sy*cz + sx*sz, cx*sy*sz - sx*cz, cx*cy); }`;

function ghostMaterial(U, { hem = true } = {}) {
  const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.14,
    sheen: 0.3, sheenRoughness: 0.5, sheenColor: new THREE.Color(0xff8866), transparent: hem, side: hem ? THREE.DoubleSide : THREE.FrontSide, envMapIntensity: 1 });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `#include <common>
uniform float uTime, uHemAmp, uHemSpeed, uFlare; uniform vec2 uDrag; uniform vec3 uBend;
varying float vGy; varying float vHem; ${NOISE}`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
float gbW = ${hem ? `smoothstep(${Y_SHOULDER - 0.12}, ${TOP}, position.y)` : "0.0"};
mat3 gbR = gbRot(uBend * gbW);
objectNormal = gbR * objectNormal;`)
      .replace("#include <begin_vertex>", `vec3 transformed = vec3(position);
float hw = ${hem ? `1.0 - smoothstep(${Y_HEM - 0.02}, ${Y_HEM + 0.36}, position.y)` : "0.0"};
float th = atan(position.x, position.z / ${ZS.toFixed(3)});
float tt = uTime * uHemSpeed;
float wave = sin(th * 3.0 - tt * 2.1) * 0.55 + sin(th * 5.0 + tt * 1.35) * 0.28 + (gbNoise(vec2(th * 1.7 + 4.0, tt * 0.8)) - 0.5) * 0.9;
transformed.y += wave * 0.032 * uHemAmp * hw * hw;
transformed.xz *= 1.0 + (wave * 0.045 * uHemAmp + uFlare) * hw;
transformed.xy -= uDrag * hw * hw;
transformed = gbR * (transformed - vec3(0.0, ${Y_SHOULDER - 0.12}, 0.0)) + vec3(0.0, ${Y_SHOULDER - 0.12}, 0.0);
vGy = position.y; vHem = hw;`);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
uniform vec3 uColTop, uColMid, uColBot, uRim; uniform float uRimK, uGlow, uDim, uInner, uFlat;
varying float vGy; varying float vHem;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
float gy = clamp((vGy - ${Y_HEM}) / ${(TOP - Y_HEM).toFixed(3)}, 0.0, 1.0);
vec3 grad = gy > 0.5 ? mix(uColMid, uColTop, smoothstep(0.5, 1.0, gy)) : mix(uColBot, uColMid, smoothstep(0.0, 0.5, gy));
grad = mix(grad, uColMid, uFlat);
diffuseColor.rgb = grad * (1.0 - uDim * 0.45);
if (!gl_FrontFacing) diffuseColor.rgb *= 0.4;
diffuseColor.a *= mix(1.0, 0.8, vHem * vHem);`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
vec3 gbV = normalize(vViewPosition);
float fres = pow(1.0 - clamp(abs(dot(normal, gbV)), 0.0, 1.0), 3.0);
totalEmissiveRadiance += (uRim * fres * uRimK + grad * uInner * (0.55 + 0.45 * gy)) * uGlow * (gl_FrontFacing ? 1.0 : 0.35);`);
  };
  m.customProgramCacheKey = () => (hem ? "gb-body" : "gb-limb");
  return m;
}

// The last pass: unpremultiply, ACES tone mapping, sRGB, premultiply again (the window is transparent:
// bloom's glow keeps its own alpha so it shows over whatever is behind the ghost).
const OutShader = {
  uniforms: { tDiffuse: { value: null }, exposure: { value: 1.0 } },
  vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
  fragmentShader: `uniform sampler2D tDiffuse; uniform float exposure; varying vec2 vUv;
vec3 aces(vec3 x){ x *= exposure * 0.85; return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 srgb(vec3 c){ return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main(){ vec4 t = texture2D(tDiffuse, vUv); float a0 = clamp(t.a, 0.0, 1.0);
  // Bloom's faintest tails would tint the whole canvas square: fade them out near zero.
  float a = a0 * smoothstep(0.012, 0.07, a0);
  if (a < 0.002) { gl_FragColor = vec4(0.0); return; }
  gl_FragColor = vec4(srgb(aces(t.rgb / max(t.a, 1e-4))) * a, a); }`,
};

// Soft round sparkle points (additive).
function sparkleMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uAmount: { value: 1 }, uPx: { value: 100 } },
    vertexShader: `attribute vec4 seed; attribute vec3 color; uniform float uTime, uAmount, uPx; varying vec3 vC; varying float vA;
void main(){ float life = fract(seed.w + uTime * (0.12 + seed.z * 0.1)); vec3 p = position;
  p.y += life * 0.9 - 0.25; p.x += sin(uTime * (0.6 + seed.z) + seed.w * 6.28) * 0.05;
  vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv;
  float tw = 0.55 + 0.45 * sin(uTime * (3.0 + seed.z * 4.0) + seed.w * 40.0);
  vA = smoothstep(0.0, 0.15, life) * (1.0 - smoothstep(0.65, 1.0, life)) * tw * step(seed.x, uAmount);
  gl_PointSize = uPx * (0.018 + seed.y * 0.022) / -mv.z; vC = color; }`,
    fragmentShader: `varying vec3 vC; varying float vA;
void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0; float core = exp(-r * r * 6.0);
  float star = max(0.0, 1.0 - abs(d.x) * 14.0) * max(0.0, 1.0 - abs(d.y) * 2.2) + max(0.0, 1.0 - abs(d.y) * 14.0) * max(0.0, 1.0 - abs(d.x) * 2.2);
  float a = (core + star * 0.5) * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC * a * 2.2, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}
function burstMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uPx: { value: 100 } },
    vertexShader: `attribute float alpha; attribute float size; attribute vec3 color; uniform float uPx; varying vec3 vC; varying float vA;
void main(){ vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = uPx * size / -mv.z; vC = color; vA = alpha; }`,
    fragmentShader: `varying vec3 vC; varying float vA;
void main(){ vec2 d = gl_PointCoord - 0.5; float r = length(d) * 2.0; float a = exp(-r * r * 5.0) * vA;
  float star = max(0.0, 1.0 - abs(d.x) * 12.0) * max(0.0, 1.0 - abs(d.y) * 2.0) + max(0.0, 1.0 - abs(d.y) * 12.0) * max(0.0, 1.0 - abs(d.x) * 2.0);
  a += star * 0.6 * vA; if (a < 0.01) discard; gl_FragColor = vec4(vC * a * 2.4, a); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}
function shadowMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uA: { value: 0.5 } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "uniform float uA; varying vec2 vUv; void main(){ float r = length((vUv - 0.5) * 2.0); float a = pow(max(0.0, 1.0 - r * r), 2.2) * uA; gl_FragColor = vec4(0.0, 0.0, 0.0, a); }",
    transparent: true, depthWrite: false,
  });
}
function zTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d");
  g.font = "italic 800 52px system-ui, Segoe UI, sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
  g.shadowColor = "rgba(255,80,100,.9)"; g.shadowBlur = 10; g.fillStyle = "#fff"; g.fillText("Z", 32, 34);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- Theme colours from the page's tokens (window.applyLook sets them) ----------
function themeColors() {
  const cs = getComputedStyle(document.body);
  const col = (v, d) => { const s = cs.getPropertyValue(v).trim(); try { return new THREE.Color().setStyle(s || d, THREE.SRGBColorSpace); } catch { return new THREE.Color(d); } };
  return { top: col("--gp-mk-1", "#ff6a45"), mid: col("--gp-mk-2", "#ff1a3c"), bot: col("--gp-mk-3", "#a3001a"), deep: col("--gp-mk-4", "#2a0007"),
    accent: col("--gp-accent", "#ff1a3c"), ember: col("--gp-ember", "#ff4d2e"), eye: col("--gp-mk-eye-hot", "#fff3ee"), day: document.body.classList.contains("theme-day") };
}

// ---------- The view ----------
export function createView(host) { // (exported for ghost://wardrobe's live preview, electron/ghost-wardrobe.js)
  const T = host.T;
  let quality = QUALITY[T.quality] ? T.quality : "balanced", Q = QUALITY[quality];
  let colors = null; // the theme's colours (applyColors)
  const canvas = document.createElement("canvas");
  canvas.className = "gl";
  canvas.setAttribute("aria-hidden", "true");
  const ghostEl = document.getElementById("ghost");
  ghostEl.prepend(canvas);

  let renderer;
  const makeRenderer = () => {
    const r = new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: !Q.bloom, powerPreference: "low-power", failIfMajorPerformanceCaveat: true, preserveDrawingBuffer: false, stencil: false });
    r.setClearColor(0x000000, 0);
    const gl = r.getContext(), info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
    if (/swiftshader|software|llvmpipe/i.test(name)) { r.dispose(); throw new Error(`software WebGL (${name})`); }
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = Q.bloom ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 0.95;
    return r;
  };
  renderer = makeRenderer();

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 50);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.environment = envTex;
  scene.environmentIntensity = 0.26;

  const key = new THREE.DirectionalLight(0xfff4ee, 1.25); key.position.set(-2.2, 3.2, 4); scene.add(key);
  const back = new THREE.DirectionalLight(0xffffff, 1.2); back.position.set(2.5, 1.5, -3); scene.add(back);
  const fill = new THREE.HemisphereLight(0xffeef0, 0x220008, 0.5); scene.add(fill);

  // Uniforms shared by the body and the arms.
  const U = { uTime: { value: 0 }, uHemAmp: { value: 1 }, uHemSpeed: { value: 1 }, uFlare: { value: 0 }, uDrag: { value: new THREE.Vector2() }, uBend: { value: new THREE.Vector3() },
    uColTop: { value: new THREE.Color() }, uColMid: { value: new THREE.Color() }, uColBot: { value: new THREE.Color() }, uRim: { value: new THREE.Color() },
    uRimK: { value: 0.85 }, uGlow: { value: 1 }, uDim: { value: 0 }, uInner: { value: 0.035 }, uFlat: { value: 0 } };
  const UL = { ...U, uBend: { value: new THREE.Vector3() }, uFlat: { value: 0.65 } }; // limbs: flat colour, no bend

  const root = new THREE.Group(); scene.add(root); // body transforms (pose.body)
  const bodyMat = ghostMaterial(U);
  let body = new THREE.Mesh(bodyGeometry(Q.segs, Q.rings), bodyMat);
  body.renderOrder = 2;
  root.add(body);

  // The face rides on a pivot that follows the top's bend (the vertex shader bends the body the same way).
  const pivotY = Y_SHOULDER - 0.12;
  const face = new THREE.Group(); face.position.y = pivotY; root.add(face);
  const eyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eyeShape = () => {
    // The logo's slanted eye (a parallelogram leaning right), with rounded corners.
    const k = 0.034, P = [[0, 0], [2.7, 0], [5.3, 7], [2.6, 7]].map(([x, y]) => new THREE.Vector2((x - 2.65) * k, (y - 3.5) * k));
    const s = new THREE.Shape(), rr = 0.32;
    for (let i = 0; i < 4; i++) {
      const a = P[(i + 3) % 4], b = P[i], c = P[(i + 1) % 4];
      const p1 = b.clone().lerp(a, rr * 0.5), p2 = b.clone().lerp(c, rr * 0.25);
      if (i === 0) s.moveTo(p1.x, p1.y); else s.lineTo(p1.x, p1.y);
      s.quadraticCurveTo(b.x, b.y, p2.x, p2.y);
    }
    s.closePath();
    const g = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.007, bevelSegments: 3, curveSegments: 6 });
    g.center();
    return g;
  };
  const eyeGeo = eyeShape();
  const happyGeo = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.065, -0.03, 0), new THREE.Vector3(0, 0.07, 0), new THREE.Vector3(0.065, -0.03, 0)), 16, 0.016, 6, false);
  const eyes = [-1, 1].map((s) => {
    const g = new THREE.Group();
    const x = s * 0.122, y = 0.1 - pivotY;
    g.position.set(x, y, surfZ(x) + 0.004);
    g.rotation.y = Math.atan2(x, surfZ(x) / ZS) * 0.9;
    const slant = new THREE.Mesh(eyeGeo, eyeMat), happy = new THREE.Mesh(happyGeo, eyeMat);
    happy.scale.setScalar(0.001);
    g.add(slant, happy); face.add(g);
    return { g, slant, happy, x, y };
  });
  const darkMat = new THREE.MeshBasicMaterial({ color: 0x1a0004 });
  const mouth = new THREE.Mesh(new THREE.CircleGeometry(0.045, 24), darkMat);
  mouth.position.set(0, -0.07 - pivotY, surfZ(0) + 0.02); face.add(mouth);
  const smile = new THREE.Mesh(new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.05, 0.012, 0), new THREE.Vector3(0, -0.045, 0), new THREE.Vector3(0.05, 0.012, 0)), 12, 0.011, 5, false), darkMat);
  smile.position.copy(mouth.position); face.add(smile);
  const blushMat = new THREE.MeshBasicMaterial({ color: 0xff8fa3, transparent: true, opacity: 0, depthWrite: false });
  const blushes = [-1, 1].map((s) => {
    const m = new THREE.Mesh(new THREE.CircleGeometry(0.04, 20), blushMat);
    const x = s * 0.235; m.position.set(x, 0.02 - pivotY, surfZ(x) + 0.016); m.rotation.y = Math.atan2(x, surfZ(x) / ZS); m.scale.set(1.3, 0.6, 1);
    face.add(m); return m;
  });

  // Nub arms: a capsule hanging from the shoulder.
  const limbMat = ghostMaterial(UL, { hem: false });
  const armGeo = new THREE.CapsuleGeometry(0.054, 0.13, 6, 14); armGeo.translate(0, -0.1, 0);
  const arms = [-1, 1].map((s) => {
    const pivot = new THREE.Group(); pivot.position.set(s * 0.36, -0.04, 0.12);
    const m = new THREE.Mesh(armGeo, limbMat); pivot.add(m); root.add(pivot);
    return { pivot, m, s };
  });

  // Contact shadow (stays on the ground).
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), shadowMaterial());
  shadow.position.set(0, Y_HEM - 0.16, -0.1); shadow.scale.set(0.78, 0.17, 1); shadow.renderOrder = 0;
  scene.add(shadow);

  // Ambient sparkles.
  let sparkles = null;
  const sparkleMat = sparkleMaterial();
  function buildSparkles(n) {
    if (sparkles) { scene.remove(sparkles); sparkles.geometry.dispose(); }
    const g = new THREE.BufferGeometry(), pos = new Float32Array(n * 3), seed = new Float32Array(n * 4), col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.42 + Math.random() * 0.42;
      pos.set([Math.sin(a) * r, -0.45 + Math.random() * 0.5, Math.cos(a) * r * 0.6 - 0.05], i * 3);
      seed.set([i / n, Math.random(), Math.random(), Math.random()], i * 4);
    }
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("seed", new THREE.BufferAttribute(seed, 4)); g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    sparkles = new THREE.Points(g, sparkleMat); sparkles.renderOrder = 3; sparkles.frustumCulled = false;
    scene.add(sparkles);
    paintSparkles();
  }
  // Bursts and the orbiting sparks share one pool simulated on the CPU.
  const POOL = 96;
  const bg = new THREE.BufferGeometry(), bPos = new Float32Array(POOL * 3), bAlpha = new Float32Array(POOL), bSize = new Float32Array(POOL), bCol = new Float32Array(POOL * 3);
  bg.setAttribute("position", new THREE.BufferAttribute(bPos, 3)); bg.setAttribute("alpha", new THREE.BufferAttribute(bAlpha, 1));
  bg.setAttribute("size", new THREE.BufferAttribute(bSize, 1)); bg.setAttribute("color", new THREE.BufferAttribute(bCol, 3));
  const burstMat = burstMaterial();
  const burst = new THREE.Points(bg, burstMat); burst.frustumCulled = false; burst.renderOrder = 4; scene.add(burst);
  const parts = Array.from({ length: POOL }, () => ({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0.03, c: 0 }));
  let palette = [];
  // Zzz
  const zMat = new THREE.SpriteMaterial({ map: zTexture(), transparent: true, depthWrite: false, opacity: 0 });
  const zs = [0, 1, 2].map((i) => { const s = new THREE.Sprite(zMat.clone()); s.renderOrder = 5; scene.add(s); return { s, ph: i / 3 }; });

  // ---------- Post-processing ----------
  let composer = null, bloom = null, outPass = null;
  function buildComposer() {
    composer?.dispose?.(); composer = null; bloom = null;
    if (!Q.bloom) return;
    const rt = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: Q.samples });
    composer = new EffectComposer(renderer, rt);
    composer.addPass(new RenderPass(scene, camera));
    bloom = new UnrealBloomPass(new THREE.Vector2(64, 64), 0.32, 0.12, 0.92);
    composer.addPass(bloom);
    tintBloom();
    outPass = new ShaderPass(OutShader);
    composer.addPass(outPass);
  }
  buildComposer();

  // ---------- Size, colours ----------
  let S = 62, C = 160, pxPerUnit = 1;
  function setSize(s) {
    S = s; C = Math.round(S * CANVAS_K);
    const dpr = Math.min(window.devicePixelRatio || 1, Q.dpr);
    canvas.style.width = canvas.style.height = `${C}px`;
    canvas.style.left = canvas.style.top = `${Math.round((S - C) / 2)}px`;
    renderer.setPixelRatio(dpr);
    renderer.setSize(C, C, false);
    composer?.setPixelRatio(dpr); composer?.setSize(C, C);
    pxPerUnit = S * PX_K;
    const viewH = C / pxPerUnit, dist = viewH / 2 / Math.tan((FOV * Math.PI) / 360);
    camera.position.set(0, 0.32, dist); camera.lookAt(0, 0.045, 0); camera.updateProjectionMatrix();
    const px = C * dpr / (2 * Math.tan((FOV * Math.PI) / 360)); // gl_PointSize per world unit at distance 1
    sparkleMat.uniforms.uPx.value = px; burstMat.uniforms.uPx.value = px;
  }

  // The glow takes the accent colour (a white halo from the eyes would wash the body out).
  function tintBloom() {
    if (!bloom || !colors) return;
    const c = colors.accent.clone().lerp(colors.ember, 0.3).lerp(new THREE.Color(1, 1, 1), 0.25);
    bloom.bloomTintColors.forEach((v, i) => v.set(c.r, c.g, c.b).multiplyScalar(i < 2 ? 1 : 0.8));
  }
  function paintSparkles() {
    if (!sparkles || !colors) return;
    const c = sparkles.geometry.attributes.color, pal = [colors.ember, colors.accent, colors.top, new THREE.Color(1, 0.92, 0.85)];
    for (let i = 0; i < c.count; i++) { const k = pal[i % pal.length]; c.setXYZ(i, k.r, k.g, k.b); }
    c.needsUpdate = true;
  }
  function applyColors() {
    colors = themeColors();
    U.uColTop.value.copy(colors.top); U.uColMid.value.copy(colors.mid); U.uColBot.value.copy(colors.bot).lerp(colors.deep, 0.15);
    U.uRim.value.copy(colors.accent).lerp(colors.ember, 0.35).multiplyScalar(1.1);
    U.uInner.value = colors.day ? 0.02 : 0.035;
    bodyMat.sheenColor.copy(colors.ember);
    limbMat.sheenColor.copy(colors.ember);
    eyeMat.color.copy(colors.eye).multiplyScalar(Q.bloom ? 1.35 : 1.05);
    darkMat.color.copy(colors.deep).multiplyScalar(0.5);
    back.color.copy(colors.accent).lerp(new THREE.Color(1, 1, 1), 0.3);
    // The fill light's ground tone follows the theme too: a fixed crimson showed as a red fringe on
    // the soft edges once the glow pass unpremultiplies them (any accent other than crimson).
    fill.color.copy(colors.accent).lerp(new THREE.Color(1, 1, 1), 0.9);
    fill.groundColor.copy(colors.deep);
    palette = [colors.accent, colors.ember, colors.top, new THREE.Color(1, 1, 1), new THREE.Color(1, 0.83, 0.42)];
    tintBloom();
    paintSparkles();
  }
  applyColors();
  // The accent and Night/Day arrive as classes on <body> (ui/overlay-look.js), sometimes after the
  // ghost is built: re-read the colours whenever they change, or it keeps the start-up crimson.
  const lookOf = () => document.body.className.split(/\s+/).filter((c) => c.startsWith("accent-") || c === "theme-day").join(" ");
  let lookKey = lookOf();
  new MutationObserver(() => {
    const k = lookOf();
    if (k === lookKey) return;
    lookKey = k; applyColors(); kick();
  }).observe(document.body, { attributes: true, attributeFilter: ["class", "style"] });
  // The tokens are registered properties that fade (ghost-prime.css): read them again once the fade ends.
  let fadeT = 0;
  document.body.addEventListener("transitionend", (e) => {
    if (e.target !== document.body || !/^--gp-(accent|ember|mk-)/.test(e.propertyName)) return;
    clearTimeout(fadeT); fadeT = setTimeout(() => { applyColors(); kick(); }, 30);
  });
  setTimeout(() => { applyColors(); kick(); }, 1500); // and once after start-up, whatever arrived meanwhile
  buildSparkles(Q.sparkles);
  setSize(T.size || 62);

  // ---------- Effects ----------
  function emitSparkles(n) {
    n = Math.min(n, Q.burst);
    for (let i = 0, made = 0; i < POOL && made < n; i++) {
      const p = parts[i]; if (p.life > 0) continue;
      const a = Math.random() * Math.PI * 2, up = 0.4 + Math.random() * 0.9, v = 0.7 + Math.random() * 1.0;
      Object.assign(p, { life: 0.0001, max: 0.8 + Math.random() * 0.7, x: root.position.x, y: root.position.y + 0.15, z: 0.1, vx: Math.cos(a) * v * 0.9, vy: up * v * 1.2, vz: Math.sin(a) * v * 0.5,
        size: 0.025 + Math.random() * 0.03, c: Math.floor(Math.random() * palette.length), orbit: false });
      made++;
    }
  }
  function stepParticles(dt, pose, t) {
    let alive = 0;
    // Orbiting sparks while it thinks (three bright points on a tilted ring).
    for (let i = 0; i < 3; i++) {
      const p = parts[POOL - 1 - i];
      if (pose.particles.orbit > 0.02 && !host.reduced()) {
        const a = t * 3.6 + (i * Math.PI * 2) / 3;
        Object.assign(p, { orbit: true, life: 0.5, max: 1, x: root.position.x + Math.cos(a) * 0.58, y: root.position.y + 0.1 + Math.sin(a) * 0.14, z: Math.sin(a) * 0.4, size: 0.045, c: i === 2 ? 3 : i });
        p.alpha = pose.particles.orbit;
      } else if (p.orbit) { p.life = 0; p.orbit = false; }
    }
    for (let i = 0; i < POOL; i++) {
      const p = parts[i];
      if (p.life <= 0) { bAlpha[i] = 0; continue; }
      alive++;
      if (!p.orbit) {
        p.life += dt; p.vy -= 1.6 * dt; p.vx *= 1 - dt * 0.8; p.vz *= 1 - dt * 0.8;
        p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
        if (p.life >= p.max) { p.life = 0; bAlpha[i] = 0; continue; }
        const q = p.life / p.max; p.alpha = Math.min(1, q * 8) * (1 - q * q);
      }
      bPos[i * 3] = p.x; bPos[i * 3 + 1] = p.y; bPos[i * 3 + 2] = p.z;
      bAlpha[i] = p.alpha; bSize[i] = p.size;
      const k = palette[p.c] ?? palette[0]; bCol[i * 3] = k.r; bCol[i * 3 + 1] = k.g; bCol[i * 3 + 2] = k.b;
    }
    for (const a of Object.values(bg.attributes)) a.needsUpdate = true;
    burst.visible = alive > 0;
    return alive;
  }

  // ---------- Pose → model ----------
  const anim = new Animator();
  let vel = { x: 0, y: 0 }, lastAt = null, flightVel = { x: 0, y: 0 };
  function apply(pose, dt, t) {
    const b = pose.body, sq = Math.max(0.5, b.squash);
    root.position.set(b.x, b.y, b.z);
    root.rotation.set(b.rotX, b.rotY, b.rotZ);
    root.scale.set(b.scale / Math.sqrt(sq), b.scale * sq, b.scale / Math.sqrt(sq));
    U.uBend.value.set(pose.head.rotX, pose.head.rotY, pose.head.rotZ);
    face.rotation.set(pose.head.rotX * 0.7, pose.head.rotY * 0.7, pose.head.rotZ * 0.7); // the face sits ~70% up the bend
    U.uTime.value = t;
    U.uHemAmp.value = host.reduced() ? pose.hem.amp * 0.35 : pose.hem.amp;
    U.uHemSpeed.value = pose.hem.speed; U.uFlare.value = pose.hem.flare * 0.2;
    // The hem trails behind motion: the window's own flight plus the pose's movement.
    const tx = THREE.MathUtils.clamp(flightVel.x * 0.00006, -0.09, 0.09), ty = THREE.MathUtils.clamp(-flightVel.y * 0.00005, -0.07, 0.07);
    vel.x += (tx - vel.x) * Math.min(1, dt * 6); vel.y += (ty - vel.y) * Math.min(1, dt * 6);
    U.uDrag.value.set(vel.x, vel.y);
    const pulse = host.reduced() ? 0 : pose.glow.pulse;
    U.uGlow.value = pose.glow.intensity * (1 - pose.dim * 0.5) + pulse * 0.45;
    U.uDim.value = pose.dim;
    if (bloom) bloom.strength = 0.32 + pulse * 0.3;
    // Eyes: look, lids, happy
    const lid = THREE.MathUtils.clamp(pose.eyelids.close, 0, 1), happy = THREE.MathUtils.clamp(pose.eyes.happy, 0, 1);
    for (const e of eyes) {
      e.g.position.x = e.x + pose.eyes.x * 0.03;
      e.g.position.y = e.y - pose.eyes.y * 0.025;
      const s = pose.eyes.scale;
      e.slant.scale.set(s * (1 - happy * 0.9), s * Math.max(0.06, (1 - lid) * (1 - happy)), 1);
      e.happy.scale.setScalar(Math.max(0.001, happy * s));
    }
    eyeMat.color.copy(colors.eye).multiplyScalar((Q.bloom ? 1.35 : 1.05) * pose.eyes.glow * (1 - pose.dim * 0.4));
    mouth.scale.set(Math.max(0.001, pose.mouth.open), Math.max(0.001, pose.mouth.open * 1.25), 1);
    smile.scale.setScalar(Math.max(0.001, pose.mouth.smile));
    blushMat.opacity = pose.blush * 0.65;
    for (const a of arms) {
      const p = a.s > 0 ? pose.arms.right : pose.arms.left;
      a.pivot.rotation.set(-p.swing - 0.2 * Math.min(1, Math.max(0, p.raise)), -a.s * 0.25, a.s * Math.min(2.6, 0.5 + p.raise), "ZXY");
      a.m.scale.set(1 - p.reach * 0.12, 1 + p.reach * 1.1, 1 - p.reach * 0.12);
      a.pivot.scale.setScalar(Math.max(0.001, p.show));
    }
    // Shadow: smaller and lighter the higher it floats.
    const h = Math.max(0, b.y + 0.04);
    shadow.position.x = b.x;
    shadow.scale.set(0.78 * (1 - h * 0.9) * b.scale, 0.17 * (1 - h * 0.9) * b.scale, 1);
    shadow.material.uniforms.uA.value = (colors.day ? 0.28 : 0.45) * pose.shadow * Math.max(0, 1 - h * 2.2);
    // Particles
    const amt = host.reduced() ? 0 : Math.min(1, pose.particles.sparkle * 0.6);
    sparkleMat.uniforms.uTime.value = t; sparkleMat.uniforms.uAmount.value = amt;
    if (sparkles) { sparkles.visible = amt > 0.01; sparkles.position.x = b.x; }
    for (const z of zs) {
      const on = pose.particles.zzz;
      const life = (t * 0.33 + z.ph) % 1;
      const show = on > 0.01 && (on > 0.6 || z.ph === 0);
      z.s.visible = show;
      if (!show) continue;
      const k = host.reduced() ? 0.4 : life;
      z.s.position.set(b.x + 0.3 + k * 0.32, b.y + 0.45 + k * 0.45, 0.1);
      z.s.scale.setScalar((0.1 + k * 0.08) * (z.ph === 2 / 3 ? 1.25 : 1));
      z.s.material.opacity = Math.min(1, on) * (host.reduced() ? 0.9 : Math.sin(Math.PI * life));
    }
    for (const [kind, n] of anim.takeEmits()) if (kind === "sparkles" || kind === "confetti") emitSparkles(Number(n) || 20);
    stepParticles(dt, pose, t);
    for (const f of view.frameHooks) f(pose, dt, t); // accessories (ui/ghost-accessories.js) follow the rig
    host.onPose?.(pose, { x: b.x * pxPerUnit, y: -b.y * pxPerUnit, s: b.scale });
  }

  function render() {
    if (composer) composer.render(); else renderer.render(scene, camera);
  }

  // ---------- The frame loop ----------
  const stats = host.test.gl = { frames: 0, mode: "starting", fps: 0, quality, pixelRatio: renderer.getPixelRatio(), size: C, pauses: 0 };
  let raf = 0, last = performance.now(), lastRender = 0, quietSince = 0, t0 = performance.now(), stillDrawn = false, fpsCount = 0, fpsAt = performance.now();
  const pausedWhy = () => document.hidden ? "hidden" : T.hidden ? "hidden" : (T.off && !host.peeking()) ? "parked" : (T.gaming && anim.settled && stillDrawn) ? "gaming" : null;
  function loop(now) {
    raf = 0;
    const why = pausedWhy();
    if (why) { if (stats.mode !== "paused") stats.pauses++; stats.mode = "paused"; stats.why = why; return; }
    raf = requestAnimationFrame(loop);
    const busy = anim.busy || host.moving() || parts.some((p) => p.life > 0);
    if (busy || T.gaming) quietSince = now;
    const idle = now - quietSince > 4000;
    const minGap = idle ? 1000 / 15 - 2 : 1000 / 60 - 2;
    if (now - lastRender < minGap) return;
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now; lastRender = now;
    stats.mode = idle ? "idle" : "active";
    const pose = anim.update(dt);
    apply(pose, dt, (now - t0) / 1000);
    const r0 = performance.now();
    render();
    guard(performance.now() - r0, idle);
    stats.frames++; fpsCount++;
    if (now - fpsAt > 1000) { stats.fps = Math.round((fpsCount * 1000) / (now - fpsAt)); fpsCount = 0; fpsAt = now; }
    if (T.gaming && anim.settled) stillDrawn = true;
    host.test.anim = { ...anim.stats, look: anim.stats.look, clips: anim.playable().map((c) => c.name) };
  }
  // Never lag: when drawing the ghost costs too much on this machine (slow GPU, busy page), step the
  // quality down one level, at most once every 10 s, never back up by itself. Judged on active frames:
  // an average over ~2 s of more than 6 ms of main-thread render time means it eats a 60 fps budget.
  const STEP_DOWN = { high: "balanced", balanced: "low" };
  let costSum = 0, costN = 0, lastStep = 0;
  function guard(ms, idle) {
    if (idle || !STEP_DOWN[quality]) return;
    costSum += ms; costN++;
    if (costN < 120) return;
    const avg = costSum / costN; costSum = 0; costN = 0;
    stats.cost = Math.round(avg * 10) / 10;
    const now = performance.now();
    if (avg > 6 && now - lastStep > 10000) { lastStep = now; stats.autoLowered = (stats.autoLowered || 0) + 1; setQuality(STEP_DOWN[quality]); }
  }
  function kick() {
    const why = pausedWhy();
    if (why) { // stop now: a hidden window may never get another frame to notice it in
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      if (stats.mode !== "paused") stats.pauses++;
      stats.mode = "paused"; stats.why = why;
      return;
    }
    if (raf) return;
    last = performance.now(); quietSince = last;
    raf = requestAnimationFrame(loop);
  }
  document.addEventListener("visibilitychange", kick);

  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); host.fallback("WebGL context lost"); destroy(); });

  function destroy() {
    cancelAnimationFrame(raf); raf = 0;
    document.removeEventListener("visibilitychange", kick);
    try { renderer.dispose(); envTex.dispose(); } catch {}
    canvas.remove();
  }

  // ---------- What the page calls ----------
  const MOOD = { idle: "idle", working: "think", waiting: "wave", doze: "doze", sleep: "sleep" };
  let pointing = null, mood = "idle", tempBase = null, tempTimer = null;
  const TEMP_BASES = ["wave", "think", "doze", "sleep"]; // states a trick can ask for by name, for a few seconds
  function baseState() {
    if (T.gaming) return ["mini", {}];
    if (pointing) return ["point", { side: pointing.side }];
    if (tempBase) return [tempBase, {}];
    return [MOOD[mood] ?? "idle", {}];
  }
  const view = {
    anim,
    // The rig for accessories (ui/ghost-accessories.js): its groups, materials and uniforms; frameHooks run
    // every frame after the pose is applied and before it's drawn.
    frameHooks: [],
    rig: { THREE, scene, camera, renderer, root, face, eyes, arms, U, bodyMat, limbMat, eyeMat, pivotY, TOP, R, ZS, Y_SHOULDER, Y_HEM, surfZ,
      get body() { return body; }, get quality() { return quality; }, get bloom() { return bloom; }, get colors() { return colors; }, kick: () => kick() },
    get pxPerUnit() { return pxPerUnit; },
    state(s) {
      anim.reduced = host.reduced();
      if (s.quality && QUALITY[s.quality] && s.quality !== quality) setQuality(s.quality);
      if (s.size && s.size !== S) setSize(s.size);
      if (s.look) applyColors();
      mood = s.mood ?? mood;
      const wasGaming = stats.gaming; stats.gaming = !!s.gaming;
      if (stats.gaming !== wasGaming) stillDrawn = false;
      anim.setBase(...baseState());
      kick();
    },
    react(type, params) { if (anim.play(type, params)) { stillDrawn = false; kick(); return true; } return false; },
    play(name, params = {}) {
      if (TEMP_BASES.includes(name)) {
        tempBase = name; clearTimeout(tempTimer);
        tempTimer = setTimeout(() => { tempBase = null; anim.setBase(...baseState()); kick(); }, Math.min(30, Number(params.seconds) || 3) * 1000);
        anim.setBase(...baseState()); anim.stats.played.push(name); stillDrawn = false; kick(); return true;
      }
      const ok = anim.play(name, params); if (ok) { stillDrawn = false; kick(); } return ok;
    },
    mood(m) { anim.setMood(m); kick(); },
    voice(v) { anim.setVoice(v?.state, v?.level); kick(); },
    fly(dur, dir) { anim.play("fly", { dur, dir }); kick(); },
    point(p) { pointing = p; anim.setBase(...baseState()); kick(); },
    cursor(dx, dy) { anim.look(dx, dy); if (!T.gaming) kick(); },
    at(p) { // the window's position: its velocity makes the hem trail
      const now = performance.now();
      if (lastAt && now > lastAt.t) { const k = 1000 / Math.max(8, now - lastAt.t); flightVel = { x: (p.x - lastAt.x) * k, y: (p.y - lastAt.y) * k }; }
      lastAt = { ...p, t: now };
      clearTimeout(view._velT); view._velT = setTimeout(() => { flightVel = { x: 0, y: 0 }; kick(); }, 90);
      kick();
    },
    kick,
    /** For tests: renders a frame now and counts the pixels that aren't transparent. */
    samplePixels() {
      const pose = anim.update(0); apply(pose, 0, (performance.now() - t0) / 1000); render();
      const gl = renderer.getContext(), w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let n = 0, red = 0, faint = 0; for (let i = 3; i < px.length; i += 4) { if (px[i] > 24) { n++; if (px[i - 3] > px[i - 1] + 20) red++; } else if (px[i] > 0) faint++; }
      const row = Math.floor(h / 2), line = [];
      for (let x = 0; x < w; x += Math.max(1, Math.floor(w / 24))) { const i = (row * w + x) * 4; line.push([px[i], px[i + 1], px[i + 2], px[i + 3]].join("/")); }
      return { w, h, opaque: n, reddish: red, faint, line };
    },
    destroy,
  };
  function setQuality(q) {
    quality = q; Q = QUALITY[q]; stats.quality = q;
    const g = body.geometry; body.geometry = bodyGeometry(Q.segs, Q.rings); g.dispose();
    renderer.toneMapping = Q.bloom ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    buildComposer(); buildSparkles(Q.sparkles); applyColors(); setSize(S);
    stats.pixelRatio = renderer.getPixelRatio(); stats.size = C;
    bodyMat.needsUpdate = true; limbMat.needsUpdate = true;
  }
  anim.reduced = host.reduced();
  return view;
}

// ---------- Start ----------
if (GB && !GB.forceCss) {
  try {
    const view = createView(GB);
    GB.attach(view);
    loadAddons(GB, view.anim).catch((err) => console.warn("[ghost] add-ons:", err?.message ?? err));
    // The wardrobe (ui/ghost-accessories.js): hats, glasses, held items, skins; its own module, so a
    // problem there never costs the ghost itself.
    import("./ghost-accessories.js").then((m) => m.attachWardrobe(GB, view)).catch((err) => console.warn("[ghost] wardrobe:", err?.message ?? err));
  } catch (err) {
    GB.fallback(err?.message ?? String(err));
  }
}
