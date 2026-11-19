// Ghost Render unit tests: the GRS schema, the streaming JSONL parser (with chunks split anywhere),
// the layout engine (no overlaps), the safe expression parser, the prompt's examples, and every
// component drawn from its fixture in a headless page (test/fixtures/ghost-render-main.mjs), with a
// gallery screenshot.   node test/ghost-render.js   (GP_SHOTS=<dir> keeps the screenshots there)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import "../ui/ghost-render-core.js";
import "../ui/ghost-render-fixtures.js";
import { GRS_SYSTEM, grsToAnswer, buildGrsPrompt } from "../electron/ghost-render-ai.js";

const G = globalThis.GhostRenderCore, FIX = globalThis.GhostRenderFixtures;
let failures = 0;
const check = (label, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${label}`); if (!ok) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900)}`); } };

// ---------- Schema ----------
const v = (o) => G.validate(o);
check("a valid element passes and keeps only known keys", v({ t: "text", x: "hi", evil: "<script>", onload: 1 }).el?.x === "hi" && !("evil" in v({ t: "text", x: "hi", evil: 1 }).el));
check("unknown types are rejected", !!v({ t: "iframe", src: "x" }).error);
check("missing required fields are rejected", !!v({ t: "bullets" }).error && !!v({ t: "graph" }).error);
check("aliases map to components (flow → graph lr, bar → chart)", v({ t: "flow", n: ["a", "b"], e: ["a>b"] }).el?.layout === "lr" && v({ t: "bar", labels: ["a"], data: [1] }).el?.kind === "bar");
check("image: only data: image URLs", !!v({ t: "image", src: "https://evil.example/x.png" }).error && !!v({ t: "image", src: "javascript:alert(1)" }).error && !!v({ t: "image", src: "data:image/png;base64,iVBORw0KGgo=" }).el);
check("edges to unknown nodes are dropped", v({ t: "graph", n: ["a", "b"], e: ["a>b", "a>zzz"] }).el?.e.length === 1);
check("edge syntax: labels, both ways, no arrow, dashed", (() => { const e = v({ t: "graph", n: ["a", "b"], e: ["a>b:heat", "a<>b", "a-b", "a~>b"] }).el.e; return e[0].l === "heat" && e[1].both && e[2].none && e[3].dash; })());
check("numbers are clamped, strings are cut", v({ t: "3d", parts: [{ p: "box", s: 9e9 }] }).el?.parts[0].s === 50 && v({ t: "text", x: "x".repeat(5000) }).el.x.length === 1400);
check("colours: names and hex only", v({ t: "text", x: "a", c: "url(x)" }).el.c === undefined && v({ t: "text", x: "a", c: "#ff0" }).el.c === "#ff0");
check("3D sizes: [r, h] pairs are kept (cylinder, gear, torus)", JSON.stringify(v({ t: "3d", parts: [{ p: "cylinder", s: [0.1, 0.4] }, { p: "gear", s: [1, 0.3] }] }).el.parts.map((p) => p.s)) === "[[0.1,0.4],[1,0.3]]");
check("plot with only bad expressions is rejected", !!v({ t: "plot", fn: ["alert(1)"] }).error);
check("real colours: real-world names become hex, theme names stay names", v({ t: "text", x: "a", c: "Gold" }).el.c === "#d4af37" && v({ t: "graph", n: [{ id: "a", c: "pcb" }] }).el.n[0].c === "#1f6f3a" && v({ t: "text", x: "a", c: "teal" }).el.c === "teal" && v({ t: "3d", parts: [{ p: "box", c: "copper" }] }).el.parts[0].c === "#b87333");
check("real colours: an Arduino in hex is real, a themed gear train is not, \"real\" decides", G.realColours({ t: "3d", parts: [{ c: "#00878f" }, { c: "#1b1b1d" }, { c: "accent" }] }) && !G.realColours({ t: "3d", parts: [{ c: "gray" }, { c: "accent" }] }) && !G.realColours({ t: "3d", real: false, parts: [{ c: "#00878f" }, { c: "#000" }] }) && G.realColours({ t: "graph", n: [] }, { real: true }));

