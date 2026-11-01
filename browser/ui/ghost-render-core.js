// Ghost Render core: the GRS scene language's schema, the streaming parser, the diagram layout
// engine and a safe expression parser. Pure logic, no DOM: the same file runs in the Show me page
// (a classic <script>, as window.GhostRenderCore) and in the main process / tests (imported for its
// side effect: globalThis.GhostRenderCore). Nothing here ever evaluates text from the model.
// The format is documented in docs/ghost-render.md; electron/ghost-render-ai.js builds the prompt.
(function (G) {
  "use strict";
  const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
  const num = (v) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  const fin = (v) => Number.isFinite(num(v));
  const str = (v, n) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").slice(0, n) : null);

  // ---------- The schema ----------
  // A tiny spec language per property: s:N string · n number · i:a:b integer · b bool · e:a|b enum
  // S:N:M string list · N:N number list · P:N:M pairs · c colour · id. Functions handle the rest.
  const COLORS = ["accent", "ember", "blue", "green", "amber", "violet", "pink", "teal", "gray", "red"];
  const COMMON = { id: "id", say: "s:300", step: "i:0:60", in: "e:fade|rise|pop|draw|none", c: "c", w: "e:full|half" };
  const pair = (n) => (v) => (Array.isArray(v) ? v.slice(0, n).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [str(p[0], 80) ?? "", str(p[1], 300) ?? ""]) : null);
  const items = (n, m) => (v) => (Array.isArray(v) ? v.slice(0, n).map((x) => (isObj(x) ? str(x.x ?? x.t ?? x.text ?? "", m) : str(x, m))).filter((x) => x != null && x !== "") : null);
  const nodeList = (v) => {
    if (!Array.isArray(v)) return null;
    const out = [], seen = new Set();
    for (const x of v.slice(0, 40)) {
      let id, l, c, s, sub;
      if (typeof x === "string") { const i = x.indexOf(":"); id = (i > 0 ? x.slice(0, i) : x).trim(); l = (i > 0 ? x.slice(i + 1) : x).trim(); }
      else if (Array.isArray(x)) { id = str(x[0], 40); l = str(x[1] ?? x[0], 80); c = x[2]; }
      else if (isObj(x)) { id = str(x.id ?? x.l, 40); l = str(x.l ?? x.label ?? x.id, 80); c = x.c; s = x.s; sub = str(x.sub ?? "", 80); }
      id = String(id ?? "").trim().slice(0, 40);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, l: String(l ?? id).slice(0, 80), ...(colour(c) ? { c: colour(c) } : {}), ...(["box", "round", "pill", "circle", "diamond", "db"].includes(s) ? { s } : {}), ...(sub ? { sub } : {}) });
    }
    return out;
  };
  // "a>b:label", "a<>b", "a-b" (no arrow), "a~>b" (dashed)
  const edgeList = (v) => {
    if (!Array.isArray(v)) return null;
    const out = [];
    for (const x of v.slice(0, 80)) {
      if (typeof x === "string") {
        const m = x.match(/^\s*([^<>~:\-]+?)\s*(<>|~>|->|>|-|<)\s*([^:]+?)\s*(?::\s*(.*))?$/);
        if (!m) continue;
        let [, a, op, b, l] = m;
        if (op === "<") [a, b, op] = [b, a, ">"];
        out.push({ a: a.slice(0, 40), b: b.slice(0, 40), ...(l ? { l: l.slice(0, 60) } : {}), ...(op === "<>" ? { both: true } : {}), ...(op === "-" ? { none: true } : {}), ...(op === "~>" ? { dash: true } : {}) });
      } else if (Array.isArray(x) && x.length >= 2) out.push({ a: String(x[0]).slice(0, 40), b: String(x[1]).slice(0, 40), ...(x[2] ? { l: String(x[2]).slice(0, 60) } : {}) });
      else if (isObj(x) && x.a != null && x.b != null) out.push({ a: String(x.a).slice(0, 40), b: String(x.b).slice(0, 40), ...(x.l ? { l: String(x.l).slice(0, 60) } : {}) });
    }
    return out;
  };
  const nums = (n) => (v) => (Array.isArray(v) ? v.slice(0, n).map(num).filter(Number.isFinite) : null);
  const vec = (n) => (v) => (Array.isArray(v) && v.length >= n && v.slice(0, n).every(fin) ? v.slice(0, n).map(num) : null);
  const series = (v) => (Array.isArray(v) ? v.slice(0, 6).filter(isObj).map((s) => ({ name: str(s.name ?? s.n ?? "", 40) ?? "", data: (Array.isArray(s.data ?? s.d) ? (s.data ?? s.d) : []).slice(0, 60).map((x) => (fin(x) ? num(x) : null)), ...(colour(s.c) ? { c: colour(s.c) } : {}) })).filter((s) => s.data.length) : null);
  const points = (v) => (Array.isArray(v) ? v.slice(0, 200).filter((p) => Array.isArray(p) && fin(p[0]) && fin(p[1])).map((p) => [num(p[0]), num(p[1]), ...(p[2] != null ? [String(p[2]).slice(0, 30)] : [])]) : null);
  const col = (v) => (isObj(v) ? { h: str(v.h ?? v.title ?? "", 60) ?? "", items: items(10, 160)(v.items ?? v.i) ?? [] } : Array.isArray(v) ? { h: "", items: items(10, 160)(v) ?? [] } : null);
  const ptsMap = (v) => {
    if (!isObj(v)) return null;
    const out = {};
    for (const [k, p] of Object.entries(v).slice(0, 16)) if (/^[A-Za-z][A-Za-z0-9']{0,3}$/.test(k) && Array.isArray(p) && fin(p[0]) && fin(p[1])) out[k] = [num(p[0]), num(p[1])];
    return Object.keys(out).length ? out : null;
  };
  const strMap = (n, m) => (v) => {
    if (!isObj(v)) return null;
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, n)) { const s = Array.isArray(x) ? items(8, m)(x) : str(x, m); if (s != null) out[String(k).slice(0, 12)] = s; }
    return out;
  };
  const anyList = (n, f) => (v) => (Array.isArray(v) ? v.slice(0, n).map(f).filter((x) => x != null) : null);
  const MAT = ["metal", "matte", "glass", "glow", "plastic", "chrome"];
  const PRIMS = ["box", "sphere", "cylinder", "cone", "torus", "capsule", "gear", "fan", "planet", "arrow", "label", "grid", "axes", "group", "plane", "ring", "tube"];
  const part = (x) => {
    if (!isObj(x)) return null;
    const p = String(x.p ?? x.prim ?? "").toLowerCase();
    if (!PRIMS.includes(p)) return null;
    const o = { p };
    const id = str(x.id ?? "", 30); if (id) o.id = id;
    const g = str(x.g ?? "", 30); if (g) o.g = g;
    for (const k of ["at", "r", "d"]) { const v3 = vec(3)(x[k]); if (v3) o[k] = v3; }
    if (fin(x.s)) o.s = Math.max(0.01, Math.min(50, num(x.s))); else { const s3 = vec(3)(x.s); if (s3) o.s = s3.map((v) => Math.max(0.01, Math.min(50, v))); }
    if (colour(x.c)) o.c = colour(x.c);
    if (MAT.includes(x.m)) o.m = x.m;
    if (fin(x.op)) o.op = Math.max(0.05, Math.min(1, num(x.op)));
    if (fin(x.n)) o.n = Math.max(3, Math.min(64, Math.round(num(x.n))));
    const l = str(x.l ?? "", 60); if (l) o.l = l;
    if (x.ring === true) o.ring = true;
    if (fin(x.step)) o.step = Math.max(0, Math.min(40, Math.round(num(x.step))));
    const path = Array.isArray(x.path) ? x.path.slice(0, 24).map(vec(3)).filter(Boolean) : null; if (path?.length >= 2) o.path = path;
    return o;
  };
  const arrStep = (x) => (isObj(x) ? { ...(nums(12)(x.hl) ? { hl: nums(12)(x.hl) } : {}), ...(vec(2)(x.sw) ? { sw: vec(2)(x.sw).map(Math.round) } : {}), ...(isObj(x.ptr) ? { ptr: strMap(4, 4)(x.ptr) } : {}),
    ...(str(x.x ?? "", 120) ? { x: str(x.x, 120) } : {}), ...(Array.isArray(x.set) ? { set: x.set.slice(0, 32).map((v) => str(v, 12)) } : {}) } : null);

  const SPEC = {
    scene: { title: "s:90", layout: "e:card|side|overlay|full", theme: "e:auto|dark|light", speech: "s:700", mode: "e:replace|add", anchor: "s:200" },
    say: { x: "s:300" },
    title: { x: "s:120", sub: "s:200" },
    text: { x: "s:1400" },
    bullets: { items: items(14, 240), ordered: "b" },
    callout: { x: "s:500", h: "s:60", tone: "e:info|tip|warn|key|ok" },
    kv: { items: pair(16) },
    steps: { items: items(10, 260), h: "s:60" },
    compare: { a: col, b: col, vs: "s:20" },
    timeline: { items: pair(14) },
    table: { head: items(8, 60), rows: anyList(24, items(8, 120)) },
    quote: { x: "s:500", by: "s:80" },
    code: { x: "s:5000", lang: "s:20", hl: nums(30), cap: "s:120" },
    math: { x: "s:500", cap: "s:160" },
    image: { src: "s:3000000", alt: "s:160", cap: "s:160" },
    graph: { n: nodeList, e: edgeList, layout: "e:lr|tb|cycle|tree|radial|layered|mind", flow: "b", h: "s:60" },
    venn: { sets: items(3, 40), items: strMap(8, 60) },
    seq: { actors: items(6, 30), m: anyList(24, (x) => (typeof x === "string" ? str(x, 160) : null)) },
    state: { n: nodeList, e: edgeList, start: "s:40", end: items(4, 40) },
    chart: { kind: "e:bar|hbar|line|area|pie|donut|scatter|hist", labels: items(40, 40), data: nums(200), series, pts: points, x: "s:50", y: "s:50", unit: "s:16", bins: "i:2:40", h: "s:60" },
    bigo: { fns: items(8, 12), hl: "s:12", n: "i:4:100" },
    plot: { fn: items(4, 160), x: vec(2), y: vec(2), pts: points, labels: items(4, 40), xl: "s:30", yl: "s:30", trace: "b" },
    numline: { r: vec(2), marks: anyList(16, (p) => (Array.isArray(p) && fin(p[0]) ? [num(p[0]), str(p[1] ?? "", 30) ?? ""] : fin(p) ? [num(p), ""] : null)),
      iv: anyList(4, (p) => (Array.isArray(p) && fin(p[0]) && fin(p[1]) ? [num(p[0]), num(p[1]), str(p[2] ?? "closed", 12)] : null)), step: "n" },
    geo: { p: ptsMap, s: items(16, 4), poly: items(4, 8), circ: anyList(4, (x) => (Array.isArray(x) && typeof x[0] === "string" && fin(x[1]) ? [x[0].slice(0, 4), num(x[1])] : null)), ang: items(6, 3), lbl: strMap(12, 30) },
    forces: { body: "s:30", f: anyList(8, (x) => (Array.isArray(x) && fin(x[0]) && fin(x[1]) ? [num(x[0]), Math.max(0, num(x[1])), str(x[2] ?? "", 30) ?? ""] : null)), ground: "b" },
    vec: { v: anyList(8, (x) => (Array.isArray(x) && fin(x[0]) && fin(x[1]) ? [num(x[0]), num(x[1]), str(x[2] ?? "", 20) ?? ""] : null)), sum: "b" },
    circuit: { parts: items(10, 30), flow: "b" },
    atom: { el: "s:3", z: "i:1:118", shells: nums(7), p: "i:0:200", n: "i:0:300" },
    molecule: { f: "s:24", atoms: items(30, 3), b: items(40, 8), "3d": "b", name: "s:60" },
    cell: { kind: "e:animal|plant|bacteria", hl: items(10, 30) },
    wave: { amp: "n", wl: "n", cycles: "n", kind: "e:transverse|longitudinal", lbl: "b", speed: "n" },
    element: { sym: "s:3", name: "s:30", z: "i:1:118", mass: "s:12", cat: "s:30" },
    stack: { frames: items(12, 80), hl: "i:0:20" },
    array: { items: anyList(32, (x) => str(x, 12)), hl: nums(32), ptr: strMap(4, 4), steps: anyList(24, arrStep), h: "s:60" },
    list: { items: anyList(14, (x) => str(x, 12)), dbl: "b", hl: nums(14) },
    bst: { items: anyList(31, (x) => (x == null ? "" : str(x, 8))), hl: anyList(31, (x) => str(x, 8)) },
    "3d": { parts: anyList(48, part), anim: items(8, 30), labels: anyList(16, (x) => (Array.isArray(x) && vec(3)(x[1]) ? [str(x[0], 40), vec(3)(x[1])] : null)), cam: vec(3), model: "s:120", h: "i:180:520", title: "s:90" },
    mark: { ref: "s:12", sel: "s:300", text: "s:120", box: vec(4), pt: vec(2), l: "s:60", st: "e:box|arrow|highlight|number|point" },
  };
  const ALIASES = { heading: "title", h: "title", p: "text", para: "text", list_: "bullets", ul: "bullets", note: "callout", keyvalue: "kv", facts: "kv", vs: "compare",
    flow: "graph", diagram: "graph", tree: "graph", hierarchy: "graph", mindmap: "graph", cycle: "graph", sm: "state", sequence: "seq", bar: "chart", pie: "chart", line: "chart",
    function: "plot", graphfn: "plot", "number-line": "numline", geometry: "geo", circuitry: "circuit", periodic: "element", callstack: "stack", linkedlist: "list",
    scene3d: "3d", three: "3d", annotate: "mark", highlight: "mark", meta: "scene" };
  const ALIAS_LAYOUT = { flow: "lr", tree: "tree", hierarchy: "tree", mindmap: "mind", cycle: "cycle" };
  const ALIAS_KIND = { bar: "bar", pie: "pie", line: "line" };
  const REQUIRED = { title: ["x"], text: ["x"], bullets: ["items"], callout: ["x"], kv: ["items"], steps: ["items"], compare: ["a", "b"], timeline: ["items"], table: ["rows"],
    quote: ["x"], code: ["x"], math: ["x"], image: ["src"], graph: ["n"], venn: ["sets"], seq: ["actors", "m"], state: ["n"], chart: [], bigo: [], plot: [], numline: ["r"],
    geo: ["p"], forces: ["f"], vec: ["v"], circuit: ["parts"], atom: [], molecule: [], cell: [], wave: [], element: ["sym"], stack: ["frames"], array: ["items"], list: ["items"],
    bst: ["items"], "3d": [], mark: [], say: ["x"], scene: [] };

  function colour(c) {
    if (typeof c !== "string") return null;
    const s = c.trim().toLowerCase();
    if (COLORS.includes(s)) return s;
    return /^#[0-9a-f]{3}([0-9a-f]{3})?$/.test(s) ? s : null;
  }

  function checkProp(spec, v) {
    if (typeof spec === "function") return spec(v);
    const [k, a, b] = spec.split(":");
    switch (k) {
      case "s": return str(v, +a || 200);
      case "n": return fin(v) ? Math.max(-1e9, Math.min(1e9, num(v))) : null;
      case "i": return fin(v) ? Math.max(+a, Math.min(+b, Math.round(num(v)))) : null;
      case "b": return v === true || v === "true" || v === 1 ? true : v === false || v === "false" || v === 0 ? false : null;
      case "e": return a.split("|").includes(String(v).toLowerCase()) ? String(v).toLowerCase() : null;
      case "c": return colour(v);
      case "id": { const s = str(v, 40); return s && /^[\w.\-]+$/.test(s) ? s : null; }
      default: return null;
    }
  }

  /** One GRS element → a clean copy with only known, safe properties, or { error } saying why not. */
  function validate(raw) {
    if (!isObj(raw)) return { error: "not an object" };
    let t = String(raw.t ?? raw.type ?? raw.kind ?? "").trim().toLowerCase();
    if (!t) return { error: "no type (t)" };
    const o0 = { ...raw };
    if (t === "list" && Array.isArray(raw.items) && raw.items.some((x) => typeof x === "string" && x.length > 12)) t = "bullets"; // a list of sentences: bullets
    if (ALIAS_LAYOUT[t] && !o0.layout) o0.layout = ALIAS_LAYOUT[t];
    if (ALIAS_KIND[t] && !o0.kind) o0.kind = ALIAS_KIND[t];
    if (t === "list_") t = "bullets";
    t = SPEC[t] ? t : ALIASES[t] ?? t;
    const spec = SPEC[t];
    if (!spec) return { error: `unknown type "${String(raw.t ?? raw.type).slice(0, 20)}"` };
    // Short forms: {"t":"text","x":…} also as "text"/"v"; bullets/steps as "i"; nodes/edges spelled out.
    if (o0.x == null) o0.x = o0.text ?? o0.v ?? o0.value ?? o0.tex;
    if (o0.items == null && o0.i != null) o0.items = o0.i;
    if (o0.n == null && o0.nodes != null) o0.n = o0.nodes;
    if (o0.e == null && o0.edges != null) o0.e = o0.edges;
    const out = { t };
    for (const [key, sp] of Object.entries({ ...COMMON, ...spec })) {
      if (o0[key] == null) continue;
      const v = checkProp(sp, o0[key]);
      if (v != null && !(Array.isArray(v) && !v.length && REQUIRED[t]?.includes(key))) out[key] = v;
    }
    for (const r of REQUIRED[t] ?? []) if (out[r] == null || out[r] === "") return { error: `${t}: missing "${r}"` };
    // Per-type sense checks.
    if (t === "image" && !/^data:image\/(png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(out.src)) return { error: "image: only data: PNG/JPEG/GIF/WebP" };
    if (t === "chart" && !out.data?.length && !out.series?.length && !out.pts?.length) return { error: "chart: no data" };
    if (t === "plot") {
      if (!out.fn?.length && !out.pts?.length) return { error: "plot: no fn or pts" };
      if (out.fn) { const ok = out.fn.filter((f) => compileExpr(f).ok); if (!ok.length && !out.pts?.length) return { error: "plot: no expression could be read" }; out.fn = ok; }
    }
    if (t === "mark" && !out.ref && !out.sel && !out.text && !out.box && !out.pt) return { error: "mark: no target" };
    if (t === "graph" || t === "state") {
      const ids = new Set(out.n.map((x) => x.id));
      out.e = (out.e ?? []).filter((e) => ids.has(e.a) && ids.has(e.b));
    }
    if (t === "3d" && !out.parts?.length && !out.model) return { error: "3d: no parts or model" };
    if (t === "molecule" && !out.f && !out.atoms?.length) return { error: "molecule: no formula or atoms" };
    if (t === "atom" && !out.el && !out.z && !out.shells?.length) return { error: "atom: no element" };
    if (t === "table" && !out.rows.length) return { error: "table: no rows" };
    return { el: out };
  }

  // ---------- The streaming parser ----------
  /**
   * Feeds model output in any chunks; calls onElement(el, raw) for every complete, valid top-level
   * JSON object the moment its closing brace arrives (JSON Lines, but also several per line, objects
   * across lines, a wrapping array or a code fence all work). Invalid ones are dropped and counted.
   */
  function createParser({ onElement, onInvalid } = {}) {
    let depth = 0, inStr = false, esc = false, buf = "", noise = "";
    const stats = { valid: 0, invalid: 0, chars: 0, errors: [] };
    function done(text) {
      let raw;
      try { raw = JSON.parse(text); } catch (e) { stats.invalid++; stats.errors.push("bad JSON"); onInvalid?.("bad JSON", text); return; }
      const r = validate(raw);
      if (r.error) { stats.invalid++; if (stats.errors.length < 20) stats.errors.push(r.error); onInvalid?.(r.error, text); return; }
      stats.valid++;
      onElement?.(r.el, raw);
    }
    function push(chunk) {
      const s = String(chunk ?? "");
      stats.chars += s.length;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (depth === 0) {
          if (ch === "{") { depth = 1; buf = "{"; inStr = false; esc = false; }
          else if (!/[\s,\[\]`]/.test(ch)) noise += ch;
          continue;
        }
        buf += ch;
        if (buf.length > 3_200_000) { depth = 0; buf = ""; stats.invalid++; continue; } // runaway
        if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
        if (ch === '"') inStr = true;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) { const t = buf; buf = ""; done(t); }
        // A new element starting a line while the last one never closed: drop the broken one.
        else if (ch === ":" && depth >= 2 && /\n[ \t]*\{"t":$/.test(buf)) { stats.invalid++; if (stats.errors.length < 20) stats.errors.push("unclosed line"); buf = '{"t":'; depth = 1; }
      }
    }
    function end() {
      if (depth > 0 && buf.trim()) { // the stream stopped mid-object: try to close it
        let fixed = buf + (inStr ? '"' : "");
        for (let k = 0; k < depth; k++) fixed += "}";
        try { JSON.parse(fixed); done(fixed); } catch { stats.invalid++; stats.errors.push("cut off"); }
      }
      depth = 0; buf = "";
      stats.noise = noise.replace(/json|jsonl|grs/gi, "").trim().length;
      return stats;
    }
    return { push, end, stats };
  }

  /** All valid elements in a whole text (or an array of objects): → { els, stats } */
  function parseAll(input) {
    const els = [];
    if (Array.isArray(input)) {
      const stats = { valid: 0, invalid: 0, errors: [] };
      for (const x of input) { const r = validate(x); if (r.el) { els.push(r.el); stats.valid++; } else { stats.invalid++; stats.errors.push(r.error); } }
      return { els, stats };
    }
    const p = createParser({ onElement: (e) => els.push(e) });
    p.push(String(input ?? ""));
    return { els, stats: p.end() };
  }

  // ---------- Safe expressions (function plots): a small recursive-descent parser, no eval ----------
  const FUNCS = { sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan, sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
    sqrt: Math.sqrt, abs: Math.abs, ln: Math.log, log: Math.log10, log2: Math.log2, exp: Math.exp, floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
    min: Math.min, max: Math.max, pow: Math.pow, sec: (x) => 1 / Math.cos(x), csc: (x) => 1 / Math.sin(x), cot: (x) => 1 / Math.tan(x) };
  const CONSTS = { pi: Math.PI, "π": Math.PI, e: Math.E, tau: Math.PI * 2 };
  const VARS = new Set(["x", "t", "n"]);
  /** "2x^2 - sin(x)/3" → { ok, f(x), error }. Only numbers, x/t/n, + - * / ^ ( ), and the functions above. */
  function compileExpr(src) {
    let s = String(src ?? "").trim();
    if (s.length > 200) return { ok: false, error: "too long" };
    s = s.replace(/^\s*(?:y|f\s*\(\s*x\s*\))\s*=\s*/i, "").replace(/\*\*/g, "^").replace(/·|×/g, "*").replace(/−/g, "-").replace(/²/g, "^2").replace(/³/g, "^3");
    const toks = [];
    const re = /\s*(?:(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+)|([A-Za-zπ]+)|([-+*/^(),|]))/y;
    let i = 0;
    while (i < s.length) {
      re.lastIndex = i;
      const m = re.exec(s);
      if (!m || m.index !== i || m[0].length === 0) { if (/^\s+$/.test(s.slice(i))) break; return { ok: false, error: `can't read "${s.slice(i, i + 8)}"` }; }
      i = re.lastIndex;
      if (m[1] != null) toks.push({ k: "n", v: parseFloat(m[1]) });
      else if (m[2] != null) {
        const w = m[2].toLowerCase();
        // Split runs like "xsin" or "2pix" into known words; anything else is rejected.
        let j = 0;
        while (j < w.length) {
          const f = Object.keys(FUNCS).sort((a, b) => b.length - a.length).find((k) => w.startsWith(k, j));
          const c = Object.keys(CONSTS).sort((a, b) => b.length - a.length).find((k) => w.startsWith(k, j));
          if (f) { toks.push({ k: "f", v: f }); j += f.length; }
          else if (c) { toks.push({ k: "n", v: CONSTS[c] }); j += c.length; }
          else if (VARS.has(w[j])) { toks.push({ k: "v", v: w[j] }); j++; }
          else return { ok: false, error: `unknown name "${m[2]}"` };
        }
      } else toks.push({ k: "o", v: m[3] });
    }
    if (!toks.length) return { ok: false, error: "empty" };
    // Implicit multiplication: 2x, 2(x), x(x+1), )(, 3sin(x)
    const t2 = [];
    for (const t of toks) {
      const p = t2[t2.length - 1];
      if (p && (p.k === "n" || p.k === "v" || (p.k === "o" && p.v === ")")) && (t.k === "n" || t.k === "v" || t.k === "f" || (t.k === "o" && t.v === "("))) t2.push({ k: "o", v: "*" });
      t2.push(t);
    }
    let pos = 0, depth = 0;
    const peek = () => t2[pos], take = () => t2[pos++];
    const fail = (m) => { throw new Error(m); };
    function expr() { let a = term(); while (peek()?.k === "o" && (peek().v === "+" || peek().v === "-")) { const op = take().v, b = term(); a = { op, a, b }; } return a; }
    function term() { let a = unary(); while (peek()?.k === "o" && (peek().v === "*" || peek().v === "/")) { const op = take().v, b = unary(); a = { op, a, b }; } return a; }
    function unary() { if (peek()?.k === "o" && (peek().v === "-" || peek().v === "+")) { const op = take().v; const a = unary(); return op === "-" ? { op: "neg", a } : a; } return power(); }
    function power() { const a = atom(); if (peek()?.k === "o" && peek().v === "^") { take(); const b = unary(); return { op: "^", a, b }; } return a; }
    function atom() {
      if (++depth > 60) fail("too deep");
      const t = take();
      if (!t) fail("ends early");
      let r;
      if (t.k === "n") r = { n: t.v };
      else if (t.k === "v") r = { v: t.v };
      else if (t.k === "f") {
        const args = [];
        if (peek()?.v === "(") { take(); args.push(expr()); while (peek()?.v === ",") { take(); args.push(expr()); } if (take()?.v !== ")") fail("missing )"); }
        else args.push(power());
        r = { f: t.v, args };
      } else if (t.v === "(") { r = expr(); if (take()?.v !== ")") fail("missing )"); }
      else if (t.v === "|") { r = { f: "abs", args: [expr()] }; if (take()?.v !== "|") fail("missing |"); }
      else fail(`unexpected "${t.v}"`);
      depth--;
      return r;
    }
    let ast;
    try { ast = expr(); if (pos < t2.length) fail(`unexpected "${t2[pos].v}"`); } catch (e) { return { ok: false, error: e.message }; }
    const ev = (n, env) => {
      if (n.n != null) return n.n;
      if (n.v) return env[n.v] ?? 0;
      if (n.f) return FUNCS[n.f](...n.args.map((a) => ev(a, env)));
      const a = ev(n.a, env);
      switch (n.op) {
        case "neg": return -a;
        case "+": return a + ev(n.b, env); case "-": return a - ev(n.b, env);
        case "*": return a * ev(n.b, env); case "/": return a / ev(n.b, env);
        case "^": return Math.pow(a, ev(n.b, env));
      }
      return NaN;
    };
    return { ok: true, f: (x) => ev(ast, { x, t: x, n: x }), ast };
  }

  // ---------- The layout engine (graphs, flows, trees, cycles, radial mind maps) ----------
  const textW = (s, px = 13) => { let w = 0; for (const ch of String(s)) w += /[ilj.,:;|!'1]/.test(ch) ? px * 0.3 : /[mwMW@]/.test(ch) ? px * 0.85 : /[A-Z0-9]/.test(ch) ? px * 0.64 : px * 0.54; return w; };
  /** A node's box: wraps to two lines past ~150px. */
  function nodeSize(n) {
    const tw = textW(n.l), lines = tw > 150 ? 2 : 1;
    const w = Math.round(Math.max(64, Math.min(176, (lines > 1 ? Math.min(150, tw / 1.7) : tw) + 30)));
    const h = (lines > 1 ? 50 : 36) + (n.sub ? 14 : 0);
    return n.s === "circle" ? { w: Math.max(w, h + 10), h: Math.max(w, h + 10) } : n.s === "diamond" ? { w: w + 26, h: h + 18 } : { w, h };
  }
  /**
   * layoutGraph(nodes, edges, { layout }) → { nodes: [{ id, x, y, w, h }] (x, y = centre), width, height, layout }
   * lr / tb / layered: ranks by longest path, barycentre ordering · tree: parents centred over children
   * cycle: a ring · radial / mind: rings around the first node. Boxes never overlap.
   */
  function layoutGraph(nodes, edges = [], { layout = "lr", gapX = 56, gapY = 26 } = {}) {
    const N = nodes.map((n) => ({ ...n, ...nodeSize(n) }));
    const byId = new Map(N.map((n) => [n.id, n]));
    const E = edges.filter((e) => byId.has(e.a) && byId.has(e.b) && e.a !== e.b);
    const out = new Map(N.map((n) => [n.id, []])), inc = new Map(N.map((n) => [n.id, []]));
    for (const e of E) { out.get(e.a).push(e.b); inc.get(e.b).push(e.a); }
    let L = layout === "layered" ? "tb" : layout;
    if (L === "mind") L = "radial";
    if (!N.length) return { nodes: [], width: 0, height: 0, layout: L };
    if (L === "cycle") {
      const per = N.reduce((s, n) => s + Math.hypot(n.w, n.h) + 18, 0);
      const r = Math.max(N.length === 1 ? 0 : 70, per / (2 * Math.PI));
      N.forEach((n, i) => { const a = -Math.PI / 2 + (i / N.length) * Math.PI * 2; n.x = Math.cos(a) * r * 1.25; n.y = Math.sin(a) * r; });
      return finish(N, L, () => N.forEach((n) => { n.x *= 1.12; n.y *= 1.12; }));
    }
    if (L === "radial") {
      const root = N.reduce((b, n) => ((out.get(n.id).length + inc.get(n.id).length) > (out.get(b.id).length + inc.get(b.id).length) ? n : b), N[0]);
      const rootNode = layout === "mind" || layout === "radial" ? N[0] : root;
      const adj = new Map(N.map((n) => [n.id, [...out.get(n.id), ...inc.get(n.id)]]));
      const kids = new Map(), depth = new Map([[rootNode.id, 0]]), order = [rootNode.id];
      for (let qi = 0; qi < order.length; qi++) { const id = order[qi]; kids.set(id, []); for (const k of adj.get(id)) if (!depth.has(k)) { depth.set(k, depth.get(id) + 1); kids.get(id).push(k); order.push(k); } }
      for (const n of N) if (!depth.has(n.id)) { depth.set(n.id, 1); kids.get(rootNode.id).push(n.id); kids.set(n.id, []); } // unconnected: around the root
      const leaves = (id) => (kids.get(id).length ? kids.get(id).reduce((s, k) => s + leaves(k), 0) : 1);
      let R = 96;
      const place = () => {
        const visit = (id, a0, a1) => {
          const d = depth.get(id), n = byId.get(id), mid = (a0 + a1) / 2;
          n.x = d ? Math.cos(mid) * R * d * 1.35 : 0; n.y = d ? Math.sin(mid) * R * d : 0;
          let a = a0; const tot = leaves(id);
          for (const k of kids.get(id)) { const span = (a1 - a0) * (leaves(k) / tot); visit(k, a, a + span); a += span; }
        };
        visit(rootNode.id, -Math.PI / 2, Math.PI * 1.5);
      };
      for (let tries = 0; tries < 8; tries++) { place(); if (!overlaps(N, 12)) break; R *= 1.22; }
      return finish(N, L);
    }
    // Ranked layouts: lr, tb, tree.
    const horiz = L === "lr";
    const rank = new Map();
    // Break cycles: a DFS from the sources, ignoring back edges.
    const state = new Map(), back = new Set();
    const dfs = (id) => { state.set(id, 1); for (const k of out.get(id)) { if (state.get(k) === 1) back.add(`${id}>${k}`); else if (!state.get(k)) dfs(k); } state.set(id, 2); };
    for (const n of N) if (!inc.get(n.id).length && !state.get(n.id)) dfs(n.id);
    for (const n of N) if (!state.get(n.id)) dfs(n.id);
    const fwd = E.filter((e) => !back.has(`${e.a}>${e.b}`));
    const parentsOf = (id) => fwd.filter((e) => e.b === id).map((e) => e.a);
    const memo = new Map();
    const rk = (id, seen = new Set()) => { if (memo.has(id)) return memo.get(id); if (seen.has(id)) return 0; seen.add(id); const ps = parentsOf(id); const r = ps.length ? Math.max(...ps.map((p) => rk(p, seen) + 1)) : 0; memo.set(id, r); return r; };
    for (const n of N) rank.set(n.id, rk(n.id));
    if (L === "tree") {
      // Each node's first parent is its tree parent; subtree widths decide the spacing.
      const parent = new Map(), kids = new Map(N.map((n) => [n.id, []]));
      for (const n of N) { const p = parentsOf(n.id)[0]; if (p != null) { parent.set(n.id, p); kids.get(p).push(n.id); } }
      for (const n of N) if (parent.has(n.id)) rank.set(n.id, rank.get(parent.get(n.id)) + 1);
      const roots = N.filter((n) => !parent.has(n.id));
      const width = new Map();
      const sw = (id) => { const ks = kids.get(id); const own = byId.get(id).w; const w = ks.length ? Math.max(own, ks.reduce((s, k) => s + sw(k), 0) + gapX * 0.5 * (ks.length - 1)) : own; width.set(id, w); return w; };
      const rowH = Math.max(...N.map((n) => n.h)) + 54;
      const put = (id, x0) => { const n = byId.get(id), w = width.get(id); n.x = x0 + w / 2; n.y = rank.get(id) * rowH; let x = x0 + (w - (kids.get(id).reduce((s, k) => s + width.get(k), 0) + gapX * 0.5 * Math.max(0, kids.get(id).length - 1))) / 2; for (const k of kids.get(id)) { put(k, x); x += width.get(k) + gapX * 0.5; } };
      let x = 0;
      for (const r of roots) { sw(r.id); put(r.id, x); x += width.get(r.id) + gapX; }
      return finish(N, L);
    }
    const ranks = [];
    for (const n of N) (ranks[rank.get(n.id)] ??= []).push(n);
    for (let i = 0; i < ranks.length; i++) ranks[i] ??= [];
    const posIn = () => { const m = new Map(); ranks.forEach((r) => r.forEach((n, i) => m.set(n.id, i))); return m; };
    for (let sweep = 0; sweep < 4; sweep++) {
      const p = posIn();
      const list = sweep % 2 ? ranks.slice().reverse() : ranks;
      for (const r of list) {
        for (const n of r) {
          const nb = sweep % 2 ? out.get(n.id) : inc.get(n.id);
          n._b = nb.length ? nb.reduce((s, k) => s + p.get(k), 0) / nb.length : p.get(n.id);
        }
        r.sort((a, b) => a._b - b._b);
      }
    }
    // Place: ranks along the main axis, nodes stacked across it, each rank centred.
    let main = 0;
    const across = (n) => (horiz ? n.h : n.w), along = (n) => (horiz ? n.w : n.h);
    const span = ranks.map((r) => r.reduce((s, n) => s + across(n), 0) + (horiz ? gapY : gapX * 0.45) * Math.max(0, r.length - 1));
    const maxSpan = Math.max(...span);
    ranks.forEach((r, i) => {
      const thick = Math.max(0, ...r.map(along));
      let c = (maxSpan - span[i]) / 2;
      for (const n of r) {
        const a = main + thick / 2, b = c + across(n) / 2;
        if (horiz) { n.x = a; n.y = b; } else { n.x = b; n.y = a; }
        c += across(n) + (horiz ? gapY : gapX * 0.45);
      }
      main += thick + (horiz ? gapX : gapY + 30);
    });
    return finish(N, L);
  }
  function overlaps(N, pad = 0) {
    for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) {
      const a = N[i], b = N[j];
      if (Math.abs(a.x - b.x) * 2 < a.w + b.w + pad && Math.abs(a.y - b.y) * 2 < a.h + b.h + pad) return true;
    }
    return false;
  }
  function finish(N, layout, grow) {
    for (let k = 0; k < 10 && overlaps(N, 6); k++) { if (grow) grow(); else N.forEach((n) => { n.x *= 1.15; n.y *= 1.15; }); }
    const x0 = Math.min(...N.map((n) => n.x - n.w / 2)), y0 = Math.min(...N.map((n) => n.y - n.h / 2));
    const x1 = Math.max(...N.map((n) => n.x + n.w / 2)), y1 = Math.max(...N.map((n) => n.y + n.h / 2));
    const P = 14;
    for (const n of N) { n.x = Math.round(n.x - x0 + P); n.y = Math.round(n.y - y0 + P); }
    return { nodes: N.map(({ _b, ...n }) => n), width: Math.round(x1 - x0 + P * 2), height: Math.round(y1 - y0 + P * 2), layout };
  }

  // ---------- Chemistry helpers (molecule) ----------
  const VALENCE = { H: 1, C: 4, N: 3, O: 2, S: 2, P: 3, F: 1, Cl: 1, Br: 1, I: 1, B: 3, Si: 4, Na: 1, K: 1, Mg: 2, Ca: 2 };
  const PRESETS = {
    H2O: [["O", "H", "H"], ["0-1", "0-2"]], CO2: [["C", "O", "O"], ["0=1", "0=2"]], CH4: [["C", "H", "H", "H", "H"], ["0-1", "0-2", "0-3", "0-4"]],
    NH3: [["N", "H", "H", "H"], ["0-1", "0-2", "0-3"]], O2: [["O", "O"], ["0=1"]], N2: [["N", "N"], ["0#1"]], H2: [["H", "H"], ["0-1"]], HCL: [["Cl", "H"], ["0-1"]],
    NACL: [["Na", "Cl"], ["0-1"]], C2H6: [["C", "C", "H", "H", "H", "H", "H", "H"], ["0-1", "0-2", "0-3", "0-4", "1-5", "1-6", "1-7"]],
    C2H4: [["C", "C", "H", "H", "H", "H"], ["0=1", "0-2", "0-3", "1-4", "1-5"]], C2H5OH: [["C", "C", "O", "H", "H", "H", "H", "H", "H"], ["0-1", "1-2", "2-3", "0-4", "0-5", "0-6", "1-7", "1-8"]],
    C6H6: [["C", "C", "C", "C", "C", "C", "H", "H", "H", "H", "H", "H"], ["0=1", "1-2", "2=3", "3-4", "4=5", "5-0", "0-6", "1-7", "2-8", "3-9", "4-10", "5-11"]],
    C6H12O6: null, H2O2: [["O", "O", "H", "H"], ["0-1", "0-2", "1-3"]], CO: [["C", "O"], ["0#1"]], SO2: [["S", "O", "O"], ["0=1", "0=2"]],
  };
  PRESETS.ETHANOL = PRESETS.C2H5OH; PRESETS.WATER = PRESETS.H2O; PRESETS.METHANE = PRESETS.CH4; PRESETS.AMMONIA = PRESETS.NH3; PRESETS.BENZENE = PRESETS.C6H6;
  /** A formula or atom list → { atoms: ["O","H",…], bonds: [[i, j, order]] } (bonds guessed by valence when not given). */
  function molecule({ f, atoms, b } = {}) {
    let A = atoms?.length ? atoms.map((a) => String(a).replace(/[^A-Za-z]/g, "").slice(0, 2)).filter(Boolean) : null, B = b ?? null;
    const key = String(f ?? "").replace(/\s+/g, "").toUpperCase();
    if (!A && PRESETS[key]) [A, B] = PRESETS[key];
    if (!A && f) {
      A = [];
      for (const m of String(f).matchAll(/([A-Z][a-z]?)(\d*)/g)) for (let i = 0; i < Math.min(30, +(m[2] || 1)); i++) if (A.length < 30) A.push(m[1]);
    }
    A = (A ?? []).map((a) => a[0].toUpperCase() + a.slice(1).toLowerCase());
    let bonds = [];
    if (B?.length) {
      for (const s of B) { const m = String(s).match(/^(\d+)\s*([-=#])\s*(\d+)$/); if (m && +m[1] < A.length && +m[3] < A.length && m[1] !== m[3]) bonds.push([+m[1], +m[3], m[2] === "=" ? 2 : m[2] === "#" ? 3 : 1]); }
    } else {
      // Heavy atoms in a chain, then hydrogens (and halogens) on whatever still has room.
      const heavy = A.map((a, i) => [a, i]).filter(([a]) => a !== "H" && (VALENCE[a] ?? 2) > 1).map(([, i]) => i);
      const room = A.map((a) => VALENCE[a] ?? 2);
      for (let k = 1; k < heavy.length; k++) { bonds.push([heavy[k - 1], heavy[k], 1]); room[heavy[k - 1]]--; room[heavy[k]]--; }
      for (let i = 0; i < A.length; i++) {
        if (heavy.includes(i)) continue;
        const host = heavy.find((h) => room[h] > 0) ?? heavy[0] ?? (i ? 0 : null);
        if (host != null && host !== i) { bonds.push([host, i, 1]); room[host]--; room[i]--; }
      }
    }
    return { atoms: A, bonds };
  }
  /** Positions for a molecule's atoms: a small deterministic force layout, 2D or 3D. → [[x,y,z]] */
  function moleculeLayout(atoms0, bonds0, dims = 2) {
    const real = atoms0.length;
    const atoms = atoms0.slice(), bonds = bonds0.map((b) => b.slice());
    const P = atoms.map((_, i) => { const a = i * 2.399963; const r = 0.6 + Math.sqrt(i) * 0.7; return [Math.cos(a) * r, Math.sin(a) * r, dims === 3 ? ((i % 3) - 1) * 0.6 : 0]; });
    // Lone pairs as invisible atoms, so water and ammonia come out bent, not straight.
    const LONE = { O: 2, N: 1, S: 2 };
    for (let i = 0; i < real; i++) {
      const deg = bonds.filter(([a, b]) => a === i || b === i).length;
      const lp = deg && deg < 4 && deg + (LONE[atoms[i]] ?? 0) <= 4 && !bonds.some(([a, b, o]) => (a === i || b === i) && o > 1) ? LONE[atoms[i]] ?? 0 : 0;
      for (let k = 0; k < lp; k++) { atoms.push("_"); bonds.push([i, atoms.length - 1, 0]); P.push([P[i][0] + Math.cos(k * 2.1 + i) * 0.5, P[i][1] + Math.sin(k * 2.1 + i) * 0.5, dims === 3 ? (k ? 0.4 : -0.4) : 0]); }
    }
    const n = atoms.length;
    const len = (i, j) => (atoms[i] === "_" || atoms[j] === "_" ? 0.6 : atoms[i] === "H" || atoms[j] === "H" ? 0.75 : 1.15);
    for (let it = 0; it < 420; it++) {
      const F = P.map(() => [0, 0, 0]);
      for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        const d = [0, 1, 2].map((k) => P[i][k] - P[j][k]); const r2 = Math.max(0.01, d[0] ** 2 + d[1] ** 2 + d[2] ** 2), r = Math.sqrt(r2);
        const f = 0.18 / r2;
        for (let k = 0; k < 3; k++) { F[i][k] += (d[k] / r) * f; F[j][k] -= (d[k] / r) * f; }
      }
      for (const [i, j] of bonds) {
        const d = [0, 1, 2].map((k) => P[j][k] - P[i][k]); const r = Math.max(0.01, Math.hypot(...d)), f = (r - len(i, j)) * 0.4;
        for (let k = 0; k < 3; k++) { F[i][k] += (d[k] / r) * f; F[j][k] -= (d[k] / r) * f; }
      }
      const step = 0.5 * (1 - it / 460);
      for (let i = 0; i < n; i++) for (let k = 0; k < dims; k++) P[i][k] += Math.max(-0.3, Math.min(0.3, F[i][k])) * step;
    }
    const Q = P.slice(0, real);
    const c = [0, 1, 2].map((k) => Q.reduce((s, p) => s + p[k], 0) / Math.max(1, real));
    return Q.map((p) => p.map((v, k) => +(v - c[k]).toFixed(3)));
  }

  /** Rough token count (≈ 3.6 characters a token for JSON-ish text; good enough for the debug line). */
  const estimateTokens = (s) => Math.ceil(String(s ?? "").length / 3.6);

  /** Splits speech into sentences (for speaking one at a time as elements arrive). */
  const sentences = (s) => String(s ?? "").replace(/\s+/g, " ").trim().match(/[^.!?…]+(?:[.!?…]+["')\]]*|$)\s*/g)?.map((x) => x.trim()).filter(Boolean) ?? [];

  /** Turns a parsed element list back into compact JSON Lines (for logs, tests and the "describe" line). */
  const toJsonl = (els) => els.map((e) => JSON.stringify(e)).join("\n");

  /** What a scene shows, in a few words (the next turn's "on screen now"). */
  function describe(els) {
    const bits = [];
    for (const e of els) {
      if (e.t === "scene") { if (e.title) bits.push(`visual "${e.title}"`); continue; }
      if (e.t === "say") continue;
      const label = e.x ? `"${String(e.x).slice(0, 40)}"` : e.title ? `"${e.title}"` : e.h ? `"${e.h}"` : e.items ? `(${e.items.length})` : e.n ? `(${e.n.map((n) => n.l).slice(0, 5).join(", ")})` : e.kind ?? "";
      bits.push(`${e.t}${e.kind && e.t === "chart" ? ` ${e.kind}` : ""} ${label}`.trim());
    }
    return bits.slice(0, 12).join(", ");
  }

  const TYPES = Object.keys(SPEC).filter((t) => t !== "scene" && t !== "say");
  G.GhostRenderCore = { SPEC, TYPES, ALIASES, COLORS, PRIMS, validate, createParser, parseAll, compileExpr, layoutGraph, nodeSize, overlaps, textW, molecule, moleculeLayout,
    estimateTokens, sentences, toJsonl, describe, colour };
})(typeof globalThis !== "undefined" ? globalThis : window);
