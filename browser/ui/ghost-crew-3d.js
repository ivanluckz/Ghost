// Companion ghosts in 3D (ui/ghost-crew.html): every companion ghost on screen is a rig in ONE scene,
// drawn by ONE WebGL renderer on one canvas, so three companions cost what one does. Each rig is the
// buddy's ghost in miniature (the same lathe body, rippling hem, slanted eyes and nub arms, animated by
// ui/ghost-anim.js) in the companion's colour skin, with its accessories: the wardrobe's own models
// (ui/ghost-accessories.js, buildAccessory) when it has them, else simple ones made here.
//
//   states   working → think · waiting → wave · done → celebrate · error → oops; pops in (scale up with
//            a bounce), floats away (up and outwards, shrinking) when it leaves
//   frames   only while something is on screen and the window is visible: ~50 fps while something moves,
//            ~30 while one works, ~15 idle; nothing at all once the last one has gone
//   fallback without WebGL (or with only software GL) the page keeps its flat CSS ghosts

import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Animator } from "./ghost-anim.js";

const GC = window.GhostCrew;
const QUALITY = { high: { dpr: 1.5, segs: 96, rings: 48 }, balanced: { dpr: 1.25, segs: 72, rings: 40 }, low: { dpr: 1, segs: 48, rings: 28 } };
const SRGB = THREE.SRGBColorSpace;

// ---------- The body (as ui/ghost-buddy-3d.js builds it) ----------
const TOP = 0.53, R = 0.4, ZS = 0.84, Y_SHOULDER = 0.13, Y_HEM = -0.4, NOTCH = 0.11, TIPS = 8, MODEL_H = 0.98, PIVOT = Y_SHOULDER - 0.12;
const PX_K = 0.84 / MODEL_H; // ghost px per world unit, per px of its size
function bodyGeometry(segs, rings) {
  const pts = [], domeN = Math.round(rings * 0.38), sideN = rings - domeN;
  for (let i = 0; i <= domeN; i++) { const a = (i / domeN) * Math.PI / 2; pts.push(new THREE.Vector2(Math.max(1e-4, Math.sin(a) * R), Y_SHOULDER + Math.cos(a) * (TOP - Y_SHOULDER))); }
  for (let i = 1; i <= sideN; i++) { const u = Math.pow(i / sideN, 0.8); pts.push(new THREE.Vector2(R * (1 + 0.035 * Math.sin(u * Math.PI) + 0.085 * u * u), Y_SHOULDER + (Y_HEM - Y_SHOULDER) * u)); }
  pts.reverse();
  const g = new THREE.LatheGeometry(pts, segs), p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), z = p.getZ(i); let y = p.getY(i);
    const w = 1 - THREE.MathUtils.smoothstep(y, Y_HEM, Y_HEM + 0.24), notch = Math.pow(0.5 + 0.5 * Math.cos(Math.atan2(x, z) * TIPS), 1.6);
    y += NOTCH * notch * w * w;
    p.setXYZ(i, x, y, z * ZS);
  }
  g.computeVertexNormals();
  return g;
}
const surfZ = (x, r = R) => ZS * Math.sqrt(Math.max(0, r * r - x * x));
const NOISE = `
float gbHash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float gbNoise(vec2 p){ vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gbHash(i), gbHash(i + vec2(1, 0)), u.x), mix(gbHash(i + vec2(0, 1)), gbHash(i + vec2(1, 1)), u.x), u.y); }
mat3 gbRot(vec3 a){ float cx = cos(a.x), sx = sin(a.x), cy = cos(a.y), sy = sin(a.y), cz = cos(a.z), sz = sin(a.z);
  return mat3(cy*cz, cy*sz, -sy, sx*sy*cz - cx*sz, sx*sy*sz + cx*cz, sx*cy, cx*sy*cz + sx*sz, cx*sy*sz - sx*cz, cx*cy); }`;
