// The Ghost Render gallery (ui/ghost-render-gallery.html): every fixture in its own glass card,
// drawn by the real renderer. 3D parts scenes run in a small three.js frame (this page's own
// fixtures, not model output). test/ghost-render.js loads it headless and checks every card.
(() => {
  const grid = document.getElementById("grid");
  const fixtures = window.GhostRenderFixtures ?? [];
  const results = [];
  if (location.hash.includes("day")) document.body.classList.add("theme-day");

  // Three.js from the app's own files (node_modules/three/build is kept in the build; the example
  // modules are in electron/vendor/three, electron/three-files.js).
  const base = new URL("../", location.href).href;
  const imports = { three: `${base}node_modules/three/build/three.module.js`, orbit: `${base}electron/vendor/three/examples/jsm/controls/OrbitControls.js` };
  function harness(THREE, OrbitControls, build3d, spec) {
    const canvas = document.getElementById("c"), box = document.getElementById("labels");
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch (e) { document.body.dataset.status = "nowebgl"; return; }
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1)); renderer.outputColorSpace = THREE.SRGBColorSpace; renderer.toneMapping = THREE.ACESFilmicToneMapping;
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 1, 0.05, 500);
    camera.position.set(3.4, 2.3, 4.4);
    scene.add(new THREE.HemisphereLight(0xfff3f0, 0x2a1218, 1.2));
    const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(4, 7, 5); scene.add(key);
    const rim = new THREE.DirectionalLight(new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#ff1a3c"), 1.6); rim.position.set(-5, 2.5, -4); scene.add(rim);
    const controls = new OrbitControls(camera, canvas); controls.enableDamping = true; controls.autoRotateSpeed = 1.1;
    const labels = [], frames = [];
    const label = (text, at) => { const d = document.createElement("div"); d.className = "lbl"; d.textContent = String(text).slice(0, 60); box.append(d); labels.push({ d, at }); };
    build3d(THREE, scene, camera, controls, label, (f) => frames.push(f), null, spec);
    scene.updateMatrixWorld(true);
    const content = new THREE.Box3().setFromObject(scene);
    const sphere = content.getBoundingSphere(new THREE.Sphere()), r = Math.max(sphere.radius, 0.05), dist = (r / Math.sin(THREE.MathUtils.degToRad(19))) * 1.15;
    const dir = camera.position.clone().normalize();
    controls.target.copy(sphere.center); if (!spec.cam) camera.position.copy(sphere.center).addScaledVector(dir, dist);
    const size = () => { renderer.setSize(innerWidth, innerHeight, false); camera.aspect = innerWidth / Math.max(1, innerHeight); camera.updateProjectionMatrix(); };
    addEventListener("resize", size); size();
    const v = new THREE.Vector3(), t0 = performance.now();
    const tick = (now) => {
      const t = (now - t0) / 1000;
      for (const f of frames) f(t, 0.016);
      controls.update(); renderer.render(scene, camera);
      for (const L of labels) { const at = L.at; if (at?.isObject3D) at.getWorldPosition(v); else v.set(...(at ?? [0, 0, 0])); v.project(camera); L.d.style.transform = `translate(${((v.x + 1) / 2 * innerWidth).toFixed(1)}px, ${((1 - v.y) / 2 * innerHeight).toFixed(1)}px) translate(-50%, calc(-100% - 6px))`; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    document.body.dataset.status = "ok";
  }
  function make3d(e) {
    const f = document.createElement("iframe");
    f.className = "gx-scene";
    f.style.height = `${e.h ?? 260}px`;
    const accent = getComputedStyle(document.body).getPropertyValue("--gp-accent").trim() || "#ff1a3c";
    const spec = JSON.stringify(e).replace(/</g, "\\u003c");
    f.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>:root{--accent:${accent};color-scheme:dark}html,body{margin:0;height:100%;overflow:hidden;background:transparent}canvas{display:block;width:100%;height:100%}#labels{position:absolute;inset:0;pointer-events:none}
.lbl{position:absolute;left:0;top:0;font:600 11px/1.2 "Segoe UI",system-ui,sans-serif;color:#fff7f8;white-space:nowrap;padding:4px 9px;border-radius:999px;background:rgba(20,8,12,.86);border:1px solid color-mix(in srgb,var(--accent) 55%,transparent)}</style>
<script type="importmap">${JSON.stringify({ imports })}<\/script></head><body><canvas id="c"></canvas><div id="labels"></div>
<script type="module">import * as THREE from "three";import {OrbitControls} from "orbit";(${harness.toString()})(THREE,OrbitControls,(${window.GhostRender.build3d.toString()}),${spec});<\/script></body></html>`;
    const wrap = document.createElement("div");
    wrap.className = "gr-scene-embed";
    wrap.append(f);
    return wrap;
  }

  for (const fx of fixtures) {
    const card = document.createElement("article");
    card.className = "gx-card";
    const name = document.createElement("p");
    name.className = "gx-name";
    const a = document.createElement("span"); a.textContent = fx.name;
    const b = document.createElement("span"); b.textContent = `${fx.lines.length} line${fx.lines.length > 1 ? "s" : ""}`;
    name.append(a, b);
    card.append(name);
    grid.append(card);
    const res = { name: fx.name, ok: true, errors: [], drawn: 0 };
    try {
      const r = window.GhostRender.create(card, { instant: true, make3d });
      for (const line of fx.lines) {
        const v = window.GhostRenderCore.validate(line);
        if (v.error) { res.ok = false; res.errors.push(v.error); continue; }
        const node = r.add(v.el);
        if (node) res.drawn++;
      }
      r.end();
      if (card.querySelector(".gr-err")) { res.ok = false; res.errors.push("a component failed to draw"); }
    } catch (err) { res.ok = false; res.errors.push(String(err?.stack ?? err)); }
    results.push(res);
  }
  document.getElementById("sum").textContent = `${fixtures.length} scenes · ${window.GhostRender.components.length} components · drawn from ui/ghost-render-fixtures.js`;
  window.__galleryResults = results;
})();
