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

  // ---------- Self-checks (test/ghost-render.js reads window.__galleryChecks) ----------
  // Interactions and text alternatives, in a hidden sandbox so the gallery itself stays untouched.
  window.__galleryChecks = (async () => {
    const out = [];
    const ok = (name, pass, info = "") => out.push({ name, pass: !!pass, info: pass ? "" : String(info).slice(0, 300) });
    const box = document.createElement("div");
    box.hidden = true;
    document.body.append(box);
    const draw = (lines, opts = {}) => { const host = document.createElement("div"); box.append(host); const r = window.GhostRender.create(host, { instant: true, ...opts }); for (const l of lines) { const v = window.GhostRenderCore.validate(l); if (v.el) r.add(v.el); } r.end(); return { r, host }; };
    const frame = () => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const fx = (name) => fixtures.find((f) => f.name === name)?.lines ?? [];
    const events = [];
    for (const k of ["gr-ask", "gr-quiz", "gr-slide"]) document.addEventListener(k, (ev) => events.push({ k, d: ev.detail, from: ev.target }));
    const click = (node, init = {}) => node.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init }));
    try {
      // Click to ask: a graph node, a bar, a table row, an organelle, a whole element; modifiers don't ask.
      const g = draw(fx("Flow (LR)")).host;
      const node = g.querySelector('[data-part="leaf"] text');
      events.length = 0; click(node);
      ok("click a graph node → gr-ask with its part", events[0]?.k === "gr-ask" && events[0].d.t === "graph" && events[0].d.part === "leaf" && events[0].d.label === "Leaf" && events[0].from === node && events[0].d.id, JSON.stringify(events[0]?.d));
      events.length = 0; click(node, { ctrlKey: true }); click(node, { shiftKey: true }); click(node, { altKey: true });
      ok("a click with a modifier doesn't ask", !events.length);
      events.length = 0; click(g.querySelector(".gr-el"));
      ok("clicking the element itself asks with part null and a label", events[0]?.d.part === null && /Diagram/.test(events[0]?.d.label ?? ""), JSON.stringify(events[0]?.d));
      const b = draw(fx("Bar chart")).host;
      events.length = 0; click(b.querySelectorAll(".gr-bar")[2]);
      ok("click a bar → its label", events[0]?.d.t === "chart" && events[0].d.part === "Jupiter" && /95/.test(events[0].d.label), JSON.stringify(events[0]?.d));
      const t = draw(fx("Table")).host;
      events.length = 0; click(t.querySelectorAll("tbody tr td")[4]);
      ok("click a table row → its first cell", events[0]?.d.part === "Earth", JSON.stringify(events[0]?.d));
      const c = draw(fx("Cells").slice(0, 1)).host;
      events.length = 0; click(c.querySelector('[data-part="nucleus"]'));
      ok("click an organelle → its name", events[0]?.d.t === "cell" && events[0].d.part === "nucleus", JSON.stringify(events[0]?.d));
      const pie = draw(fx("Pie & donut").slice(0, 1)).host;
      events.length = 0; click(pie.querySelector(".gr-slice"));
      ok("click a pie slice → its label", events[0]?.d.part === "Nitrogen", JSON.stringify(events[0]?.d));

      // Quiz: instant feedback, one answer, gr-quiz.
      const q = draw([{ ...fx("Quiz")[0], id: "q1" }]).host;
      const opts = q.querySelectorAll(".gr-quiz-opt");
      events.length = 0; click(opts[0]);
      ok("quiz: a wrong answer → gr-quiz correct:false, the right one shown, why shown", events.some((x) => x.k === "gr-quiz" && x.d.id === "q1" && x.d.correct === false) && opts[1].classList.contains("is-correct") && opts[0].classList.contains("is-wrong") && /mitochondria/.test(q.querySelector(".gr-quiz-fb").textContent), JSON.stringify(events.map((x) => x.d)));
      ok("quiz: option clicks don't also ask", !events.some((x) => x.k === "gr-ask"));
      events.length = 0; click(opts[1]);
      ok("quiz: answered once only", !events.length);
      const q2 = draw(fx("Quiz")).host;
      events.length = 0; click(q2.querySelectorAll(".gr-quiz-opt")[1]);
      ok("quiz: the right answer → correct:true", events[0]?.k === "gr-quiz" && events[0].d.correct === true && events[0].d.id);

      // Slides: grouped at titles and "slide": true, ◀ ▶ n/N, keyboard arrows, gr-slide.
      const sd = draw(fx("Slides"));
      const visible = () => [...sd.host.querySelectorAll(".gr-el")].filter((w) => !w.classList.contains("is-offslide")).map((w) => w.dataset.t).join(",");
      ok("slides: 3 slides, the first one showing", sd.r.slides.n === 3 && sd.host.querySelector(".gr-slide-n").textContent === "1/3" && visible() === "title,text", `${sd.r.slides.n} ${visible()}`);
      events.length = 0; click(sd.host.querySelectorAll(".gr-slide-b")[1]);
      ok("slides: ▶ → slide 2 and gr-slide {i:1, n:3}", events[0]?.k === "gr-slide" && events[0].d.i === 1 && events[0].d.n === 3 && visible() === "title,cell", `${JSON.stringify(events[0]?.d)} ${visible()}`);
      events.length = 0; sd.r.root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
      ok("slides: → key goes on", sd.r.slides.i === 2 && visible() === "callout" && events[0]?.d.i === 2);
      sd.r.root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
      ok("slides: ← key goes back", sd.r.slides.i === 1);

      // Plot sliders: one per param, curves follow.
      const p = draw(fx("Plot with sliders")).host;
      const sliders = p.querySelectorAll("input.gr-slider-in");
      const path = p.querySelector(".gr-fn"), before = path.getAttribute("d");
      sliders[0].value = "0.5"; sliders[0].dispatchEvent(new Event("input", { bubbles: true }));
      await frame();
      ok("plot params: a labelled slider each, and the curve moves", sliders.length === 2 && sliders[0].closest("label")?.textContent.startsWith("a") && path.getAttribute("d") !== before && p.querySelector(".gr-slider-v").textContent === "0.5");

      // 3D only when shown: a 3D element on a later slide isn't built until its slide comes up.
      let made = 0;
      const d3 = draw([{ t: "scene", slides: true }, { t: "text", x: "one" }, { t: "3d", slide: true, parts: [{ p: "box" }] }], { make3d: () => { made++; const d = document.createElement("div"); d.className = "fake3d"; return d; } });
      const before3d = made;
      d3.r.slides.go(1);
      ok("3D on a hidden slide is built only when shown", before3d === 0 && made === 1 && d3.host.querySelector(".fake3d"), `${before3d} ${made}`);

      // Text alternatives: every drawing has a summary (svg aria-label or a visually hidden line).
      const texty = new Set(["title", "text", "bullets", "callout", "kv", "steps", "compare", "timeline", "quote", "code", "math", "image", "quiz", "table"]);
      const missing = [...grid.querySelectorAll(".gr-el")].filter((w) => !texty.has(w.dataset.t) && w.dataset.t !== "3d" && !w.querySelector("svg[aria-label], .gr-sr")).map((w) => w.dataset.t);
      ok("every drawing has a text alternative", !missing.length, missing.join(", "));
      const bar = grid.querySelector(".gr-k-chart svg[aria-label]")?.getAttribute("aria-label") ?? "";
      ok("charts describe their data", /^Bar chart, Moons per planet: Earth 1, Mars 2, Jupiter 95/.test(bar), bar);

      // Askable hint: only with data-askable="1".
      const hintHost = draw(fx("Flow (LR)")).host;
      const el = hintHost.querySelector(".gr-el");
      box.hidden = false;
      const off = getComputedStyle(el).cursor;
      hintHost.querySelector(".gr-root").dataset.askable = "1";
      const on = getComputedStyle(el).cursor;
      box.hidden = true;
      ok("the hover hint only shows with data-askable", off !== "help" && on === "help", `${off} → ${on}`);
    } catch (err) { ok("self-checks ran", false, err?.stack ?? err); }
    box.remove();
    return out;
  })();
})();