// ---------- Streaming: a line's speech and beats before the line is complete ----------
{
  const lines = ['{"t":"scene","title":"Blink","speech":"The board switches pin thirteen on. Then it waits a second. Then off."}', '{"t":"graph","n":["a:Code","b:Chip","c:LED"],"e":["a>b","b>c"],"beats":[["a","Your code runs."],["b","The chip sets the pin."],["c","The LED lights."]]}'];
  const text = lines.join("\n") + "\n";
  const seen = [];
  const p = G.createParser({ onElement: (e, _r, m) => seen.push({ at: -1, full: e.t, pk: m.pk }), onPartial: (e, m) => seen.push({ part: e.t, pk: m.pk, speech: e.speech, beats: e.beats?.length, n: e.n?.length }) });
  for (let i = 0; i < text.length; i += 5) p.push(text.slice(i, i + 5));
  p.end();
  const sp = seen.filter((x) => x.part === "scene" && x.speech);
  check("partial: the scene's first sentence comes before its line is complete, never a cut-off one", sp.length >= 2 && sp[0].speech === "The board switches pin thirteen on." && sp.every((x) => /[.!?]$/.test(x.speech)) && seen.findIndex((x) => x.full === "scene") > seen.indexOf(sp[0]), JSON.stringify(sp));
  const gp = seen.filter((x) => x.part === "graph");
  check("partial: a graph comes as soon as its beats start, whole (all its nodes), its beats one by one", gp.length >= 2 && gp.every((x) => x.n === 3) && gp[0].beats === 0 && gp.at(-1).beats === 2 && seen.findIndex((x) => x.full === "graph") > seen.indexOf(gp[0]), JSON.stringify(gp));
  check("partial: the complete line carries the same pk", seen.find((x) => x.full === "graph")?.pk === gp[0]?.pk && seen.find((x) => x.full === "scene")?.pk === sp[0]?.pk);
  const q = []; const p2 = G.createParser({ onElement: (e) => q.push(e), onPartial: () => q.push("partial") }); p2.push(text); p2.end();
  check("partial: a whole text at once has no partial lines", q.length === 2 && !q.includes("partial"));
  const noBeats = []; const p3 = G.createParser({ onPartial: (e) => noBeats.push(e.t) }); for (const ch of '{"t":"graph","n":["a","b"],"e":["a>b"],"layout":"lr"}') p3.push(ch);
  check("partial: an element without beats waits for its whole line", !noBeats.includes("graph"), JSON.stringify(noBeats));
}
check("3D parts: unknown primitives are dropped", v({ t: "3d", parts: [{ p: "box" }, { p: "script" }] }).el?.parts.length === 1);
check("mark needs a target", !!v({ t: "mark", l: "x" }).error && !!v({ t: "mark", ref: "s3" }).el);
{ // beats: the element builds as each sentence is spoken
  const J = (x) => JSON.stringify(x);
  const b = v({ t: "graph", n: ["a", "b"], e: ["a>b"], beats: ["First a.", ["b", "Then b."], { part: "a", say: "Back to a." }, { x: "No part." }, 7, ["", ""], null] }).el;
  check("beats: strings, [part, sentence] and {part, say} become [[part, sentence]]; empty ones are dropped", J(b.beats) === '[["","First a."],["b","Then b."],["a","Back to a."],["","No part."]]', J(b.beats));
  check("beats: not a list → ignored, the element still draws", !("beats" in v({ t: "steps", items: ["x"], beats: "Say it." }).el) && !v({ t: "steps", items: ["x"], beats: "Say it." }).error);
  check("beats: at most 12, each cut to 200 characters", (() => { const e = v({ t: "steps", items: ["x"], beats: Array.from({ length: 20 }, () => "y".repeat(400)) }).el; return e.beats.length === 12 && e.beats[0][1].length === 200; })());
  check("beats: a validated element validates the same again (kept scenes)", J(v(b).el) === J(b));
  check("beats: an element without beats has no beats key (old scenes unchanged)", !("beats" in v({ t: "steps", items: ["x"] }).el));
  check("beats: their sentences are part of the answer's speech", grsToAnswer([{ t: "scene", speech: "Hi." }, b]).speech === "Hi. First a. Then b. Back to a. No part.");
  check("the prompt teaches beats (and marks that wait for their sentence)", /"beats"/.test(GRS_SYSTEM) && /A mark may take "say"/.test(GRS_SYSTEM) && GRS_SYSTEM.split("\n").some((l) => /^\{"t":"steps".*"beats"/.test(l) && !v(JSON.parse(l)).error));
}
check("every fixture line is valid", FIX.every((f) => f.lines.every((l) => !v(l).error)), FIX.flatMap((f) => f.lines.map((l) => v(l).error).filter(Boolean)).join("; "));
check("the fixtures cover every component", (() => { const used = new Set(FIX.flatMap((f) => f.lines.map((l) => v(l).el?.t))); return G.TYPES.every((t) => used.has(t)); })(), G.TYPES.filter((t) => !FIX.some((f) => f.lines.some((l) => v(l).el?.t === t))).join(", "));

// ---------- Forgiving input: the shapes models send instead of the documented ones ----------
{
  const J = (x) => JSON.stringify(x);
  check("old scenes read exactly as before (documented shapes are untouched)", J(v({ t: "kv", items: [["a", "b"]] }).el.items) === '[["a","b"]]' && J(v({ t: "table", head: ["h"], rows: [["1", "2"]] }).el.rows) === '[["1","2"]]' && J(v({ t: "graph", n: ["a:A", "b:B"], e: ["a>b:x", "b<a"] }).el.e) === '[{"a":"a","b":"b","l":"x"},{"a":"a","b":"b"}]' && J(v({ t: "chart", labels: ["a"], data: [1] }).el) === '{"t":"chart","labels":["a"],"data":[1]}' && J(v({ t: "plot", fn: ["x"], x: [-2, 2] }).el.x) === "[-2,2]");
  check("kv / timeline: an object, \"key: value\" strings and {when, what} rows are read as pairs", J(v({ t: "kv", items: { Formula: "H2O", Density: 1 } }).el.items) === '[["Formula","H2O"],["Density","1"]]' && J(v({ t: "timeline", items: [{ when: "1914", what: "War" }, { year: 1918, event: "Armistice" }, "1919: Treaty", "1920 – League", "10:30 - Lunch"] }).el.items) === '[["1914","War"],["1918","Armistice"],["1919","Treaty"],["1920","League"],["10:30","Lunch"]]');
  check("kv: rows that aren't pairs are dropped, not the whole element", J(v({ t: "kv", items: [["a", "b"], "no pair here", 7, ["only one"]] }).el.items) === '[["a","b"]]');
  check("table: an empty cell keeps its column; rows as objects get their keys as the header", J(v({ t: "table", head: ["a", "b", "c"], rows: [["1", "", 3], [null, "x", "y"]] }).el.rows) === '[["1","","3"],["","x","y"]]' && J(v({ t: "table", rows: [{ name: "Earth", moons: 1 }, { name: "Mars", moons: 2, rings: "no" }] }).el) === '{"t":"table","head":["name","moons","rings"],"rows":[["Earth","1",""],["Mars","2","no"]]}');
  const ge = (n, e) => v({ t: "graph", n, e }).el.e;
  check("edges: Mermaid arrows (-->, -.->, --, <->, <--, →) read like the short ones", J(ge(["a", "b"], ["a --> b", "a -.-> b: maybe", "a -- b", "a <-> b", "a <-- b", "a → b", "a ==> b"])) === '[{"a":"a","b":"b"},{"a":"a","b":"b","l":"maybe","dash":true},{"a":"a","b":"b","none":true},{"a":"a","b":"b","both":true},{"a":"b","b":"a"},{"a":"a","b":"b"},{"a":"a","b":"b"}]');
  check("edges: ids with a hyphen, node labels instead of ids, {from, to, label}, and loops all connect", J(ge(["co2-in:CO₂", "leaf:Leaf"], ["co2-in>leaf", "CO₂>Leaf:in", { from: "leaf", to: "co2-in", label: "out" }, "leaf>leaf:grows"])) === '[{"a":"co2-in","b":"leaf"},{"a":"co2-in","b":"leaf","l":"in"},{"a":"leaf","b":"co2-in","l":"out"},{"a":"leaf","b":"leaf","l":"grows"}]');
  check("graph with edges only: the nodes are the edges' ends", J(v({ t: "graph", e: ["Seed --> Plant: grows", "Plant>Seed"] }).el.n.map((n) => n.id)) === '["Seed","Plant"]' && v({ t: "state", e: ["a>b"] }).el.n.length === 2 && !!v({ t: "graph", e: [] }).error);
  check("bullets / steps: one string of lines becomes the items", J(v({ t: "bullets", items: "- one\n* two\n3. three" }).el.items) === '["one","two","three"]' && v({ t: "steps", items: "Heat the water. Add the salt. Stir." }).el.items.length === 3);
  check("chart: {label: value}, [[label, value]] and [{label, value}] become labels + data; [[x, y]] becomes points", [{ A: 1, B: 2 }, [["A", 1], ["B", 2]], [{ label: "A", value: 1 }, { name: "B", y: 2 }]].every((data) => J(v({ t: "chart", data }).el) === '{"t":"chart","labels":["A","B"],"data":[1,2]}') && J(v({ t: "chart", kind: "scatter", data: [[1, 2], [3, 4]] }).el.pts) === "[[1,2],[3,4]]");
  check("plot / transform: a range written backwards is put right, an empty one dropped", J(v({ t: "plot", fn: ["x"], x: [4, -4], y: [2, 2] }).el) === '{"t":"plot","fn":["x"],"x":[-4,4]}' && J(v({ t: "transform", fn: "x", y: [9, -9] }).el.y) === "[-9,9]");
  const all = (text) => { const r = G.parseAll(text); return `${r.els.map((e) => e.t).join()} ${r.stats.valid}/${r.stats.invalid}`; };
  check("parser: one object wrapping the whole scene is unpacked (its title becomes the scene)", all('{"title":"T","speech":"Hi.","elements":[{"t":"text","x":"a"},{"t":"bullets","items":["x"]}]}') === "scene,text,bullets 3/0" && G.parseAll('{"title":"T","elements":[{"t":"text","x":"a"}]}').els[0].title === "T");
  check("parser: the legacy answer shape is still not GRS (so the fallback still runs)", all('{"speech":"x","visuals":[{"type":"card","html":"<b>"}]}') === " 0/1");
  check("parser: a raw line break or tab inside a string, and trailing commas, are repaired", all('{"t":"code","x":"a\n\tb",}\n{"t":"bullets","items":["a","b",],}') === "code,bullets 2/0" && G.parseAll('{"t":"code","x":"a\n\tb"}').els[0].x === "a\n\tb" && G.repairJson('{"a":"x,}",}') === '{"a":"x,}"}');
  check("parser: a line whose string never closed is dropped; the lines after it still draw", all('{"t":"text","x":"never closed\n{"t":"bullets","items":["x"]}\n  { "t": "text","x":"ok"}') === "bullets,text 2/1" && all('{"t":"text","x":"mentions {\\"t\\": in passing"}\n{"t":"text","x":"b"}') === "text,text 2/0");
}

// ---------- The streaming parser ----------
const sample = [
  '{"t":"scene","title":"Water cycle","speech":"Water evaporates, condenses and falls again."}',
  '{"t":"graph","layout":"cycle","n":["e:Evaporation","c:Condensation","p:Rain {heavy}"],"e":["e>c","c>p","p>e"]}',
  '{"t":"nonsense","x":1}',
  '{"t":"text","x":"A string with \\"quotes\\", braces } { and a newline\\n inside."}',
  "this is prose the model should not have written",
  '{"t":"chart","kind":"bar","labels":["a","b"],"data":[1,2]}',
].join("\n");
for (const size of [1, 2, 3, 7, 50]) {
  const got = [];
  const p = G.createParser({ onElement: (e) => got.push(e.t) });
  for (let i = 0; i < sample.length; i += size) p.push(sample.slice(i, i + size));
  const st = p.end();
  check(`parser with ${size}-char chunks: 4 elements in order, 1 dropped`, got.join(",") === "scene,graph,text,chart" && st.invalid === 1, `${got} ${JSON.stringify(st)}`);
}
{
  const seen = [];
  const p = G.createParser({ onElement: (e) => seen.push(e.t) });
  p.push('{"t":"scene","title":"x"}\n{"t":"text","x":"hel');
  check("an element is emitted the moment its line completes (before the stream ends)", seen.join() === "scene");
  p.push('lo"}');
  check("…and the next one as soon as its brace closes", seen.join() === "scene,text");
}
{
  const got = [];
  const p = G.createParser({ onElement: (e) => got.push(e.t) });
  p.push('```json\n[{"t":"title","x":"A"}, {"t":"text","x":"B"}]\n```');
  p.push('\n{"t":"text","x":"never closed"\n{"t":"bullets","items":["x"]}');
  const st = p.end();
  check("code fences, wrapping arrays, several per line all parse; an unclosed line is dropped", got.join() === "title,text,bullets" && st.invalid >= 1, `${got} ${JSON.stringify(st)}`);
}
{
  const got = [];
  const p = G.createParser({ onElement: (e) => got.push(e) });
  p.push('{"t":"text","x":"cut off at the end');
  p.end();
  check("a stream cut mid-object is closed and kept when possible", got[0]?.x === "cut off at the end");
}

// ---------- Layout engine ----------
const nodes = (n) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, l: i % 3 ? `Node ${i}` : `A much longer label number ${i}` }));
const chain = (n) => Array.from({ length: n - 1 }, (_, i) => ({ a: `n${i}`, b: `n${i + 1}` }));
const tree = (n) => Array.from({ length: n - 1 }, (_, i) => ({ a: `n${Math.floor(i / 2)}`, b: `n${i + 1}` }));
const dense = (n) => [...tree(n), { a: `n${n - 1}`, b: "n0" }, { a: "n1", b: `n${n - 2}` }];
for (const layout of ["lr", "tb", "layered", "tree", "cycle", "radial", "mind", "htree"]) {
  let ok = true, why = "";
  for (const [name, n, edges] of [["chain", 6, chain(6)], ["tree", 12, tree(12)], ["dense", 15, dense(15)], ["single", 1, []], ["wide", 25, tree(25)]]) {
    const L = G.layoutGraph(nodes(n), edges, { layout });
    if (L.nodes.length !== n || G.overlaps(L.nodes) || L.nodes.some((x) => !Number.isFinite(x.x) || x.x - x.w / 2 < 0 || x.y - x.h / 2 < 0 || x.x + x.w / 2 > L.width || x.y + x.h / 2 > L.height)) { ok = false; why += `${name} `; }
  }
  check(`layout "${layout}": every node placed, inside the bounds, no overlaps`, ok, why);
}
{
  const L = G.layoutGraph(nodes(4), chain(4), { layout: "lr" });
  check("lr flows left to right", L.nodes.every((n, i) => !i || n.x > L.nodes[i - 1].x));
  const T = G.layoutGraph(nodes(7), tree(7), { layout: "tree" });
  const kids = T.nodes.filter((n) => ["n1", "n2"].includes(n.id));
  check("tree: the parent is centred over its children and above them", Math.abs(T.nodes[0].x - (kids[0].x + kids[1].x) / 2) < 2 && kids.every((k) => k.y > T.nodes[0].y));
  const mindN = ["c:Topic", "a:One", "b:Two", "a1:Leaf", "a2:Leaf 2", "b1:Leaf 3"].map((x) => ({ id: x.split(":")[0], l: x.split(":")[1] })), mindE = [["c", "a"], ["c", "b"], ["a", "a1"], ["a", "a2"], ["b1", "b"]].map(([a, b]) => ({ a, b }));
  for (const layout of ["mind", "htree"]) {
    const M = G.layoutGraph(mindN, mindE, { layout }), by = Object.fromEntries(M.nodes.map((n) => [n.id, n]));
    check(`${layout}: nodes know their depth and main branch (edge direction doesn't matter)`, by.c.depth === 0 && by.a.depth === 1 && by.b1.depth === 2 && by.a1.branch === 0 && by.a2.branch === 0 && by.b1.branch === 1 && by.b.branch === 1, JSON.stringify(M.nodes.map((n) => [n.id, n.depth, n.branch])));
    if (layout === "htree") check("htree: the root at the left, each level a column to the right, a parent beside the middle of its children", by.c.x < by.a.x && by.a.x < by.a1.x && Math.abs(by.a1.x - by.a1.w / 2 - (by.b1.x - by.b1.w / 2)) < 1 && Math.abs(by.a.y - (by.a1.y + by.a2.y) / 2) < 1 && M.height < M.width);
  }
  const gap = (l) => { const Lg = G.layoutGraph([{ id: "a", l: "A" }, { id: "b", l: "B" }], [{ a: "a", b: "b", ...(l ? { l } : {}) }], { layout: "lr" }); return Lg.nodes[1].x - Lg.nodes[1].w / 2 - (Lg.nodes[0].x + Lg.nodes[0].w / 2); };
  check("a labelled edge gets a gap wide enough for its label", gap("a fairly long label") >= G.textW("a fairly long label", 11) + 20 && gap("") < gap("a fairly long label") && gap("") === gap());
}

