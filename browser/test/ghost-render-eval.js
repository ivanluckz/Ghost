// Ghost Render eval: how well and how fast models answer in GRS.
//
//   node test/ghost-render-eval.js            offline (npm run test:render-eval): replays saved raw model
//                                              outputs (test/fixtures/ghost-render-eval-raw.js) through the
//                                              <think> filter and GhostRenderCore.createParser in random
//                                              chunks, and asserts the parser's robustness numbers.
//   node test/ghost-render-eval.js --live     live (npm run eval:render): ~30 typical questions (science,
//                                              maths, CS, history, geography, biology; Grade 9 to university)
//                                              through the real GRS_SYSTEM and streamSee, on every provider
//                                              with a key in the environment: GEMINI_API_KEY, OPENROUTER_API_KEY.
//     --models=gemini:gemini-3.8-flash,openrouter:google/gemini-3-flash-preview   pick models (else the fast default)
//     --thinking=minimal|low|model             the thinking setting (default minimal)
//     --only=5                                 the first N questions · --save=<dir> keeps every raw answer
import fs from "node:fs";
import path from "node:path";
import "../ui/ghost-render-core.js";
import { GRS_SYSTEM, buildGrsPrompt } from "../electron/ghost-render-ai.js";
import { thinkFilter } from "../src/llm-stream.js";
import { RAW } from "./fixtures/ghost-render-eval-raw.js";

const G = globalThis.GhostRenderCore;
const args = Object.fromEntries(process.argv.slice(2).map((a) => { const [k, v] = a.replace(/^--/, "").split("="); return [k, v ?? true]; }));
let failures = 0;
const check = (label, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"} ${label}${!ok && extra ? `\n   ${extra}` : ""}`); if (!ok) failures++; };
const median = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const p90 = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.ceil(s.length * 0.9) - 1)] : null; };
const pad = (s, n) => String(s ?? "–").padEnd(n).slice(0, n);
const lpad = (s, n) => String(s ?? "–").padStart(n);

/** Feeds text through the think filter and a parser in the given chunk sizes. → { els, stats, firstAt } (firstAt: chars read when the first element was drawn) */
function replay(raw, chunks) {
  const els = [], filter = thinkFilter();
  let read = 0, firstAt = null;
  const p = G.createParser({ onElement: (e) => { els.push(e); if (firstAt == null) firstAt = read; } });
  for (let i = 0, k = 0; i < raw.length; k++) {
    const n = typeof chunks === "function" ? chunks(k) : chunks;
    const piece = raw.slice(i, i + n); i += n; read = i;
    const out = filter(piece);
    if (out) p.push(out);
  }
  return { els, stats: p.end(), firstAt };
}
let seed = 7;
const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

if (!args.live) {
  // ---------- Offline: the parser on real-looking raw outputs ----------
  const rows = [];
  for (const f of RAW) {
    const whole = replay(f.raw, f.raw.length + 1);
    const ones = replay(f.raw, 1);
    const random = replay(f.raw, () => 1 + Math.floor(rand() * 40));
    const same = [ones, random].every((r) => r.stats.valid === whole.stats.valid && r.stats.invalid === whole.stats.invalid && JSON.stringify(r.els) === JSON.stringify(whole.els));
    check(`${f.id}: ${f.valid} valid, ${f.invalid} dropped (got ${whole.stats.valid}, ${whole.stats.invalid})`, whole.stats.valid === f.valid && whole.stats.invalid === f.invalid, whole.stats.errors.join("; "));
    check(`${f.id}: the same elements in 1-char, random and whole chunks`, same);
    check(`${f.id}: first element drawn is ${f.first ?? "none"}`, (whole.els[0]?.t ?? null) === f.first);
    if (f.valid) check(`${f.id}: the first element is drawn before the stream ends`, ones.firstAt != null && ones.firstAt < f.raw.length || f.valid === 1);
    rows.push({ id: f.id, valid: whole.stats.valid, invalid: whole.stats.invalid, noise: whole.stats.noise, chars: f.raw.length, firstAt: ones.firstAt, types: [...new Set(whole.els.map((e) => e.t))].join(" ") });
  }
  const tv = rows.reduce((a, r) => a + r.valid, 0), ti = rows.reduce((a, r) => a + r.invalid, 0);
  const expectV = RAW.reduce((a, f) => a + f.valid, 0);
  const salvaged = RAW.filter((f) => f.valid > 0).length;
  console.log("\n" + pad("fixture", 22) + lpad("valid", 6) + lpad("drop", 6) + lpad("noise", 7) + lpad("1st@", 7) + lpad("chars", 7) + "  components");
  for (const r of rows) console.log(pad(r.id, 22) + lpad(r.valid, 6) + lpad(r.invalid, 6) + lpad(r.noise, 7) + lpad(r.firstAt, 7) + lpad(r.chars, 7) + "  " + r.types);
  const firstShare = rows.filter((r) => r.firstAt != null).map((r) => r.firstAt / r.chars);
  // At a typical 100 tokens/s (≈ 400 chars/s), when would the first element be drawn after the first token?
  const simMs = rows.filter((r) => r.firstAt != null).map((r) => Math.round(r.firstAt / 0.4));
  console.log(`\nOffline: ${RAW.length} outputs · ${tv} valid / ${tv + ti} elements (${((100 * tv) / (tv + ti)).toFixed(1)}%) · ${ti} dropped · ${salvaged}/${RAW.length} outputs draw something`);
  console.log(`First element after ${Math.round(100 * median(firstShare))}% of the output (median), ≈ ${median(simMs)} ms after the first token at 100 tok/s (p90 ${p90(simMs)} ms)`);
  check(`robustness: all ${expectV} expected elements recovered`, tv === expectV);
  check(`robustness: only the ${RAW.reduce((a, f) => a + f.invalid, 0)} broken lines are dropped, nothing else`, ti === RAW.reduce((a, f) => a + f.invalid, 0));
  check("robustness: every output with GRS in it draws something", salvaged === RAW.filter((f) => f.first).length);
  check("streaming: the first element arrives within the first 45% of the output (median)", median(firstShare) <= 0.45);
  console.log(failures ? `\nghost-render-eval: ${failures} check(s) FAILED` : "\nghost-render-eval: all offline checks passed");
  process.exit(failures ? 1 : 0);
}

