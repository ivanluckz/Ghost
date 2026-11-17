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
  // beats: the element builds part by part as each sentence is spoken. Each beat is "sentence" (the next
  // part in order), [part, sentence] or {part|p|to, say|x}; part is a node id, an item's number (1…) or its
  // key / "when". Kept as [[part, sentence]] ("" = the next part in order).
  const beatList = (v) => {
    if (!Array.isArray(v)) return null;
    const out = [];
    for (const b of v.slice(0, 12)) {
      let p = "", x = null;
      if (typeof b === "string") x = b;
      else if (Array.isArray(b)) { if (b.length >= 2) { p = b[0]; x = b[1]; } else x = b[0]; }
      else if (isObj(b)) { p = b.part ?? b.p ?? b.to ?? b.id ?? ""; x = b.say ?? b.x ?? b.text ?? null; }
      x = str(x, 200)?.trim();
      if (!x) continue;
      out.push([str(p, 40)?.trim() ?? "", x]);
    }
    return out.length ? out : null;
  };
  const COMMON = { id: "id", say: "s:300", step: "i:0:60", in: "e:fade|rise|pop|draw|none", c: "c", w: "e:full|half", slide: "b", beats: beatList, real: "b" };
  // kv and timeline rows. The documented shape is [[key, value]]; models also send {"key": "value"},
  // ["key: value"] and [{k, v}] / [{when, what}], and dropping the whole element for that is a waste.
  const PAIR_K = ["k", "key", "when", "date", "year", "time", "label", "name", "h", "term"], PAIR_V = ["v", "value", "what", "event", "x", "text", "desc", "description", "def"];
  const pairOf = (p) => {
    if (Array.isArray(p)) return p.length >= 2 ? [p[0], p[1]] : null;
    if (typeof p === "string") { const m = p.match(/^\s*(.{1,80}?)(?::\s+|\s+[–—-]\s+)(.+)$/) ?? p.match(/^\s*([^:]{1,80}?):(?!\/\/|\d)(.+)$/); return m ? [m[1], m[2]] : null; } // "10:30 – Lunch" keeps its time
    if (!isObj(p)) return null;
    const k = PAIR_K.find((x) => p[x] != null), val = PAIR_V.find((x) => p[x] != null && x !== k);
    if (k && val) return [p[k], p[val]];
    const vs = Object.values(p);
    return vs.length >= 2 ? [vs[0], vs[1]] : null;
  };
  const pair = (n) => (v) => {
    const list = Array.isArray(v) ? v : isObj(v) ? Object.entries(v) : null;
    return list ? list.slice(0, n).map(pairOf).filter(Boolean).map((p) => [str(p[0], 80) ?? "", str(p[1], 300) ?? ""]) : null;
  };
  // A table row keeps its empty cells: dropping them would slide the rest of the row one column left.
  const tableRow = (r) => (Array.isArray(r) ? r.slice(0, 8).map((c) => str(isObj(c) ? c.x ?? c.text ?? "" : c ?? "", 120) ?? "") : null);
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
  // "a>b:label", "a<>b", "a-b" (no arrow), "a~>b" (dashed). Mermaid habits read the same way:
  // "a --> b", "a -.-> b", "a -- b", "a <-> b", "a → b". Longest operators first.
  const EDGE_OPS = [["<-->", "both"], ["<->", "both"], ["<=>", "both"], ["<>", "both"], ["↔", "both"], ["-.->", "dash"], ["..>", "dash"], ["~>", "dash"], ["-->", ""], ["==>", ""], ["=>", ""], ["->", ""], ["→", ""],
    ["<--", "rev"], ["<-", "rev"], ["←", "rev"], ["---", "none"], ["--", "none"], [">", ""], ["<", "rev"], ["—", "none"], ["–", "none"], ["-", "none"]];
  /**
   * One "a>b:label" string → { a, b, kind, l } or null. With the node list, the split that names two
   * real nodes wins, so ids with a hyphen ("co2-in>leaf") and edges written with labels instead of ids
   * ("Sunlight>Leaf") still connect.
   */
  function edgeOf(x, find) {
    const ci = x.indexOf(":");
    const head = ci >= 0 ? x.slice(0, ci) : x, l = ci >= 0 ? x.slice(ci + 1).trim() : "";
    let first = null, strong = null;
    for (let i = 1; i < head.length; i++) {
      const op = EDGE_OPS.find(([o]) => head.startsWith(o, i));
      if (!op) continue;
      const a = head.slice(0, i).trim(), b = head.slice(i + op[0].length).trim();
      if (a && b) {
        const c = { a, b, kind: op[1], l };
        if (find && find(a) != null && find(b) != null) return c;
        first ??= c;
        if (!strong && op[0] !== "-" && op[0] !== "--") strong = c;
      }
      i += op[0].length - 1;
    }
    return strong ?? first;
  }
  function edgeList(v, nodes) {
    if (!Array.isArray(v)) return null;
    const ids = new Set((nodes ?? []).map((n) => n.id)), byLabel = new Map((nodes ?? []).map((n) => [String(n.l).trim().toLowerCase(), n.id]));
    const find = nodes ? (name) => (ids.has(name) ? name : byLabel.get(String(name).trim().toLowerCase()) ?? null) : null;
    const end = (name) => String(find?.(name) ?? name).slice(0, 40);
    const out = [];
    for (const x of v.slice(0, 80)) {
      let c = null;
      if (typeof x === "string") c = edgeOf(x, find);
      else if (Array.isArray(x) && x.length >= 2) c = { a: String(x[0]), b: String(x[1]), kind: "", l: x[2] ? String(x[2]) : "" };
      else if (isObj(x)) { const a = x.a ?? x.from ?? x.source ?? x.s, b = x.b ?? x.to ?? x.target ?? x.t; if (a != null && b != null) c = { a: String(a), b: String(b), kind: x.both ? "both" : x.dash ? "dash" : x.none ? "none" : "", l: str(x.l ?? x.label ?? "", 60) ?? "" }; }
      if (!c) continue;
      if (c.kind === "rev") [c.a, c.b, c.kind] = [c.b, c.a, ""];
      out.push({ a: end(c.a), b: end(c.b), ...(c.l ? { l: c.l.slice(0, 60) } : {}), ...(c.kind === "both" ? { both: true } : {}), ...(c.kind === "none" ? { none: true } : {}), ...(c.kind === "dash" ? { dash: true } : {}) });
    }
    return out;
  }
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
    if (fin(x.s)) o.s = Math.max(0.01, Math.min(50, num(x.s))); else { const s3 = vec(3)(x.s) ?? vec(2)(x.s); if (s3) o.s = s3.map((v) => Math.max(0.01, Math.min(50, v))); } // [w,h,d], or [r,h] / [r,depth] / [R,tube]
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

  // plot params: {"a": [min, max, default?]} → up to 4 named sliders (names are short lowercase words
  // that aren't a function, constant or x/t/n).
  const paramMap = (v) => {
    if (!isObj(v)) return null;
    const out = {};
    for (const [k0, r] of Object.entries(v).slice(0, 4)) {
      const k = String(k0).toLowerCase();
      if (!paramName(k) || !Array.isArray(r) || !fin(r[0]) || !fin(r[1])) continue;
      let lo = clampN(num(r[0])), hi = clampN(num(r[1]));
      if (lo === hi) continue;
      if (lo > hi) [lo, hi] = [hi, lo];
      const d = fin(r[2]) ? Math.max(lo, Math.min(hi, num(r[2]))) : (lo + hi) / 2;
      out[k] = [lo, hi, d];
    }
    return Object.keys(out).length ? out : null;
  };
  const clampN = (v) => Math.max(-1e6, Math.min(1e6, v));
  // A probability: 0.25, "1/4" or "25%" → 0…1
  const prob = (v) => {
    if (fin(v)) return Math.max(0, Math.min(1, num(v)));
    const s = typeof v === "string" ? v.trim() : "";
    let m = s.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/); if (m && +m[2] > 0) return Math.max(0, Math.min(1, +m[1] / +m[2]));
    m = s.match(/^(\d+(?:\.\d+)?)\s*%$/); if (m) return Math.max(0, Math.min(1, +m[1] / 100));
    return null;
  };
  // ptree branches: [[label, p, children?]], at most 4 levels, 4 per level, 32 leaves.
  const branches = (v, depth = 0, budget = { n: 0 }) => {
    if (!Array.isArray(v) || depth > 3) return null;
    const out = [];
    for (const b of v.slice(0, 4)) {
      let label, p, kids;
      if (Array.isArray(b)) [label, p, kids] = b;
      else if (isObj(b)) { label = b.l ?? b.label; p = b.p; kids = b.c ?? b.children; }
      else continue;
      const pv = prob(p), l = str(label ?? "", 30);
      if (pv == null || l == null || ++budget.n > 60) continue;
      const ch = Array.isArray(kids) && kids.length ? branches(kids, depth + 1, budget) : null;
      out.push(ch?.length ? [l, pv, ch] : [l, pv]);
    }
    return out.length ? out : null;
  };
  const genotype = (v) => { const s = str(v, 8)?.replace(/\s+/g, ""); return s && /^([A-Za-z]{2}){1,2}$/.test(s) ? s : null; };
  const fracPart = (x) => {
    if (typeof x === "string") { const m = x.match(/^\s*(\d+)\s*\/\s*(\d+)\s*$/); x = m ? [m[1], m[2]] : null; }
    if (!Array.isArray(x) || !fin(x[0]) || !fin(x[1])) return null;
    const d = Math.round(num(x[1])); if (d < 1 || d > 24) return null;
    const n = Math.max(0, Math.min(d * 4, Math.round(num(x[0]))));
    const l = str(x[2] ?? "", 30);
    return l ? [n, d, l] : [n, d];
  };
  const matrixRows = (v) => {
    if (!Array.isArray(v)) return null;
    const rows = v.slice(0, 6).filter(Array.isArray).map((r) => r.slice(0, 6).map((x) => (fin(x) ? clampN(num(x)) : null)));
    if (!rows.length || rows.some((r) => !r.length || r.includes(null))) return null;
    const w = rows[0].length;
    return rows.every((r) => r.length === w) ? rows : null;
  };
  const cellList = (v) => (Array.isArray(v) ? v.slice(0, 36).filter((p) => Array.isArray(p) && fin(p[0]) && fin(p[1])).map((p) => [Math.round(num(p[0])), Math.round(num(p[1]))]) : null);
  const tOp = (x) => {
    if (!Array.isArray(x)) return null;
    const k = String(x[0] ?? "").toLowerCase();
    const cl = (v, lo, hi) => Math.max(lo, Math.min(hi, num(v)));
    if (k === "shift" && fin(x[1] ?? 0) && fin(x[2] ?? 0)) return ["shift", cl(x[1] ?? 0, -50, 50), cl(x[2] ?? 0, -50, 50)];
    if (k === "stretch" && fin(x[1] ?? 1) && fin(x[2] ?? 1)) {
      const s = (v) => { const a = cl(v ?? 1, -20, 20); return Math.abs(a) < 0.05 ? (a < 0 ? -0.05 : 0.05) : a; };
      return ["stretch", s(x[1]), s(x[2])];
    }
    if (k === "reflect" && /^[xy]$/i.test(String(x[1] ?? "x"))) return ["reflect", String(x[1] ?? "x").toLowerCase()];
    return null;
  };

  const SPEC = {
    scene: { title: "s:90", layout: "e:card|side|overlay|full", theme: "e:auto|dark|light", speech: "s:700", mode: "e:replace|add", anchor: "s:200", slides: "b", real: "b" },
    say: { x: "s:300" },
    title: { x: "s:120", sub: "s:200" },
    text: { x: "s:1400" },
    bullets: { items: items(14, 240), ordered: "b" },
    callout: { x: "s:500", h: "s:60", tone: "e:info|tip|warn|key|ok" },
    kv: { items: pair(16) },
    steps: { items: items(10, 260), h: "s:60" },
    compare: { a: col, b: col, vs: "s:20" },
    timeline: { items: pair(14) },
    table: { head: items(8, 60), rows: anyList(24, tableRow) },
    quote: { x: "s:500", by: "s:80" },
    code: { x: "s:5000", lang: "s:20", hl: nums(30), cap: "s:120" },
    math: { x: "s:500", cap: "s:160" },
    image: { src: "s:3000000", alt: "s:160", cap: "s:160" },
    graph: { n: nodeList, e: (v) => edgeList(v), layout: "e:lr|tb|cycle|tree|radial|layered|mind", flow: "b", h: "s:60" },
    venn: { sets: items(3, 40), items: strMap(8, 60) },
    seq: { actors: items(6, 30), m: anyList(24, (x) => (typeof x === "string" ? str(x, 160) : null)) },
    state: { n: nodeList, e: (v) => edgeList(v), start: "s:40", end: items(4, 40) },
    chart: { kind: "e:bar|hbar|line|area|pie|donut|scatter|hist", labels: items(40, 40), data: nums(200), series, pts: points, x: "s:50", y: "s:50", unit: "s:16", bins: "i:2:40", h: "s:60" },
    bigo: { fns: items(8, 12), hl: "s:12", n: "i:4:100" },
    plot: { fn: items(4, 160), x: vec(2), y: vec(2), pts: points, labels: items(4, 40), xl: "s:30", yl: "s:30", trace: "b", params: paramMap },
    transform: { fn: "s:160", ops: anyList(6, tOp), x: vec(2), y: vec(2), xl: "s:30", yl: "s:30" },
    quiz: { q: "s:300", opts: items(6, 160), a: "i:0:5", why: "s:400" },
    punnett: { p1: genotype, p2: genotype, trait: "s:60", key: strMap(8, 40) },
    ptree: { branches, h: "s:60" },
    boxplot: { data: nums(500), five: vec(5), label: "s:60", unit: "s:16", h: "s:60" },
    fraction: { parts: anyList(6, fracPart), h: "s:60" },
    equation: { x: "s:200", balance: "b", cap: "s:120" },
    matrix: { rows: matrixRows, hl: cellList, op: "e:det|t", name: "s:12" },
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
    scene3d: "3d", three: "3d", annotate: "mark", highlight: "mark", meta: "scene", mcq: "quiz", question: "quiz", punnettsquare: "punnett", probtree: "ptree", "probability-tree": "ptree",
    box: "boxplot", "box-plot": "boxplot", fractions: "fraction", reaction: "equation", chem: "equation", mat: "matrix", transformation: "transform" };
  const ALIAS_LAYOUT = { flow: "lr", tree: "tree", hierarchy: "tree", mindmap: "mind", cycle: "cycle" };
  const ALIAS_KIND = { bar: "bar", pie: "pie", line: "line" };
  const REQUIRED = { title: ["x"], text: ["x"], bullets: ["items"], callout: ["x"], kv: ["items"], steps: ["items"], compare: ["a", "b"], timeline: ["items"], table: ["rows"],
    quote: ["x"], code: ["x"], math: ["x"], image: ["src"], graph: ["n"], venn: ["sets"], seq: ["actors", "m"], state: ["n"], chart: [], bigo: [], plot: [], numline: ["r"],
    geo: ["p"], forces: ["f"], vec: ["v"], circuit: ["parts"], atom: [], molecule: [], cell: [], wave: [], element: ["sym"], stack: ["frames"], array: ["items"], list: ["items"],
    bst: ["items"], "3d": [], mark: [], say: ["x"], scene: [], transform: ["fn"], quiz: ["q", "opts"], punnett: ["p1", "p2"], ptree: ["branches"], boxplot: [],
    fraction: ["parts"], equation: ["x"], matrix: ["rows"] };

  // Real-world colour names (a real object in its true colours: a green PCB, gold pins, a black chip), kept as hex.
  // The theme names above stay names: they follow the browser's accent and Day/Night.
  const REAL = { black: "#1b1b1d", white: "#f4f4f2", silver: "#c4c7cc", gold: "#d4af37", copper: "#b87333", brass: "#b5a642", bronze: "#cd7f32",
    steel: "#8b9198", chrome: "#dfe3e8", aluminium: "#c9ccd1", aluminum: "#c9ccd1", iron: "#5a5d63", brown: "#7b4a2a", wood: "#a0703c", tan: "#d2b48c",
    beige: "#e8dcc0", cream: "#f3ead3", ivory: "#f6f1e1", navy: "#1f2f5c", olive: "#6b7a2a", maroon: "#7a1f2b", orange: "#f28c28", yellow: "#f5d020",
    lime: "#9bd12f", cyan: "#29c4d8", magenta: "#d63aa8", purple: "#7a3fb0", crimson: "#c0182f", darkgreen: "#1f5a2e", forestgreen: "#2f6b33",
    pcb: "#1f6f3a", skyblue: "#7cc4ef", sand: "#dcc28f", skin: "#e0ac8a", bone: "#ede3cf", blood: "#9b1b20", grass: "#4f9a35", water: "#3a86c8", sky: "#8cc8f0" };
  function colour(c) {
    if (typeof c !== "string") return null;
    const s = c.trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (COLORS.includes(s)) return s;
    if (s === "grey") return "gray";
    if (REAL[s]) return REAL[s];
    return /^#[0-9a-f]{3}([0-9a-f]{3})?$/.test(s) ? s : null;
  }
  /** A colour of the object itself (hex or a real-world name), not one of the theme's names. */
  const isReal = (c) => typeof c === "string" && c.startsWith("#");
  /**
   * Real colours: "real": true on the element or the scene, or most of its coloured parts/nodes given real
   * colours (hex or real names) — then they're drawn solid, as they are, with neutral light in 3D. Otherwise
   * (diagrams, charts, abstract ideas) the theme's accent gradient, as always.
   */
  function realColours(e, scene = null) {
    if (e?.real != null) return !!e.real;
    if (e?.t === "3d" && e.model) return true; // a real model has its own colours
    const cs = (e?.t === "3d" ? e.parts : e?.t === "graph" || e?.t === "state" ? e.n : null)?.map((x) => x.c).filter(Boolean) ?? [];
    if (cs.length >= 2 && cs.filter(isReal).length * 2 >= cs.length + 1) return true;
    return !!scene?.real;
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
    // Shapes models send instead of the documented ones (cheap to read, expensive to drop).
    if ((t === "graph" || t === "state") && o0.n == null && Array.isArray(o0.e)) o0.n = [...new Set((edgeList(o0.e) ?? []).flatMap((e) => [e.a, e.b]))]; // edges only: the nodes are their ends
    if ((t === "bullets" || t === "steps") && typeof o0.items === "string") o0.items = o0.items.split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9])/).map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").trim()).filter(Boolean);
    if (t === "table" && Array.isArray(o0.rows) && o0.rows.length && o0.rows.every(isObj)) { // rows as objects: the keys are the header
      const keys = [...new Set(o0.rows.slice(0, 24).flatMap((r) => Object.keys(r)))].slice(0, 8);
      if (o0.head == null) o0.head = keys;
      o0.rows = o0.rows.map((r) => keys.map((k) => r[k] ?? ""));
    }
    if (t === "chart" && o0.pts == null && Array.isArray(o0.data) && o0.data.length && o0.data.every((d) => Array.isArray(d) && fin(d[0]) && fin(d[1]))) { o0.pts = o0.data; o0.data = null; } // [[x, y]] as data: points
    if (t === "chart" && o0.data != null && o0.labels == null) { // {"A": 1}, [["A", 1]] or [{label, value}] → labels + data
      const rows = isObj(o0.data) ? Object.entries(o0.data) : Array.isArray(o0.data) && o0.data.length && o0.data.every((d) => (Array.isArray(d) && d.length === 2 && !fin(d[0])) || isObj(d))
        ? o0.data.map((d) => (Array.isArray(d) ? d : [d.label ?? d.name ?? d.x ?? d.k ?? d.l ?? "", d.value ?? d.v ?? d.y ?? d.n ?? d.count])) : null;
      if (rows?.length && rows.every((r) => fin(r[1]))) { o0.labels = rows.map((r) => String(r[0])); o0.data = rows.map((r) => r[1]); }
    }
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
      if (out.fn) { const names = Object.keys(out.params ?? {}); const ok = out.fn.filter((f) => compileExpr(f, names).ok); if (!ok.length && !out.pts?.length) return { error: "plot: no expression could be read" }; out.fn = ok; }
    }
    if (t === "transform" && !compileExpr(out.fn).ok) return { error: "transform: the expression can't be read" };
    // A range written backwards is put right; an empty one ([2, 2]) is dropped so the default applies.
    if (t === "plot" || t === "transform") for (const k of ["x", "y"]) if (out[k]) { out[k].sort((a, b) => a - b); if (out[k][0] === out[k][1]) delete out[k]; }
    if (t === "quiz") {
      if (out.opts.length < 2) return { error: "quiz: needs at least 2 options" };
      out.a = Math.min(out.a ?? 0, out.opts.length - 1);
    }
    if (t === "punnett") {
      if (!punnett(out.p1, out.p2)) return { error: "punnett: parents must have the same genes, like Aa × Aa" };
    }
    if (t === "boxplot") {
      if (out.five) out.five = out.five.slice().sort((a, b) => a - b);
      if (!out.five && !(out.data?.length >= 2)) return { error: "boxplot: needs data (2+ numbers) or five" };
    }
    if (t === "equation" && !parseEquation(out.x).ok) return { error: "equation: can't read the reaction" };
    if (t === "matrix") out.hl = (out.hl ?? []).filter(([r, c]) => r >= 0 && c >= 0 && r < out.rows.length && c < out.rows[0].length);
    if (t === "mark" && !out.ref && !out.sel && !out.text && !out.box && !out.pt) return { error: "mark: no target" };
    if (t === "graph" || t === "state") {
      const ids = new Set(out.n.map((x) => x.id));
      out.e = (edgeList(o0.e, out.n) ?? []).filter((e) => ids.has(e.a) && ids.has(e.b)); // read again, now that the nodes are known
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
  function createParser({ onElement, onInvalid, onPartial } = {}) {
    let depth = 0, inStr = false, esc = false, buf = "", noise = "";
    let stack = [], pk = 0, lastPartial = ""; // open brackets (for closing a cut-off line) · the open line's number · what was last sent
    const stats = { valid: 0, invalid: 0, chars: 0, errors: [] };
    function done(text, key) {
      const meta = key ? { pk: key } : {};
      let raw;
      try { raw = JSON.parse(text); } catch (e) {
        try { raw = JSON.parse(repairJson(text)); } catch { stats.invalid++; if (stats.errors.length < 20) stats.errors.push("bad JSON"); onInvalid?.("bad JSON", text); return; }
      }
      // One object wrapping the whole scene ({"title": …, "elements": [{"t": …}, …]}) is unpacked. Only
      // entries with a real "t" count, so a legacy answer ({speech, visuals: [{type: "card"}]}) still fails
      // here and falls back the way it always did.
      if (isObj(raw) && raw.t == null && raw.type == null && raw.kind == null) {
        const inner = WRAP_KEYS.map((k) => raw[k]).find((v) => Array.isArray(v) && v.some((x) => isObj(x) && typeof x.t === "string"));
        if (inner) {
          if (!inner.some((x) => x?.t === "scene") && (raw.title != null || raw.speech != null)) one({ ...raw, t: "scene" }, text);
          for (const x of inner.slice(0, 80)) one(x, text);
          return;
        }
      }
      one(raw, text, meta);
    }
    function one(raw, text, meta) {
      const r = validate(raw);
      if (r.error) { stats.invalid++; if (stats.errors.length < 20) stats.errors.push(r.error); onInvalid?.(r.error, text); return; }
      stats.valid++;
      onElement?.(r.el, raw, meta ?? {});
    }
    // The line being written, as far as it goes (onPartial): a scene's title and the sentences of its speech
    // that are complete, or an element whose structure is done and whose "beats" are streaming. The same
    // line's complete element follows with the same pk (onElement's third argument).
    function partial() {
      const p = partialOf(buf, inStr, esc, stack);
      if (!p) return;
      const key = JSON.stringify(p);
      if (key === lastPartial) return;
      lastPartial = key;
      try { onPartial(p, { pk }); } catch {}
    }
    function push(chunk) {
      const s = String(chunk ?? "");
      stats.chars += s.length;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (depth === 0) {
          if (ch === "{") { depth = 1; buf = "{"; inStr = false; esc = false; stack = ["{"]; pk++; lastPartial = ""; }
          else if (!/[\s,\[\]`]/.test(ch)) noise += ch;
          continue;
        }
        buf += ch;
        if (buf.length > 3_200_000) { depth = 0; buf = ""; stats.invalid++; continue; } // runaway
        // A new element starting a line while the last one never closed (a missing brace, or a string
        // left open, which also swallows the quotes after it): drop the broken one and start again here.
        if (ch === ":" && buf.length > 12 && /\n[ \t]*\{\s*"t"\s*:$/.test(buf.slice(-24))) { stats.invalid++; if (stats.errors.length < 20) stats.errors.push("unclosed line"); buf = '{"t":'; depth = 1; inStr = false; esc = false; stack = ["{"]; pk++; lastPartial = ""; continue; }
        if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
        if (ch === '"') inStr = true;
        else if (ch === "{") { depth++; stack.push("{"); }
        else if (ch === "[") stack.push("[");
        else if (ch === "]") { if (stack.at(-1) === "[") stack.pop(); }
        else if (ch === "}") { if (stack.at(-1) === "{") stack.pop(); if (--depth === 0) { const t = buf; buf = ""; stack = []; done(t, pk); } }
      }
      if (onPartial && depth > 0) partial();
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

  const WRAP_KEYS = ["elements", "els", "grs", "lines", "scene", "children", "body"];
  /** A cut-off line closed up as JSON (best effort): its strings, arrays and objects closed. → { raw, cut } or null */
  function closeUp(buf, inStr, esc, stack) {
    let t = buf;
    if (inStr) t = (esc ? t.slice(0, -1) : t) + '"';
    for (let k = 0; k < 3; k++) {
      const trimmed = t.replace(/\s+$/, "");
      const variants = [trimmed, trimmed.replace(/,$/, ""), trimmed.replace(/,?\s*"(?:[^"\\]|\\.)*"\s*:?$/, ""), trimmed.replace(/:\s*$/, ': null')];
      for (const v of variants) {
        let closed = v;
        for (let i = stack.length - 1; i >= 0; i--) closed += stack[i] === "{" ? "}" : "]";
        try { const raw = JSON.parse(closed); if (isObj(raw)) return { raw, cut: inStr }; } catch {}
      }
      break;
    }
    return null;
  }
  // The longest piece of speech whose sentences are all complete (a cut-off string drops its last one).
  const wholeSentences = (text, cut) => { const ss = sentences(text); return (cut ? ss.slice(0, -1) : ss).join(" "); };
  /** What a line being written can show already (see createParser's onPartial). → a valid partial element or null */
  function partialOf(buf, inStr, esc, stack) {
    if (buf.length < 8 || !/^\{\s*"(t|type)"\s*:\s*"[^"]+"\s*,/.test(buf)) return null; // its type first, complete
    const c = closeUp(buf, inStr, esc, stack);
    if (!c) return null;
    const raw = c.raw, keys = Object.keys(raw), last = keys.at(-1);
    const t = String(raw.t ?? raw.type ?? "").toLowerCase();
    if (t === "scene") {
      const out = { t: "scene" };
      for (const k of keys) {
        if (k === "t" || k === "type") continue;
        if (k === "speech") { const sp = wholeSentences(raw.speech, k === last && (c.cut || stack.length > 1)); if (sp) out.speech = sp; continue; }
        if (k === last) continue; // still being written
        out[k] = raw[k];
      }
      if (!out.speech && !out.title) return null;
      const r = validate(out);
      return r.el ?? null;
    }
    // An element: drawn once its structure is complete and its beats have started (the beats come in as they finish).
    if (last !== "beats" || /^(3d|molecule|mark|say)$/.test(t) || !Array.isArray(raw.beats)) return null;
    const beats = raw.beats.slice(0, -1); // the last one may be cut off
    const r = validate({ ...raw, beats });
    if (!r.el) return null;
    r.el.beats ??= [];
    return r.el;
  }
  /**
   * The slips a model makes inside one object: a raw line break or tab inside a string (common in
   * `code`), and a comma before a closing bracket. Only tried after JSON.parse has already failed.
   */
  function repairJson(text) {
    let out = "", inStr = false, esc = false;
    for (const ch of text) {
      if (inStr) {
        if (esc) { esc = false; out += ch; }
        else if (ch === "\\") { esc = true; out += ch; }
        else if (ch === '"') { inStr = false; out += ch; }
        else out += ch === "\n" ? "\\n" : ch === "\t" ? "\\t" : ch === "\r" ? "" : ch;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "}" || ch === "]") out = out.replace(/,\s*$/, "");
        out += ch;
      }
    }
    return out;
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
  /** A slider parameter's name: 1–6 lowercase letters (digits after the first), not a function, constant or x/t/n. */
  function paramName(k) {
    return typeof k === "string" && /^[a-z][a-z0-9]{0,5}$/.test(k) && !Object.hasOwn(FUNCS, k) && !Object.hasOwn(CONSTS, k) && !VARS.has(k);
  }
  /**
   * "2x^2 - sin(x)/3" → { ok, f(x, params), error }. Only numbers, x/t/n, + - * / ^ ( ), the functions
   * above and the named slider params (compileExpr("a sin(b x)", ["a", "b"]) → f(x, { a: 2, b: 1 })).
   */
  function compileExpr(src, params = []) {
    const P = (Array.isArray(params) ? params : Object.keys(params ?? {})).map((k) => String(k).toLowerCase()).filter(paramName).slice(0, 8);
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
          const p = P.slice().sort((a, b) => b.length - a.length).find((k) => w.startsWith(k, j));
          // The longest match wins, so "ab" with params a, b is a·b but "abs" stays the function.
          const best = [[f, "f"], [c, "c"], [p, "p"]].filter(([k]) => k).sort((a, b) => b[0].length - a[0].length)[0];
          if (best?.[1] === "f") { toks.push({ k: "f", v: f }); j += f.length; }
          else if (best?.[1] === "c") { toks.push({ k: "n", v: CONSTS[c] }); j += c.length; }
          else if (best?.[1] === "p") { toks.push({ k: "v", v: p }); j += p.length; }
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
      if (n.v) return Object.hasOwn(env, n.v) ? env[n.v] : 0;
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
    const f = (x, pv) => {
      const env = Object.create(null);
      env.x = env.t = env.n = x;
      for (const k of P) { const v = pv?.[k]; env[k] = typeof v === "number" ? v : 0; }
      return ev(ast, env);
    };
    return { ok: true, f, ast, params: P };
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
   * cycle: a ring · radial / mind: rings around the first node · htree: the first node at the left, its
   * branches to the right with the leaves stacked down the page (a mind map that fits a narrow card).
   * radial, mind and htree nodes also get depth and branch (which of the root's children they hang off).
   * A labelled edge widens the gap it crosses, so its label never has to sit on a node. Boxes never overlap.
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
    if (L === "radial" || L === "htree") {
      // A spanning tree from the first node, ignoring edge direction ("c-a" and "a-c" mean the same here).
      const rootNode = N[0];
      const adj = new Map(N.map((n) => [n.id, [...out.get(n.id), ...inc.get(n.id)]]));
      const kids = new Map(), depth = new Map([[rootNode.id, 0]]), order = [rootNode.id];
      for (let qi = 0; qi < order.length; qi++) { const id = order[qi]; kids.set(id, []); for (const k of adj.get(id)) if (!depth.has(k)) { depth.set(k, depth.get(id) + 1); kids.get(id).push(k); order.push(k); } }
      for (const n of N) if (!depth.has(n.id)) { depth.set(n.id, 1); kids.get(rootNode.id).push(n.id); kids.set(n.id, []); } // unconnected: around the root
      const mark = (id, b) => { const n = byId.get(id); n.depth = depth.get(id); n.branch = b; kids.get(id).forEach((k, i) => mark(k, b < 0 ? i : b)); };
      mark(rootNode.id, -1);
      if (L === "htree") {
        const colW = [];
        for (const n of N) colW[n.depth] = Math.max(colW[n.depth] ?? 0, n.w);
        const colX = [];
        colW.reduce((x, w, d) => { colX[d] = x; return x + w + 34; }, 0);
        let y = 0;
        const put = (id) => {
          const n = byId.get(id), ks = kids.get(id);
          n.x = colX[n.depth] + n.w / 2;
          if (!ks.length) { n.y = y + n.h / 2; y += n.h + 9; return; }
          for (const k of ks) put(k);
          n.y = (byId.get(ks[0]).y + byId.get(ks.at(-1)).y) / 2;
          y = Math.max(y, n.y + n.h / 2 + 9) + (n.depth === 1 ? 9 : 0); // a little air between the main branches
        };
        put(rootNode.id);
        return finish(N, L, () => {});
      }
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
      const rowH = Math.max(...N.map((n) => n.h)) + (E.some((e) => e.l) ? 50 : 38);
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
    // Place: ranks along the main axis, nodes stacked across it, each rank centred. A gap that a
    // labelled edge crosses is made wide enough for the label's pill.
    const need = [];
    for (const e of E) if (e.l && rank.get(e.a) !== rank.get(e.b)) { const r = Math.min(rank.get(e.a), rank.get(e.b)); need[r] = Math.max(need[r] ?? 0, horiz ? Math.min(150, textW(e.l, 11)) + 40 : 0); }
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
      main += thick + Math.max(horiz ? gapX : gapY + 30, need[i] ?? 0);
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

  // ---------- Genetics (punnett) ----------
  /** "Aa" × "Aa" (one or two genes) → { genes, g1, g2, grid, genotypes: [[geno, n]], phenotypes: [[[A|a per gene], n]], total } or null. */
  function punnett(p1, p2) {
    const a = String(p1 ?? "").replace(/\s+/g, ""), b = String(p2 ?? "").replace(/\s+/g, "");
    if (!/^([A-Za-z]{2}){1,2}$/.test(a) || a.length !== b.length) return null;
    const genes = [];
    for (let i = 0; i < a.length; i += 2) {
      const L = a[i].toUpperCase();
      if ([a[i], a[i + 1], b[i], b[i + 1]].some((ch) => ch.toUpperCase() !== L)) return null;
      genes.push(L);
    }
    if (new Set(genes).size !== genes.length) return null;
    const gametes = (g) => {
      let out = [""];
      for (let i = 0; i < g.length; i += 2) out = out.flatMap((s) => [s + g[i], s + g[i + 1]]);
      return out;
    };
    const pairOrder = (x, y) => (x === y ? x + y : x === x.toUpperCase() ? x + y : y + x); // dominant first
    const g1 = gametes(a), g2 = gametes(b);
    const grid = g1.map((x) => g2.map((y) => genes.map((_, k) => pairOrder(x[k], y[k])).join("")));
    const geno = new Map(), pheno = new Map();
    for (const row of grid) for (const c of row) {
      geno.set(c, (geno.get(c) ?? 0) + 1);
      const ph = genes.map((_, k) => c[2 * k]).join(""); // per gene "A" (the dominant allele shows) or "a"
      pheno.set(ph, (pheno.get(ph) ?? 0) + 1);
    }
    const sortKeys = (m) => [...m.entries()].sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0)); // uppercase sorts first
    return { genes, g1, g2, grid, genotypes: sortKeys(geno), phenotypes: sortKeys(pheno), total: g1.length * g2.length };
  }

  // ---------- Probability trees ----------
  /** [[label, p, children?]] → every root-to-leaf path: [{ path: [labels], ps: [p…], p: product }] */
  function ptreePaths(br, pre = [], ps = []) {
    const out = [];
    for (const [l, p, kids] of br ?? []) {
      if (kids?.length) out.push(...ptreePaths(kids, [...pre, l], [...ps, p]));
      else { const all = [...ps, p]; out.push({ path: [...pre, l], ps: all, p: all.reduce((a, b) => a * b, 1) }); }
    }
    return out;
  }

  // ---------- Statistics (boxplot) ----------
  const median = (s) => { const n = s.length, m = n >> 1; return n % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  /** Numbers → { min, q1, med, q3, max, lo, hi (whisker ends), out: [outliers], n, mean }. Quartiles are the medians of the halves (Tukey). */
  function boxStats(data) {
    const s = (data ?? []).filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (!s.length) return null;
    const n = s.length, half = n >> 1;
    const lower = s.slice(0, half), upper = s.slice(n % 2 ? half + 1 : half);
    const q1 = lower.length ? median(lower) : s[0], q3 = upper.length ? median(upper) : s[n - 1], iqr = q3 - q1;
    const inside = s.filter((v) => v >= q1 - 1.5 * iqr && v <= q3 + 1.5 * iqr);
    return { min: s[0], q1, med: median(s), q3, max: s[n - 1], lo: inside[0] ?? s[0], hi: inside.at(-1) ?? s[n - 1], out: s.filter((v) => v < q1 - 1.5 * iqr || v > q3 + 1.5 * iqr), n, mean: s.reduce((a, b) => a + b, 0) / n };
  }

  // ---------- Fractions ----------
  const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a || 1; };
  /** 6/8 → { n: 3, d: 4, whole: 0, rem: 3, value: 0.75 } (whole and remainder for improper fractions) */
  function fraction(n, d) { const g = gcd(n, d), N = n / g, D = d / g; return { n: N, d: D, whole: Math.floor(N / D), rem: N % D, value: n / d }; }

  // ---------- Chemistry (equation) ----------
  /** "Ca(OH)2" → { Ca: 1, O: 2, H: 2 } (parentheses, brackets and ·5H2O hydrates), or null. */
  function formulaAtoms(f) {
    const s = String(f ?? "").replace(/\s+/g, "");
    if (!s || s.length > 40) return null;
    const out = {};
    const parts = s.split(/[·.*]/);
    for (let pi = 0; pi < parts.length; pi++) {
      let p = parts[pi], mult = 1;
      if (pi > 0) { const m = p.match(/^(\d+)/); if (m) { mult = +m[1]; p = p.slice(m[1].length); } }
      const stack = [{}];
      let i = 0;
      const numAt = () => { const m = p.slice(i).match(/^\d+/); if (!m) return 1; i += m[0].length; return +m[0]; };
      while (i < p.length) {
        const ch = p[i];
        if (ch === "(" || ch === "[") { stack.push({}); i++; }
        else if (ch === ")" || ch === "]") {
          if (stack.length < 2) return null;
          i++; const k = numAt(), top = stack.pop(), into = stack[stack.length - 1];
          for (const [el, c] of Object.entries(top)) into[el] = (into[el] ?? 0) + c * k;
        } else if (/[A-Z]/.test(ch)) {
          const m = p.slice(i).match(/^[A-Z][a-z]?/); i += m[0].length;
          const k = numAt(), top = stack[stack.length - 1];
          top[m[0]] = (top[m[0]] ?? 0) + k;
        } else return null;
      }
      if (stack.length !== 1) return null;
      for (const [el, c] of Object.entries(stack[0])) out[el] = (out[el] ?? 0) + c * mult;
    }
    return Object.keys(out).length ? out : null;
  }
  /** "2H2 + O2 -> 2H2O" → { ok, lhs: [{ f, k, atoms }], rhs: […] } (k: the coefficient written, or 1). */
  function parseEquation(src) {
    const s = String(src ?? "").replace(/⟶|→|⇌|<=>|<->|-+>|=+>?/g, "→").replace(/\(\s*(?:s|l|g|aq)\s*\)/g, "");
    const sides = s.split("→");
    if (sides.length !== 2) return { ok: false, error: "needs one arrow" };
    const side = (t) => t.split("+").map((x) => x.trim()).filter(Boolean).map((x) => {
      const m = x.match(/^(\d+)\s*(.*)$/);
      const f = m ? m[2] : x, k = m ? Math.max(1, Math.min(99, +m[1])) : 1;
      return { f, k, atoms: formulaAtoms(f) };
    });
    const lhs = side(sides[0]), rhs = side(sides[1]);
    if (!lhs.length || !rhs.length || lhs.length + rhs.length > 8 || [...lhs, ...rhs].some((x) => !x.atoms)) return { ok: false, error: "can't read a formula" };
    return { ok: true, lhs, rhs };
  }
  /** The element counts on each side with the given coefficients → { ok: every element equal, rows: [[el, left, right]] } */
  function equationCheck(lhs, rhs, k = [...lhs, ...rhs].map((x) => x.k)) {
    const els = [...new Set([...lhs, ...rhs].flatMap((x) => Object.keys(x.atoms)))];
    const rows = els.map((el) => [el, lhs.reduce((a, x, i) => a + (x.atoms[el] ?? 0) * k[i], 0), rhs.reduce((a, x, i) => a + (x.atoms[el] ?? 0) * k[lhs.length + i], 0)]);
    return { ok: rows.every(([, a, b]) => a === b), rows };
  }
  /**
   * Balances a reaction: the null space of the element × species matrix, by Gaussian elimination over
   * exact rationals (BigInt), at most 8 species and 10 elements. → { ok, coefs: [ints], lhs, rhs, check } or
   * { ok: false, error, lhs, rhs } when it can't be balanced, or not in one way only.
   */
  function balanceEquation(src) {
    const eq = parseEquation(src);
    if (!eq.ok) return eq;
    const { lhs, rhs } = eq, sp = [...lhs, ...rhs];
    const els = [...new Set(sp.flatMap((x) => Object.keys(x.atoms)))];
    if (els.length > 10) return { ok: false, error: "too many elements", lhs, rhs };
    const B = (v) => BigInt(v);
    const bgcd = (a, b) => { a = a < 0n ? -a : a; b = b < 0n ? -b : b; while (b) [a, b] = [b, a % b]; return a; };
    const R = (n, d = 1n) => { if (d < 0n) { n = -n; d = -d; } const g = bgcd(n, d) || 1n; return [n / g, d / g]; };
    const sub = (a, b) => R(a[0] * b[1] - b[0] * a[1], a[1] * b[1]), mul = (a, b) => R(a[0] * b[0], a[1] * b[1]), div = (a, b) => R(a[0] * b[1], a[1] * b[0]);
    const M = els.map((el) => sp.map((x, j) => R(B((x.atoms[el] ?? 0) * (j < lhs.length ? 1 : -1)))));
    const cols = sp.length, pivots = [];
    let r = 0;
    for (let c = 0; c < cols && r < M.length; c++) {
      const p = M.findIndex((row, i) => i >= r && row[c][0] !== 0n);
      if (p < 0) continue;
      [M[r], M[p]] = [M[p], M[r]];
      const pv = M[r][c];
      M[r] = M[r].map((v) => div(v, pv));
      for (let i = 0; i < M.length; i++) if (i !== r && M[i][c][0] !== 0n) { const f = M[i][c]; M[i] = M[i].map((v, j) => sub(v, mul(f, M[r][j]))); }
      pivots.push(c); r++;
    }
    const free = [...Array(cols).keys()].filter((c) => !pivots.includes(c));
    if (free.length !== 1) return { ok: false, error: free.length ? "more than one way to balance" : "can't be balanced", lhs, rhs };
    const fc = free[0], x = Array(cols).fill(null);
    x[fc] = R(1n);
    pivots.forEach((c, i) => { x[c] = R(-M[i][fc][0], M[i][fc][1]); });
    let l = 1n; for (const [, d] of x) l = (l / bgcd(l, d)) * d;
    let ints = x.map(([n, d]) => (n * l) / d);
    if (ints.every((v) => v <= 0n)) ints = ints.map((v) => -v);
    let g = 0n; for (const v of ints) g = bgcd(g, v);
    ints = ints.map((v) => v / (g || 1n));
    if (ints.some((v) => v <= 0n || v > 999n)) return { ok: false, error: "can't be balanced", lhs, rhs };
    const coefs = ints.map(Number);
    return { ok: true, coefs, lhs, rhs, check: equationCheck(lhs, rhs, coefs) };
  }

  // ---------- Matrices ----------
  /** The determinant (partial-pivot elimination; integers stay integers when they should). */
  function matDet(rows) {
    const n = rows.length;
    if (!n || rows.some((r) => r.length !== n)) return null;
    const A = rows.map((r) => r.slice());
    let det = 1;
    for (let c = 0; c < n; c++) {
      let p = c; for (let i = c + 1; i < n; i++) if (Math.abs(A[i][c]) > Math.abs(A[p][c])) p = i;
      if (Math.abs(A[p][c]) < 1e-12) return 0;
      if (p !== c) { [A[p], A[c]] = [A[c], A[p]]; det = -det; }
      det *= A[c][c];
      for (let i = c + 1; i < n; i++) { const f = A[i][c] / A[c][c]; for (let j = c; j < n; j++) A[i][j] -= f * A[c][j]; }
    }
    const isInt = rows.every((r) => r.every(Number.isInteger));
    return isInt ? Math.round(det) : +det.toPrecision(12);
  }
  const matT = (rows) => rows[0].map((_, j) => rows.map((r) => r[j]));

  // ---------- Function transformations ----------
  // shift(h, k): f(x − h) + k · stretch(sx, sy): sy·f(x / sx) · reflect x: −f(x) · reflect y: f(−x).
  // Applied in order, any chain is y = A·f(p·x + q) + B.
  /** ops → { A, p, q, B } */
  function transformForm(ops = []) {
    let A = 1, p = 1, q = 0, B = 0;
    for (const op of ops) {
      if (op[0] === "shift") { q -= p * op[1]; B += op[2]; }
      else if (op[0] === "stretch") { A *= op[2]; B *= op[2]; p /= op[1]; }
      else if (op[0] === "reflect") { if (op[1] === "y") p = -p; else { A = -A; B = -B; } }
    }
    const r = (v) => +v.toFixed(6);
    return { A: r(A), p: r(p), q: r(q), B: r(B) };
  }
  /** f and [["shift",h,k],["stretch",sx,sy],["reflect","x"|"y"]] → g(x) */
  function transformFn(f, ops = []) { const { A, p, q, B } = transformForm(ops); return (x) => A * f(p * x + q) + B; }
  const nfmt = (v) => String(+(+v).toFixed(3));
  /** "y = 2f(x − 2) + 1" for a chain of ops. */
  function transformLabel(ops = []) {
    const { A, p, q, B } = transformForm(ops), m = (v) => (v < 0 ? "−" : "") + nfmt(Math.abs(v));
    const inner = `${p === 1 ? "" : p === -1 ? "−" : m(p)}x${q ? ` ${q < 0 ? "−" : "+"} ${nfmt(Math.abs(q))}` : ""}`;
    return `y = ${A === 1 ? "" : A === -1 ? "−" : m(A)}f(${inner})${B ? ` ${B < 0 ? "−" : "+"} ${nfmt(Math.abs(B))}` : ""}`;
  }
  /** Plain words for a transform op ("shift right 2, up 1"). */
  function describeOp(op) {
    if (op[0] === "shift") { const [, h, k] = op; const p = [h ? `${h > 0 ? "right" : "left"} ${nfmt(Math.abs(h))}` : "", k ? `${k > 0 ? "up" : "down"} ${nfmt(Math.abs(k))}` : ""].filter(Boolean); return p.length ? `shift ${p.join(", ")}` : "no shift"; }
    if (op[0] === "stretch") { const [, sx, sy] = op; return [sx !== 1 ? `horizontal stretch ×${nfmt(sx)}` : "", sy !== 1 ? `vertical stretch ×${nfmt(sy)}` : ""].filter(Boolean).join(", ") || "stretch ×1"; }
    return op[1] === "y" ? "reflect in the y-axis" : "reflect in the x-axis";
  }

  // ---------- Text alternatives (screen readers, and the "what's on screen" line) ----------
  const listOf = (a, n = 8) => (a.length > n ? `${a.slice(0, n).join(", ")}, and ${a.length - n} more` : a.join(", "));
  const plain = (s) => String(s ?? "").replace(/\*\*|==|`|\$/g, "").replace(/(^|\s)\*([^*]+)\*/g, "$1$2");
  /** One validated element → a sentence or two a screen reader can say ("Bar chart: Earth 1, Mars 2."). */
  function summary(e) {
    const kindName = { bar: "Bar chart", hbar: "Bar chart", line: "Line chart", area: "Area chart", pie: "Pie chart", donut: "Donut chart", scatter: "Scatter plot", hist: "Histogram" };
    switch (e.t) {
      case "title": return `${e.x}${e.sub ? `. ${e.sub}` : ""}`;
      case "text": case "quote": case "math": return plain(e.x) + (e.by ? `, ${e.by}` : "");
      case "callout": return `${e.h ? `${e.h}: ` : ""}${plain(e.x)}`;
      case "bullets": case "steps": return `${e.t === "steps" ? `Steps${e.h ? `, ${e.h}` : ""}` : "List"}: ${e.items.map(plain).join("; ")}`;
      case "kv": return e.items.map(([k, v]) => `${k}: ${plain(v)}`).join("; ");
      case "timeline": return `Timeline: ${e.items.map(([w, x]) => `${w}, ${plain(x)}`).join("; ")}`;
      case "compare": return `Comparison of ${e.a.h || "A"} and ${e.b.h || "B"}. ${e.a.h || "A"}: ${e.a.items.join("; ")}. ${e.b.h || "B"}: ${e.b.items.join("; ")}`;
      case "table": return `Table with ${e.rows.length} rows${e.head?.length ? `: ${e.head.join(", ")}` : ""}`;
      case "code": return `Code${e.lang ? ` in ${e.lang}` : ""}, ${e.x.split("\n").length} lines${e.cap ? `: ${e.cap}` : ""}`;
      case "image": return e.alt || e.cap || "Image";
      case "graph": case "state": {
        const lab = new Map(e.n.map((n) => [n.id, n.l]));
        const edges = (e.e ?? []).map((x) => `${lab.get(x.a)} ${x.both ? "↔" : x.none ? "–" : "→"} ${lab.get(x.b)}${x.l ? ` (${x.l})` : ""}`);
        return `${e.t === "state" ? "State machine" : "Diagram"}${e.h ? `, ${e.h}` : ""}: ${edges.length ? listOf(edges, 10) : listOf(e.n.map((n) => n.l))}`;
      }
      case "venn": return `Venn diagram of ${e.sets.join(", ")}`;
      case "seq": return `Sequence diagram: ${listOf(e.m, 8)}`;
      case "chart": {
        const k = e.kind ?? (e.pts ? "scatter" : "bar"), name = `${kindName[k] ?? "Chart"}${e.h ? `, ${e.h}` : ""}`;
        if (k === "scatter") return `${name}: ${e.pts?.length ?? 0} points${e.x ? `, ${e.x}` : ""}${e.y ? ` against ${e.y}` : ""}`;
        if (k === "hist") return `${name}${e.x ? ` of ${e.x}` : ""}: ${e.data?.length ?? 0} values`;
        const u = e.unit ?? "";
        if (e.series?.length > 1 || (e.series?.length && !e.data?.length)) return `${name}: ${e.series.map((s) => `${s.name || "series"}: ${listOf(s.data.map((v, i) => `${e.labels?.[i] ?? i + 1} ${v ?? "—"}${u}`))}`).join("; ")}`;
        return `${name}: ${listOf((e.data ?? []).map((v, i) => `${e.labels?.[i] ?? `#${i + 1}`} ${v}${u}`), 12)}`;
      }
      case "bigo": return `Growth of ${listOf(e.fns ?? ["O(1)", "O(log n)", "O(n)", "O(n log n)", "O(n^2)", "O(2^n)"])}${e.hl ? `, highlighting ${e.hl}` : ""}`;
      case "plot": return `Graph of ${listOf((e.fn ?? []).map((f) => `y = ${f}`))}${e.params ? `, with sliders for ${Object.entries(e.params).map(([k, r]) => `${k} from ${r[0]} to ${r[1]}`).join(", ")}` : ""}${e.pts?.length ? `, ${e.pts.length} marked points` : ""}`;
      case "transform": return `f(x) = ${e.fn} and its transformation ${transformLabel(e.ops)}: ${(e.ops ?? []).map(describeOp).join(", then ") || "no change"}`;
      case "numline": return `Number line from ${e.r[0]} to ${e.r[1]}${e.marks?.length ? `, marked ${e.marks.map(([v, l]) => l || v).join(", ")}` : ""}`;
      case "geo": return `Geometry figure with points ${Object.keys(e.p).join(", ")}`;
      case "forces": return `Forces on ${e.body || "a body"}: ${e.f.map(([a, m, l]) => l || `${m} at ${a}°`).join(", ")}`;
      case "vec": return `Vectors ${e.v.map(([x, y, l]) => `${l || ""} (${x}, ${y})`.trim()).join(", ")}${e.sum ? ", and their sum" : ""}`;
      case "circuit": return `Series circuit: ${e.parts.join(", ")}`;
      case "atom": return `Bohr model of ${e.el ?? (e.z ? `element ${e.z}` : "an atom")}`;
      case "molecule": return `Molecule ${e.name ?? ""} ${e.f ?? ""}`.replace(/\s+/g, " ").trim();
      case "cell": return `${(e.kind ?? "animal")[0].toUpperCase()}${(e.kind ?? "animal").slice(1)} cell${e.hl?.length ? `, highlighting ${e.hl.join(", ")}` : ""}`;
      case "wave": return `${e.kind === "longitudinal" ? "Longitudinal" : "Transverse"} wave`;
      case "element": return `Element ${e.sym}${e.name ? `, ${e.name}` : ""}${e.z ? `, atomic number ${e.z}` : ""}`;
      case "stack": return `Call stack, top first: ${e.frames.slice().reverse().join(", ")}`;
      case "array": return `Array: ${e.items.join(", ")}`;
      case "list": return `Linked list: ${e.items.join(" → ")}`;
      case "bst": return `Binary tree: ${e.items.filter((x) => x !== "").join(", ")}`;
      case "3d": return `3D view${e.title ? `: ${e.title}` : e.model ? `: ${e.model}` : ""}`;
      case "quiz": return `Question: ${plain(e.q)} Options: ${e.opts.map((o, i) => `${"ABCDEF"[i]}, ${plain(o)}`).join("; ")}`;
      case "punnett": {
        const P = punnett(e.p1, e.p2);
        return `Punnett square, ${e.p1} × ${e.p2}${e.trait ? ` for ${e.trait}` : ""}: ${P.genotypes.map(([g, n]) => `${g} ${n}/${P.total}`).join(", ")}`;
      }
      case "ptree": return `Probability tree${e.h ? `, ${e.h}` : ""}: ${listOf(ptreePaths(e.branches).map((x) => `${x.path.join(" then ")} ${nfmt(x.p)}`), 10)}`;
      case "boxplot": { const b = e.five ? { min: e.five[0], q1: e.five[1], med: e.five[2], q3: e.five[3], max: e.five[4] } : boxStats(e.data); return `Box plot${e.label ? ` of ${e.label}` : ""}: minimum ${nfmt(b.min)}, lower quartile ${nfmt(b.q1)}, median ${nfmt(b.med)}, upper quartile ${nfmt(b.q3)}, maximum ${nfmt(b.max)}`; }
      case "fraction": return `Fraction bars: ${e.parts.map(([n, d, l]) => `${n}/${d}${l ? ` ${l}` : ""}`).join(", ")}`;
      case "equation": return `Chemical equation: ${e.x}`;
      case "matrix": return `${e.rows.length} by ${e.rows[0].length} matrix${e.name ? ` ${e.name}` : ""}: ${e.rows.map((r) => r.join(" ")).join("; ")}`;
      default: return e.t;
    }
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
    estimateTokens, sentences, toJsonl, describe, colour, isReal, realColours, REAL, repairJson, partialOf, edgeList, paramName, punnett, ptreePaths, boxStats, fraction, formulaAtoms, parseEquation, equationCheck, balanceEquation,
    matDet, matT, transformForm, transformFn, transformLabel, describeOp, summary };
})(typeof globalThis !== "undefined" ? globalThis : window);
