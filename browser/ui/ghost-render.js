// Ghost Render: the component library that draws GRS scenes (ui/ghost-render-core.js validates them;
// the format is in docs/ghost-render.md). Every element is built with createElement /
// createElementNS and textContent: nothing from the model is ever parsed as HTML or run as code.
// Expressions go through GhostRenderCore.compileExpr (a parser, not eval); images must be data: URLs.
//
//   const r = GhostRender.create(host, { speak(text, { onStart, onEnd }) | null, make3d(el) → Element, onLayout(), instant })
//   r.add(el)  (as each GRS line arrives) · r.end(stats) · r.reveal(step) · r.clear() · r.els · r.root
// 3D elements are handed to make3d (ui/showme.js builds a sandboxed three.js frame with GhostRender.build3d).
(function () {
  "use strict";
  const C = window.GhostRenderCore;
  const SVGNS = "http://www.w3.org/2000/svg", MATHNS = "http://www.w3.org/1998/Math/MathML";
  const H = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; for (const k of kids.flat(3)) if (k != null && k !== false) e.append(k); return e; };
  const T = (tag, cls, text) => { const e = H(tag, cls); e.textContent = text ?? ""; return e; };
  const S = (tag, attrs = {}, ...kids) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) if (v != null && v !== false) e.setAttribute(k, String(v)); for (const k of kids.flat()) if (k != null && k !== false) e.append(k); return e; };
  const ST = (attrs, text) => { const t = S("text", attrs); t.textContent = String(text ?? ""); return t; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const r1 = (v) => Math.round(v * 10) / 10;
  let uid = 0;
  const PAL = { accent: "var(--gr-accent)", ember: "var(--gr-ember)", blue: "#5aa9ff", green: "#3ddc97", amber: "#ffc247", violet: "#a98bff", pink: "#ff6fb5", teal: "#2fd4c8", gray: "#9a96a0", red: "#ff4d5e" };
  const SERIES = ["accent", "blue", "amber", "green", "violet", "teal", "pink"];
  const col = (c, i = 0) => (c ? PAL[c] ?? c : PAL[SERIES[i % SERIES.length]]);
  const svg = (w, h, cls = "") => S("svg", { viewBox: `0 0 ${r1(w)} ${r1(h)}`, class: `gr-svg ${cls}`, width: r1(w), height: r1(h), role: "img" });

  // ---------- Inline text: **bold**, *em*, `code`, $math$ ----------
  function rich(text) {
    const out = document.createDocumentFragment();
    const re = /(\*\*([^*]+)\*\*|\*([^*]+)\*|`([^`]+)`|\$([^$]+)\$|==([^=]+)==)/g;
    let last = 0, m;
    const s = String(text ?? "");
    while ((m = re.exec(s))) {
      if (m.index > last) out.append(s.slice(last, m.index));
      if (m[2] != null) out.append(T("b", "", m[2]));
      else if (m[3] != null) out.append(T("em", "", m[3]));
      else if (m[4] != null) out.append(T("code", "gr-ic", m[4]));
      else if (m[5] != null) out.append(math(m[5], false));
      else if (m[6] != null) out.append(T("mark", "gr-hlt", m[6]));
      last = re.lastIndex;
    }
    if (last < s.length) out.append(s.slice(last));
    return out;
  }

  // ---------- Maths: a small LaTeX-ish → MathML renderer ----------
  const SYM = { alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", omega: "ω",
    Delta: "Δ", Sigma: "Σ", Omega: "Ω", Pi: "Π", Theta: "Θ", Phi: "Φ", Lambda: "Λ", Gamma: "Γ", times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", le: "≤", leq: "≤", ge: "≥", geq: "≥",
    neq: "≠", ne: "≠", approx: "≈", equiv: "≡", infty: "∞", to: "→", rightarrow: "→", leftarrow: "←", Rightarrow: "⇒", iff: "⇔", partial: "∂", nabla: "∇", degree: "°", circ: "°",
    sum: "∑", prod: "∏", int: "∫", oint: "∮", in: "∈", notin: "∉", subset: "⊂", cup: "∪", cap: "∩", forall: "∀", exists: "∃", angle: "∠", perp: "⊥", parallel: "∥", propto: "∝",
    ldots: "…", cdots: "⋯", sqrt: null, frac: null, therefore: "∴", hbar: "ħ", ell: "ℓ", vec: null, hat: null, bar: null, sin: "sin", cos: "cos", tan: "tan", log: "log", ln: "ln", lim: "lim", exp: "exp" };
  const BIG = new Set(["∑", "∏", "∫", "∮"]);
  function math(src, block = true) {
    const toks = String(src).match(/\\[A-Za-z]+|\\.|[A-Za-z]|\d+\.?\d*|\s+|./g) ?? [];
    let i = 0;
    const M = (tag, ...kids) => { const e = document.createElementNS(MATHNS, tag); for (const k of kids) if (k) e.append(k); return e; };
    const MT = (tag, t) => { const e = M(tag); e.textContent = t; return e; };
    const row = (kids) => (kids.length === 1 ? kids[0] : M("mrow", ...kids));
    function group() {
      while (toks[i] && /^\s+$/.test(toks[i])) i++;
      if (toks[i] === "{") { i++; const kids = seq("}"); i++; return row(kids); }
      return atom();
    }
    function atom() {
      const t = toks[i++];
      if (t == null) return MT("mi", "");
      if (/^\d/.test(t)) return MT("mn", t);
      if (/^[A-Za-z]$/.test(t)) return MT("mi", t);
      if (t[0] === "\\") {
        const w = t.slice(1);
        if (w === "frac") { const a = group(), b = group(); return M("mfrac", a, b); }
        if (w === "sqrt") { if (toks[i] === "[") { i++; const n = seq("]"); i++; return M("mroot", group(), row(n)); } return M("msqrt", group()); }
        if (w === "vec" || w === "hat" || w === "bar") { const o = M("mover", group(), MT("mo", w === "vec" ? "→" : w === "hat" ? "^" : "¯")); o.setAttribute("accent", "true"); return o; }
        if (w === "text" || w === "mathrm") { const g = group(); return MT("mtext", g.textContent); }
        if (w === "left" || w === "right") return atom();
        if (w === "," || w === ";" || w === " " || w === "quad") return MT("mspace", "");
        const s = SYM[w];
        if (s && /^[a-z]{2,}$/.test(s)) return MT("mi", s);
        if (s) return MT(/[α-ωΑ-Ωħℓ∞∂∇]/.test(s) ? "mi" : "mo", s);
        return MT("mi", w);
      }
      if (/^[+\-=<>()[\]|,!/*:'^_]$/.test(t)) return MT("mo", t === "-" ? "−" : t === "*" ? "·" : t);
      return MT("mo", t);
    }
    function seq(stop) {
      const kids = [];
      while (i < toks.length && toks[i] !== stop) {
        if (/^\s+$/.test(toks[i])) { i++; continue; }
        if (toks[i] === "^" || toks[i] === "_") {
          const base = kids.pop() ?? MT("mi", "");
          const sub = toks[i] === "_" ? (i++, group()) : null;
          let sup = null;
          if (toks[i] === "^") { i++; sup = group(); }
          if (!sub && toks[i] === "_") { i++; const s2 = group(); kids.push(BIG.has(base.textContent) ? M("munderover", base, s2, sup) : M("msubsup", base, s2, sup)); continue; }
          if (sub && sup) kids.push(BIG.has(base.textContent) ? M("munderover", base, sub, sup) : M("msubsup", base, sub, sup));
          else if (sub) kids.push(M("msub", base, sub));
          else kids.push(M("msup", base, sup));
          continue;
        }
        if (toks[i] === "{") { kids.push(group()); continue; }
        kids.push(atom());
      }
      return kids;
    }
    const m = M("math", row(seq(null)));
    if (block) m.setAttribute("display", "block");
    m.setAttribute("class", "gr-math");
    return m;
  }

  // ---------- Code: a small multi-language highlighter ----------
  const KW = new Set("if else elif for while do return function def class const let var import from export new try catch except finally raise throw await async yield in of is not and or as with lambda pass break continue switch case default public private static void int float double bool boolean char string String struct enum interface extends implements fn mut pub use match impl self this super nil null None True False true false undefined print println echo then end local package func go defer type".split(" "));
  function codeLine(line, lang) {
    const out = document.createDocumentFragment();
    const cm = /^(py|python|rb|ruby|sh|bash|r|yaml)$/i.test(lang) ? "#" : /^(sql|lua|hs)$/i.test(lang) ? "--" : "//";
    const re = new RegExp(`(${cm.replace(/[/]/g, "\\/")}.*$|/\\*.*?\\*/)|("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*'|\`[^\`]*\`)|(\\b\\d+\\.?\\d*\\b)|([A-Za-z_$][\\w$]*)(?=\\s*\\()|([A-Za-z_$][\\w$]*)`, "g");
    let last = 0, m;
    while ((m = re.exec(line))) {
      if (m.index > last) out.append(line.slice(last, m.index));
      const cls = m[1] ? "c" : m[2] ? "s" : m[3] ? "n" : m[4] ? (KW.has(m[4]) ? "k" : "f") : KW.has(m[5]) ? "k" : /^[A-Z]/.test(m[5]) ? "t" : null;
      out.append(cls ? T("span", `gr-t${cls}`, m[0]) : m[0]);
      last = re.lastIndex;
    }
    if (last < line.length) out.append(line.slice(last));
    return out;
  }

  // ---------- Axes ----------
  function niceTicks(lo, hi, n = 5) {
    if (!(hi > lo)) { hi = lo + 1; }
    const span = hi - lo, step0 = span / n, mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => span / s <= n) ?? mag * 10;
    const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, out = [];
    for (let v = a; v <= b + step * 0.001; v += step) out.push(+v.toFixed(10));
    return { ticks: out, lo: a, hi: b };
  }
  const fmt = (v, unit = "") => { const a = Math.abs(v); const s = a >= 1e6 ? `${+(v / 1e6).toFixed(1)}M` : a >= 1e4 ? `${+(v / 1e3).toFixed(1)}k` : `${+v.toFixed(a < 1 && a > 0 ? 2 : 1)}`; return unit ? `${s}${unit.length > 2 ? " " : ""}${unit}` : s; };

  // ======================================================================
  // Components: each takes the validated element and returns a DOM node.
  // ======================================================================
  const K = {};
  K.title = (e) => H("div", "gr-titleblk", T("h2", "gr-h", e.x), e.sub ? T("p", "gr-sub", e.sub) : null);
  K.text = (e) => H("p", "gr-p", rich(e.x));
  K.bullets = (e) => { const l = H(e.ordered ? "ol" : "ul", "gr-ul"); e.items.forEach((x, i) => { const li = H("li", "gr-li", rich(x)); li.style.setProperty("--i", i); li.dataset.part = String(i + 1); li.dataset.label = x; l.append(li); }); return l; };
  K.callout = (e) => {
    const tone = e.tone ?? "info";
    const icon = { info: "i", tip: "✦", warn: "!", key: "★", ok: "✓" }[tone];
    return H("div", `gr-callout is-${tone}`, T("span", "gr-callout-i", icon), H("div", "", e.h ? T("b", "gr-callout-h", e.h) : null, H("p", "", rich(e.x))));
  };
  K.kv = (e) => H("dl", "gr-kv", e.items.map(([k, v], i) => { const d = H("div", "gr-kv-row", T("dt", "", k), H("dd", "", rich(v))); d.style.setProperty("--i", i); d.dataset.part = k; d.dataset.label = `${k}: ${v}`; return d; }));
  K.steps = (e) => {
    const box = H("div", "gr-stepsblk", e.h ? T("b", "gr-cap-h", e.h) : null);
    const ol = H("ol", "gr-steps");
    e.items.forEach((x, i) => { const li = H("li", "gr-step", T("span", "gr-step-n", String(i + 1)), H("span", "gr-step-x", rich(x))); li.style.setProperty("--i", i); li.dataset.part = `step ${i + 1}`; li.dataset.label = x; ol.append(li); });
    box.append(ol);
    return box;
  };
  K.compare = (e) => {
    const side = (c, k) => H("div", `gr-cmp-col is-${k}`, T("b", "gr-cmp-h", c.h || (k === "a" ? "A" : "B")), H("ul", "gr-cmp-ul", c.items.map((x, i) => { const li = H("li", "", rich(x)); li.style.setProperty("--i", i); return li; })));
    return H("div", "gr-cmp", side(e.a, "a"), T("span", "gr-cmp-vs", e.vs || "vs"), side(e.b, "b"));
  };
  K.timeline = (e) => H("ol", "gr-tl", e.items.map(([w, x], i) => { const li = H("li", "gr-tl-item", T("span", "gr-tl-when", w), H("span", "gr-tl-what", rich(x))); li.style.setProperty("--i", i); li.dataset.part = w; li.dataset.label = `${w}: ${x}`; return li; }));
  K.table = (e) => {
    const t = H("table", "gr-table");
    if (e.head?.length) t.append(H("thead", "", H("tr", "", e.head.map((h) => T("th", "", h)))));
    t.append(H("tbody", "", e.rows.map((r, i) => { const tr = H("tr", "", r.map((c) => H("td", /^[-+]?[\d.,]+\s*%?$/.test(c) ? "is-num" : "", rich(c)))); tr.style.setProperty("--i", i); tr.dataset.part = r[0] ?? `row ${i + 1}`; tr.dataset.label = r.map((c, j) => (e.head?.[j] ? `${e.head[j]}: ${c}` : c)).join(", "); return tr; })));
    return H("div", "gr-tablewrap", t);
  };
  K.quote = (e) => H("figure", "gr-quote", H("blockquote", "", rich(e.x)), e.by ? T("figcaption", "", `— ${e.by}`) : null);
  K.code = (e) => {
    const hl = new Set(e.hl ?? []);
    const lines = e.x.replace(/\t/g, "  ").split("\n").slice(0, 80);
    const pre = H("pre", "gr-code");
    lines.forEach((ln, i) => { const d = H("div", `gr-cl${hl.has(i + 1) ? " is-hl" : ""}`, T("span", "gr-ln", String(i + 1)), H("code", "", codeLine(ln, e.lang ?? ""))); d.style.setProperty("--i", i); pre.append(d); });
    return H("div", "gr-codeblk", H("div", "gr-codebar", H("span", "gr-dots", H("i"), H("i"), H("i")), T("span", "", e.lang || "code"), e.cap ? T("span", "gr-codecap", e.cap) : null), pre);
  };
  K.math = (e) => H("div", "gr-mathblk", math(e.x, true), e.cap ? T("p", "gr-cap", e.cap) : null);
  K.image = (e) => { const img = H("img", "gr-img"); img.alt = e.alt ?? ""; img.decoding = "async"; img.src = e.src; return H("figure", "gr-fig", img, e.cap ? T("figcaption", "gr-cap", e.cap) : null); };

  // ---------- Diagrams ----------
  function wrap2(s, max = 20) {
    const words = String(s).split(/\s+/);
    if (C.textW(s) <= 150 || words.length < 2) return [s];
    let best = 1, diff = Infinity;
    for (let k = 1; k < words.length; k++) { const a = words.slice(0, k).join(" "), b = words.slice(k).join(" "); const d = Math.abs(C.textW(a) - C.textW(b)); if (d < diff) { diff = d; best = k; } }
    return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
  }
  function clipToBox(cx, cy, tx, ty, n) {
    const dx = tx - cx, dy = ty - cy;
    if (n.s === "circle") { const r = n.w / 2, d = Math.hypot(dx, dy) || 1; return [cx + (dx / d) * r, cy + (dy / d) * r]; }
    const hw = n.w / 2 + 2, hh = n.h / 2 + 2;
    const k = Math.min(Math.abs(dx) > 1e-6 ? hw / Math.abs(dx) : Infinity, Math.abs(dy) > 1e-6 ? hh / Math.abs(dy) : Infinity);
    return [cx + dx * k, cy + dy * k];
  }
  function arrowMarker(defs, id, color) {
    defs.append(S("marker", { id, viewBox: "0 0 10 10", refX: 8.5, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse", markerUnits: "userSpaceOnUse" },
      S("path", { d: "M1 1.2 L9 5 L1 8.8 Z", fill: color })));
  }
  function nodeShape(n, extra = {}) {
    const c = col(n.c, 0), x = n.x - n.w / 2, y = n.y - n.h / 2;
    const g = S("g", { class: "gr-node", style: `--c:${c}`, ...extra });
    let shape;
    if (n.s === "circle") shape = S("circle", { cx: n.x, cy: n.y, r: n.w / 2 });
    else if (n.s === "diamond") shape = S("path", { d: `M${n.x} ${y} L${x + n.w} ${n.y} L${n.x} ${y + n.h} L${x} ${n.y} Z` });
    else if (n.s === "db") shape = S("path", { d: `M${x} ${y + 7} a${n.w / 2} 7 0 0 1 ${n.w} 0 v${n.h - 14} a${n.w / 2} 7 0 0 1 ${-n.w} 0 Z M${x} ${y + 7} a${n.w / 2} 7 0 0 0 ${n.w} 0` });
    else shape = S("rect", { x, y, width: n.w, height: n.h, rx: n.s === "pill" || n.s === "round" ? n.h / 2 : 11 });
    shape.setAttribute("class", "gr-node-shape");
    g.append(shape);
    const lines = wrap2(n.l);
    const lh = 15, y0 = n.y - ((lines.length - 1) * lh) / 2 - (n.sub ? 6 : 0) + 4.5;
    lines.forEach((ln, i) => g.append(ST({ x: n.x, y: y0 + i * lh, class: "gr-node-t", "text-anchor": "middle" }, ln)));
    if (n.sub) g.append(ST({ x: n.x, y: y0 + lines.length * lh, class: "gr-node-sub", "text-anchor": "middle" }, n.sub));
    return g;
  }
  function drawGraph(e, { state = false } = {}) {
    const nodes = e.n.map((n) => (state ? { ...n, s: n.s ?? "round" } : n));
    const L = C.layoutGraph(nodes, e.e ?? [], { layout: e.layout ?? (state ? "lr" : "lr") });
    const byId = new Map(L.nodes.map((n) => [n.id, n]));
    const pad = state ? 22 : 6;
    const s = svg(L.width + pad * 2, L.height + pad * 2, "gr-graph");
    const defs = S("defs");
    const mid = `gr-a${++uid}`;
    arrowMarker(defs, mid, "var(--gr-edge)");
    s.append(defs);
    const g = S("g", { transform: `translate(${pad} ${pad})` });
    s.append(g);
    const pairCount = new Map();
    (e.e ?? []).forEach((ed, i) => {
      const a = byId.get(ed.a), b = byId.get(ed.b);
      if (!a || !b) return;
      const key = [ed.a, ed.b].sort().join("|");
      const nth = pairCount.get(key) ?? 0; pairCount.set(key, nth + 1);
      const rev = byId.get(ed.a) && (e.e ?? []).some((o) => o.a === ed.b && o.b === ed.a);
      const [x1, y1] = clipToBox(a.x, a.y, b.x, b.y, a), [x2, y2] = clipToBox(b.x, b.y, a.x, a.y, b);
      const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
      // Curved when the layout is round, or when two edges join the same pair.
      const bend = (L.layout === "cycle" || L.layout === "radial" ? 0.18 : 0) + (rev || nth ? 0.22 : 0);
      const mx = (x1 + x2) / 2 - (dy / len) * len * bend, my = (y1 + y2) / 2 + (dx / len) * len * bend;
      const d = bend ? `M${r1(x1)} ${r1(y1)} Q${r1(mx)} ${r1(my)} ${r1(x2)} ${r1(y2)}` : `M${r1(x1)} ${r1(y1)} L${r1(x2)} ${r1(y2)}`;
      const p = S("path", { d, class: `gr-edge${ed.dash ? " is-dash" : ""}`, "marker-end": ed.none ? null : `url(#${mid})`, "marker-start": ed.both ? `url(#${mid})` : null, pathLength: 1 });
      p.style.setProperty("--i", i);
      g.append(p);
      if (e.flow) { const f = S("path", { d, class: "gr-edge-flow" }); f.style.setProperty("--i", i); g.append(f); }
      if (ed.l) {
        const lx = bend ? (x1 + 2 * mx + x2) / 4 : (x1 + x2) / 2, ly = bend ? (y1 + 2 * my + y2) / 4 : (y1 + y2) / 2;
        const w = C.textW(ed.l, 11) + 12;
        g.append(S("g", { class: "gr-elabel", style: `--i:${i}` }, S("rect", { x: r1(lx - w / 2), y: r1(ly - 9), width: r1(w), height: 18, rx: 9 }), ST({ x: r1(lx), y: r1(ly + 3.8), "text-anchor": "middle" }, ed.l)));
      }
    });
    L.nodes.forEach((n, i) => {
      const ng = nodeShape(n, { "data-part": n.id, "data-label": n.l });
      ng.style.setProperty("--i", i);
      if (state && e.end?.includes(n.id)) ng.prepend(S("rect", { x: n.x - n.w / 2 - 4, y: n.y - n.h / 2 - 4, width: n.w + 8, height: n.h + 8, rx: (n.h + 8) / 2, class: "gr-node-ring" }));
      g.append(ng);
      if (state && e.start === n.id) {
        const sx = n.x - n.w / 2 - 20;
        g.append(S("circle", { cx: sx, cy: n.y, r: 5, class: "gr-start" }), S("path", { d: `M${sx + 5} ${n.y} H${n.x - n.w / 2 - 3}`, class: "gr-edge", "marker-end": `url(#${mid})` }));
      }
    });
    return H("div", "gr-diagram", e.h ? T("b", "gr-cap-h", e.h) : null, s);
  }
  K.graph = (e) => drawGraph(e);
  K.state = (e) => drawGraph({ ...e, layout: e.layout ?? "lr" }, { state: true });

  K.venn = (e) => {
    const n = clamp(e.sets.length, 2, 3), W = 340, Hh = n === 3 ? 270 : 210, R = n === 3 ? 74 : 82;
    const cs = n === 2 ? [[W / 2 - 52, 105], [W / 2 + 52, 105]] : [[W / 2 - 46, 98], [W / 2 + 46, 98], [W / 2, 176]];
    const s = svg(W, Hh, "gr-venn");
    const letters = "ABC";
    cs.forEach(([x, y], i) => { const c = S("circle", { cx: x, cy: y, r: R, class: "gr-venn-c", "data-part": e.sets[i], style: `--c:${col(null, i)};--i:${i}` }); s.append(c); });
    cs.forEach(([x, y], i) => {
      const lx = n === 2 ? x + (i ? 40 : -40) : i === 2 ? x : x + (i ? 44 : -44), ly = n === 2 ? 22 : i === 2 ? y + R + 16 : y - R - 8;
      s.append(ST({ x: lx, y: n === 2 ? 18 : ly, "text-anchor": "middle", class: "gr-venn-l", style: `fill:${col(null, i)}` }, e.sets[i]));
    });
    const spots = n === 2 ? { A: [cs[0][0] - 36, 105], B: [cs[1][0] + 36, 105], AB: [W / 2, 105] }
      : { A: [cs[0][0] - 34, 82], B: [cs[1][0] + 34, 82], C: [W / 2, 206], AB: [W / 2, 66], AC: [W / 2 - 50, 150], BC: [W / 2 + 50, 150], ABC: [W / 2, 124] };
    for (const [k, [x, y]] of Object.entries(spots)) {
      const its = e.items?.[k] ?? e.items?.[k.split("").map((ch) => e.sets[letters.indexOf(ch)]).join("&")];
      const list = Array.isArray(its) ? its : its ? [its] : [];
      list.slice(0, 4).forEach((t, j) => s.append(ST({ x, y: y + (j - (list.length - 1) / 2) * 14 + 4, "text-anchor": "middle", class: "gr-venn-i" }, String(t).slice(0, 18))));
    }
    return H("div", "gr-diagram", s);
  };

  K.seq = (e) => {
    const A = e.actors, n = A.length, colW = Math.max(88, Math.min(130, 340 / n)), W = colW * n, top = 40, rowH = 38;
    const msgs = e.m.map((s) => { const m = s.match(/^\s*([^>:\-]+?)\s*(-->|->|>|<-|<)\s*([^:]+?)\s*:\s*(.*)$/) ?? s.match(/^\s*([^>]+?)\s*(>)\s*([^:]+)$/); return m ? { a: m[1].trim(), b: m[3].trim(), x: m[4] ?? "", dash: m[2] === "-->" } : null; }).filter(Boolean);
    const Hh = top + msgs.length * rowH + 30;
    const s = svg(W, Hh, "gr-seq");
    const defs = S("defs"), mid = `gr-a${++uid}`; arrowMarker(defs, mid, "var(--gr-accent)"); s.append(defs);
    const xOf = (name) => { const i = A.findIndex((a) => a.toLowerCase() === name.toLowerCase()); return i < 0 ? null : colW * i + colW / 2; };
    A.forEach((a, i) => {
      const x = colW * i + colW / 2, w = Math.min(colW - 10, C.textW(a, 12) + 22);
      s.append(S("line", { x1: x, y1: top - 6, x2: x, y2: Hh - 8, class: "gr-life" }));
      s.append(S("g", { class: "gr-actor", "data-part": a }, S("rect", { x: x - w / 2, y: 4, width: w, height: 28, rx: 9 }), ST({ x, y: 22.5, "text-anchor": "middle" }, a)));
    });
    msgs.forEach((m, i) => {
      const x1 = xOf(m.a), x2 = xOf(m.b), y = top + 20 + i * rowH;
      if (x1 == null || x2 == null) return;
      const g = S("g", { class: "gr-msg", style: `--i:${i}` });
      if (x1 === x2) g.append(S("path", { d: `M${x1} ${y - 6} h26 v12 h-24`, class: "gr-msg-l", "marker-end": `url(#${mid})` }));
      else g.append(S("path", { d: `M${x1} ${y} H${x2 + (x2 > x1 ? -3 : 3)}`, class: `gr-msg-l${m.dash ? " is-dash" : ""}`, "marker-end": `url(#${mid})` }));
      g.append(ST({ x: x1 === x2 ? x1 + 32 : (x1 + x2) / 2, y: y - 7, "text-anchor": x1 === x2 ? "start" : "middle", class: "gr-msg-t" }, m.x));
      s.append(g);
    });
    return H("div", "gr-diagram", s);
  };

  // ---------- Charts ----------
  K.chart = (e) => {
    const kind = e.kind ?? (e.pts ? "scatter" : "bar");
    const series = e.series?.length ? e.series : e.data?.length ? [{ name: e.y ?? "", data: e.data }] : [];
    if (kind === "pie" || kind === "donut") return pie(e, series[0]?.data ?? [], kind === "donut");
    const W = 360, Hh = 220, m = { l: 42, r: 14, t: 16, b: e.x ? 44 : 32 };
    const s = svg(W, Hh, `gr-chart is-${kind}`);
    const iw = W - m.l - m.r, ih = Hh - m.t - m.b;
    const g = S("g", { transform: `translate(${m.l} ${m.t})` });
    s.append(g);
    let labels = e.labels ?? [], vals = [];
    let data = series;
    if (kind === "hist") {
      const raw = e.data ?? series[0]?.data ?? [];
      const lo = Math.min(...raw), hi = Math.max(...raw), k = e.bins ?? Math.min(12, Math.max(4, Math.round(Math.sqrt(raw.length)))), bw = (hi - lo) / k || 1;
      const counts = new Array(k).fill(0);
      for (const v of raw) counts[Math.min(k - 1, Math.floor((v - lo) / bw))]++;
      data = [{ name: "count", data: counts }];
      labels = counts.map((_, i) => fmt(lo + i * bw));
    }
    if (kind === "scatter") {
      const P = e.pts ?? [];
      const xs = niceTicks(Math.min(...P.map((p) => p[0])), Math.max(...P.map((p) => p[0])));
      const ys = niceTicks(Math.min(0, ...P.map((p) => p[1])), Math.max(...P.map((p) => p[1])));
      axes(g, iw, ih, xs, ys, e);
      P.forEach((p, i) => { const cx = ((p[0] - xs.lo) / (xs.hi - xs.lo)) * iw, cy = ih - ((p[1] - ys.lo) / (ys.hi - ys.lo)) * ih; g.append(S("circle", { cx: r1(cx), cy: r1(cy), r: 4.5, class: "gr-dot", "data-part": p[2] ?? `(${p[0]}, ${p[1]})`, "data-label": `${p[2] ? `${p[2]}: ` : ""}(${p[0]}, ${p[1]})`, style: `--i:${i % 30}` })); if (p[2]) g.append(ST({ x: cx + 7, y: cy - 6, class: "gr-ptl" }, p[2])); });
      return chartWrap(e, s, []);
    }
    vals = data.flatMap((d) => d.data.filter((v) => v != null));
    const ys = niceTicks(Math.min(0, ...vals), Math.max(...vals, 0) || 1);
    const yOf = (v) => ih - ((v - ys.lo) / (ys.hi - ys.lo)) * ih;
    const count = Math.max(labels.length, ...data.map((d) => d.data.length));
    if (kind === "hbar") return hbar(e, data, labels);
    axes(g, iw, ih, null, ys, e);
    const band = iw / Math.max(1, count);
    // x labels
    for (let i = 0; i < count; i++) if (labels[i] != null && (count <= 12 || i % Math.ceil(count / 12) === 0)) g.append(ST({ x: r1(band * i + band / 2), y: ih + 15, "text-anchor": "middle", class: "gr-tick" }, String(labels[i]).slice(0, 10)));
    if (kind === "bar" || kind === "hist") {
      const k = data.length, bw = Math.min(42, (band * (kind === "hist" ? 0.96 : 0.7)) / k);
      data.forEach((d, si) => d.data.forEach((v, i) => {
        if (v == null) return;
        const x = band * i + band / 2 - (bw * k) / 2 + bw * si, y0 = yOf(Math.max(0, ys.lo)), y = yOf(v);
        const rect = S("rect", { x: r1(x + (kind === "hist" ? 0 : 1)), y: r1(Math.min(y, y0)), width: r1(Math.max(1, bw - (kind === "hist" ? 1 : 2))), height: r1(Math.abs(y0 - y)), rx: kind === "hist" ? 1.5 : 4, class: "gr-bar", "data-part": String(labels[i] ?? `#${i + 1}`), "data-label": `${labels[i] ?? `#${i + 1}`}${d.name && data.length > 1 ? ` (${d.name})` : ""}: ${fmt(v, e.unit)}`, style: `--c:${col(d.c, si)};--i:${i}` });
        g.append(rect);
        if (k === 1 && count <= 8) g.append(ST({ x: r1(x + bw / 2), y: r1(Math.min(y, y0) - 5), "text-anchor": "middle", class: "gr-val", style: `--i:${i}` }, fmt(v, e.unit)));
      }));
    } else {
      data.forEach((d, si) => {
        const pts = d.data.map((v, i) => (v == null ? null : [band * i + band / 2, yOf(v)]));
        const segs = []; let cur = [];
        for (const p of pts) { if (p) cur.push(p); else if (cur.length) { segs.push(cur); cur = []; } }
        if (cur.length) segs.push(cur);
        for (const seg of segs) {
          const dd = seg.map((p, i) => `${i ? "L" : "M"}${r1(p[0])} ${r1(p[1])}`).join(" ");
          if (kind === "area") g.append(S("path", { d: `${dd} L${r1(seg.at(-1)[0])} ${r1(yOf(Math.max(0, ys.lo)))} L${r1(seg[0][0])} ${r1(yOf(Math.max(0, ys.lo)))} Z`, class: "gr-area", style: `--c:${col(d.c, si)}` }));
          g.append(S("path", { d: dd, class: "gr-line", pathLength: 1, style: `--c:${col(d.c, si)}` }));
        }
        pts.forEach((p, i) => p && count <= 24 && g.append(S("circle", { cx: r1(p[0]), cy: r1(p[1]), r: 3.2, class: "gr-ldot", "data-part": String(labels[i] ?? `#${i + 1}`), "data-label": `${labels[i] ?? `#${i + 1}`}${d.name ? ` (${d.name})` : ""}: ${fmt(d.data[i], e.unit)}`, style: `--c:${col(d.c, si)};--i:${i}` })));
      });
    }
    return chartWrap(e, s, data.length > 1 ? data.map((d, i) => [d.name, col(d.c, i)]) : []);
  };
  function axes(g, iw, ih, xs, ys, e) {
    for (const v of ys.ticks) { const y = ih - ((v - ys.lo) / (ys.hi - ys.lo)) * ih; g.append(S("line", { x1: 0, x2: iw, y1: r1(y), y2: r1(y), class: v === 0 ? "gr-axis" : "gr-grid" })); g.append(ST({ x: -7, y: r1(y + 3.5), "text-anchor": "end", class: "gr-tick" }, fmt(v, e.unit))); }
    if (xs) for (const v of xs.ticks) { const x = ((v - xs.lo) / (xs.hi - xs.lo)) * iw; g.append(S("line", { x1: r1(x), x2: r1(x), y1: 0, y2: ih, class: "gr-grid" })); g.append(ST({ x: r1(x), y: ih + 15, "text-anchor": "middle", class: "gr-tick" }, fmt(v))); }
    g.append(S("line", { x1: 0, x2: iw, y1: ih, y2: ih, class: "gr-axis" }));
    if (e.x) g.append(ST({ x: iw / 2, y: ih + 33, "text-anchor": "middle", class: "gr-axl" }, e.x));
    if (e.y) g.append(ST({ x: -ih / 2, y: -32, transform: "rotate(-90)", "text-anchor": "middle", class: "gr-axl" }, e.y));
  }
  function chartWrap(e, s, legend) {
    return H("div", "gr-chartblk", e.h ? T("b", "gr-cap-h", e.h) : null, s, legend.length ? H("div", "gr-legend", legend.map(([n, c]) => H("span", "", Object.assign(H("i"), { style: `background:${c}` }), n))) : null);
  }
  function hbar(e, data, labels) {
    const d = data[0]?.data ?? [], max = Math.max(...d.filter((v) => v != null), 0) || 1;
    return H("div", "gr-chartblk", e.h ? T("b", "gr-cap-h", e.h) : null, H("div", "gr-hbars", d.map((v, i) => {
      const row = H("div", "gr-hbar", T("span", "gr-hbar-l", labels[i] ?? ""), H("span", "gr-hbar-t", Object.assign(H("i"), { style: `--w:${((v ?? 0) / max) * 100}%;--c:${col(data[0].c, 0)}` })), T("span", "gr-hbar-v", fmt(v ?? 0, e.unit)));
      row.style.setProperty("--i", i);
      row.dataset.part = String(labels[i] ?? `#${i + 1}`); row.dataset.label = `${labels[i] ?? `#${i + 1}`}: ${fmt(v ?? 0, e.unit)}`;
      return row;
    })));
  }
  function pie(e, d, donut) {
    const vals = d.map((v) => Math.max(0, v ?? 0)), tot = vals.reduce((a, b) => a + b, 0) || 1;
    const W = 360, Hh = 200, cx = 100, cy = 100, R = 84, r0 = donut ? 50 : 0;
    const s = svg(W, Hh, "gr-pie");
    let a = -Math.PI / 2;
    const arc = (a0, a1, R1, R0) => {
      const la = a1 - a0 > Math.PI ? 1 : 0, p = (r, t) => `${r1(cx + Math.cos(t) * r)} ${r1(cy + Math.sin(t) * r)}`;
      if (a1 - a0 >= Math.PI * 2 - 1e-6) a1 = a0 + Math.PI * 2 - 1e-4;
      return R0 ? `M${p(R1, a0)} A${R1} ${R1} 0 ${la} 1 ${p(R1, a1)} L${p(R0, a1)} A${R0} ${R0} 0 ${la} 0 ${p(R0, a0)} Z` : `M${cx} ${cy} L${p(R1, a0)} A${R1} ${R1} 0 ${la} 1 ${p(R1, a1)} Z`;
    };
    const legend = H("div", "gr-pie-legend");
    vals.forEach((v, i) => {
      const a1 = a + (v / tot) * Math.PI * 2;
      const mida = (a + a1) / 2;
      const p = S("path", { d: arc(a, a1, R, r0), class: "gr-slice", "data-part": String(e.labels?.[i] ?? `#${i + 1}`), "data-label": `${e.labels?.[i] ?? `#${i + 1}`}: ${fmt(v, e.unit)} (${Math.round((v / tot) * 100)}%)`, style: `--c:${col(null, i)};--i:${i};--dx:${r1(Math.cos(mida) * 6)}px;--dy:${r1(Math.sin(mida) * 6)}px` });
      s.append(p);
      if (v / tot > 0.07) s.append(ST({ x: r1(cx + Math.cos(mida) * (r0 ? (R + r0) / 2 : R * 0.62)), y: r1(cy + Math.sin(mida) * (r0 ? (R + r0) / 2 : R * 0.62) + 4), "text-anchor": "middle", class: "gr-slice-t", style: `--i:${i}` }, `${Math.round((v / tot) * 100)}%`));
      const lab = H("span", "", Object.assign(H("i"), { style: `background:${col(null, i)}` }), T("b", "", e.labels?.[i] ?? `#${i + 1}`), T("em", "", fmt(v, e.unit)));
      lab.style.setProperty("--i", i);
      legend.append(lab);
      a = a1;
    });
    if (donut) s.append(ST({ x: cx, y: cy + 6, "text-anchor": "middle", class: "gr-pie-c" }, fmt(tot, e.unit)));
    const fo = H("div", "gr-pie-wrap", s, legend);
    return H("div", "gr-chartblk", e.h ? T("b", "gr-cap-h", e.h) : null, fo);
  }

  K.bigo = (e) => {
    const F = { "1": () => 1, "log n": (n) => Math.log2(n), n: (n) => n, "n log n": (n) => n * Math.log2(n), "n^2": (n) => n * n, "n^3": (n) => n ** 3, "2^n": (n) => 2 ** n, "n!": (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; }, "sqrt n": (n) => Math.sqrt(n) };
    const norm = (s) => s.toLowerCase().replace(/^o\((.*)\)$/, "$1").replace(/\s+/g, " ").replace("²", "^2").replace("nlogn", "n log n").replace("logn", "log n").replace("√n", "sqrt n").trim();
    const fns = (e.fns?.length ? e.fns : ["1", "log n", "n", "n log n", "n^2", "2^n"]).map(norm).filter((f) => F[f]);
    const N = e.n ?? 20, W = 360, Hh = 220, m = { l: 34, r: 66, t: 12, b: 30 }, iw = W - m.l - m.r, ih = Hh - m.t - m.b;
    const ymax = Math.max(N * 2, F.n(N) * 3);
    const s = svg(W, Hh, "gr-chart gr-bigo");
    const g = S("g", { transform: `translate(${m.l} ${m.t})` }); s.append(g);
    g.append(S("line", { x1: 0, x2: iw, y1: ih, y2: ih, class: "gr-axis" }), S("line", { x1: 0, x2: 0, y1: 0, y2: ih, class: "gr-axis" }));
    g.append(ST({ x: iw / 2, y: ih + 20, "text-anchor": "middle", class: "gr-axl" }, "input size n"), ST({ x: -ih / 2, y: -14, transform: "rotate(-90)", "text-anchor": "middle", class: "gr-axl" }, "steps"));
    const hl = e.hl ? norm(e.hl) : null;
    const ends = [];
    fns.forEach((f, i) => {
      let d = "", lastY = 0;
      for (let k = 0; k <= 80; k++) { const n = 1 + (k / 80) * (N - 1); const y = Math.min(ymax, F[f](n)); const py = ih - (y / ymax) * ih; d += `${k ? "L" : "M"}${r1((k / 80) * iw)} ${r1(py)}`; lastY = py; if (y >= ymax) break; }
      const c = col(null, i);
      g.append(S("path", { d, class: `gr-line${hl && hl !== f ? " is-dim" : ""}`, pathLength: 1, style: `--c:${c};--i:${i}` }));
      ends.push({ y: clamp(lastY, 8, ih), c, f, i });
    });
    // End labels, nudged apart so they never overlap.
    ends.sort((a, b) => a.y - b.y);
    for (let k = 1; k < ends.length; k++) ends[k].y = Math.max(ends[k].y, ends[k - 1].y + 12);
    for (const L of ends) g.append(ST({ x: iw + 5, y: r1(L.y + 3), class: "gr-bigo-l", style: `fill:${L.c};--i:${L.i}` }, `O(${L.f})`));
    return chartWrap(e, s, []);
  };

  // ---------- Science & maths ----------
  // A function plot: axes, grid and one path per curve. curves: [{ f(x), c, dash }]. → { s, set(curves) }
  // set() re-samples and moves the existing paths (sliders), so the axes stay put and nothing re-animates.
  function plotFrame(e, curves) {
    const [x0, x1] = e.x ?? [-5, 5];
    let ylo = e.y?.[0], yhi = e.y?.[1];
    const sample = (f) => { const pts = []; for (let k = 0; k <= 300; k++) { const x = x0 + ((x1 - x0) * k) / 300; let y; try { y = f(x); } catch { y = NaN; } pts.push([x, y]); } return pts; };
    const samples = curves.map((c) => sample(c.f));
    if (ylo == null || yhi == null) {
      const ys = samples.flat().map((p) => p[1]).filter(Number.isFinite).concat((e.pts ?? []).map((p) => p[1]));
      ys.sort((a, b) => a - b);
      const lo = ys[Math.floor(ys.length * 0.02)] ?? -5, hi = ys[Math.ceil(ys.length * 0.98) - 1] ?? 5;
      const pad = (hi - lo) * 0.12 || 1;
      ylo ??= Math.min(lo - pad, 0); yhi ??= Math.max(hi + pad, 0);
    }
    const W = 360, Hh = 240, P = 26;
    const s = svg(W, Hh, "gr-plot");
    const X = (x) => P + ((x - x0) / (x1 - x0)) * (W - P * 2), Y = (y) => Hh - P - ((y - ylo) / (yhi - ylo)) * (Hh - P * 2);
    const xt = niceTicks(x0, x1, 8), yt = niceTicks(ylo, yhi, 6);
    for (const v of xt.ticks) if (v >= x0 && v <= x1) { s.append(S("line", { x1: r1(X(v)), x2: r1(X(v)), y1: P, y2: Hh - P, class: "gr-grid" })); if (v !== 0) s.append(ST({ x: r1(X(v)), y: r1(clamp(Y(0) + 13, P + 10, Hh - 6)), "text-anchor": "middle", class: "gr-tick" }, fmt(v))); }
    for (const v of yt.ticks) if (v >= ylo && v <= yhi) { s.append(S("line", { x1: P, x2: W - P, y1: r1(Y(v)), y2: r1(Y(v)), class: "gr-grid" })); if (v !== 0) s.append(ST({ x: r1(clamp(X(0) - 5, P + 14, W - 4)), y: r1(Y(v) + 3.5), "text-anchor": "end", class: "gr-tick" }, fmt(v))); }
    if (ylo <= 0 && yhi >= 0) s.append(S("line", { x1: P - 6, x2: W - P + 6, y1: r1(Y(0)), y2: r1(Y(0)), class: "gr-axis" }));
    if (x0 <= 0 && x1 >= 0) s.append(S("line", { x1: r1(X(0)), x2: r1(X(0)), y1: P - 6, y2: Hh - P + 6, class: "gr-axis" }));
    if (e.xl) s.append(ST({ x: W - P + 4, y: r1(clamp(Y(0), P, Hh - P) - 6), "text-anchor": "end", class: "gr-axl" }, e.xl));
    if (e.yl) s.append(ST({ x: r1(clamp(X(0), P, W - P) + 6), y: P - 8, class: "gr-axl" }, e.yl));
    const clip = `gr-c${++uid}`;
    s.append(S("defs", {}, S("clipPath", { id: clip }, S("rect", { x: P, y: P, width: W - P * 2, height: Hh - P * 2 }))));
    const pathD = (pts) => {
      let d = "", pen = false;
      for (let k = 0; k < pts.length; k++) {
        const [x, y] = pts[k];
        const ok = Number.isFinite(y) && Math.abs(y - (pts[k - 1]?.[1] ?? y)) < (yhi - ylo) * 2;
        if (!ok || !Number.isFinite(y)) { pen = false; continue; }
        d += `${pen ? "L" : "M"}${r1(X(x))} ${r1(Y(clamp(y, ylo - (yhi - ylo), yhi + (yhi - ylo))))}`;
        pen = true;
      }
      return d || "M0 0";
    };
    const paths = curves.map((c, i) => {
      const p = S("path", { d: pathD(samples[i]), class: `gr-fn${c.dash ? " is-ghost" : ""}`, pathLength: 1, "clip-path": `url(#${clip})`, style: `--c:${c.c};--i:${i}` });
      s.append(p);
      return p;
    });
    (e.pts ?? []).forEach((p, i) => { if (p[0] < x0 || p[0] > x1 || p[1] < ylo || p[1] > yhi) return; s.append(S("circle", { cx: r1(X(p[0])), cy: r1(Y(p[1])), r: 4.5, class: "gr-dot", "data-part": p[2] ?? `(${p[0]}, ${p[1]})`, style: `--i:${i}` })); if (p[2]) s.append(ST({ x: r1(X(p[0]) + 7), y: r1(Y(p[1]) - 7), class: "gr-ptl" }, p[2])); });
    const set = (cs) => cs.forEach((c, i) => paths[i]?.setAttribute("d", pathD(sample(c.f))));
    return { s, set };
  }
  const legendOf = (items) => (items.length ? H("div", "gr-legend is-mono", items.map(([n, c]) => H("span", "", Object.assign(H("i"), { style: `background:${c}` }), n))) : null);
  const numStr = (v) => String(+(+v).toFixed(Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : 2));
  K.plot = (e) => {
    const names = Object.keys(e.params ?? {});
    const fns = (e.fn ?? []).map((f) => ({ src: f, ...C.compileExpr(f, names) })).filter((f) => f.ok);
    const vals = Object.fromEntries(names.map((k) => [k, e.params[k][2]]));
    const curves = () => fns.map((f, i) => ({ f: (x) => f.f(x, vals), c: col(null, i) }));
    const { s, set } = plotFrame(e, curves());
    const blk = H("div", "gr-chartblk", s, legendOf(fns.map((f, i) => [e.labels?.[i] ?? `y = ${f.src}`, col(null, i)])));
    if (names.length) {
      // One labelled slider per param; the curves follow live.
      const box = H("div", "gr-sliders");
      let raf = 0;
      for (const k of names) {
        const [lo, hi, d] = e.params[k];
        const step = Math.pow(10, Math.floor(Math.log10((hi - lo) / 100)));
        const input = H("input", "gr-slider-in");
        Object.assign(input, { type: "range", min: String(lo), max: String(hi), step: String(step), value: String(d) });
        const out = T("output", "gr-slider-v", numStr(d));
        input.addEventListener("input", () => {
          vals[k] = Number(input.value);
          out.textContent = numStr(vals[k]);
          cancelAnimationFrame(raf);
          raf = requestAnimationFrame(() => set(curves()));
        });
        box.append(H("label", "gr-slider", T("span", "gr-slider-k", k), input, out));
      }
      blk.append(box);
    }
    return blk;
  };
  K.transform = (e) => {
    const f = C.compileExpr(e.fn).f, g = C.transformFn(f, e.ops ?? []);
    const { s } = plotFrame(e, [{ f, c: "var(--gr-ink-3)", dash: true }, { f: g, c: col(null, 0) }]);
    const steps = (e.ops ?? []).map(C.describeOp);
    return H("div", "gr-chartblk", s, legendOf([[`f(x) = ${e.fn}`, "var(--gr-ink-3)"], [C.transformLabel(e.ops), col(null, 0)]]),
      steps.length ? H("ol", "gr-tf-steps", steps.map((x, i) => { const li = T("li", "", x); li.style.setProperty("--i", i); return li; })) : null);
  };

  K.numline = (e) => {
    const [a, b] = e.r[0] < e.r[1] ? e.r : [e.r[1], e.r[0]];
    const W = 360, Hh = 92, P = 22, X = (v) => P + ((v - a) / (b - a || 1)) * (W - P * 2), y = 50;
    const s = svg(W, Hh, "gr-numline");
    const defs = S("defs"), mid = `gr-a${++uid}`; arrowMarker(defs, mid, "var(--gr-ink-2)"); s.append(defs);
    s.append(S("path", { d: `M${P - 12} ${y} H${W - P + 12}`, class: "gr-axis", "marker-end": `url(#${mid})`, "marker-start": `url(#${mid})` }));
    const step = e.step ?? niceTicks(a, b, 10).ticks[1] - niceTicks(a, b, 10).ticks[0];
    for (let v = Math.ceil(a / step) * step, k = 0; v <= b + 1e-9 && k < 60; v += step, k++) { s.append(S("line", { x1: r1(X(v)), x2: r1(X(v)), y1: y - 5, y2: y + 5, class: "gr-axis" })); s.append(ST({ x: r1(X(v)), y: y + 20, "text-anchor": "middle", class: "gr-tick" }, fmt(+v.toFixed(6)))); }
    (e.iv ?? []).forEach(([p, q, kind], i) => {
      const cl = String(kind).toLowerCase();
      s.append(S("line", { x1: r1(X(p)), x2: r1(X(q)), y1: y, y2: y, class: "gr-iv", style: `--c:${col(null, i)};--i:${i}` }));
      for (const [v, open] of [[p, /^(open|\(|left-open|\(\])$/.test(cl) || cl === "open"], [q, cl === "open" || cl === "right-open" || cl === "[)"]]) s.append(S("circle", { cx: r1(X(v)), cy: y, r: 5, class: open ? "gr-iv-open" : "gr-iv-closed", style: `--c:${col(null, i)}` }));
    });
    (e.marks ?? []).forEach(([v, l], i) => { s.append(S("circle", { cx: r1(X(v)), cy: y, r: 5.5, class: "gr-dot", style: `--i:${i}` })); if (l) s.append(ST({ x: r1(X(v)), y: y - 14, "text-anchor": "middle", class: "gr-ptl" }, l)); });
    return H("div", "gr-diagram", s);
  };

  K.geo = (e) => {
    const P = e.p, ks = Object.keys(P);
    const xs = ks.map((k) => P[k][0]), ys = ks.map((k) => P[k][1]);
    for (const [k, r] of e.circ ?? []) if (P[k]) { xs.push(P[k][0] - r, P[k][0] + r); ys.push(P[k][1] - r, P[k][1] + r); }
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const span = Math.max(x1 - x0, y1 - y0, 1e-6), W = 340, Hh = clamp(((y1 - y0) / Math.max(x1 - x0, 1e-6)) * 300 + 60, 150, 300), sc = Math.min((W - 60) / Math.max(x1 - x0, span * 0.3), (Hh - 60) / Math.max(y1 - y0, span * 0.3));
    const X = (x) => W / 2 + (x - (x0 + x1) / 2) * sc, Y = (y) => Hh / 2 - (y - (y0 + y1) / 2) * sc;
    const s = svg(W, Hh, "gr-geo");
    const pt = (k) => [X(P[k][0]), Y(P[k][1])];
    const name = (str) => str.match(/[A-Z][a-z0-9']*/g) ?? [];
    for (const poly of e.poly ?? []) { const v = name(poly).filter((k) => P[k]); if (v.length >= 3) s.append(S("path", { d: `M${v.map((k) => pt(k).map(r1).join(" ")).join(" L")} Z`, class: "gr-geo-poly" })); }
    for (const [k, r] of e.circ ?? []) if (P[k]) s.append(S("circle", { cx: r1(X(P[k][0])), cy: r1(Y(P[k][1])), r: r1(r * sc), class: "gr-geo-circ", pathLength: 1 }));
    (e.s ?? []).forEach((seg, i) => { const [a, b] = name(seg); if (P[a] && P[b]) s.append(S("line", { x1: r1(pt(a)[0]), y1: r1(pt(a)[1]), x2: r1(pt(b)[0]), y2: r1(pt(b)[1]), class: "gr-geo-seg", pathLength: 1, style: `--i:${i}` })); });
    for (const an of e.ang ?? []) {
      const [a, b, c] = name(an);
      if (!P[a] || !P[b] || !P[c]) continue;
      const [bx, by] = pt(b), t1 = Math.atan2(pt(a)[1] - by, pt(a)[0] - bx), t2 = Math.atan2(pt(c)[1] - by, pt(c)[0] - bx);
      let d = t2 - t1; while (d <= -Math.PI) d += Math.PI * 2; while (d > Math.PI) d -= Math.PI * 2;
      const r = 22, deg = Math.round(Math.abs(d) * 180 / Math.PI);
      const p1 = [bx + Math.cos(t1) * r, by + Math.sin(t1) * r], p2 = [bx + Math.cos(t1 + d) * r, by + Math.sin(t1 + d) * r];
      s.append(S("path", { d: deg === 90 ? `M${r1(bx + Math.cos(t1) * 13)} ${r1(by + Math.sin(t1) * 13)} L${r1(bx + Math.cos(t1) * 13 + Math.cos(t1 + d) * 13)} ${r1(by + Math.sin(t1) * 13 + Math.sin(t1 + d) * 13)} L${r1(bx + Math.cos(t1 + d) * 13)} ${r1(by + Math.sin(t1 + d) * 13)}` : `M${r1(p1[0])} ${r1(p1[1])} A${r} ${r} 0 0 ${d > 0 ? 1 : 0} ${r1(p2[0])} ${r1(p2[1])}`, class: "gr-geo-ang" }));
      const lbl = e.lbl?.[an] ?? `${deg}°`;
      s.append(ST({ x: r1(bx + Math.cos(t1 + d / 2) * (r + 13)), y: r1(by + Math.sin(t1 + d / 2) * (r + 13) + 4), "text-anchor": "middle", class: "gr-geo-angt" }, lbl));
    }
    for (const [k, l] of Object.entries(e.lbl ?? {})) {
      const v = name(k);
      if (v.length === 2 && P[v[0]] && P[v[1]]) {
        const [ax, ay] = pt(v[0]), [bx, by] = pt(v[1]), mx = (ax + bx) / 2, my = (ay + by) / 2, len = Math.hypot(bx - ax, by - ay) || 1;
        const cx = W / 2, cy = Hh / 2, nx = -(by - ay) / len, ny = (bx - ax) / len, side = (mx + nx * 10 - cx) ** 2 + (my + ny * 10 - cy) ** 2 > (mx - cx) ** 2 + (my - cy) ** 2 ? 1 : -1;
        s.append(ST({ x: r1(mx + nx * 14 * side), y: r1(my + ny * 14 * side + 4), "text-anchor": "middle", class: "gr-geo-l" }, l));
      }
    }
    ks.forEach((k, i) => {
      const [x, y] = pt(k);
      const cx = W / 2, cy = Hh / 2, d = Math.hypot(x - cx, y - cy) || 1;
      s.append(S("circle", { cx: r1(x), cy: r1(y), r: 3.6, class: "gr-geo-pt", style: `--i:${i}` }));
      s.append(ST({ x: r1(x + ((x - cx) / d) * 13), y: r1(y + ((y - cy) / d) * 13 + 4), "text-anchor": "middle", class: "gr-geo-name" }, e.lbl?.[k] ? `${k} ${e.lbl[k]}` : k));
    });
    return H("div", "gr-diagram", s);
  };

  function arrowsSvg(W, Hh) { const s = svg(W, Hh); const defs = S("defs"); s.append(defs); return { s, defs }; }
  K.forces = (e) => {
    const W = 340, Hh = 250, cx = W / 2, cy = e.ground ? 140 : 125;
    const { s, defs } = arrowsSvg(W, Hh);
    s.setAttribute("class", "gr-svg gr-forces");
    const max = Math.max(...e.f.map((f) => f[1]), 1);
    if (e.ground) s.append(S("path", { d: `M20 ${cy + 30} H${W - 20}`, class: "gr-ground" }), ...Array.from({ length: 16 }, (_, i) => S("path", { d: `M${30 + i * 19} ${cy + 30} l-9 9`, class: "gr-ground-h" })));
    s.append(S("rect", { x: cx - 34, y: cy - 30, width: 68, height: 60, rx: 9, class: "gr-body" }), ST({ x: cx, y: cy + 4.5, "text-anchor": "middle", class: "gr-body-t" }, e.body ?? ""));
    e.f.forEach(([ang, mag, l], i) => {
      const id = `gr-f${++uid}`, c = col(null, i); arrowMarker(defs, id, c);
      const t = (-ang * Math.PI) / 180, L = 34 + (mag / max) * 70;
      const sx = cx + Math.cos(t) * (Math.abs(Math.cos(t)) > 0.5 ? 34 : 0) , sy = cy + Math.sin(t) * (Math.abs(Math.sin(t)) > 0.5 ? 30 : 0);
      const ex = sx + Math.cos(t) * L, ey = sy + Math.sin(t) * L;
      s.append(S("path", { d: `M${r1(sx)} ${r1(sy)} L${r1(ex)} ${r1(ey)}`, class: "gr-force", "marker-end": `url(#${id})`, pathLength: 1, style: `--c:${c};--i:${i}` }));
      if (l) s.append(ST({ x: r1(ex + Math.cos(t) * 14), y: r1(ey + Math.sin(t) * 14 + 4), "text-anchor": Math.cos(t) > 0.3 ? "start" : Math.cos(t) < -0.3 ? "end" : "middle", class: "gr-force-t", style: `fill:${c};--i:${i}` }, l));
    });
    return H("div", "gr-diagram", s);
  };
  K.vec = (e) => {
    const vs = e.v, all = vs.concat(e.sum ? [[vs.reduce((a, v) => a + v[0], 0), vs.reduce((a, v) => a + v[1], 0), "sum"]] : []);
    const m = Math.max(1, ...all.map((v) => Math.max(Math.abs(v[0]), Math.abs(v[1])))) * 1.2;
    const W = 300, Hh = 260, cx = W / 2, cy = Hh / 2, sc = (Math.min(W, Hh) / 2 - 18) / m;
    const { s, defs } = arrowsSvg(W, Hh);
    s.setAttribute("class", "gr-svg gr-vec");
    const step = niceTicks(0, m, 4).ticks[1] || 1;
    for (let k = -Math.floor(m / step); k <= Math.floor(m / step); k++) { s.append(S("line", { x1: r1(cx + k * step * sc), x2: r1(cx + k * step * sc), y1: 8, y2: Hh - 8, class: k ? "gr-grid" : "gr-axis" }), S("line", { y1: r1(cy + k * step * sc), y2: r1(cy + k * step * sc), x1: 8, x2: W - 8, class: k ? "gr-grid" : "gr-axis" })); }
    all.forEach(([x, y, l], i) => {
      const sum = e.sum && i === all.length - 1, c = sum ? "var(--gr-ink)" : col(null, i), id = `gr-v${++uid}`; arrowMarker(defs, id, c);
      s.append(S("path", { d: `M${cx} ${cy} L${r1(cx + x * sc)} ${r1(cy - y * sc)}`, class: `gr-force${sum ? " is-dash" : ""}`, "marker-end": `url(#${id})`, pathLength: 1, style: `--c:${c};--i:${i}` }));
      if (l) s.append(ST({ x: r1(cx + x * sc + (x >= 0 ? 8 : -8)), y: r1(cy - y * sc - 6), "text-anchor": x >= 0 ? "start" : "end", class: "gr-force-t", style: `fill:${c};--i:${i}` }, l));
    });
    return H("div", "gr-diagram", s);
  };

  K.circuit = (e) => {
    const parts = e.parts.map((p) => { const [k, ...rest] = p.split(":"); return { k: k.trim().toLowerCase(), l: rest.join(":").trim() }; });
    const W = 340, Hh = 220, x0 = 40, y0 = 40, x1 = W - 40, y1 = Hh - 50;
    const s = svg(W, Hh, "gr-circuit");
    // Places along the loop: top edge, right edge, bottom edge, left edge.
    const perim = 2 * (x1 - x0) + 2 * (y1 - y0), n = parts.length;
    const at = (d) => { d = ((d % perim) + perim) % perim; const w = x1 - x0, h = y1 - y0; if (d < w) return [x0 + d, y0, 0]; d -= w; if (d < h) return [x1, y0 + d, 90]; d -= h; if (d < w) return [x1 - d, y1, 180]; d -= w; return [x0, y1 - d, 270]; };
    const slots = parts.map((_, i) => at((perim / n) * i + (x1 - x0) / (n > 3 ? 4 : 2)));
    const wire = S("path", { d: `M${x0} ${y0} H${x1} V${y1} H${x0} Z`, class: "gr-wire" });
    s.append(wire);
    if (e.flow) s.append(S("path", { d: `M${x0} ${y0} H${x1} V${y1} H${x0} Z`, class: "gr-current" }));
    const L = 44;
    parts.forEach((p, i) => {
      const [x, y, rot] = slots[i];
      const g = S("g", { transform: `translate(${r1(x)} ${r1(y)}) rotate(${rot})`, class: "gr-comp", style: `--i:${i}` });
      g.append(S("rect", { x: -L / 2, y: -9, width: L, height: 18, class: "gr-comp-gap" }));
      const k = p.k;
      if (k === "battery" || k === "cell") g.append(S("path", { d: `M${-L / 2} 0 H-5 M5 0 H${L / 2}`, class: "gr-wire" }), S("line", { x1: -5, x2: -5, y1: -13, y2: 13, class: "gr-sym is-thick" }), S("line", { x1: 5, x2: 5, y1: -7, y2: 7, class: "gr-sym is-thick" }), ST({ x: -12, y: -10, class: "gr-sym-t", "text-anchor": "middle" }, "+"));
      else if (k === "resistor") g.append(S("path", { d: `M${-L / 2} 0 H-15 l2.5 -7 5 14 5 -14 5 14 5 -14 5 14 2.5 -7 H${L / 2}`, class: "gr-sym" }));
      else if (k === "bulb" || k === "lamp") g.append(S("path", { d: `M${-L / 2} 0 H-11 M11 0 H${L / 2}`, class: "gr-wire" }), S("circle", { r: 11, class: "gr-sym gr-bulb" }), S("path", { d: "M-7.5 -7.5 L7.5 7.5 M-7.5 7.5 L7.5 -7.5", class: "gr-sym" }));
      else if (k === "switch") { const open = !/clos/.test(p.l); g.append(S("path", { d: `M${-L / 2} 0 H-12 M12 0 H${L / 2}`, class: "gr-wire" }), S("circle", { cx: -12, r: 2.6, class: "gr-sym-dot" }), S("circle", { cx: 12, r: 2.6, class: "gr-sym-dot" }), S("path", { d: open ? "M-12 0 L10 -12" : "M-12 0 L12 0", class: "gr-sym" })); }
      else if (k === "led" || k === "diode") g.append(S("path", { d: `M${-L / 2} 0 H-8 M8 0 H${L / 2} M-8 -9 L8 0 L-8 9 Z M8 -9 V9`, class: "gr-sym" }), k === "led" ? S("path", { d: "M2 -12 l6 -7 M7 -10 l6 -7", class: "gr-sym is-thin" }) : null);
      else if (k === "capacitor") g.append(S("path", { d: `M${-L / 2} 0 H-4 M4 0 H${L / 2}`, class: "gr-wire" }), S("line", { x1: -4, x2: -4, y1: -11, y2: 11, class: "gr-sym is-thick" }), S("line", { x1: 4, x2: 4, y1: -11, y2: 11, class: "gr-sym is-thick" }));
      else { const letter = k === "ammeter" ? "A" : k === "voltmeter" ? "V" : k === "motor" ? "M" : k.slice(0, 1).toUpperCase(); g.append(S("path", { d: `M${-L / 2} 0 H-11 M11 0 H${L / 2}`, class: "gr-wire" }), S("circle", { r: 11, class: "gr-sym" }), ST({ y: 4.5, "text-anchor": "middle", class: "gr-sym-t", transform: `rotate(${-rot})` }, letter)); }
      s.append(g);
      const lbl = p.l && !/^(open|closed)$/i.test(p.l) ? `${p.l}` : k;
      const off = rot === 0 ? [0, -22] : rot === 90 ? [26, 4] : rot === 180 ? [0, 30] : [-26, 4];
      s.append(ST({ x: r1(x + off[0]), y: r1(y + off[1]), "text-anchor": rot === 90 ? "start" : rot === 270 ? "end" : "middle", class: "gr-comp-l" }, lbl));
    });
    return H("div", "gr-diagram", s);
  };

  const ELEMENTS = "H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og".split(" ");
  const NAMES = "Hydrogen Helium Lithium Beryllium Boron Carbon Nitrogen Oxygen Fluorine Neon Sodium Magnesium Aluminium Silicon Phosphorus Sulfur Chlorine Argon Potassium Calcium Scandium Titanium Vanadium Chromium Manganese Iron Cobalt Nickel Copper Zinc Gallium Germanium Arsenic Selenium Bromine Krypton".split(" ");
  const MASS = [1.008, 4.003, 6.94, 9.012, 10.81, 12.01, 14.01, 16.00, 19.00, 20.18, 22.99, 24.31, 26.98, 28.09, 30.97, 32.06, 35.45, 39.95, 39.10, 40.08, 44.96, 47.87, 50.94, 52.00, 54.94, 55.85, 58.93, 58.69, 63.55, 65.38, 69.72, 72.63, 74.92, 78.97, 79.90, 83.80];
  function shellsOf(z) {
    if (z <= 20) { const s = []; let left = z; for (const cap of [2, 8, 8, 2]) { if (left <= 0) break; s.push(Math.min(cap, left)); left -= cap; } return s; }
    const order = [[1, 2], [2, 2], [2, 6], [3, 2], [3, 6], [4, 2], [3, 10], [4, 6], [5, 2], [4, 10], [5, 6], [6, 2], [4, 14], [5, 10], [6, 6], [7, 2], [5, 14], [6, 10], [7, 6]];
    const sh = []; let left = z;
    for (const [n, cap] of order) { if (left <= 0) break; const k = Math.min(cap, left); sh[n - 1] = (sh[n - 1] ?? 0) + k; left -= k; }
    return Array.from(sh, (v) => v ?? 0);
  }
  K.atom = (e) => {
    let z = e.z ?? (e.el ? ELEMENTS.findIndex((s) => s.toLowerCase() === e.el.toLowerCase()) + 1 : 0);
    const sh = e.shells?.length ? e.shells : z ? shellsOf(z) : [];
    if (!z) z = sh.reduce((a, b) => a + b, 0);
    const sym = e.el ?? ELEMENTS[z - 1] ?? "?";
    const p = e.p ?? z, nn = e.n ?? Math.max(0, Math.round((MASS[z - 1] ?? z * 2.2) - z));
    const R0 = 26, gap = Math.min(24, 104 / Math.max(1, sh.length)), W = 300, Hh = 2 * (R0 + gap * sh.length) + 30, cx = W / 2, cy = Hh / 2;
    const s = svg(W, Hh, "gr-atom");
    sh.forEach((cnt, i) => {
      const r = R0 + gap * (i + 1);
      s.append(S("circle", { cx, cy, r, class: "gr-shell", style: `--i:${i}` }));
      const g = S("g", { class: "gr-orbit", style: `--i:${i};--dur:${8 + i * 5}s;transform-origin:${cx}px ${cy}px` });
      for (let k = 0; k < cnt; k++) { const a = (k / cnt) * Math.PI * 2 + i * 0.4; g.append(S("circle", { cx: r1(cx + Math.cos(a) * r), cy: r1(cy + Math.sin(a) * r), r: 4.2, class: "gr-electron" })); }
      s.append(g);
      s.append(ST({ x: r1(cx + r * 0.71 + 4), y: r1(cy - r * 0.71 - 4), class: "gr-shell-n" }, String(cnt)));
    });
    // The nucleus: a little cluster of protons and neutrons.
    const nuc = S("g", { class: "gr-nucleus" });
    const balls = Math.min(18, p + nn);
    for (let k = 0; k < balls; k++) { const a = k * 2.4, r = Math.sqrt(k) * 4.4; nuc.append(S("circle", { cx: r1(cx + Math.cos(a) * r), cy: r1(cy + Math.sin(a) * r), r: 5, class: k % 2 && nn ? "gr-neutron" : "gr-proton" })); }
    s.append(nuc);
    s.append(ST({ x: cx, y: Hh - 6, "text-anchor": "middle", class: "gr-atom-t" }, `${sym} · ${p} p⁺ · ${nn} n · ${sh.reduce((a, b) => a + b, 0)} e⁻ (${sh.join(", ")})`));
    return H("div", "gr-diagram", s);
  };

  const CPK = { H: "#f2f2f2", C: "#4a4a52", N: "#4f7cff", O: "#ff4d4d", S: "#ffd23f", P: "#ff9b3d", Cl: "#3ddc6a", F: "#9be05a", Na: "#a77bff", K: "#9b6bff", Br: "#a5402a", I: "#7a3fb0", Mg: "#3dbb6b", Ca: "#3d9b6b", Fe: "#e07a3d", B: "#ffb3a0", Si: "#d9c39b" };
  K.molecule = (e) => {
    const m = C.molecule(e);
    if (e["3d"] && opts3d.make3d) {
      const P = C.moleculeLayout(m.atoms, m.bonds, 3), parts = [];
      m.atoms.forEach((a, i) => parts.push({ p: "sphere", at: P[i].map((v) => v * 1.4), s: a === "H" ? 0.32 : 0.5, c: CPK[a] ?? "#c0a0ff", m: "plastic", l: m.atoms.length <= 6 ? a : undefined }));
      m.bonds.forEach(([i, j]) => parts.push({ p: "tube", path: [P[i].map((v) => v * 1.4), P[j].map((v) => v * 1.4)], s: 0.09, c: "#cfc6cc", m: "matte" }));
      return opts3d.make3d({ t: "3d", parts, anim: ["rotate"], title: e.name ?? e.f ?? "Molecule", h: 260 });
    }
    const P = C.moleculeLayout(m.atoms, m.bonds, 2);
    { // Long axis horizontal, so a molecule lies across the card instead of standing up.
      let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of P) { sxx += x * x; syy += y * y; sxy += x * y; }
      const a = -0.5 * Math.atan2(2 * sxy, sxx - syy), c = Math.cos(a), sn = Math.sin(a);
      for (const p of P) { const [x, y] = p; p[0] = x * c - y * sn; p[1] = x * sn + y * c; }
    }
    const xs = P.map((p) => p[0]), ys = P.map((p) => p[1]);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1);
    const sc = Math.min(40, 250 / span), W = 320, Hh = clamp((Math.max(...ys) - Math.min(...ys)) * sc + 74, 100, 260);
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    const X = (i) => W / 2 + (P[i][0] - cx) * sc, Y = (i) => Hh / 2 - 6 + (P[i][1] - cy) * sc;
    const s = svg(W, Hh, "gr-mol");
    m.bonds.forEach(([i, j, o], k) => {
      const x1 = X(i), y1 = Y(i), x2 = X(j), y2 = Y(j), len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
      for (let q = 0; q < o; q++) { const off = (q - (o - 1) / 2) * 5; s.append(S("line", { x1: r1(x1 + nx * off), y1: r1(y1 + ny * off), x2: r1(x2 + nx * off), y2: r1(y2 + ny * off), class: "gr-bond", style: `--i:${k}` })); }
    });
    m.atoms.forEach((a, i) => {
      const r = a === "H" ? 10 : 15;
      const g = S("g", { class: "gr-atomball", style: `--i:${i};--c:${CPK[a] ?? "#c0a0ff"}` });
      g.append(S("circle", { cx: r1(X(i)), cy: r1(Y(i)), r }), ST({ x: r1(X(i)), y: r1(Y(i) + 4.2), "text-anchor": "middle", class: a === "H" || a === "S" || a === "F" || a === "Cl" ? "is-dark" : "" }, a));
      s.append(g);
    });
    const counts = {}; for (const a of m.atoms) counts[a] = (counts[a] ?? 0) + 1;
    const formula = e.f ?? Object.entries(counts).map(([a, n]) => `${a}${n > 1 ? n : ""}`).join("");
    s.append(ST({ x: W / 2, y: Hh - 6, "text-anchor": "middle", class: "gr-atom-t" }, `${e.name ? `${e.name} · ` : ""}${formula.replace(/\d/g, (d) => "₀₁₂₃₄₅₆₇₈₉"[d])}`));
    return H("div", "gr-diagram", s);
  };

  K.cell = (e) => {
    const kind = e.kind ?? "animal", W = 340, Hh = 236, s = svg(W, Hh, `gr-cellsvg is-${kind}`);
    const hl = new Set((e.hl ?? []).map((x) => x.toLowerCase()));
    const parts = [];
    const add = (name, node, at) => { node.setAttribute("data-part", name); s.append(node); parts.push([name, at]); };
    if (kind === "plant") {
      add("cell wall", S("rect", { x: 38, y: 22, width: 264, height: 186, rx: 16, class: "gr-wall" }), [38, 60]);
      add("cell membrane", S("rect", { x: 46, y: 30, width: 248, height: 170, rx: 12, class: "gr-membrane" }), [294, 180]);
      add("vacuole", S("rect", { x: 96, y: 66, width: 132, height: 96, rx: 40, class: "gr-vacuole" }), [162, 114]);
      add("nucleus", S("circle", { cx: 252, cy: 74, r: 22, class: "gr-nucleus-c" }), [252, 74]);
      s.append(S("circle", { cx: 256, cy: 70, r: 7, class: "gr-nucleolus" }));
      [[72, 64], [74, 156], [250, 160], [190, 186], [110, 186]].forEach(([x, y], i) => { const c = S("ellipse", { cx: x, cy: y, rx: 17, ry: 9, transform: `rotate(${i * 37} ${x} ${y})`, class: "gr-chloro", "data-part": "chloroplast" }); s.append(c); if (!i) parts.push(["chloroplast", [x, y]]); });
      add("mitochondrion", S("ellipse", { cx: 252, cy: 120, rx: 15, ry: 8, class: "gr-mito" }), [252, 120]);
    } else if (kind === "bacteria") {
      add("cell wall", S("rect", { x: 50, y: 64, width: 240, height: 108, rx: 54, class: "gr-wall" }), [80, 72]);
      add("cell membrane", S("rect", { x: 58, y: 72, width: 224, height: 92, rx: 46, class: "gr-membrane" }), [260, 150]);
      add("nucleoid (DNA)", S("path", { d: "M120 118 c10 -22 30 22 44 0 s30 22 44 0 s24 18 30 4", class: "gr-dna" }), [164, 118]);
      add("plasmid", S("circle", { cx: 236, cy: 100, r: 9, class: "gr-plasmid" }), [236, 100]);
      add("flagellum", S("path", { d: "M290 118 c18 -14 26 14 44 0", class: "gr-flag" }), [318, 112]);
      for (let k = 0; k < 9; k++) s.append(S("circle", { cx: 90 + k * 20, cy: 140 + (k % 2) * 8, r: 2.4, class: "gr-ribo" }));
      parts.push(["ribosome", [110, 140]]);
    } else {
      add("cell membrane", S("ellipse", { cx: 170, cy: 118, rx: 140, ry: 96, class: "gr-membrane is-animal" }), [292, 160]);
      add("nucleus", S("circle", { cx: 160, cy: 110, r: 34, class: "gr-nucleus-c" }), [160, 110]);
      s.append(S("circle", { cx: 168, cy: 104, r: 11, class: "gr-nucleolus" }));
      add("mitochondrion", S("g", { class: "gr-mito-g" }, S("ellipse", { cx: 250, cy: 90, rx: 22, ry: 11, class: "gr-mito", transform: "rotate(-20 250 90)" }), S("path", { d: "M234 94 q4 -10 8 0 t8 0 t8 0 t8 0", class: "gr-mito-in", transform: "rotate(-20 250 90)" })), [250, 90]);
      add("endoplasmic reticulum", S("path", { d: "M92 150 q10 -12 20 0 t20 0 t20 0 M96 164 q10 -12 20 0 t20 0 t20 0", class: "gr-er" }), [130, 160]);
      add("golgi body", S("path", { d: "M228 150 q22 -14 44 0 M232 160 q18 -11 36 0 M236 170 q14 -8 28 0", class: "gr-golgi" }), [250, 160]);
      add("lysosome", S("circle", { cx: 96, cy: 86, r: 9, class: "gr-lyso" }), [96, 86]);
      add("cytoplasm", S("circle", { cx: 210, cy: 196, r: 0.1, class: "" }), [210, 186]);
      for (let k = 0; k < 10; k++) s.append(S("circle", { cx: 70 + ((k * 53) % 200), cy: 60 + ((k * 37) % 120), r: 2.2, class: "gr-ribo" }));
      parts.push(["ribosome", [123, 97]]);
    }
    // Labels: the highlighted parts, else all of them, with leader lines out to the sides.
    const show = parts.filter(([n]) => !hl.size || [...hl].some((h) => n.includes(h) || h.includes(n.split(" ")[0])));
    // Each side's labels in order of height, at least 15px apart.
    const ys = new Map();
    for (const left of [true, false]) {
      let last = -1e9;
      for (const p of show.filter(([, [x]]) => (x < W / 2) === left).sort((a, b) => a[1][1] - b[1][1])) { const y = Math.max(p[1][1], last + 15); ys.set(p, y); last = y; }
    }
    show.forEach((p, i) => {
      const [n, [x, y]] = p;
      const left = x < W / 2, lx = left ? 6 : W - 6, ly = clamp(ys.get(p), 12, Hh - 6);
      const g = S("g", { class: `gr-cell-l${hl.size ? " is-hl" : ""}`, "data-part": n, style: `--i:${i}` });
      g.append(S("path", { d: `M${x} ${y} L${left ? lx + C.textW(n, 11) + 6 : lx - C.textW(n, 11) - 6} ${ly}`, class: "gr-leader" }), S("circle", { cx: x, cy: y, r: 2.6, class: "gr-leader-dot" }), ST({ x: lx, y: ly + 4, "text-anchor": left ? "start" : "end" }, n));
      s.append(g);
    });
    for (const node of s.querySelectorAll("[data-part]")) if (hl.size && [...hl].some((h) => node.dataset.part.includes(h))) node.classList.add("is-hl");
    return H("div", "gr-diagram", s);
  };

  K.wave = (e) => {
    const W = 360, Hh = 170, cy = 80, amp = clamp(e.amp ?? 1, 0.1, 10), cycles = clamp(e.cycles ?? 2.5, 0.5, 8), wl = (W - 40) / cycles, A = 46 * Math.min(1, amp / Math.max(amp, 1));
    const s = svg(W, Hh, "gr-wave");
    const clip = `gr-w${++uid}`;
    s.append(S("defs", {}, S("clipPath", { id: clip }, S("rect", { x: 20, y: 0, width: W - 40, height: Hh }))));
    s.append(S("line", { x1: 20, x2: W - 20, y1: cy, y2: cy, class: "gr-axis is-faint" }));
    const speed = clamp(e.speed ?? 1, 0, 5);
    if (e.kind === "longitudinal") {
      const g = S("g", { "clip-path": `url(#${clip})` });
      const inner = S("g", { class: "gr-wave-move", style: `--wl:${r1(wl)}px;--dur:${r1(2.4 / Math.max(0.2, speed))}s` });
      for (let x = 20 - wl; x < W + wl; x += 6) { const ph = ((x - 20) / wl) * Math.PI * 2; const dx = Math.sin(ph) * 10; inner.append(S("line", { x1: r1(x + dx), x2: r1(x + dx), y1: cy - 34, y2: cy + 34, class: "gr-lwave" })); }
      g.append(inner); s.append(g);
      s.append(ST({ x: 20 + wl * 0.25, y: cy - 44, "text-anchor": "middle", class: "gr-ptl" }, "compression"), ST({ x: 20 + wl * 1.75, y: cy - 44, "text-anchor": "middle", class: "gr-ptl" }, "rarefaction"));
    } else {
      let d = "";
      for (let x = -wl; x <= W + wl; x += 3) d += `${d ? "L" : "M"}${r1(20 + x)} ${r1(cy - Math.sin((x / wl) * Math.PI * 2) * A)}`;
      const g = S("g", { "clip-path": `url(#${clip})` }, S("path", { d, class: "gr-wave-p gr-wave-move", style: `--wl:${r1(wl)}px;--dur:${r1(2.4 / Math.max(0.2, speed))}s` }));
      s.append(g);
    }
    if (e.lbl !== false) {
      const defs = S("defs"), id = `gr-a${++uid}`; arrowMarker(defs, id, "var(--gr-ink-2)"); s.append(defs);
      const x = 20 + wl * 0.25;
      if (e.kind !== "longitudinal") s.append(S("path", { d: `M${r1(x)} ${cy} V${r1(cy - A + 3)}`, class: "gr-dim", "marker-end": `url(#${id})` }), ST({ x: r1(x + 6), y: r1(cy - A / 2), class: "gr-dim-t" }, "amplitude"));
      const yb = cy + 58;
      s.append(S("path", { d: `M${r1(20 + wl * 0.25)} ${yb} H${r1(20 + wl * 1.25)}`, class: "gr-dim", "marker-end": `url(#${id})`, "marker-start": `url(#${id})` }), ST({ x: r1(20 + wl * 0.75), y: yb + 15, "text-anchor": "middle", class: "gr-dim-t" }, "wavelength λ"));
    }
    return H("div", "gr-diagram", s);
  };

  K.element = (e) => {
    const z = e.z ?? ELEMENTS.indexOf(e.sym) + 1;
    const name = e.name ?? NAMES[z - 1] ?? "";
    const mass = e.mass ?? (MASS[z - 1] != null ? String(MASS[z - 1]) : "");
    const tile = H("div", "gr-ptile", T("span", "gr-pt-z", z > 0 ? String(z) : ""), T("span", "gr-pt-sym", e.sym), T("span", "gr-pt-name", name), T("span", "gr-pt-mass", mass));
    const info = H("div", "gr-pt-info", e.cat ? T("b", "", e.cat) : null, z > 0 ? T("span", "", `Shells: ${shellsOf(z).join(", ")}`) : null, z > 0 && z <= 36 ? T("span", "", `Valence electrons: ${shellsOf(z).at(-1)}`) : null);
    return H("div", "gr-ptwrap", tile, info);
  };

  // ---------- Code / CS ----------
  K.stack = (e) => {
    const top = e.hl ?? e.frames.length - 1;
    const box = H("div", "gr-cstack", T("span", "gr-cs-top", "top"));
    e.frames.slice().reverse().forEach((f, k) => { const i = e.frames.length - 1 - k; const d = H("div", `gr-frame${i === top ? " is-hl" : ""}`, H("code", "", codeLine(f, "js")), T("span", "gr-frame-n", `#${i}`)); d.style.setProperty("--i", e.frames.length - k); box.append(d); });
    return box;
  };
  K.array = (e) => {
    const wrap = H("div", "gr-arrwrap", e.h ? T("b", "gr-cap-h", e.h) : null);
    const row = H("div", "gr-arr");
    const cells = e.items.map((v, i) => { const c = H("div", "gr-cell", T("span", "gr-cell-v", v ?? ""), T("span", "gr-cell-i", String(i))); c.style.setProperty("--i", i); c.dataset.part = `[${i}]`; row.append(c); return c; });
    const ptrRow = H("div", "gr-ptrs");
    const cap = T("p", "gr-arr-cap", "");
    wrap.append(row, ptrRow, cap);
    const apply = (st) => {
      cells.forEach((c, i) => c.classList.toggle("is-hl", !!st.hl?.includes(i)));
      if (st.set) st.set.forEach((v, i) => { if (v != null && cells[i]) cells[i].firstChild.textContent = v; });
      if (st.sw) {
        const [a, b] = st.sw;
        if (cells[a] && cells[b]) {
          const va = cells[a].firstChild.textContent; cells[a].firstChild.textContent = cells[b].firstChild.textContent; cells[b].firstChild.textContent = va;
          for (const k of [a, b]) { cells[k].classList.remove("is-swap"); void cells[k].offsetWidth; cells[k].classList.add("is-swap"); }
        }
      }
      ptrRow.replaceChildren();
      for (const [name, idx] of Object.entries(st.ptr ?? {})) { const i = Number(idx); if (!cells[i]) continue; const p = H("span", "gr-ptr", T("i", "", "▲"), T("b", "", name)); p.style.left = `${i * 44 + 22}px`; ptrRow.append(p); }
      cap.textContent = st.x ?? "";
    };
    apply({ hl: e.hl, ptr: e.ptr });
    if (e.steps?.length) {
      let k = 0, timer = null;
      const btn = T("button", "gr-replay", "Replay");
      btn.type = "button";
      const play = () => { clearInterval(timer); k = 0; cells.forEach((c, i) => { c.firstChild.textContent = e.items[i] ?? ""; }); apply({ hl: e.hl, ptr: e.ptr }); timer = setInterval(() => { if (k >= e.steps.length || !wrap.isConnected) { clearInterval(timer); return; } apply(e.steps[k++]); }, 1100); };
      btn.onclick = play;
      wrap.append(btn);
      wrap.__start = play;
    }
    return wrap;
  };
  K.list = (e) => {
    const row = H("div", "gr-ll");
    const hl = new Set(e.hl ?? []);
    e.items.forEach((v, i) => {
      const n = H("div", `gr-lnode${hl.has(i) ? " is-hl" : ""}`, T("span", "gr-lval", v ?? ""), T("span", "gr-lnext", ""));
      n.dataset.part = v ?? "";
      n.style.setProperty("--i", i);
      row.append(n, T("span", `gr-larrow${e.dbl ? " is-dbl" : ""}`, e.dbl ? "⇄" : "→"));
    });
    row.append(T("span", "gr-lnull", "null"));
    return H("div", "gr-llwrap", T("span", "gr-lhead", "head"), row);
  };
  K.bst = (e) => {
    const items = e.items, nodes = [], edges = [];
    items.forEach((v, i) => { if (v === "" || v == null) return; nodes.push({ id: String(i), l: v, s: "circle" }); const p = Math.floor((i - 1) / 2); if (i > 0 && items[p] !== "" && items[p] != null) edges.push({ a: String(p), b: String(i) }); });
    // Level-order positions: x by in-order slot, y by depth.
    const depth = (i) => Math.floor(Math.log2(i + 1));
    const order = []; const walk = (i) => { if (i >= items.length || items[i] === "" || items[i] == null) return; walk(2 * i + 1); order.push(i); walk(2 * i + 2); }; walk(0);
    const W = Math.max(220, order.length * 40 + 30), maxD = Math.max(0, ...order.map(depth)), Hh = (maxD + 1) * 58 + 20, s = svg(W, Hh, "gr-bst");
    const pos = new Map(order.map((i, k) => [i, [24 + k * ((W - 48) / Math.max(1, order.length - 1)), 26 + depth(i) * 58]]));
    if (order.length === 1) pos.set(order[0], [W / 2, 26]);
    edges.forEach((ed, k) => { const a = pos.get(+ed.a), b = pos.get(+ed.b); if (a && b) s.append(S("line", { x1: r1(a[0]), y1: r1(a[1]), x2: r1(b[0]), y2: r1(b[1]), class: "gr-edge", pathLength: 1, style: `--i:${k}` })); });
    const hl = new Set((e.hl ?? []).map(String));
    order.forEach((i, k) => { const [x, y] = pos.get(i); s.append(S("g", { class: `gr-tnode${hl.has(String(items[i])) ? " is-hl" : ""}`, "data-part": items[i], style: `--i:${depth(i)}` }, S("circle", { cx: r1(x), cy: r1(y), r: 16 }), ST({ x: r1(x), y: r1(y + 4.5), "text-anchor": "middle" }, items[i]))); });
    return H("div", "gr-diagram", s);
  };

  // ---------- Learning: quiz ----------
  const elId = (node) => { const w = node.closest?.(".gr-el"); return w?.dataset.id ?? w?.dataset.gid ?? null; };
  K.quiz = (e) => {
    const box = H("div", "gr-quiz");
    const fb = H("div", "gr-quiz-fb");
    fb.setAttribute("aria-live", "polite");
    const opts = H("div", "gr-quiz-opts");
    opts.setAttribute("role", "group");
    let done = false;
    const btns = e.opts.map((o, i) => {
      const b = H("button", "gr-quiz-opt", T("span", "gr-quiz-l", "ABCDEF"[i]), H("span", "gr-quiz-x", rich(o)));
      b.type = "button";
      b.style.setProperty("--i", i);
      b.addEventListener("click", () => {
        if (done) return;
        done = true;
        const correct = i === e.a;
        btns.forEach((x, j) => { x.disabled = true; x.classList.toggle("is-correct", j === e.a); x.classList.toggle("is-wrong", j === i && !correct); x.setAttribute("aria-pressed", String(j === i)); });
        box.classList.add(correct ? "is-right" : "is-missed");
        fb.replaceChildren(T("b", "gr-quiz-verdict", correct ? "Correct!" : `Not quite: it's ${"ABCDEF"[e.a]}.`), e.why ? H("span", "", " ", rich(e.why)) : null);
        b.dispatchEvent(new CustomEvent("gr-quiz", { bubbles: true, detail: { id: elId(b), correct } }));
      });
      opts.append(b);
      return b;
    });
    box.append(H("p", "gr-quiz-q", rich(e.q)), opts, fb);
    return box;
  };

  // ---------- Genetics: Punnett square ----------
  K.punnett = (e) => {
    const P = C.punnett(e.p1, e.p2), key = e.key ?? {};
    const phName = (ph) => P.genes.map((L, k) => (ph[k] === L ? key[L] ?? `${L}_` : key[L.toLowerCase()] ?? `${L.toLowerCase()}${L.toLowerCase()}`)).join(", ");
    const phIdx = new Map(P.phenotypes.map(([ph], i) => [ph, i]));
    const phOf = (geno) => P.genes.map((_, k) => geno[2 * k]).join("");
    const t = H("table", "gr-pun");
    const corner = H("th", "gr-pun-corner", T("span", "", e.p1), T("i", "", "×"), T("span", "", e.p2));
    t.append(H("thead", "", H("tr", "", corner, P.g2.map((g) => T("th", "gr-pun-g", g)))));
    t.append(H("tbody", "", P.grid.map((row, i) => H("tr", "", T("th", "gr-pun-g", P.g1[i]), row.map((g, j) => {
      const ph = phOf(g), td = T("td", "gr-pun-c", g);
      td.style.setProperty("--c", col(null, phIdx.get(ph)));
      td.style.setProperty("--i", i * row.length + j);
      td.dataset.part = g; td.dataset.label = `${g} (${phName(ph)})`;
      return td;
    })))));
    const pct = (n) => `${+((n / P.total) * 100).toFixed(1)}%`;
    const ratio = (list, name, colour) => H("div", "gr-pun-r", T("b", "", name), H("span", "gr-pun-chips", list.map(([k, n], i) => {
      const c = H("span", "gr-pun-chip", colour ? Object.assign(H("i", "gr-pun-dot"), { style: `background:${col(null, i)}` }) : null, T("em", "", k), ` ${n}`);
      return i < list.length - 1 ? [c, T("span", "gr-pun-sep", ":")] : c;
    })), T("small", "", list.map(([, n]) => pct(n)).join(" · ")));
    return H("div", "gr-punwrap", e.trait ? T("b", "gr-cap-h", e.trait) : null, H("div", "gr-tablewrap is-pun", t),
      ratio(P.genotypes, "Genotypes", false), ratio(P.phenotypes.map(([ph, n]) => [phName(ph), n]), "Phenotypes", true));
  };

  // ---------- Probability tree ----------
  const fracOf = (p) => { for (let d = 1; d <= 100; d++) { const n = Math.round(p * d); if (Math.abs(n / d - p) < 1e-9) return d === 1 ? String(n) : `${n}/${d}`; } return null; };
  const probStr = (p) => { const f = fracOf(p); const dec = +p.toFixed(3); return f && f !== String(dec) ? `${f}` : String(dec); };
  K.ptree = (e) => {
    const leaves = C.ptreePaths(e.branches);
    const depth = Math.max(...leaves.map((l) => l.path.length));
    const colW = depth > 3 ? 70 : 92, rowH = 30, lw = 112, W = 16 + depth * colW + lw, Hh = leaves.length * rowH + 16;
    const s = svg(W, Hh, "gr-ptree");
    // Pass 1: leaves evenly down the side, each parent at its children's middle.
    let leaf = 0;
    const nodes = [];
    const root = { x: 16, y: 0, d: 0, path: [], prod: 1 };
    const place = (br, parent) => {
      let sum = 0;
      for (const [l, p, kids] of br) {
        const n = { l, p, parent, d: parent.d + 1, x: 16 + (parent.d + 1) * colW, path: [...parent.path, l], prod: parent.prod * p, leaf: !kids?.length };
        nodes.push(n);
        n.y = n.leaf ? 8 + rowH * leaf++ + rowH / 2 : place(kids, n);
        sum += n.y;
      }
      return sum / br.length;
    };
    root.y = place(e.branches, root);
    // Pass 2: draw.
    const gE = S("g"), gN = S("g");
    s.append(gE, gN);
    for (const n of nodes) {
      const a = n.parent;
      gE.append(S("line", { x1: r1(a.x + 4), y1: r1(a.y), x2: r1(n.x - 5), y2: r1(n.y), class: "gr-pt-edge", style: `--i:${n.d}` }));
      const mx = (a.x + n.x) / 2, my = (a.y + n.y) / 2, up = n.y <= a.y;
      gN.append(ST({ x: r1(mx), y: r1(my + (up ? -6 : 13)), "text-anchor": "middle", class: "gr-pt-p", style: `--i:${n.d}` }, probStr(n.p)));
      const g = S("g", { class: "gr-pt-node", style: `--i:${n.d}`, "data-part": n.path.join(" → "), "data-label": `${n.path.join(", then ")}: ${probStr(n.prod)}` });
      g.append(S("circle", { cx: r1(n.x), cy: r1(n.y), r: 3.4 }), n.leaf ? ST({ x: r1(n.x + 7), y: r1(n.y + 4), class: "gr-pt-l" }, n.l) : ST({ x: r1(n.x), y: r1(n.y - 9), "text-anchor": "middle", class: "gr-pt-l" }, n.l));
      gN.append(g);
      if (n.leaf) gN.append(ST({ x: W - 4, y: r1(n.y + 4), "text-anchor": "end", class: "gr-pt-prod", style: `--i:${n.d}` }, `P = ${probStr(n.prod)}`));
    }
    gN.append(S("circle", { cx: root.x, cy: r1(root.y), r: 4.5, class: "gr-pt-root" }));
    const sum = leaves.reduce((a, l) => a + l.p, 0);
    return H("div", "gr-diagram", e.h ? T("b", "gr-cap-h", e.h) : null, s, T("p", "gr-cap", `Multiply along a path · ${leaves.length} outcomes add to ${+sum.toFixed(4)}`));
  };

  // ---------- Statistics: box plot ----------
  K.boxplot = (e) => {
    const b = e.five ? { min: e.five[0], q1: e.five[1], med: e.five[2], q3: e.five[3], max: e.five[4], lo: e.five[0], hi: e.five[4], out: [], n: null } : C.boxStats(e.data);
    const W = 360, Hh = 120, P = 24, ticks = niceTicks(b.min, b.max === b.min ? b.min + 1 : b.max, 6);
    const X = (v) => P + ((v - ticks.lo) / (ticks.hi - ticks.lo || 1)) * (W - P * 2), y = 52, bh = 34;
    const s = svg(W, Hh, "gr-box");
    for (const v of ticks.ticks) { s.append(S("line", { x1: r1(X(v)), x2: r1(X(v)), y1: 18, y2: Hh - 26, class: "gr-grid" })); s.append(ST({ x: r1(X(v)), y: Hh - 10, "text-anchor": "middle", class: "gr-tick" }, fmt(v, e.unit))); }
    const g = S("g", { class: "gr-box-g" });
    g.append(S("line", { x1: r1(X(b.lo)), x2: r1(X(b.q1)), y1: y, y2: y, class: "gr-box-w" }), S("line", { x1: r1(X(b.q3)), x2: r1(X(b.hi)), y1: y, y2: y, class: "gr-box-w" }),
      S("line", { x1: r1(X(b.lo)), x2: r1(X(b.lo)), y1: y - 10, y2: y + 10, class: "gr-box-w" }), S("line", { x1: r1(X(b.hi)), x2: r1(X(b.hi)), y1: y - 10, y2: y + 10, class: "gr-box-w" }),
      S("rect", { x: r1(X(b.q1)), y: y - bh / 2, width: r1(Math.max(1, X(b.q3) - X(b.q1))), height: bh, rx: 6, class: "gr-box-b", "data-part": "IQR", "data-label": `middle half, ${fmt(b.q1)} to ${fmt(b.q3)}` }),
      S("line", { x1: r1(X(b.med)), x2: r1(X(b.med)), y1: y - bh / 2, y2: y + bh / 2, class: "gr-box-m", "data-part": "median" }));
    for (const v of b.out) g.append(S("circle", { cx: r1(X(v)), cy: y, r: 3.6, class: "gr-box-o", "data-part": `outlier ${v}` }));
    const lab = [["min", b.lo], ["Q1", b.q1], ["median", b.med], ["Q3", b.q3], ["max", b.hi]];
    let last = -1e9;
    for (const [k, v] of lab) { const x = Math.max(X(v), last + 34); last = x; g.append(ST({ x: r1(x), y: y - bh / 2 - 7, "text-anchor": "middle", class: "gr-box-l" }, fmt(v))); }
    s.append(g);
    const facts = [["min", b.min], ["Q1", b.q1], ["median", b.med], ["Q3", b.q3], ["max", b.max], ["IQR", b.q3 - b.q1], ...(b.n ? [["n", b.n], ["mean", b.mean]] : [])];
    return H("div", "gr-chartblk", e.h || e.label ? T("b", "gr-cap-h", e.h ?? e.label) : null, s,
      H("div", "gr-box-facts", facts.map(([k, v]) => H("span", "", T("i", "", k), ` ${fmt(v, k === "n" ? "" : e.unit)}`))), b.out.length ? T("p", "gr-cap", `Outliers (beyond 1.5 × IQR): ${b.out.join(", ")}`) : null);
  };

  // ---------- Fraction bars ----------
  K.fraction = (e) => H("div", "gr-fracs", e.h ? T("b", "gr-cap-h", e.h) : null, e.parts.map(([n, d, l], i) => {
    const f = C.fraction(n, d), bars = Math.max(1, Math.ceil(n / d));
    const eq = [`${n}/${d}`, f.d !== d ? `${f.n}/${f.d}` : null, f.whole && f.rem ? `${f.whole} ${f.rem}/${f.d}` : null, `${+f.value.toFixed(3)}`].filter(Boolean);
    const row = H("div", "gr-frac", H("div", "gr-frac-h", H("span", "gr-frac-n", T("sup", "", String(n)), T("i", "", "/"), T("sub", "", String(d))), l ? T("b", "", l) : null, T("span", "gr-frac-eq", eq.join(" = "))),
      H("div", "gr-frac-bars", Array.from({ length: bars }, (_, b) => H("div", "gr-frac-bar", Array.from({ length: d }, (_, k) => { const c = H("i", b * d + k < n ? "is-on" : ""); c.style.setProperty("--k", k); return c; })))));
    row.style.setProperty("--c", col(null, i));
    row.style.setProperty("--i", i);
    row.dataset.part = `${n}/${d}`; if (l) row.dataset.label = `${l}: ${n}/${d}`;
    return row;
  }));

  // ---------- Chemistry: equations ----------
  // "Fe2(SO4)3·5H2O": digits after an element or a bracket are subscripts; a number after the dot is a coefficient.
  function chem(f) {
    const out = H("span", "gr-chem");
    const re = /(\d+)|([^\d]+)/g;
    let m, prev = "";
    while ((m = re.exec(f))) {
      if (m[1] && /[A-Za-z)\]]$/.test(prev)) out.append(T("sub", "", m[1]));
      else out.append(m[1] ?? m[2]);
      prev = m[0];
    }
    return out;
  }
  K.equation = (e) => {
    const parsed = C.parseEquation(e.x);
    let lhs = parsed.lhs, rhs = parsed.rhs, k = [...lhs, ...rhs].map((x) => x.k), note = null, status;
    if (e.balance) {
      const b = C.balanceEquation(e.x);
      if (b.ok) { k = b.coefs; status = "balanced"; }
      else note = `Couldn't balance this (${b.error}), so it's shown as written.`;
    }
    const check = C.equationCheck(lhs, rhs, k);
    if (!status) status = check.ok ? "balanced" : "unbalanced";
    const side = (list, off) => list.flatMap((x, i) => {
      const sp = H("span", "gr-eq-sp", k[off + i] > 1 ? T("b", "gr-eq-k", String(k[off + i])) : null, chem(x.f));
      sp.dataset.part = x.f; sp.style.setProperty("--i", off + i);
      return i ? [T("span", "gr-eq-op", "+"), sp] : [sp];
    });
    return H("div", `gr-eq is-${status}`, H("div", "gr-eq-line", side(lhs, 0), T("span", "gr-eq-arrow", "→"), side(rhs, lhs.length)),
      H("div", "gr-eq-check", T("span", `gr-eq-st`, status === "balanced" ? "✓ balanced" : "✗ not balanced"), check.rows.map(([el, a, b]) => H("span", `gr-eq-atom${a === b ? "" : " is-off"}`, T("b", "", el), ` ${a} → ${b}`))),
      note ? T("p", "gr-cap", note) : null, e.cap ? T("p", "gr-cap", e.cap) : null);
  };

  // ---------- Matrices ----------
  function matBox(rows, hl = []) {
    const h = new Set(hl.map(([r, c]) => `${r},${c}`));
    const g = H("div", "gr-mat");
    g.style.setProperty("--cols", rows[0].length);
    rows.forEach((r, i) => r.forEach((v, j) => { const c = T("span", `gr-mat-c${h.has(`${i},${j}`) ? " is-hl" : ""}`, numStr(v)); c.dataset.part = `${i + 1},${j + 1}`; c.dataset.label = `row ${i + 1}, column ${j + 1}: ${v}`; g.append(c); }));
    return g;
  }
  K.matrix = (e) => {
    const name = e.name || "A";
    const parts = [H("span", "gr-mat-name", T("i", "", name), " ="), matBox(e.rows, e.hl)];
    if (e.op === "t") parts.push(H("span", "gr-mat-name", T("i", "", name), T("sup", "", "T"), " ="), matBox(C.matT(e.rows)));
    let det = null;
    if (e.op === "det") {
      const d = C.matDet(e.rows);
      if (d == null) det = T("p", "gr-cap", "The determinant needs a square matrix.");
      else {
        const r = e.rows, two = r.length === 2 ? ` = ${numStr(r[0][0])}·${numStr(r[1][1])} − ${numStr(r[0][1])}·${numStr(r[1][0])}` : "";
        det = H("p", "gr-mat-det", T("span", "", `det(${name})${two} = `), T("b", "", numStr(d)), d === 0 ? T("small", "", " · singular: no inverse") : null);
      }
    }
    return H("div", "gr-matwrap", H("div", "gr-mat-row", parts), det);
  };

  // ---------- 3D: handed to the host (a sandboxed three.js frame) ----------
  let opts3d = {};
  K["3d"] = (e) => (opts3d.make3d ? opts3d.make3d(e) : H("div", "gr-3d-none", T("b", "", e.title ?? "3D view"), T("span", "", "3D isn't available here.")));
  K.mark = () => null; // drawn on the page or screen by the host, not in the card

  // ======================================================================
  // The 3D parts kit. This function's SOURCE runs inside the scene frame (ui/showme.js passes it as
  // the scene code, with the validated spec as JSON): it only reads the spec, never runs it.
  // ======================================================================
  function build3d(THREE, scene, camera, controls, label, onFrame, model, spec) {
    const PALETTE = { accent: null, ember: "#ff8a3d", blue: "#5aa9ff", green: "#3ddc97", amber: "#ffc247", violet: "#a98bff", pink: "#ff6fb5", teal: "#2fd4c8", gray: "#9a96a0", red: "#ff4d5e" };
    const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#ff1a3c";
    const colorOf = (c, i) => new THREE.Color(c ? (PALETTE[c] === null ? accent : PALETTE[c] ?? c) : [accent, "#5aa9ff", "#ffc247", "#3ddc97", "#a98bff", "#2fd4c8"][i % 6]);
    const mat = (p, i) => {
      const c = colorOf(p.c, i), m = p.m ?? "plastic";
      const o = { color: c, metalness: m === "metal" || m === "chrome" ? 0.85 : 0.1, roughness: m === "chrome" ? 0.12 : m === "metal" ? 0.32 : m === "matte" ? 0.85 : m === "glass" ? 0.05 : 0.45 };
      if (m === "glass") Object.assign(o, { transparent: true, opacity: p.op ?? 0.35, metalness: 0 });
      else if (p.op != null && p.op < 1) Object.assign(o, { transparent: true, opacity: p.op });
      if (m === "glow") Object.assign(o, { emissive: c, emissiveIntensity: 1.2 });
      return new THREE.MeshStandardMaterial(o);
    };
    const S3 = (s, d) => (Array.isArray(s) ? s : [s ?? d, s ?? d, s ?? d]);
    const groups = new Map(), byId = new Map(), root = new THREE.Group();
    scene.add(root);
    const make = (p, i) => {
      const s = S3(p.s, 1);
      const n = p.n ?? 0;
      let obj;
      switch (p.p) {
        case "group": obj = new THREE.Group(); break;
        case "box": obj = new THREE.Mesh(new THREE.BoxGeometry(s[0], s[1], s[2]), mat(p, i)); break;
        case "sphere": obj = new THREE.Mesh(new THREE.SphereGeometry(s[0], 40, 28), mat(p, i)); break;
        case "cylinder": obj = new THREE.Mesh(new THREE.CylinderGeometry(s[0], s[0], s[1], 40), mat(p, i)); break;
        case "cone": obj = new THREE.Mesh(new THREE.ConeGeometry(s[0], s[1], 40), mat(p, i)); break;
        case "torus": obj = new THREE.Mesh(new THREE.TorusGeometry(s[0], Math.max(0.01, s[1] * 0.25), 20, 64), mat(p, i)); break;
        case "ring": obj = new THREE.Mesh(new THREE.RingGeometry(s[0] * 0.75, s[0], 64), Object.assign(mat(p, i), { side: THREE.DoubleSide })); obj.rotation.x = -Math.PI / 2; break;
        case "capsule": obj = new THREE.Mesh(new THREE.CapsuleGeometry(s[0], s[1], 8, 24), mat(p, i)); break;
        case "plane": obj = new THREE.Mesh(new THREE.PlaneGeometry(s[0], s[2] ?? s[1]), Object.assign(mat(p, i), { side: THREE.DoubleSide })); obj.rotation.x = -Math.PI / 2; break;
        case "gear": {
          const teeth = n || 12, r = s[0], depth = s[1] ?? r * 0.35, shape = new THREE.Shape();
          for (let k = 0; k < teeth * 2; k++) { const a0 = (k / (teeth * 2)) * Math.PI * 2, a1 = ((k + 1) / (teeth * 2)) * Math.PI * 2, rr = k % 2 ? r * 0.82 : r; const f = (a) => [Math.cos(a) * rr, Math.sin(a) * rr]; if (!k) shape.moveTo(...f(a0)); shape.lineTo(...f(a0 + 0.08 * (a1 - a0))); shape.lineTo(...f(a1 - 0.08 * (a1 - a0))); }
          const hole = new THREE.Path(); hole.absarc(0, 0, r * 0.25, 0, Math.PI * 2, true); shape.holes.push(hole);
          const geo = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: true, bevelSize: r * 0.02, bevelThickness: r * 0.02, bevelSegments: 2, curveSegments: 6 });
          geo.translate(0, 0, -depth / 2);
          obj = new THREE.Mesh(geo, mat({ m: "metal", ...p }, i));
          break;
        }
        case "fan": {
          obj = new THREE.Group();
          const blades = n || 3, r = s[0];
          obj.add(new THREE.Mesh(new THREE.CylinderGeometry(r * 0.16, r * 0.16, r * 0.22, 24).rotateX(Math.PI / 2), mat(p, i)));
          for (let k = 0; k < blades; k++) { const b = new THREE.Mesh(new THREE.BoxGeometry(r * 0.9, r * 0.24, r * 0.03), mat(p, i)); b.position.x = r * 0.55; b.rotation.x = 0.35; const piv = new THREE.Group(); piv.rotation.z = (k / blades) * Math.PI * 2; piv.add(b); obj.add(piv); }
          obj.userData.spin = 4;
          break;
        }
        case "planet": {
          obj = new THREE.Group();
          obj.add(new THREE.Mesh(new THREE.SphereGeometry(s[0], 48, 32), mat({ m: "matte", ...p }, i)));
          if (p.ring) { const ring = new THREE.Mesh(new THREE.RingGeometry(s[0] * 1.35, s[0] * 2.1, 80), new THREE.MeshStandardMaterial({ color: colorOf(p.c ?? "amber", i).offsetHSL(0, -0.2, 0.15), side: THREE.DoubleSide, transparent: true, opacity: 0.7 })); ring.rotation.x = -Math.PI / 2 + 0.4; obj.add(ring); }
          obj.userData.spin = 0.4;
          break;
        }
        case "arrow": {
          const dir = new THREE.Vector3(...(p.d ?? [0, 1, 0])), len = dir.length() || 1;
          obj = new THREE.ArrowHelper(dir.normalize(), new THREE.Vector3(), len * (Array.isArray(p.s) ? 1 : p.s ?? 1), colorOf(p.c, i), Math.min(0.35, len * 0.25), Math.min(0.2, len * 0.12));
          break;
        }
        case "tube": {
          const pts = (p.path ?? [[0, 0, 0], [0, 1, 0]]).map((v) => new THREE.Vector3(...v));
          const curve = pts.length === 2 ? new THREE.LineCurve3(pts[0], pts[1]) : new THREE.CatmullRomCurve3(pts);
          obj = new THREE.Mesh(new THREE.TubeGeometry(curve, pts.length === 2 ? 1 : 64, s[0] * 0.5 || 0.05, 16, false), mat(p, i));
          break;
        }
        case "grid": obj = new THREE.GridHelper(s[0] * 4 || 4, 16, colorOf(p.c ?? "gray", i), colorOf(p.c ?? "gray", i)); obj.material.transparent = true; obj.material.opacity = 0.3; break;
        case "axes": obj = new THREE.AxesHelper(s[0] || 1.5); break;
        case "label": obj = new THREE.Object3D(); break;
        default: obj = new THREE.Group();
      }
      if (p.at) obj.position.set(...p.at);
      if (p.r) obj.rotation.set(...p.r.map((d) => (d * Math.PI) / 180));
      if (p.p === "box" || p.p === "group") { /* sizes are in the geometry */ }
      obj.userData.part = p;
      return obj;
    };
    (spec.parts ?? []).forEach((p, i) => {
      const obj = make(p, i);
      byId.set(p.id ?? `#${i}`, obj);
      if (p.p === "group" && p.id) groups.set(p.id, obj);
      (p.g && (groups.get(p.g) ?? byId.get(p.g)) ? groups.get(p.g) ?? byId.get(p.g) : root).add(obj);
      if (p.l) label(p.l, obj);
      if (p.p === "label" && !p.l) label(p.id ?? "", obj);
    });
    for (const [t, at] of spec.labels ?? []) label(t, at);
    if (model) root.add(model);
    // Presets: rotate · explode · spin:id · glow:id · reveal · flow (particles along a part's path or spec.path) · pulse:id
    const anim = (spec.anim ?? []).map((a) => String(a).split(":"));
    controls.autoRotate = anim.some(([a]) => a === "rotate");
    const box = new THREE.Box3().setFromObject(root), center = box.getCenter(new THREE.Vector3());
    const parts = [...root.children];
    const home = parts.map((o) => o.position.clone());
    const spinners = [];
    root.traverse((o) => { if (o.userData.spin) spinners.push(o); });
    for (const [a, id] of anim) if (a === "spin" && byId.get(id)) { byId.get(id).userData.spin = 2; spinners.push(byId.get(id)); }
    const glows = anim.filter(([a]) => a === "glow" || a === "pulse").map(([, id]) => byId.get(id)).filter(Boolean);
    const explode = anim.some(([a]) => a === "explode"), reveal = anim.some(([a]) => a === "reveal");
    if (reveal) parts.forEach((o) => { o.visible = false; });
    // Flow: little glowing dots moving along a path.
    const flows = [];
    for (const [a, id] of anim) if (a === "flow") {
      const src = byId.get(id)?.userData.part?.path ?? spec.path ?? (spec.parts ?? []).find((p) => p.path)?.path;
      if (!src || src.length < 2) continue;
      const curve = new THREE.CatmullRomCurve3(src.map((v) => new THREE.Vector3(...v)));
      const dots = [];
      for (let k = 0; k < 14; k++) { const d = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(accent) })); root.add(d); dots.push(d); }
      flows.push({ curve, dots });
    }
    onFrame((t) => {
      for (const o of spinners) o.rotation[o.userData.part?.p === "fan" ? "z" : "y"] += 0.016 * o.userData.spin;
      for (const g of glows) g.traverse((m) => { if (m.material?.emissive) { m.material.emissive.copy(m.material.color); m.material.emissiveIntensity = 0.35 + Math.sin(t * 3.5) * 0.35; } });
      if (explode) { const k = (1 - Math.cos(Math.min(1, ((t % 6) / 2.5)) * Math.PI)) / 2 * (t % 6 < 3.5 ? 1 : Math.max(0, 1 - ((t % 6) - 3.5) / 2)); parts.forEach((o, i) => { const dir = home[i].clone().sub(center); if (dir.lengthSq() < 1e-4) dir.set(0, 1, 0); o.position.copy(home[i]).addScaledVector(dir.normalize(), k * 0.9); }); }
      if (reveal) parts.forEach((o, i) => { o.visible = t > 0.5 + i * 0.45; });
      for (const f of flows) f.dots.forEach((d, k) => d.position.copy(f.curve.getPointAt(((t * 0.18) + k / f.dots.length) % 1)));
    });
    if (spec.cam) { camera.position.set(...spec.cam); }
  }

  // ======================================================================
  // The renderer
  // ======================================================================
  // Elements whose own content is already readable text; everything else gets a summary (C.summary).
  const TEXTY = new Set(["title", "text", "bullets", "callout", "kv", "steps", "compare", "timeline", "quote", "code", "math", "image", "quiz", "table"]);
  const LAZY3D = (e) => e.t === "3d" || (e.t === "molecule" && e["3d"]);
  const reducedMotion = (opts) => !!opts.reduceMotion || document.body?.classList.contains("gp-rm") || !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  // Keyboard arrows go to the most recent slide deck when nothing else has focus.
  let activeDeck = null;
  document.addEventListener("keydown", (ev) => {
    const d = activeDeck;
    if (!d || !d.root.isConnected || ev.defaultPrevented || ev.__grSlide || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const a = document.activeElement;
    if (a && a !== document.body && !d.root.contains(a)) return;
    if (a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
    if (ev.key === "ArrowRight" || ev.key === "PageDown") { d.go(d.cur + 1); ev.preventDefault(); }
    else if (ev.key === "ArrowLeft" || ev.key === "PageUp") { d.go(d.cur - 1); ev.preventDefault(); }
  });

  function create(host, opts = {}) {
    opts3d = opts;
    const root = H("div", "gr-root");
    const head = H("div", "gr-head");
    const body = H("div", "gr-body");
    root.append(head, body);
    if (reducedMotion(opts)) root.classList.add("is-still");
    host.append(root);
    const els = [];
    const speechQ = []; // [{ text, step }]
    let speaking = false, step = 0, maxStep = 0, title = null, stopped = false, count = 0;
    const pending = new Map(); // step → [nodes]
    const instant = !!opts.instant;

    // ---------- Click to ask: a plain click on an element (or one of its parts) → "gr-ask" ----------
    // { id, t, part, label }: part is the clicked part's id or label (a node, bar, slice, organelle, row…) or null.
    root.addEventListener("click", (ev) => {
      if (ev.button !== 0 || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
      const target = ev.target instanceof Element ? ev.target : ev.target?.parentElement;
      const wrap = target?.closest(".gr-el");
      if (!wrap || !root.contains(wrap)) return;
      if (target.closest("button, input, select, textarea, a, label, iframe, .gr-slidenav")) return; // its own controls
      if (String(window.getSelection?.() ?? "").trim()) return; // selecting text, not asking
      const e = wrap.__el;
      const pe = target.closest("[data-part]");
      const part = pe && wrap.contains(pe) ? pe.getAttribute("data-part") : null;
      const label = (part != null ? pe.getAttribute("data-label") || part : null) ?? C.summary(e).slice(0, 160);
      target.dispatchEvent(new CustomEvent("gr-ask", { bubbles: true, detail: { id: wrap.dataset.id ?? wrap.dataset.gid, t: e.t, part, label } }));
    });

    // ---------- Slides: "slides": true on the scene groups top-level elements into steps ----------
    let deck = null;
    function makeDeck() {
      const nav = H("div", "gr-slidenav");
      const prev = T("button", "gr-slide-b", "◀"), next = T("button", "gr-slide-b", "▶"), pos = T("span", "gr-slide-n", "1/1");
      prev.type = next.type = "button";
      prev.setAttribute("aria-label", "Previous slide"); next.setAttribute("aria-label", "Next slide");
      pos.setAttribute("aria-live", "polite");
      nav.append(prev, pos, next);
      root.append(nav);
      root.classList.add("is-slides");
      root.tabIndex = -1;
      const d = {
        root, slides: [[]], cur: 0, touched: false,
        sync() {
          const n = d.slides.length;
          pos.textContent = `${d.cur + 1}/${n}`;
          prev.disabled = d.cur <= 0; next.disabled = d.cur >= n - 1;
          d.slides.forEach((list, i) => list.forEach((w) => { w.classList.toggle("is-offslide", i !== d.cur); }));
          for (const w of d.slides[d.cur] ?? []) build3d(w);
        },
        go(i, auto = false) {
          const n = d.slides.length, k = clamp(i, 0, n - 1);
          if (!auto) d.touched = true;
          if (k === d.cur) return;
          d.cur = k;
          d.sync();
          root.dispatchEvent(new CustomEvent("gr-slide", { bubbles: true, detail: { i: k, n } }));
          opts.onLayout?.();
        },
        add(wrap, e) {
          const last = d.slides[d.slides.length - 1];
          if ((e.slide || e.t === "title") && last.length) d.slides.push([]);
          const idx = d.slides.length - 1;
          d.slides[idx].push(wrap);
          wrap.dataset.slide = String(idx);
          d.sync();
          return idx !== d.cur;
        },
      };
      prev.addEventListener("click", () => d.go(d.cur - 1));
      next.addEventListener("click", () => d.go(d.cur + 1));
      root.addEventListener("keydown", (ev) => {
        if (ev.altKey || ev.ctrlKey || ev.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(ev.target?.tagName)) return;
        const k = ev.key === "ArrowRight" || ev.key === "PageDown" ? 1 : ev.key === "ArrowLeft" || ev.key === "PageUp" ? -1 : 0;
        if (!k) return;
        d.go(d.cur + k); ev.preventDefault(); ev.__grSlide = true;
      });
      activeDeck = d;
      return d;
    }

    // ---------- 3D on demand: built when it's actually on screen (its step, its slide) ----------
    function build3d(wrap) {
      if (!wrap.__build || wrap.classList.contains("is-wait") || wrap.classList.contains("is-offslide")) return;
      const make = wrap.__build; wrap.__build = null;
      opts3d = opts;
      let node;
      try { node = make(); } catch (err) { console.warn("[ghost-render] 3d", err); node = H("div", "gr-err", T("span", "", "Couldn't draw this 3D view.")); }
      if (node) wrap.replaceChildren(node);
      opts.onLayout?.();
    }

    let ended = false;
    function speakNext() {
      if (speaking || stopped) return;
      const s = speechQ.shift();
      if (!s) { if (ended) reveal(1e9); return; } // steps nobody spoke for: show them once speech is done
      if (s.step != null) reveal(s.step);
      speaking = true;
      const next = () => { speaking = false; speakNext(); };
      // Without a voice (muted, or none), steps still come one after another, at reading pace.
      if (!opts.speak?.()) { setTimeout(next, instant ? 0 : Math.min(2200, 500 + s.text.length * 18)); return; }
      opts.speak()(s.text, { onEnd: next });
    }
    function say(text, stepN) {
      if (!text) return;
      for (const sent of C.sentences(text)) { speechQ.push({ text: sent, step: stepN }); stepN = null; }
      speakNext();
    }
    function reveal(k) {
      step = Math.max(step, k);
      for (const [s, nodes] of pending) if (s <= step) { for (const n of nodes) show(n); pending.delete(s); }
    }
    function show(n) {
      n.classList.remove("is-wait"); n.classList.add("is-in");
      n.querySelector(".gr-arrwrap")?.__start?.();
      // A slide deck follows the voice: an element revealed by its sentence brings its slide up (until the user steps through by hand).
      if (deck && n.__spoken && !deck.touched && n.dataset.slide != null) deck.go(Number(n.dataset.slide), true);
      build3d(n);
      opts.onLayout?.();
    }

    function add(e) {
      if (!e || stopped) return null;
      els.push(e);
      if (e.t === "scene") {
        if (e.title && !title) { title = T("h3", "gr-title", e.title); head.append(title); }
        if (e.layout) root.dataset.layout = e.layout;
        if (e.theme && e.theme !== "auto") root.dataset.theme = e.theme;
        if (e.slides && !deck) deck = makeDeck();
        if (e.speech) say(e.speech, null);
        opts.onLayout?.();
        return null;
      }
      if (e.t === "say") { say(e.x, e.step ?? null); return null; }
      const make = K[e.t];
      if (!make || e.t === "mark") return null; // marks are drawn on the page by the host
      const gid = `gr${++count}`;
      // Revealed now, or when its step's sentence starts (its own `say`, or a later `say` line).
      const st = e.step ?? (e.say ? ++maxStep : null);
      if (e.step != null) maxStep = Math.max(maxStep, e.step);
      const waits = !(st == null || st <= step || instant);
      const wrap = H("section", `gr-el gr-k-${e.t.replace(/\W/g, "")}${e.w === "half" ? " is-half" : ""}${e.in ? ` in-${e.in}` : ""}`);
      wrap.dataset.t = e.t;
      wrap.dataset.gid = gid;
      wrap.__el = e;
      if (e.id) wrap.dataset.id = e.id;
      if (e.c) wrap.style.setProperty("--gr-accent", col(e.c));
      if (waits) wrap.classList.add("is-wait");
      const offSlide = deck ? deck.add(wrap, e) : false;
      body.append(wrap);
      let node;
      if (LAZY3D(e) && (waits || offSlide)) {
        // three.js only loads for a 3D view that's actually shown (its step has come, its slide is up).
        node = H("div", "gr-3d-wait", T("span", "", e.title ?? e.name ?? "3D view"));
        wrap.__build = () => make(e);
      } else {
        opts3d = opts;
        try { node = make(e); } catch (err) { console.warn("[ghost-render]", e.t, err); node = H("div", "gr-err", T("span", "", `Couldn't draw this ${e.t}.`)); }
      }
      if (!node) { wrap.remove(); if (deck) { for (const list of deck.slides) { const i = list.indexOf(wrap); if (i >= 0) list.splice(i, 1); } if (deck.slides.length > 1 && !deck.slides.at(-1).length) deck.slides.pop(); deck.sync(); } return null; }
      wrap.append(node);
      // A text alternative: readable elements speak for themselves; drawings get a summary of their data.
      if (!TEXTY.has(e.t)) {
        let sum = "";
        try { sum = C.summary(e); } catch { sum = e.t; }
        const svgs = node.querySelectorAll("svg.gr-svg");
        if (svgs.length) { svgs[0].setAttribute("aria-label", sum.slice(0, 600)); for (const x of [...svgs].slice(1)) x.setAttribute("aria-hidden", "true"); }
        else wrap.append(T("p", "gr-sr", sum.slice(0, 600)));
      }
      if (!waits) { if (e.say) say(e.say, null); requestAnimationFrame(() => show(wrap)); }
      else { wrap.__spoken = true; (pending.get(st) ?? pending.set(st, []).get(st)).push(wrap); if (e.say) say(e.say, st); }
      opts.onLayout?.();
      return wrap;
    }
    function end(stats) {
      ended = true;
      if (!speaking && !speechQ.length) reveal(1e9);
      root.dataset.done = "1";
      if (stats) root.dataset.stats = JSON.stringify({ valid: stats.valid, invalid: stats.invalid });
      opts.onLayout?.();
    }
    function clear() { stopped = true; speechQ.length = 0; if (activeDeck === deck) activeDeck = null; root.remove(); }
    function flushSteps() { reveal(1e9); }
    const slides = { go: (i) => deck?.go(i), get i() { return deck?.cur ?? 0; }, get n() { return deck?.slides.length ?? 0; } };
    return { add, end, reveal, clear, flushSteps, root, els, slides, get step() { return step; } };
  }

  window.GhostRender = { create, build3d, components: Object.keys(K), math, rich };
})();