// ---------- Live: real models, the real prompt ----------
const { streamSee } = await import("../src/llm-stream.js");
const { fastModel, chatModels } = await import("../src/providers.js");

const QUESTIONS = [
  ["biology", "G9", "How does photosynthesis work?"],
  ["biology", "G10", "What's the difference between mitosis and meiosis?"],
  ["biology", "G11", "Show me the parts of a plant cell"],
  ["biology", "uni", "How does an action potential travel along a neuron?"],
  ["biology", "G12", "How does natural selection lead to antibiotic resistance?"],
  ["chemistry", "G9", "Draw a water molecule and explain its bonds"],
  ["chemistry", "G10", "What is the electron configuration of sodium?"],
  ["chemistry", "G11", "Why does the rate of reaction increase with temperature?"],
  ["chemistry", "uni", "Explain SN1 versus SN2 reactions"],
  ["physics", "G9", "What's the difference between series and parallel circuits?"],
  ["physics", "G10", "Show the forces on a box sliding down a ramp"],
  ["physics", "G11", "How do transverse and longitudinal waves differ?"],
  ["physics", "uni", "Explain the photoelectric effect"],
  ["maths", "G9", "Solve 3x − 5 = 16"],
  ["maths", "G10", "Prove Pythagoras' theorem"],
  ["maths", "G11", "What does the graph of y = x² − 4x + 3 look like?"],
  ["maths", "G12", "What is the derivative of sin x, and why?"],
  ["maths", "uni", "Explain eigenvalues and eigenvectors geometrically"],
  ["cs", "G10", "How does binary search work?"],
  ["cs", "G11", "Walk me through bubble sort on 5 2 8 1"],
  ["cs", "G12", "How does a hash table handle collisions?"],
  ["cs", "uni", "Compare the time complexity of common sorting algorithms"],
  ["cs", "uni", "How does TCP's three-way handshake work?"],
  ["history", "G9", "Why did World War One start?"],
  ["history", "G10", "What were the main causes of the French Revolution?"],
  ["history", "G11", "Timeline of the Cold War"],
  ["history", "uni", "Compare the Athenian and Spartan systems of government"],
  ["geography", "G9", "Explain the water cycle"],
  ["geography", "G10", "How do tectonic plates cause earthquakes?"],
  ["geography", "G12", "How has the world's population grown since 1800?"],
];

const env = process.env;
const targets = [];
if (env.GEMINI_API_KEY) targets.push({ id: "gemini", provider: { kind: "gemini", label: "Gemini", key: env.GEMINI_API_KEY, base: env.GP_GEMINI_BASE || "https://generativelanguage.googleapis.com" } });
if (env.OPENROUTER_API_KEY) targets.push({ id: "openrouter", provider: { kind: "openai", label: "OpenRouter", key: env.OPENROUTER_API_KEY, base: "https://openrouter.ai/api/v1", headers: { "X-Title": "Ghost-Prime eval" } } });
if (!targets.length) { console.log("ghost-render-eval --live: no GEMINI_API_KEY or OPENROUTER_API_KEY in the environment, nothing to run."); process.exit(0); }

