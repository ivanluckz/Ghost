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
    if (window.__gpReal) { renderer.toneMapping = THREE.NeutralToneMapping; document.body.dataset.real = "1"; }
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

      // Real colours: a real object's parts are solid in their true colours, text readable; abstract diagrams keep the theme.
      const pcb = draw(fx("Real colours: PCB layers")).host;
      const rn = [...pcb.querySelectorAll(".gr-node")];
      const fillOf = (n) => getComputedStyle(n.querySelector(".gr-node-shape")).fill;
      const mask = pcb.querySelector('[data-part="mask"]'), silk = pcb.querySelector('[data-part="silk"]');
      ok("real colours: a PCB's parts are solid in their own colours", rn.length === 6 && rn.every((n) => n.classList.contains("is-real")) && fillOf(mask) === "rgb(31, 111, 58)", JSON.stringify(rn.map((n) => [n.getAttribute("data-part"), n.className.baseVal, fillOf(n)])));
      const tf = (n) => getComputedStyle(n.querySelector(".gr-node-t")).fill;
      ok("real colours: white text on the dark green, dark text on white", tf(mask) === "rgb(251, 251, 250)" && tf(silk) === "rgb(20, 20, 22)", JSON.stringify([tf(mask), tf(silk)]));
      const abs = draw(fx("Theme colours: abstract flow")).host;
      ok("theme colours: an abstract flow keeps the theme look", abs.querySelectorAll(".gr-node").length === 3 && !abs.querySelector(".gr-node.is-real") && !abs.querySelector("[data-real]"));
      const C2 = window.GhostRenderCore;
      ok("real colours: the rule", C2.realColours(C2.validate(fx("Real colours: Arduino Uno (3D)")[0]).el) && !C2.realColours(C2.validate(fx("3D parts")[0]).el) && C2.realColours({ t: "3d", model: "a V8 engine" }) && C2.colour("Gold") === "#d4af37" && C2.colour("accent") === "accent");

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

      // Fitting the card: layouts turn, labels tilt or are cut, nothing is drawn over a node.
      box.hidden = false; // these measure real boxes
      const at = (width, lines) => { const host = document.createElement("div"); host.style.width = `${width}px`; box.append(host); const r = window.GhostRender.create(host, { instant: true }); for (const l of lines) { const v = window.GhostRenderCore.validate(l); if (v.el) r.add(v.el); } r.end(); return host; };
      const long = fx("Long flow (turned to fit)");
      ok("a left-to-right flow too long for the card runs top to bottom; in a wide one it stays as asked", at(400, long).querySelector("svg.gr-graph.is-tb") && at(1500, long).querySelector("svg.gr-graph.is-lr"));
      const mm = fx("Mind map"), narrow = at(400, mm), wide = at(1100, mm);
      ok("a mind map: sideways tree in a narrow card, rings in a wide one, one colour a branch, one root", narrow.querySelector("svg.is-htree.is-mind") && wide.querySelector("svg.is-radial.is-mind") && [narrow, wide].every((h) => h.querySelectorAll(".gr-node.is-root").length === 1 && h.querySelectorAll(".gr-edge.is-branch").length === 9 && new Set([...h.querySelectorAll(".gr-edge.is-branch")].map((x) => x.style.getPropertyValue("--c"))).size === 3 && !h.querySelector(".gr-edge[marker-end]")));
      ok("no drawing is wider than 1.25× its card (so text stays readable)", [long, mm, fx("Tree / hierarchy"), fx("Sequence, long messages"), fx("State machine with loops")].every((f) => [...at(400, f).querySelectorAll("svg.gr-svg")].every((x) => x.viewBox.baseVal.width <= 400 * 1.25)));
      // Edges: loops, edges that go back, dashes.
      const sm = at(520, fx("State machine with loops")), smSvg = sm.querySelector("svg.gr-graph");
      const hits = (svgEl) => { // edges whose path runs through a node that isn't one of its ends
        const boxes = [...svgEl.querySelectorAll(".gr-node")].map((n) => ({ id: n.dataset.part, b: n.querySelector(".gr-node-shape").getBBox() }));
        return [...svgEl.querySelectorAll("path.gr-edge")].filter((pth) => { const len = pth.getTotalLength(); for (let k = 1; k < 24; k++) { const q = pth.getPointAtLength((len * k) / 24); if (boxes.some(({ b }) => q.x > b.x + 3 && q.x < b.x + b.width - 3 && q.y > b.y + 3 && q.y < b.y + b.height - 3)) return true; } return false; }).length;
      };
      ok("state machine: every edge is drawn (two loops included) and none runs through a node", smSvg.querySelectorAll("path.gr-edge").length === 7 && smSvg.querySelectorAll(".gr-elabel").length === 6 && hits(smSvg) === 0, `${smSvg.querySelectorAll("path.gr-edge").length} edges, ${hits(smSvg)} through a node`);
      ok("flows with an edge that goes back: none runs through a node", [fx("State machine"), fx("Flow (TB) with shapes"), long, fx("Loose input").slice(4)].every((f) => [400, 520].every((w) => hits(at(w, f).querySelector("svg.gr-graph")) === 0)));
      const frameOk = (svgEl) => { const vb = svgEl.viewBox.baseVal, b = svgEl.querySelector("g").getBBox(); return b.x >= vb.x - 1 && b.y >= vb.y - 1 && b.x + b.width <= vb.x + vb.width + 1 && b.y + b.height <= vb.y + vb.height + 1; };
      ok("a graph's frame holds everything drawn (loops, labels, the start dot)", frameOk(smSvg) && frameOk(at(400, fx("State machine")).querySelector("svg.gr-graph")));
      const dashed = at(520, [{ t: "graph", n: ["a", "b"], e: ["a~>b", "b>a"] }]);
      ok("a dashed edge is really dashed (no pathLength to stretch the dashes)", dashed.querySelector(".gr-edge.is-dash") && !dashed.querySelector(".gr-edge.is-dash").hasAttribute("pathLength") && getComputedStyle(dashed.querySelector(".gr-edge.is-dash")).strokeDasharray !== "none");
      // Charts.
      const big = at(400, fx("Long names & big numbers"));
      const ticks = [...big.querySelector("svg.gr-chart").querySelectorAll(".gr-tick")];
      ok("bar chart: long names are tilted, big numbers shortened (1.5B), nothing left of the frame", ticks.some((x) => /rotate/.test(x.getAttribute("transform") ?? "") && x.textContent === "United States") && ticks.some((x) => x.textContent === "1.5B") && ticks.every((x) => x.getBBox().x + 0 >= -big.querySelector("svg.gr-chart g").transform.baseVal[0].matrix.e - 1), ticks.map((x) => x.textContent).join(" "));
      ok("bar chart: short names stay level", ![...at(400, fx("Bar chart")).querySelectorAll(".gr-tick")].some((x) => x.hasAttribute("transform")));
      ok("line chart with 18 points: every other name, tiny values readable", (() => { const t2 = [...big.querySelectorAll("svg.gr-chart")[1].querySelectorAll(".gr-tick")].map((x) => x.textContent); return t2.includes("0.005 g") && t2.includes("0") && !t2.includes("1") && t2.includes("2"); })());
      ok("\"scatter\" without points is drawn as a line, not an empty frame", at(400, [{ t: "chart", kind: "scatter", labels: ["a", "b", "c"], data: [1, 3, 2] }]).querySelector("svg.gr-chart.is-line .gr-line"));
      ok("pie: the drawing is the pie alone, so its numbers are full size", at(400, fx("Pie & donut")).querySelector("svg.gr-pie").viewBox.baseVal.width === 200);
      const pl = at(400, fx("Function plot"));
      ok("plot: the axis numbers are drawn over the curves", (() => { const kids = [...pl.querySelector("svg.gr-plot").children]; const n = kids.findIndex((k) => k.classList.contains("gr-plot-nums")); return n > kids.findLastIndex((k) => k.classList.contains("gr-fn")) && getComputedStyle(pl.querySelector(".gr-plot-nums text")).paintOrder.includes("stroke"); })());
      ok("plot legend: expressions as a person writes them", /x² − 2/.test(pl.querySelector(".gr-legend").textContent), pl.querySelector(".gr-legend").textContent);
      // Diagrams.
      const vn = at(400, fx("Venn, every region"));
      ok("venn: all seven regions hold their items, each askable with its sets", vn.querySelectorAll(".gr-venn-i").length === 11 && vn.querySelector('.gr-venn-i[data-part="Frog"]')?.dataset.label === "Frog (Lives in water and Has legs and Breathes air)");
      const nl = at(400, fx("Number line, crowded"));
      ok("number line: marks off the line are left out, crowded labels take rows of their own", nl.querySelectorAll(".gr-dot").length === 4 && new Set([...nl.querySelectorAll(".gr-ptl")].slice(0, 3).map((x) => x.getAttribute("y"))).size === 3 && nl.querySelectorAll(".gr-iv-open, .gr-iv-closed").length === 1);
      const sq = at(400, fx("Sequence, long messages")).querySelector("svg.gr-seq");
      ok("sequence: long messages are cut to their arrow, the diagram stays readable", sq.viewBox.baseVal.width <= 400 / 0.85 + 1 && [...sq.querySelectorAll(".gr-msg-t")].some((x) => x.textContent.endsWith("…")) && [...sq.querySelectorAll(".gr-msg-t")].every((x) => { const b = x.getBBox(); return b.x >= -1 && b.x + b.width <= sq.viewBox.baseVal.width + 1; }));
      const fo = at(400, [{ t: "forces", body: "Crate", ground: true, f: [[90, 80, "Normal reaction force 80 N"], [-90, 80, "Weight 80 N"], [0, 60, "Applied pushing force 60 N"], [180, 20, "Friction 20 N"], [45, 30, "Pull 30 N"]] }]).querySelector("svg.gr-forces");
      ok("forces: every label inside the frame", [...fo.querySelectorAll(".gr-force-t")].length >= 5 && [...fo.querySelectorAll(".gr-force-t")].every((x) => { const b = x.getBBox(), vb = fo.viewBox.baseVal; return b.x >= vb.x - 3 && b.x + b.width <= vb.x + vb.width + 3 && b.y >= vb.y - 3 && b.y + b.height <= vb.y + vb.height + 3; }), `${fo.getAttribute("viewBox")} ${[...fo.querySelectorAll(".gr-force-t")].map((x) => { const b = x.getBBox(); return [b.x, b.y, b.x + b.width, b.y + b.height].map(Math.round).join(","); }).join(" ")}`);
      const au = at(400, fx("Heavy atom")).querySelector("svg.gr-atom").textContent;
      ok("atom: gold has 118 neutrons and its real shells", /79 p⁺ · 118 n · 79 e⁻/.test(au) && /shells 2, 8, 18, 32, 18, 1/.test(au), au.slice(-80));
      const pc = at(400, [{ t: "cell", kind: "plant", hl: ["cell wall", "chloroplasts"] }]);
      ok("cell: \"cell wall\" doesn't light up the cell membrane; a plural still finds its part", [...pc.querySelectorAll(".gr-cell-l")].map((x) => x.dataset.part).sort().join() === "cell wall,chloroplast", [...pc.querySelectorAll(".gr-cell-l")].map((x) => x.dataset.part).join());
      ok("cell: labels stay inside the frame", [...at(400, fx("Cells")).querySelectorAll("svg.gr-cellsvg")].every((c0) => [...c0.querySelectorAll(".gr-cell-l text")].every((x) => { const b = x.getBBox(); return b.x >= -1 && b.x + b.width <= c0.viewBox.baseVal.width + 1 && b.y >= -1 && b.y + b.height <= c0.viewBox.baseVal.height + 1; })));
      const tb = at(400, fx("Loose input").slice(2, 3));
      ok("table: a column of numbers and its heading are set right; an empty cell keeps its place", tb.querySelectorAll("th")[1].classList.contains("is-num") && !tb.querySelectorAll("th")[0].classList.contains("is-num") && tb.querySelectorAll("tbody tr")[0].children.length === 3 && tb.querySelectorAll("tbody tr")[0].children[2].textContent === "");
      box.hidden = true;

      // Askable hint: only with data-askable="1".
      const hintHost = draw(fx("Flow (LR)")).host;
      const el = hintHost.querySelector(".gr-el");
      box.hidden = false;
      const off = getComputedStyle(el).cursor;
      hintHost.querySelector(".gr-root").dataset.askable = "1";
      const on = getComputedStyle(el).cursor;
      box.hidden = true;
      ok("the hover hint only shows with data-askable", off !== "help" && on === "help", `${off} → ${on}`);

      // ---------- Beats: elements and their parts reveal in step with the voice ----------
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const v = (l) => window.GhostRenderCore.validate(l).el;
      {
        const said = [], beats = [];
        let next = null;
        const speak = (text, { onEnd }) => { said.push(text); next = onEnd; };
        const host = document.createElement("div"); box.append(host);
        const r = window.GhostRender.create(host, { speak: () => speak, onBeat: (b) => beats.push(b) });
        const [sc, gr, , mk] = fx("Beats (builds with the voice)");
        r.add(v(sc)); const gw = r.add(v(gr)); r.add(v(mk)); r.end();
        const hid = (id) => gw.querySelector(`.gr-node[data-part="${id}"]`).classList.contains("gr-bw");
        const edgeHid = (a, b) => gw.querySelector(`path.gr-edge[data-a="${a}"][data-b="${b}"]`).classList.contains("gr-bw");
        ok("beats: the element waits for its first sentence, every beat part hidden", gw.classList.contains("is-wait") && hid("g") && hid("c") && hid("a") && edgeHid("g", "c") && said.length === 1, JSON.stringify(said));
        next(); await frame();
        ok("beats: the first sentence shows the element and its first node only", !gw.classList.contains("is-wait") && !hid("g") && hid("c") && hid("a") && edgeHid("g", "c") && said[1] === "Start with a guess: eighteen.", JSON.stringify(said));
        ok("beats: the part being talked about is lit", gw.querySelector('[data-part="g"]').classList.contains("gr-beat-on"));
        next(); await frame();
        ok("beats: the second node and the edge between them appear together", !hid("c") && hid("a") && !edgeHid("g", "c") && edgeHid("c", "a") && !gw.querySelector('[data-part="g"]').classList.contains("gr-beat-on"));
        next(); await frame();
        ok("beats: [part, sentence] names its part; the last beat shows the rest", !hid("a") && !edgeHid("c", "a") && !gw.querySelector(".gr-bw"));
        const marksBefore = beats.filter((b) => b.mark).length;
        next(); await frame();
        ok("beats: a mark with say is handed to the host only when its sentence starts", marksBefore === 0 && beats.at(-1)?.mark?.t === "mark" && said.at(-1) === "Then type it in here.", JSON.stringify(beats.map((b) => b.mark?.t ?? b.part?.getAttribute?.("data-part") ?? null)));
        ok("beats: onBeat names the parts in spoken order", beats.filter((b) => b.part).map((b) => b.part.getAttribute("data-part")).join() === "g,c,a", beats.map((b) => b.part?.getAttribute("data-part")).join());
        next(); await frame();
        ok("beats: the end of the speech says so (done)", beats.at(-1)?.done === true);
      }
      {
        // A scene without say or beats renders exactly as before: nothing waits, no part hidden, no element beats.
        const beats = [];
        const host = document.createElement("div"); box.append(host);
        const r = window.GhostRender.create(host, { speak: () => (t, { onEnd }) => setTimeout(onEnd, 5), onBeat: (b) => beats.push(b) });
        for (const l of fx("Flow (LR)").concat(fx("Steps"))) r.add(v(l));
        r.add(v({ t: "scene", speech: "One. Two." }));
        r.end(); await frame();
        ok("old scenes: no element waits and no part is hidden", !host.querySelector(".is-wait, .gr-bw, .gr-beat-on") && host.querySelectorAll(".gr-el.is-in").length === 2);
        await wait(40);
        ok("old scenes: sentences carry no element", beats.filter((b) => !b.done).length === 2 && beats.every((b) => b.done || (!b.wrap && !b.part)), JSON.stringify(beats.map((b) => [!!b.wrap, b.done])));
      }
      {
        // No voice: the beats come at reading pace (the length of the sentence), not all at once.
        const host = document.createElement("div"); box.append(host);
        const times = [];
        const t0 = performance.now();
        const r = window.GhostRender.create(host, { onBeat: (b) => { if (b.part) times.push([b.part.getAttribute("data-part"), Math.round(performance.now() - t0)]); } });
        const sw = r.add(v({ t: "steps", items: ["Guess", "Compare", "Adjust"], beats: ["Make a guess.", "Compare it with the answer.", "Adjust it and go again."] }));
        r.end();
        await wait(150);
        const early = sw.querySelectorAll(".gr-step.gr-bw").length;
        await wait(2600);
        ok("no voice: beats reveal at reading pace", early === 2 && !sw.querySelector(".gr-bw") && times.length === 3 && times[1][1] - times[0][1] >= 400 && times[2][1] - times[1][1] >= 400, JSON.stringify({ early, times }));
      }
      {
        // instant (the gallery): beats are drawn complete.
        const { host } = draw(fx("Beats (builds with the voice)"));
        ok("instant: a beats element is drawn whole", !host.querySelector(".gr-bw, .is-wait") && host.querySelectorAll(".gr-node").length === 3);
      }
    } catch (err) { ok("self-checks ran", false, err?.stack ?? err); }
    box.remove();
    return out;
  })();
})();