// ---------- Safe expressions ----------
const ok = (s, x, want) => { const c = G.compileExpr(s); return c.ok && Math.abs(c.f(x) - want) < 1e-9; };
check("expressions evaluate: powers, functions, implicit multiplication, constants", ok("x^2 - 2", 3, 7) && ok("2sin(x)", Math.PI / 2, 2) && ok("3(x+1)", 1, 6) && ok("y = 2pi x", 1, 2 * Math.PI) && ok("|x|", -4, 4) && ok("-x^2", 2, -4) && ok("e^x", 0, 1));
const evil = ["alert(1)", "x.constructor", "constructor", "this", "process.exit()", "x => x", "'a'", "x[0]", "require('fs')", "__proto__", "x;y", "globalThis", "(() => 1)()", "x=1", "Function('return 1')()", "a".repeat(300)];
check("the expression parser rejects code", evil.every((s) => !G.compileExpr(s).ok), evil.filter((s) => G.compileExpr(s).ok).join(" | "));
check("…and never uses eval or Function", !/\beval\s*\(|new Function|Function\(/.test(fs.readFileSync(path.resolve("ui/ghost-render-core.js"), "utf8").replace(/\/\/.*$/gm, "")));
check("the renderer never parses model text as HTML", !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(fs.readFileSync(path.resolve("ui/ghost-render.js"), "utf8").replace(/\/\/.*$/gm, "")));

// ---------- Interactivity: plot params, quiz, slides ----------
{
  const c = G.compileExpr("a sin(b x) + c", ["a", "b", "c"]);
  check("compileExpr with params: named params evaluate", c.ok && Math.abs(c.f(Math.PI / 2, { a: 2, b: 1, c: 1 }) - 3) < 1e-9 && c.f(1, {}) === 0);
  check("compileExpr with params: \"ab\" is a·b, \"abs\" stays the function", G.compileExpr("ab", ["a", "b"]).f(0, { a: 2, b: 3 }) === 6 && G.compileExpr("abs(x)", ["a", "b"]).f(-3) === 3);
  const evilP = ["alert(1)", "x.constructor", "constructor", "a.constructor", "a[0]", "this", "__proto__", "globalThis", "a=1", "(() => a)()"];
  check("compileExpr with params still rejects code", evilP.every((s) => !G.compileExpr(s, ["a", "b"]).ok), evilP.filter((s) => G.compileExpr(s, ["a", "b"]).ok).join(" | "));
  check("a param can't be named like a function, constant, x or a prototype key", ["sin", "pi", "e", "x", "constructor", "__proto__", "toString", "A b", ""].every((k) => !G.paramName(k)) && G.paramName("a") && G.paramName("k2"));
  check("unknown params are still rejected", !G.compileExpr("a x + q", ["a"]).ok);
  const p = v({ t: "plot", fn: ["a x^2", "zz(x)"], params: { a: [3, -2, 9], b: [1, 1], sin: [0, 1], constructor: [0, 1], c: [0, "x"], d: [0, 1], e2: [0, 1], f2: [0, 1] } }).el;
  check("plot params: ranges ordered, defaults clamped, bad names/ranges dropped, at most 4", JSON.stringify(p.params?.a) === "[-2,3,3]" && !["b", "sin", "constructor", "c"].some((k) => Object.hasOwn(p.params, k)) && Object.keys(p.params).length <= 4 && p.fn.join() === "a x^2", JSON.stringify(p));
  check("plot: a param expression is rejected without its params", !!v({ t: "plot", fn: ["a x"] }).error);
  const q = v({ t: "quiz", q: "2+2?", opts: ["3", "4", { x: "5" }], a: 7, why: "Count.", evil: 1 }).el;
  check("quiz: validated, answer index clamped to the options", q?.a === 2 && q.opts.length === 3 && !("evil" in q));
  check("quiz: needs a question and 2+ options", !!v({ t: "quiz", opts: ["a", "b"] }).error && !!v({ t: "quiz", q: "?", opts: ["a"] }).error);
  check("slides: scene slides and element slide flags validate", v({ t: "scene", slides: true }).el.slides === true && v({ t: "text", x: "a", slide: true }).el.slide === true && v({ t: "text", x: "a", slide: "nope" }).el.slide === undefined);
}

// ---------- New components: schema and maths ----------
{
  const pn = v({ t: "punnett", p1: "Aa", p2: "Aa", key: { A: "tall", a: "short" }, trait: "height" }).el;
  check("punnett: validates", pn?.p1 === "Aa" && pn.key.A === "tall");
  check("punnett: mismatched or bad parents are rejected", !!v({ t: "punnett", p1: "Aa", p2: "Bb" }).error && !!v({ t: "punnett", p1: "Aa", p2: "AaBb" }).error && !!v({ t: "punnett", p1: "A1", p2: "Aa" }).error && !!v({ t: "punnett", p1: "AaBbCc", p2: "AaBbCc" }).error);
  const m = G.punnett("Aa", "Aa");
  check("punnett Aa × Aa: AA 1 · Aa 2 · aa 1, phenotypes 3 : 1", JSON.stringify(m.genotypes) === '[["AA",1],["Aa",2],["aa",1]]' && JSON.stringify(m.phenotypes) === '[["A",3],["a",1]]' && m.total === 4, JSON.stringify(m));
  const di = G.punnett("AaBb", "AaBb");
  check("punnett AaBb × AaBb: 16 cells, 9 genotypes, 9 : 3 : 3 : 1", di.total === 16 && di.genotypes.length === 9 && di.phenotypes.map(([, n]) => n).join(":") === "9:3:3:1");
  check("punnett Aa × aa: 1 : 1", JSON.stringify(G.punnett("Aa", "aa").genotypes) === '[["Aa",2],["aa",2]]');

  const pt = v({ t: "ptree", branches: [["R", "3/5", [["R", "2/4"], ["B", 0.5]]], ["B", "40%", [["R", 0.75], ["B", 0.25]]], ["bad", "x"]] }).el;
  check("ptree: fractions, percents and decimals read; bad branches dropped", pt?.branches.length === 2 && pt.branches[0][1] === 0.6 && pt.branches[1][1] === 0.4, JSON.stringify(pt));
  const paths = G.ptreePaths(pt.branches);
  check("ptree: path products (3/5·2/4 = 0.3 … all add to 1)", paths.length === 4 && Math.abs(paths[0].p - 0.3) < 1e-12 && Math.abs(paths[3].p - 0.1) < 1e-12 && Math.abs(paths.reduce((a, x) => a + x.p, 0) - 1) < 1e-12 && paths[2].path.join() === "B,R");
  check("ptree: depth and size are capped", (() => { const deep = (d) => (d ? [["x", 0.5, deep(d - 1)]] : [["x", 0.5]]); const el = v({ t: "ptree", branches: deep(9) }).el; let k = 0, b = el.branches; while (b?.[0]?.[2]) { k++; b = b[0][2]; } return k <= 3; })());

  const bx = G.boxStats([1, 2, 3, 4, 5, 6, 7, 8]);
  check("boxplot stats: [1…8] → Q1 2.5, median 4.5, Q3 6.5", bx.min === 1 && bx.q1 === 2.5 && bx.med === 4.5 && bx.q3 === 6.5 && bx.max === 8);
  const bo = G.boxStats([10, 12, 13, 14, 15, 16, 60]);
  check("boxplot stats: odd count and an outlier", bo.med === 14 && bo.q1 === 12 && bo.q3 === 16 && bo.out.join() === "60" && bo.hi === 16);
  check("boxplot: five numbers are sorted; no data is rejected", v({ t: "boxplot", five: [5, 1, 3, 2, 4] }).el.five.join() === "1,2,3,4,5" && !!v({ t: "boxplot", label: "x" }).error && !!v({ t: "boxplot", data: [1] }).error);

  const fr = v({ t: "fraction", parts: [[3, 4, "three quarters"], "2/3", [1, 0], [99, 2], [1, 100]] }).el;
  check("fraction: parts validate, zero/huge denominators dropped, numerators capped", fr?.parts.length === 3 && fr.parts[1].join() === "2,3" && fr.parts[2].join() === "8,2", JSON.stringify(fr));
  check("fraction maths: 6/8 = 3/4, 7/4 = 1 3/4", (() => { const a = G.fraction(6, 8), b = G.fraction(7, 4); return a.n === 3 && a.d === 4 && a.value === 0.75 && b.whole === 1 && b.rem === 3; })());

  const bal = (s) => G.balanceEquation(s).coefs?.join(",");
  check("equation: Fe + O2 -> Fe2O3 balances to 4, 3, 2", bal("Fe + O2 -> Fe2O3") === "4,3,2");
  check("equation: CH4, C3H8 combustion, Ca(OH)2 + HCl, KMnO4 + HCl", bal("CH4 + O2 -> CO2 + H2O") === "1,2,1,2" && bal("C3H8+O2=CO2+H2O") === "1,5,3,4" && bal("Ca(OH)2 + HCl → CaCl2 + H2O") === "1,2,1,2" && bal("KMnO4 + HCl -> KCl + MnCl2 + H2O + Cl2") === "2,16,2,2,8,5");
  check("equation: hydrates and state symbols read", JSON.stringify(G.formulaAtoms("CuSO4·5H2O")) === '{"Cu":1,"S":1,"O":9,"H":10}' && bal("H2(g) + O2(g) -> H2O(l)") === "2,1,2");
  check("equation: impossible or ambiguous reactions report it", !G.balanceEquation("H2O -> H2O2").ok && /more than one/.test(G.balanceEquation("H2 + O2 -> H2O + H2O2").error) && !G.balanceEquation("H2 + O2").ok);
  check("equation: given coefficients are checked", G.equationCheck(G.parseEquation("2H2 + O2 -> 2H2O").lhs, G.parseEquation("2H2 + O2 -> 2H2O").rhs).ok && !G.equationCheck(G.parseEquation("H2 + O2 -> H2O").lhs, G.parseEquation("H2 + O2 -> H2O").rhs).ok);
  check("equation: validates; unreadable reactions are rejected", v({ t: "equation", x: "Fe + O2 -> Fe2O3", balance: true }).el?.balance === true && !!v({ t: "equation", x: "hello -> world" }).error && !!v({ t: "equation", x: "<script>" }).error);
  check("equation: the size is capped (≤ 8 species)", !G.parseEquation("H + H + H + H + H -> H2 + H2 + H2 + H2").ok);

  const mx = v({ t: "matrix", rows: [[1, 2], [3, 4]], op: "det", hl: [[0, 1], [9, 9], ["x", 0]] }).el;
  check("matrix: validates, out-of-range highlights dropped, op case-insensitive", mx?.hl.length === 1 && mx.op === "det" && v({ t: "matrix", rows: [[1]], op: "T" }).el.op === "t");
  check("matrix: ragged, empty, non-numeric and >6×6 are rejected or cut", !!v({ t: "matrix", rows: [[1, 2], [3]] }).error && !!v({ t: "matrix", rows: [] }).error && !!v({ t: "matrix", rows: [["a"]] }).error && v({ t: "matrix", rows: Array(9).fill(Array(9).fill(1)) }).el.rows.length === 6);
  check("matrix maths: det [[1,2],[3,4]] = −2, a 3×3, singular = 0, non-square → null; transpose", G.matDet([[1, 2], [3, 4]]) === -2 && G.matDet([[6, 1, 1], [4, -2, 5], [2, 8, 7]]) === -306 && G.matDet([[1, 2], [2, 4]]) === 0 && G.matDet([[1, 2, 3]]) === null && JSON.stringify(G.matT([[1, 2, 3], [4, 5, 6]])) === "[[1,4],[2,5],[3,6]]");

  const tf = v({ t: "transform", fn: "x^2", ops: [["shift", 2, 0], ["stretch", 1, 2], ["reflect", "x"], ["explode"], ["stretch", 0, 0]] }).el;
  check("transform: ops validate, unknown dropped, zero stretches clamped", tf?.ops.length === 4 && tf.ops[3][1] === 0.05, JSON.stringify(tf));
  const g = G.transformFn((x) => x * x, [["shift", 2, 0], ["stretch", 1, 2], ["reflect", "x"]]);
  check("transform maths: x² shifted right 2, stretched ×2, reflected → −2(x − 2)²", g(5) === -18 && g(2) === -0 + 0 && G.transformLabel([["shift", 2, 0], ["stretch", 1, 2], ["reflect", "x"]]) === "y = −2f(x − 2)");
  check("transform: a bad expression is rejected", !!v({ t: "transform", fn: "alert(1)" }).error);
}

// ---------- Accessibility: every element has a text alternative ----------
{
  const els = FIX.flatMap((f) => f.lines.map((l) => v(l).el)).filter((e) => e && e.t !== "scene" && e.t !== "mark");
  const bad = els.filter((e) => { try { return !G.summary(e) || G.summary(e) === e.t; } catch { return true; } }).map((e) => e.t);
  check("every fixture element has a summary", !bad.length, bad.join(", "));
  check("chart summaries read the data (\"Bar chart: A 3, B 5\")", G.summary(v({ t: "chart", kind: "bar", labels: ["A", "B"], data: [3, 5] }).el) === "Bar chart: A 3, B 5");
  check("graph summaries read the edges", /Sunlight → Leaf \(light energy\)/.test(G.summary(v(FIX.find((f) => f.name === "Flow (LR)").lines[0]).el)));
}

// ---------- Performance: three.js only for 3D ----------
{
  const src = fs.readFileSync(path.resolve("ui/ghost-render.js"), "utf8").replace(/\/\/.*$/gm, "");
  check("the renderer never imports or fetches three.js itself", !/import\s*\(|from\s+["']three|three\.module|fetch\(|showme:three/.test(src));
}

// ---------- The prompt ----------
const examples = GRS_SYSTEM.split("EXAMPLES")[1].split("\n").filter((l) => l.startsWith("{"));
const qs = GRS_SYSTEM.split("EXAMPLES")[1].split("\n").filter((l) => l.startsWith("Q:"));
check(`the system prompt has 6–10 worked examples (${qs.length}), every line valid GRS`, qs.length >= 6 && qs.length <= 10 && examples.every((l) => { try { return !v(JSON.parse(l)).error; } catch { return false; } }));
check("the prompt keeps the untrusted wrapping and asks for GRS only", /untrusted/i.test(buildGrsPrompt({ question: "q", ctx: { outline: "[s1] div", url: "https://a.b" } })) && /GRS lines only/.test(buildGrsPrompt({ question: "q", ctx: {} })));
const doc = fs.readFileSync(path.resolve("docs/ghost-render.md"), "utf8");
check("docs/ghost-render.md documents every component", G.TYPES.every((t) => doc.includes(`\`${t}\``)), G.TYPES.filter((t) => !doc.includes(`\`${t}\``)).join(", "));
{
  const a = grsToAnswer([{ t: "scene", title: "T", speech: "Hello." }, { t: "mark", ref: "s3", l: "here", st: "arrow" }, { t: "text", x: "x", say: "More." }]);
  check("GRS → answer: speech joined, marks become annotations", a.speech === "Hello. More." && a.visuals[0]?.items[0]?.ref === "s3" && a.visuals[0].items[0].style === "arrow");
}
// Token sizes: a fixture-sized GRS answer vs a typical legacy card.
const grsTokens = FIX.map((f) => G.estimateTokens(G.toJsonl(f.lines.map((l) => v(l).el))));
console.log(`   GRS answer sizes (fixtures): median ~${grsTokens.sort((a, b) => a - b)[grsTokens.length >> 1]} tokens, max ~${Math.max(...grsTokens)}`);

// ---------- Every component in a headless page ----------
const shots = process.env.GP_SHOTS || fs.mkdtempSync(path.join(os.tmpdir(), "gp-ghost-render-"));
fs.mkdirSync(shots, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_|^ELECTRON_RUN_AS_NODE$/.test(k)));
const bin = process.env.GP_ELECTRON || path.resolve(process.platform === "win32" ? "node_modules/electron/dist/electron.exe" : "node_modules/electron/dist/electron");
for (const theme of ["night", "day"]) {
  const out = await new Promise((resolve) => {
    // The window's throwaway profile is made here and removed when the window has gone (~47 MB each;
    // left behind in a /tmp that lives in memory, they add up fast).
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), "gp-render-ud-"));
    const c = spawn(bin, [path.resolve("test/fixtures/ghost-render-main.mjs")], { env: { ...env, GP_TEST_OUT: shots, GP_GALLERY_THEME: theme, GP_TEST_PROFILE: profile } });
    let buf = "";
    c.stdout.on("data", (d) => { buf += d; });
    const t = setTimeout(() => c.kill(), 90_000);
    c.on("exit", () => { clearTimeout(t); setTimeout(() => { fs.rmSync(profile, { recursive: true, force: true }); resolve(buf); }, 500); });
  });
  const m = out.match(/^RESULTS (.*)$/m);
  const r = m ? JSON.parse(m[1]) : null;
  if (theme === "night") {
    check("the gallery loads headless", !!r, out.slice(-800));
    const bad = r?.results.filter((x) => !x.ok || !x.drawn) ?? [];
    check(`every fixture draws without errors (${r?.results.length ?? 0} scenes)`, r && !bad.length, JSON.stringify(bad));
    check("no console errors", r && !r.errors.length, r?.errors.join("\n"));
    for (const c of r?.checks ?? []) check(`page: ${c.name}`, c.pass, c.info);
    check("the page self-checks ran", (r?.checks?.length ?? 0) >= 42, JSON.stringify(r?.checks?.length));
    check("the 3D parts scenes build (or report no WebGL)", r && r.frames.length >= 2 && r.frames.every((f) => f === "ok" || f === "nowebgl"), JSON.stringify(r?.frames));
    check("only the real object's 3D scene (the Arduino) gets true colours and neutral light", !r?.frames.includes("ok") || (r.reals.filter(Boolean).length === 1 && r.reals[r.frames.length - 1] === true), JSON.stringify(r?.reals));
  } else check("the Day theme gallery draws too", !!r && r.results.every((x) => x.ok), JSON.stringify(r?.results.filter((x) => !x.ok)));
  const shot = out.match(/^SHOT (.*)$/m)?.[1]?.trim();
  if (shot) console.log(`   screenshot: ${shot}`);
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Ghost Render checks passed");
process.exit(failures ? 1 : 0);