async function listModels(t) {
  try {
    if (t.id === "gemini") {
      const r = await fetch(`${t.provider.base}/v1beta/models?pageSize=200`, { headers: { "x-goog-api-key": t.provider.key }, signal: AbortSignal.timeout(15000) });
      return ((await r.json()).models ?? []).map((m) => m.name.replace(/^models\//, ""));
    }
    const r = await fetch(`${t.provider.base}/models`, { headers: { authorization: `Bearer ${t.provider.key}` }, signal: AbortSignal.timeout(15000) });
    return chatModels(t.id, await r.json());
  } catch (err) { console.warn(`${t.id}: couldn't list models (${err.message})`); return []; }
}

const wanted = String(args.models || "").split(",").filter(Boolean).map((s) => { const i = s.indexOf(":"); return [s.slice(0, i), s.slice(i + 1)]; });
const runs = [];
for (const t of targets) {
  const picks = wanted.filter(([id]) => id === t.id).map(([, m]) => m);
  if (!picks.length) { const m = fastModel(t.id, await listModels(t), t.id === "gemini" ? "gemini-flash-latest" : "google/gemini-flash-latest"); picks.push(m); }
  for (const model of picks) runs.push({ t, model });
}

const thinking = typeof args.thinking === "string" ? args.thinking : "minimal";
const qs = QUESTIONS.slice(0, Number(args.only) || QUESTIONS.length);
const saveDir = typeof args.save === "string" ? args.save : null;
if (saveDir) fs.mkdirSync(saveDir, { recursive: true });

for (const { t, model } of runs) {
  const provider = { ...t.provider, model };
  const results = [];
  const one = async ([subject, level, q], i) => {
    const t0 = Date.now();
    let firstEl = null;
    const types = [];
    const p = G.createParser({ onElement: (e) => { if (firstEl == null) firstEl = Date.now() - t0; types.push(e.t); } });
    try {
      const r = await streamSee({ system: GRS_SYSTEM, prompt: buildGrsPrompt({ question: q, ctx: { title: `${subject} (${level})`, url: "https://example.edu/lesson" } }), provider, maxTokens: 2500, thinking, onText: (d) => p.push(d) });
      const stats = p.end();
      if (saveDir) fs.writeFileSync(path.join(saveDir, `${t.id}-${model.replace(/\W+/g, "_")}-${String(i).padStart(2, "0")}.txt`), r.text);
      results[i] = { q, subject, level, valid: stats.valid, dropped: stats.invalid, noise: stats.noise, firstTok: r.firstTokenMs, firstEl, ms: r.ms, out: r.usage?.output, think: r.usage?.thinking, types, scene: types[0] === "scene" };
    } catch (err) {
      results[i] = { q, subject, level, error: String(err.message ?? err).slice(0, 80), valid: 0, dropped: 0, types: [] };
    }
  };
  // Three at a time: quick, without tripping free-tier rate limits.
  for (let i = 0; i < qs.length; i += 3) await Promise.all(qs.slice(i, i + 3).map((x, k) => one(x, i + k)));

  console.log(`\n=== ${t.id} · ${model} · thinking ${thinking} ===`);
  console.log(pad("subject", 10) + pad("lvl", 4) + lpad("ok", 4) + lpad("drop", 5) + lpad("1st tok", 9) + lpad("1st el", 8) + lpad("total", 8) + lpad("out", 6) + lpad("think", 6) + "  components / question");
  for (const r of results) {
    if (r.error) { console.log(pad(r.subject, 10) + pad(r.level, 4) + "  ERROR " + r.error); continue; }
    console.log(pad(r.subject, 10) + pad(r.level, 4) + lpad(r.valid, 4) + lpad(r.dropped, 5) + lpad(r.firstTok, 9) + lpad(r.firstEl, 8) + lpad(r.ms, 8) + lpad(r.out, 6) + lpad(r.think, 6) + "  " + r.types.slice(1).join(" ") + "  · " + r.q.slice(0, 40));
  }
  const ok = results.filter((r) => !r.error);
  const v = ok.reduce((a, r) => a + r.valid, 0), d = ok.reduce((a, r) => a + r.dropped, 0);
  const comps = {};
  for (const r of ok) for (const x of r.types.slice(1)) comps[x] = (comps[x] ?? 0) + 1;
  console.log(`Summary: ${ok.length}/${results.length} answered · ${v} valid, ${d} dropped (${v + d ? ((100 * v) / (v + d)).toFixed(1) : 0}%) · scene first ${ok.filter((r) => r.scene).length}/${ok.length}`);
  console.log(`  first element median ${median(ok.map((r) => r.firstEl))} ms (p90 ${p90(ok.map((r) => r.firstEl))}) · first token median ${median(ok.map((r) => r.firstTok))} ms · total median ${median(ok.map((r) => r.ms))} ms`);
  console.log(`  output tokens median ${median(ok.map((r) => r.out))} · thinking tokens median ${median(ok.map((r) => r.think))}`);
  console.log(`  components: ${Object.entries(comps).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k}×${n}`).join(" ")}`);
}