function ghostMaterial(U, { hem = true } = {}) {
  const m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.42, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.14, sheen: 0.3, sheenRoughness: 0.5,
    sheenColor: new THREE.Color(0xff8866), transparent: hem, side: hem ? THREE.DoubleSide : THREE.FrontSide });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, U);
    s.vertexShader = s.vertexShader
      .replace("#include <common>", `#include <common>
uniform float uTime, uHemAmp, uHemSpeed, uFlare; uniform vec2 uDrag; uniform vec3 uBend; varying float vGy; varying float vHem; ${NOISE}`)
      .replace("#include <beginnormal_vertex>", `#include <beginnormal_vertex>
float gbW = ${hem ? `smoothstep(${Y_SHOULDER - 0.12}, ${TOP}, position.y)` : "0.0"}; mat3 gbR = gbRot(uBend * gbW); objectNormal = gbR * objectNormal;`)
      .replace("#include <begin_vertex>", `vec3 transformed = vec3(position);
float hw = ${hem ? `1.0 - smoothstep(${Y_HEM - 0.02}, ${Y_HEM + 0.36}, position.y)` : "0.0"};
float th = atan(position.x, position.z / ${ZS.toFixed(3)}); float tt = uTime * uHemSpeed;
float wave = sin(th * 3.0 - tt * 2.1) * 0.55 + sin(th * 5.0 + tt * 1.35) * 0.28 + (gbNoise(vec2(th * 1.7 + 4.0, tt * 0.8)) - 0.5) * 0.9;
transformed.y += wave * 0.032 * uHemAmp * hw * hw; transformed.xz *= 1.0 + (wave * 0.045 * uHemAmp + uFlare) * hw; transformed.xy -= uDrag * hw * hw;
transformed = gbR * (transformed - vec3(0.0, ${Y_SHOULDER - 0.12}, 0.0)) + vec3(0.0, ${Y_SHOULDER - 0.12}, 0.0); vGy = position.y; vHem = hw;`);
    s.fragmentShader = s.fragmentShader
      .replace("#include <common>", `#include <common>
uniform vec3 uColTop, uColMid, uColBot, uRim; uniform float uRimK, uGlow, uDim, uInner, uFlat; varying float vGy; varying float vHem;`)
      .replace("#include <color_fragment>", `#include <color_fragment>
float gy = clamp((vGy - ${Y_HEM}) / ${(TOP - Y_HEM).toFixed(3)}, 0.0, 1.0);
vec3 grad = gy > 0.5 ? mix(uColMid, uColTop, smoothstep(0.5, 1.0, gy)) : mix(uColBot, uColMid, smoothstep(0.0, 0.5, gy));
grad = mix(grad, uColMid, uFlat); diffuseColor.rgb = grad * (1.0 - uDim * 0.45); if (!gl_FrontFacing) diffuseColor.rgb *= 0.4; diffuseColor.a *= mix(1.0, 0.8, vHem * vHem);`)
      .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
