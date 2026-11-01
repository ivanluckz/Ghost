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
check("plot with only bad expressions is rejected", !!v({ t: "plot", fn: ["alert(1)"] }).error);
check("3D parts: unknown primitives are dropped", v({ t: "3d", parts: [{ p: "box" }, { p: "script" }] }).el?.parts.length === 1);
check("mark needs a target", !!v({ t: "mark", l: "x" }).error && !!v({ t: "mark", ref: "s3" }).el);
check("every fixture line is valid", FIX.every((f) => f.lines.every((l) => !v(l).error)), FIX.flatMap((f) => f.lines.map((l) => v(l).error).filter(Boolean)).join("; "));
check("the fixtures cover every component", (() => { const used = new Set(FIX.flatMap((f) => f.lines.map((l) => v(l).el?.t))); return G.TYPES.every((t) => used.has(t)); })(), G.TYPES.filter((t) => !FIX.some((f) => f.lines.some((l) => v(l).el?.t === t))).join(", "));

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
for (const layout of ["lr", "tb", "layered", "tree", "cycle", "radial", "mind"]) {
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
}

// ---------- Safe expressions ----------
const ok = (s, x, want) => { const c = G.compileExpr(s); return c.ok && Math.abs(c.f(x) - want) < 1e-9; };
check("expressions evaluate: powers, functions, implicit multiplication, constants", ok("x^2 - 2", 3, 7) && ok("2sin(x)", Math.PI / 2, 2) && ok("3(x+1)", 1, 6) && ok("y = 2pi x", 1, 2 * Math.PI) && ok("|x|", -4, 4) && ok("-x^2", 2, -4) && ok("e^x", 0, 1));
const evil = ["alert(1)", "x.constructor", "constructor", "this", "process.exit()", "x => x", "'a'", "x[0]", "require('fs')", "__proto__", "x;y", "globalThis", "(() => 1)()", "x=1", "Function('return 1')()", "a".repeat(300)];
check("the expression parser rejects code", evil.every((s) => !G.compileExpr(s).ok), evil.filter((s) => G.compileExpr(s).ok).join(" | "));
check("…and never uses eval or Function", !/\beval\s*\(|new Function|Function\(/.test(fs.readFileSync(path.resolve("ui/ghost-render-core.js"), "utf8").replace(/\/\/.*$/gm, "")));
check("the renderer never parses model text as HTML", !/innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/.test(fs.readFileSync(path.resolve("ui/ghost-render.js"), "utf8").replace(/\/\/.*$/gm, "")));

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
    const c = spawn(bin, [path.resolve("test/fixtures/ghost-render-main.mjs")], { env: { ...env, GP_TEST_OUT: shots, GP_GALLERY_THEME: theme } });
    let buf = "";
    c.stdout.on("data", (d) => { buf += d; });
    const t = setTimeout(() => c.kill(), 90_000);
    c.on("exit", () => { clearTimeout(t); resolve(buf); });
  });
  const m = out.match(/^RESULTS (.*)$/m);
  const r = m ? JSON.parse(m[1]) : null;
  if (theme === "night") {
    check("the gallery loads headless", !!r, out.slice(-800));
    const bad = r?.results.filter((x) => !x.ok || !x.drawn) ?? [];
    check(`every fixture draws without errors (${r?.results.length ?? 0} scenes)`, r && !bad.length, JSON.stringify(bad));
    check("no console errors", r && !r.errors.length, r?.errors.join("\n"));
    check("the 3D parts scenes build (or report no WebGL)", r && r.frames.length >= 2 && r.frames.every((f) => f === "ok" || f === "nowebgl"), JSON.stringify(r?.frames));
  } else check("the Day theme gallery draws too", !!r && r.results.every((x) => x.ok), JSON.stringify(r?.results.filter((x) => !x.ok)));
  const shot = out.match(/^SHOT (.*)$/m)?.[1]?.trim();
  if (shot) console.log(`   screenshot: ${shot}`);
}
console.log(failures ? `\n${failures} check(s) failed` : "\nAll Ghost Render checks passed");
process.exit(failures ? 1 : 0);