vec3 gbV = normalize(vViewPosition); float fres = pow(1.0 - clamp(abs(dot(normal, gbV)), 0.0, 1.0), 3.0);
totalEmissiveRadiance += (uRim * fres * uRimK + grad * uInner * (0.55 + 0.45 * gy)) * uGlow * (gl_FrontFacing ? 1.0 : 0.35);`);
  };
  m.customProgramCacheKey = () => (hem ? "gc-body" : "gc-limb");
  return m;
}
function eyeGeometry() {
  const k = 0.034, P = [[0, 0], [2.7, 0], [5.3, 7], [2.6, 7]].map(([x, y]) => new THREE.Vector2((x - 2.65) * k, (y - 3.5) * k));
  const s = new THREE.Shape();
  for (let i = 0; i < 4; i++) {
    const a = P[(i + 3) % 4], b = P[i], c = P[(i + 1) % 4], p1 = b.clone().lerp(a, 0.16), p2 = b.clone().lerp(c, 0.08);
    if (i === 0) s.moveTo(p1.x, p1.y); else s.lineTo(p1.x, p1.y);
    s.quadraticCurveTo(b.x, b.y, p2.x, p2.y);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.007, bevelSegments: 2, curveSegments: 4 });
  g.center();
  return g;
}

// ---------- Accessories ----------
// The wardrobe's models when its module offers them (buildAccessory(THREE, id, { color }) → { object, anchor }),
// else simple ones: hats and headphones on the head, glasses on the face, items in the right hand, the neck…
let wardrobe = null, catalog = null, createWardrobe = null; // createWardrobe(rig): the wardrobe's own accessories and skins on a rig
const ANCHOR = { hat: "head", face: "face", held: "right-hand", neck: "neck", back: "back", feet: "hem", orbit: "orbit" };
const col = (c) => new THREE.Color().setStyle(c || "#888888", SRGB);
const std = (c, o = {}) => new THREE.MeshStandardMaterial({ color: col(c), roughness: o.rough ?? 0.5, metalness: o.metal ?? 0, emissive: o.glow ? col(c) : new THREE.Color(0), emissiveIntensity: o.glow ?? 0, side: o.side ?? THREE.FrontSide });
function mesh(geo, mat, [x = 0, y = 0, z = 0] = [], [rx = 0, ry = 0, rz = 0] = [], s = null) {
  const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.set(rx, ry, rz); if (s) m.scale.set(...s); return m;
}
const EY = 0.1 - PIVOT, EZ = surfZ(0.122) + 0.035, HEAD = Y_SHOULDER - PIVOT; // face-space eye height/depth, the dome's centre
function fallbackAccessory(id, color) {
  const g = new THREE.Group(), it = catalog?.ITEM_BY_ID?.[id], c = color || it?.color || "#d0d4dc";
  const glasses = (thick, lens) => {
    const ring = new THREE.TorusGeometry(0.085, thick, 6, thick > 0.016 ? 4 : 24);
    for (const s of [-1, 1]) {
      g.add(mesh(ring, std(c, { metal: 0.4, rough: 0.3 }), [s * 0.122, EY, EZ], [0, 0, thick > 0.016 ? Math.PI / 4 : 0]));
      if (lens) g.add(mesh(new THREE.CircleGeometry(0.084, 20), std(lens, { rough: 0.15, metal: 0.3 }), [s * 0.122, EY, EZ - 0.004]));
    }
    g.add(mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.075, 6), std(c), [0, EY + 0.02, EZ + 0.01], [0, 0, Math.PI / 2]));
  };
  const dome = (cc, cut = 0.42) => mesh(new THREE.SphereGeometry(0.425, 24, 12, 0, Math.PI * 2, 0, Math.PI * cut), std(cc, { rough: 0.7 }), [0, HEAD, 0], [0, 0, 0], [1, 1.03, ZS + 0.05]);
  switch (id) {
    case "grad-cap": {
      const dark = std(c, { rough: 0.6 });
      g.add(mesh(new THREE.CylinderGeometry(0.27, 0.31, 0.13, 20), dark, [0, 0.47, 0]));
      g.add(mesh(new THREE.BoxGeometry(0.66, 0.035, 0.66), dark, [0, 0.545, 0], [0, Math.PI / 4, 0]));
      const gold = std("#ffc53d", { metal: 0.5, rough: 0.35 });
      g.add(mesh(new THREE.SphereGeometry(0.03, 10, 8), gold, [0, 0.57, 0]));
      g.add(mesh(new THREE.CylinderGeometry(0.01, 0.01, 0.2, 5), gold, [0.36, 0.46, 0.05]));
      g.add(mesh(new THREE.ConeGeometry(0.03, 0.07, 8), gold, [0.36, 0.34, 0.05]));
      g.rotation.z = -0.1; break;
    }
    case "headphones": case "headset-mic": {
      const band = std(c, { metal: 0.3, rough: 0.35 }), cup = std("#23262f", { rough: 0.45 }), glow = std(c, { glow: 0.9 });
      const sides = id === "headphones" ? [-1, 1] : [1];
      if (id === "headphones") g.add(mesh(new THREE.TorusGeometry(0.445, 0.032, 8, 32, Math.PI), band, [0, HEAD, 0]));
      for (const s of sides) {
        g.add(mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.09, 22), cup, [s * 0.43, HEAD - 0.02, 0], [0, 0, Math.PI / 2]));
        g.add(mesh(new THREE.TorusGeometry(0.1, 0.014, 6, 24), glow, [s * 0.478, HEAD - 0.02, 0], [0, Math.PI / 2, 0]));
      }
      if (id === "headset-mic") {
        g.add(mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.34, 6), band, [0.27, -0.05, 0.28], [0.5, 0, -1.0]));
        g.add(mesh(new THREE.SphereGeometry(0.035, 10, 8), glow, [0.1, -0.11, 0.38]));
      }
      break;
    }
    case "round-glasses": glasses(0.012, null); break;
    case "nerd-glasses": glasses(0.022, null); break;
    case "sunglasses": glasses(0.014, "#0d1016"); break;
    case "monocle": g.add(mesh(new THREE.TorusGeometry(0.088, 0.012, 6, 24), std("#d9b45a", { metal: 0.8, rough: 0.25 }), [0.122, EY, EZ])); break;
    case "vr-visor": g.add(mesh(new THREE.BoxGeometry(0.46, 0.13, 0.09), std(c, { glow: 0.6, rough: 0.2 }), [0, EY, EZ - 0.01])); break;
    case "mustache": for (const s of [-1, 1]) g.add(mesh(new THREE.SphereGeometry(0.05, 12, 8), std(c, { rough: 0.9 }), [s * 0.045, -0.04 - PIVOT + 0.04, surfZ(0) + 0.02], [0, 0, s * 0.35], [1.4, 0.55, 0.6])); break;
    case "crown": {
      const gold = std(c, { metal: 0.85, rough: 0.25 });
      g.add(mesh(new THREE.CylinderGeometry(0.21, 0.23, 0.1, 10, 1, true), std(c, { metal: 0.85, rough: 0.25, side: THREE.DoubleSide }), [0, 0.52, 0]));
      for (let i = 0; i < 5; i++) { const a = (i / 5) * Math.PI * 2; g.add(mesh(new THREE.ConeGeometry(0.035, 0.09, 6), gold, [Math.sin(a) * 0.21, 0.61, Math.cos(a) * 0.21])); }
      break;
    }
    case "halo": g.add(mesh(new THREE.TorusGeometry(0.22, 0.024, 8, 32), std(c, { glow: 1.2 }), [0, 0.68, 0], [Math.PI / 2, 0, 0])); break;
    case "wizard-hat": case "party-hat": g.add(mesh(new THREE.ConeGeometry(id === "wizard-hat" ? 0.33 : 0.2, id === "wizard-hat" ? 0.6 : 0.4, 20), std(c, { rough: 0.6 }), [0, id === "wizard-hat" ? 0.66 : 0.62, 0], [0, 0, -0.12])); break;
    case "cat-ears": case "devil-horns": for (const s of [-1, 1]) g.add(mesh(new THREE.ConeGeometry(0.085, 0.17, id === "cat-ears" ? 4 : 10), std(c), [s * 0.2, 0.5, 0], [0, 0, -s * 0.38])); break;
    case "beanie": case "cap-forward": case "cap-backward": case "pirate-hat": case "propeller-cap": {
      g.add(dome(id === "propeller-cap" ? "#ffc53d" : c));
      if (id === "cap-forward" || id === "cap-backward") g.add(mesh(new THREE.BoxGeometry(0.42, 0.02, 0.24), std(c), [0, 0.3, id === "cap-forward" ? 0.4 : -0.4], [id === "cap-forward" ? 0.25 : -0.25, 0, 0]));
      if (id === "propeller-cap") g.add(mesh(new THREE.BoxGeometry(0.4, 0.012, 0.05), std("#e5484d"), [0, 0.57, 0]));
      break;
    }
    case "price-tag": {
      const s = new THREE.Shape(); s.moveTo(-0.07, -0.045); s.lineTo(0.05, -0.045); s.lineTo(0.09, 0); s.lineTo(0.05, 0.045); s.lineTo(-0.07, 0.045); s.closePath();
      const hole = new THREE.Path(); hole.absarc(0.045, 0, 0.012, 0, Math.PI * 2, true); s.holes.push(hole);
      g.add(mesh(new THREE.ExtrudeGeometry(s, { depth: 0.012, bevelEnabled: false }), std(c, { rough: 0.4, glow: 0.15 }), [0.02, -0.08, 0.02], [0, 0, -1.2]));
      g.add(mesh(new THREE.CylinderGeometry(0.004, 0.004, 0.08, 4), std("#ffffff"), [0.0, -0.02, 0.02]));
      break;
    }
    case "book": g.add(mesh(new THREE.BoxGeometry(0.15, 0.2, 0.045), std(c), [0, -0.05, 0.03])); break;
    case "laptop": g.add(mesh(new THREE.BoxGeometry(0.2, 0.012, 0.14), std("#c3c6ce", { metal: 0.6 }), [0, -0.04, 0.06]), mesh(new THREE.BoxGeometry(0.2, 0.13, 0.01), std("#7cff6b", { glow: 0.5 }), [0, 0.02, -0.01], [-0.3, 0, 0])); break;
    case "controller": g.add(mesh(new THREE.BoxGeometry(0.19, 0.06, 0.09), std(c, { rough: 0.4 }), [0, -0.05, 0.05])); break;
    case "mug": g.add(mesh(new THREE.CylinderGeometry(0.05, 0.045, 0.09, 14), std(c), [0, -0.05, 0.05])); break;
    case "glow-stick": g.add(mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.42, 8), std(c, { glow: 1.4 }), [0, 0.08, 0.05])); break;
    case "trophy": g.add(mesh(new THREE.CylinderGeometry(0.06, 0.03, 0.1, 14), std("#ffc53d", { metal: 0.85, rough: 0.25 }), [0, -0.03, 0.05])); break;
    case "pencil": g.add(mesh(new THREE.CylinderGeometry(0.014, 0.014, 0.22, 6), std("#ffc53d"), [0, -0.03, 0.05], [0.4, 0, 0])); break;
    case "flag": g.add(mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.36, 5), std("#ddd"), [0, 0.05, 0.05]), mesh(new THREE.PlaneGeometry(0.16, 0.1), std(c, { side: THREE.DoubleSide }), [0.08, 0.18, 0.05])); break;
    case "bow-tie": for (const s of [-1, 1]) g.add(mesh(new THREE.ConeGeometry(0.055, 0.1, 4), std(c, { rough: 0.5 }), [s * 0.05, -0.17, surfZ(0, R * 1.03) + 0.02], [0, 0, s * Math.PI / 2])); g.add(mesh(new THREE.SphereGeometry(0.025, 8, 6), std(c), [0, -0.17, surfZ(0, R * 1.03) + 0.04])); break;
    case "scarf": g.add(mesh(new THREE.TorusGeometry(0.39, 0.05, 8, 28), std(c, { rough: 0.85 }), [0, -0.14, 0], [Math.PI / 2, 0, 0], [1, ZS + 0.06, 1])); break;
    case "backpack": g.add(mesh(new THREE.BoxGeometry(0.34, 0.36, 0.14), std(c, { rough: 0.7 }), [0, -0.05, -0.36])); break;
    case "cape": g.add(mesh(new THREE.PlaneGeometry(0.62, 0.66), std(c, { rough: 0.8, side: THREE.DoubleSide }), [0, -0.12, -0.34], [0.12, 0, 0])); break;
    case "wings": for (const s of [-1, 1]) g.add(mesh(new THREE.SphereGeometry(0.2, 12, 8), std(c, { rough: 0.6 }), [s * 0.3, 0.05, -0.3], [0, s * 0.6, s * 0.4], [1, 0.6, 0.15])); break;
    case "hover-ring": g.add(mesh(new THREE.TorusGeometry(0.36, 0.03, 8, 32), std(c, { glow: 1.1 }), [0, -0.5, 0], [Math.PI / 2, 0, 0])); break;
    case "skateboard": g.add(mesh(new THREE.BoxGeometry(0.62, 0.035, 0.2), std(c), [0, -0.5, 0])); break;
    default: return null;
  }
  return { object: g, anchor: it?.anchor ?? ANCHOR[it?.slot] ?? (id === "price-tag" ? "right-hand" : "head") };
}
function buildAccessory(id, color) {
  try {
    const r = wardrobe?.buildAccessory?.(THREE, id, { color, scale: 1 });
    if (r?.object) return { object: r.object, anchor: r.anchor ?? catalog?.ITEM_BY_ID?.[id]?.anchor ?? "head" };
  } catch (err) { console.warn("[crew] wardrobe accessory", id, err?.message ?? err); }
  return fallbackAccessory(id, color);
}

// ---------- The view: one renderer, one scene, one rig per companion ----------
function createCrewView() {
  const Q = QUALITY[GC.quality] ?? QUALITY.balanced;
  const canvas = document.createElement("canvas");
  canvas.className = "crew-gl"; canvas.setAttribute("aria-hidden", "true");
  document.body.prepend(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, premultipliedAlpha: true, antialias: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true, stencil: false });
  const gl = renderer.getContext(), info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  if (/swiftshader|software|llvmpipe/i.test(name)) { renderer.dispose(); canvas.remove(); throw new Error(`software WebGL (${name})`); }
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = SRGB; renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 0.95;

  const scene = new THREE.Scene();
  let W = 322, H = 250;
  const camera = new THREE.OrthographicCamera(0, W, 0, -H, -2000, 2000); camera.position.z = 1000;
  camera.fov = 30; // (the wardrobe sizes its sparkles from a perspective camera's fov)
  const pmrem = new THREE.PMREMGenerator(renderer), envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture; pmrem.dispose();
  scene.environment = envTex; scene.environmentIntensity = 0.26;
  const key = new THREE.DirectionalLight(0xfff4ee, 1.25); key.position.set(-2.2, 3.2, 4); scene.add(key);
  const back = new THREE.DirectionalLight(0xffffff, 1.0); back.position.set(2.5, 1.5, -3); scene.add(back);
  scene.add(new THREE.HemisphereLight(0xffeef0, 0x220008, 0.5));
  function resize(w, h) {
    W = w; H = h;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, Q.dpr)); renderer.setSize(W, H, false);
    canvas.style.width = `${W}px`; canvas.style.height = `${H}px`;
    Object.assign(camera, { left: 0, right: W, top: 0, bottom: -H }); camera.updateProjectionMatrix();
  }
  resize(W, H);

  // Shared by every rig: the geometry; each rig has its own materials (its colours).
  const G = { body: bodyGeometry(Q.segs, Q.rings), eye: eyeGeometry(), arm: new THREE.CapsuleGeometry(0.054, 0.13, 4, 10).translate(0, -0.1, 0), mouth: new THREE.CircleGeometry(0.045, 18),
    happy: new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.065, -0.03, 0), new THREE.Vector3(0, 0.07, 0), new THREE.Vector3(0.065, -0.03, 0)), 12, 0.016, 5, false),
    smile: new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(new THREE.Vector3(-0.05, 0.012, 0), new THREE.Vector3(0, -0.045, 0), new THREE.Vector3(0.05, 0.012, 0)), 10, 0.011, 4, false),
    blush: new THREE.CircleGeometry(0.04, 16) };
  const darkMat = new THREE.MeshBasicMaterial({ color: 0x1a0004 });
  const rigs = new Map();
  let side = "left";

  function makeRig(s) {
    const U = { uTime: { value: 0 }, uHemAmp: { value: 1 }, uHemSpeed: { value: 1 }, uFlare: { value: 0 }, uDrag: { value: new THREE.Vector2() }, uBend: { value: new THREE.Vector3() },
      uColTop: { value: new THREE.Color() }, uColMid: { value: new THREE.Color() }, uColBot: { value: new THREE.Color() }, uRim: { value: new THREE.Color() },
      uRimK: { value: 0.85 }, uGlow: { value: 1 }, uDim: { value: 0 }, uInner: { value: 0.035 }, uFlat: { value: 0 } };
    const UL = { ...U, uBend: { value: new THREE.Vector3() }, uFlat: { value: 0.65 } };
    const outer = new THREE.Group(), root = new THREE.Group(); outer.add(root); scene.add(outer);
    outer.environment = envTex; // (the wardrobe reads rig.scene.environment for its materials)
    const bodyMat = ghostMaterial(U), limbMat = ghostMaterial(UL, { hem: false });
    const body = new THREE.Mesh(G.body, bodyMat); body.renderOrder = 2; root.add(body);
    const face = new THREE.Group(); face.position.y = PIVOT; root.add(face);
    const eyeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const eyes = [-1, 1].map((sg) => {
      const g = new THREE.Group(), x = sg * 0.122, y = 0.1 - PIVOT;
      g.position.set(x, y, surfZ(x) + 0.004); g.rotation.y = Math.atan2(x, surfZ(x) / ZS) * 0.9;
      const slant = new THREE.Mesh(G.eye, eyeMat), happy = new THREE.Mesh(G.happy, eyeMat); happy.scale.setScalar(0.001);
      g.add(slant, happy); face.add(g);
      return { g, slant, happy, x, y };
    });
    const mouth = new THREE.Mesh(G.mouth, darkMat); mouth.position.set(0, -0.07 - PIVOT, surfZ(0) + 0.02); face.add(mouth);
    const smile = new THREE.Mesh(G.smile, darkMat); smile.position.copy(mouth.position); face.add(smile);
    const blushMat = new THREE.MeshBasicMaterial({ color: 0xff8fa3, transparent: true, opacity: 0, depthWrite: false });
    for (const sg of [-1, 1]) { const m = new THREE.Mesh(G.blush, blushMat), x = sg * 0.235; m.position.set(x, 0.02 - PIVOT, surfZ(x) + 0.016); m.rotation.y = Math.atan2(x, surfZ(x) / ZS); m.scale.set(1.3, 0.6, 1); face.add(m); }
    const arms = [-1, 1].map((sg) => { const pivot = new THREE.Group(); pivot.position.set(sg * 0.36, -0.04, 0.12); const m = new THREE.Mesh(G.arm, limbMat); pivot.add(m); root.add(pivot);
      const hand = new THREE.Group(); hand.position.set(0, -0.2, 0.02); pivot.add(hand); return { pivot, m, hand, s: sg }; });
    const anim = new Animator();
    anim.reduced = GC.reduced();
    // The wardrobe dresses this rig the way it dresses the buddy (ui/ghost-accessories.js createWardrobe): the
    // same shape as ui/ghost-buddy-3d.js view.rig, with this companion's group standing in for the scene.
    const own = { top: new THREE.Color(), mid: new THREE.Color(), bot: new THREE.Color(), deep: new THREE.Color(), accent: new THREE.Color(), ember: new THREE.Color() };
    let wd = null;
    if (createWardrobe) {
      try {
        wd = createWardrobe({ THREE, scene: outer, camera, renderer, root, face, eyes, arms, U, bodyMat, limbMat, eyeMat, pivotY: PIVOT, TOP, R, ZS, Y_SHOULDER, Y_HEM, surfZ,
          body, quality: GC.quality, bloom: null, colors: own, kick: () => kick() });
      } catch (err) { console.warn("[crew] wardrobe on a companion:", err?.message ?? err); }
    }
    const r = { id: s.id, name: s.name, outer, root, face, eyes, mouth, smile, blushMat, arms, U, bodyMat, limbMat, eyeMat, anim, wd, own, acc: [], accSig: "", colSig: "",
      x: s.x, y: s.y, tx: s.x, ty: s.y, vx: 0, gs: s.gs, enter: 0, leave: 0, leaving: false, status: null, history: ["enter"], born: performance.now(), t0: Math.random() * 10 };
    anim.play("wake");
    rigs.set(s.id, r);
    return r;
  }
  function paint(r, s) {
    const c = s.colors ?? { top: "#ff6a45", mid: s.color ?? "#ff1a3c", bot: "#a3001a", rim: "#ff4d2e" }, sig = JSON.stringify(c);
    if (sig === r.colSig) return;
    r.colSig = sig;
    r.U.uColTop.value.setStyle(c.top, SRGB); r.U.uColMid.value.setStyle(c.mid, SRGB); r.U.uColBot.value.setStyle(c.bot, SRGB);
    r.U.uRim.value.setStyle(c.rim ?? c.top, SRGB).multiplyScalar(1.05);
    r.bodyMat.sheenColor.setStyle(c.rim ?? c.top, SRGB); r.limbMat.sheenColor.copy(r.bodyMat.sheenColor);
    r.eyeMat.color.set(0xfff6f0).multiplyScalar(1.1);
    const o = r.own; o.top.copy(r.U.uColTop.value); o.mid.copy(r.U.uColMid.value); o.bot.copy(r.U.uColBot.value); o.deep.copy(r.U.uColBot.value); o.accent.copy(r.U.uRim.value); o.ember.copy(r.U.uRim.value);
  }
  function dress(r, s) {
    const skin = s.look?.skin && s.look.skin !== "own" ? s.look.skin : "accent"; // "accent": the wardrobe leaves the companion's own colours alone
    const sig = JSON.stringify([s.items ?? [], skin]);
    if (sig === r.accSig) return;
    r.accSig = sig;
    for (const a of r.acc) { a.object.parent?.remove(a.object); a.object.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); }); }
    r.acc = [];
    const known = (id) => !!catalog?.ITEM_BY_ID?.[id];
    if (r.wd) { // the wardrobe's models (and skins: galaxy's starfield too)
      const outfit = { skin, orbit: [] };
      for (const it of s.items ?? []) { const meta = catalog?.ITEM_BY_ID?.[it.id]; if (meta && meta.slot !== "skin") outfit[meta.slot] = it.id; }
      try { r.wd.setOutfit(outfit, {}); } catch (err) { console.warn("[crew] outfit:", err?.message ?? err); }
    }
    for (const it of s.items ?? []) {
      if (r.wd && known(it.id)) continue; // worn by the wardrobe
      const a = buildAccessory(it.id, it.color);
      if (!a) continue;
      const host = { head: r.face, "head-top": r.face, face: r.face, "right-hand": r.arms[1].hand, "left-hand": r.arms[0].hand }[a.anchor] ?? r.root;
      host.add(a.object); r.acc.push({ id: it.id, ...a });
    }
  }
  function setStatus(r, st) {
    if (st === r.status) return;
    const prev = r.status; r.status = st;
    const base = st === "working" ? "think" : st === "waiting" ? "wave" : "idle";
    r.anim.setBase(base);
    if (st === "done") { r.anim.play("celebrate"); r.history.push("celebrate"); }
    else if (st === "error") { r.anim.play("oops"); r.history.push("oops"); }
    else if (base !== "idle") r.history.push(base);
    if (prev === null && st === "done") r.anim.setBase("idle");
  }
  function startLeaving(r) {
    if (r.leaving) return;
    r.leaving = true; r.leaveAt = performance.now(); r.history.push("leave");
    r.anim.play("fly", { dur: 1000, dir: side === "left" ? -1 : 1 });
  }
  function dispose(r) {
    scene.remove(r.outer);
    r.bodyMat.dispose(); r.limbMat.dispose(); r.eyeMat.dispose(); r.blushMat.dispose();
    for (const a of r.acc) a.object.traverse((o) => { o.geometry?.dispose?.(); o.material?.dispose?.(); });
    try { r.wd?.dispose(); } catch {}
    rigs.delete(r.id);
  }

  // ---------- Pose → rig ----------
  const ease = { outBack: (t) => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); }, inOut: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2) };
  function apply(r, pose, dt, t) {
    const red = GC.reduced();
    const wall = performance.now(); // wall-clock tweens: right even when frames are few (a busy PC, a throttled window)
    r.enter = Math.min(1, (wall - r.born) / 550);
    if (r.leaving) r.leave = Math.min(1, (wall - r.leaveAt) / 1000);
    const px = r.x;
    r.x += (r.tx - r.x) * Math.min(1, dt * 7); r.y += (r.ty - r.y) * Math.min(1, dt * 7);
    r.vx += ((r.x - px) / Math.max(dt, 1e-3) - r.vx) * Math.min(1, dt * 8);
    const unit = r.gs * PX_K, e = red ? 1 : ease.outBack(r.enter), lv = ease.inOut(r.leave), dir = side === "left" ? -1 : 1;
    // Pops up from a little below its spot; leaves upwards and outwards (away from the buddy), shrinking.
    const sy = r.y + (1 - Math.min(1, r.enter * 1.4)) * 14 - lv * 70;
    r.outer.position.set(r.x + dir * lv * 46, -sy, 0);
    r.outer.scale.setScalar(unit * Math.max(0.001, e * (1 - lv * 0.95)));
    const b = pose.body, sq = Math.max(0.5, b.squash);
    r.root.position.set(b.x, b.y, b.z); r.root.rotation.set(b.rotX, b.rotY, b.rotZ);
    r.root.scale.set(b.scale / Math.sqrt(sq), b.scale * sq, b.scale / Math.sqrt(sq));
    const U = r.U;
    U.uBend.value.set(pose.head.rotX, pose.head.rotY, pose.head.rotZ);
    r.face.rotation.set(pose.head.rotX * 0.7, pose.head.rotY * 0.7, pose.head.rotZ * 0.7);
    U.uTime.value = t + r.t0; U.uHemAmp.value = red ? pose.hem.amp * 0.35 : pose.hem.amp; U.uHemSpeed.value = pose.hem.speed; U.uFlare.value = pose.hem.flare * 0.2;
    U.uDrag.value.set(THREE.MathUtils.clamp(r.vx * 0.002 / Math.max(1, unit / 30), -0.08, 0.08) + (r.leaving ? -dir * 0.05 * lv : 0), r.leaving ? -0.05 * lv : 0);
    U.uGlow.value = pose.glow.intensity * (1 - pose.dim * 0.5) + (red ? 0 : pose.glow.pulse) * 0.45; U.uDim.value = pose.dim;
    const lid = THREE.MathUtils.clamp(pose.eyelids.close, 0, 1), happy = THREE.MathUtils.clamp(pose.eyes.happy, 0, 1);
    for (const ey of r.eyes) {
      ey.g.position.x = ey.x + pose.eyes.x * 0.03; ey.g.position.y = ey.y - pose.eyes.y * 0.025;
      const s = pose.eyes.scale;
      ey.slant.scale.set(s * (1 - happy * 0.9), s * Math.max(0.06, (1 - lid) * (1 - happy)), 1);
      ey.happy.scale.setScalar(Math.max(0.001, happy * s));
    }
    r.mouth.scale.set(Math.max(0.001, pose.mouth.open), Math.max(0.001, pose.mouth.open * 1.25), 1);
    r.smile.scale.setScalar(Math.max(0.001, pose.mouth.smile));
    r.blushMat.opacity = pose.blush * 0.65;
    for (const a of r.arms) {
      const p = a.s > 0 ? pose.arms.right : pose.arms.left;
      a.pivot.rotation.set(-p.swing - 0.2 * Math.min(1, Math.max(0, p.raise)), -a.s * 0.25, a.s * Math.min(2.6, 0.5 + p.raise), "ZXY");
      a.m.scale.set(1 - p.reach * 0.12, 1 + p.reach * 1.1, 1 - p.reach * 0.12);
      a.pivot.scale.setScalar(Math.max(0.001, p.show));
    }
    r.wd?.frame(pose, dt, t); // the wardrobe's accessories follow the rig (and its skin, every frame)
  }

  // ---------- Frames ----------
  const stats = GC.test.gl = { frames: 0, mode: "starting", fps: 0, rigs: 0, contexts: 1 };
  let raf = 0, last = performance.now(), lastRender = 0, quietSince = performance.now(), fpsN = 0, fpsAt = performance.now(), lastReport = 0;
  function loop(now) {
    raf = 0; stats.loops = (stats.loops ?? 0) + 1;
    if (document.hidden || !rigs.size) { stats.mode = "paused"; stats.why = document.hidden ? "hidden" : "empty"; return; }
    raf = requestAnimationFrame(loop);
    const moving = [...rigs.values()].some((r) => r.anim.busy || r.enter < 1 || r.leaving || Math.abs(r.x - r.tx) > 0.5);
    const working = [...rigs.values()].some((r) => r.status === "working" || r.status === "waiting");
    if (moving) quietSince = now;
    const gap = moving ? 1000 / 50 : working ? 1000 / 30 : now - quietSince > 4000 ? 1000 / 15 : 1000 / 30;
    if (now - lastRender < gap - 2) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now; lastRender = now;
    const t = now / 1000;
    let gone = false;
    for (const r of [...rigs.values()]) {
      r.anim.reduced = GC.reduced();
      apply(r, r.anim.update(dt), dt, t);
      if (r.leaving && r.leave >= 1 && r.gone) { dispose(r); gone = true; }
    }
    renderer.render(scene, camera);
    if (gone) report();
    stats.frames++; fpsN++; stats.rigs = rigs.size; stats.mode = moving ? "active" : working ? "working" : "idle";
    if (now - fpsAt > 1000) { stats.fps = Math.round((fpsN * 1000) / (now - fpsAt)); fpsN = 0; fpsAt = now; }
    if (now - lastReport > 200) { lastReport = now; report(); }
  }
  function report() {
    GC.report([...rigs.values()].map((r) => ({ id: r.id, name: r.name, status: r.status, base: r.anim.stats.base, played: [...r.anim.stats.played], history: [...r.history],
      entered: r.enter >= 1, leaving: r.leaving, gone: !!r.gone, items: [...(r.wd?.info().worn.map((w) => w.id) ?? []), ...r.acc.map((a) => a.id)], skin: r.colSig ? JSON.parse(r.colSig) : null,
      wardrobe: !!r.wd,
      x: Math.round((window.__crewAt?.x ?? screenX) + r.x), y: Math.round((window.__crewAt?.y ?? screenY) + r.y), scale: +r.outer.scale.x.toFixed(2) })));
  }
  function kick() {
    if (document.hidden || !rigs.size) { if (raf) cancelAnimationFrame(raf); raf = 0; stats.mode = "paused"; report(); return; }
    if (raf) return;
    last = performance.now(); raf = requestAnimationFrame(loop);
  }

  canvas.addEventListener("webglcontextlost", (e) => { e.preventDefault(); GC.fallback("WebGL context lost"); destroy(); });
  function destroy() { cancelAnimationFrame(raf); raf = 0; for (const r of [...rigs.values()]) dispose(r); try { renderer.dispose(); envTex.dispose(); } catch {} canvas.remove(); }

  return {
    /** The slots on screen now ([{ id, name, colors, items, status, leaving, x, y, gs }]); ones that are gone float away first. */
    sync(list, lay = {}) {
      if (lay.W && (lay.W !== W || lay.H !== H)) resize(lay.W, lay.H);
      side = lay.side ?? side;
      const ids = new Set(list.map((s) => s.id));
      for (const s of list) {
        let r = rigs.get(s.id);
        if (r?.gone) { dispose(r); r = null; }
        r ??= makeRig(s);
        r.name = s.name; r.tx = s.x; r.ty = s.y; r.gs = s.gs; r.last = s;
        paint(r, s); dress(r, s); setStatus(r, s.status);
        if (s.leaving) startLeaving(r);
      }
      for (const r of [...rigs.values()]) if (!ids.has(r.id)) { if (document.hidden) dispose(r); else { r.gone = true; startLeaving(r); } } // (hidden: nobody would see it go)
      kick();
    },
    poke(id) { const r = rigs.get(id); if (r) { r.anim.play("nod"); kick(); } },
    redress() { for (const r of rigs.values()) { r.accSig = ""; if (r.last) dress(r, r.last); } kick(); },
    kick,
    samplePixels() {
      for (const r of rigs.values()) apply(r, r.anim.update(0), 0, performance.now() / 1000);
      renderer.render(scene, camera);
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight, px = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 24) n++;
      return { w, h, opaque: n };
    },
    destroy,
  };
}

// ---------- Start ----------
if (GC && !GC.forceCss) {
  // The wardrobe, when it's there: its catalogue (where each item goes, its default colour) and its models.
  try { catalog = await import("./ghost-accessories-catalog.js"); } catch {}
  try {
    const m = await import("./ghost-accessories.js");
    if (typeof m.createWardrobe === "function") createWardrobe = m.createWardrobe;
    if (typeof m.buildAccessory === "function") wardrobe = m;
    GC.test.wardrobe = !!(createWardrobe || wardrobe);
  } catch (err) { console.warn("[crew] no wardrobe models (simple accessories instead):", err?.message ?? err); }
  try {
    const view = createCrewView();
    GC.attach(view);
  } catch (err) {
    GC.fallback(err?.message ?? String(err));
  }
}
