// What Ghost-Prime itself can do, for the agents (the sidebar's ghost_help tool, deep research about
// Ghost-Prime): the README (the full manual) split into sections, plus what the running app reports
// live (setManualLive in main.js): every Settings row, every Ctrl+K command and the keyboard shortcuts.
// So the agent never says a feature doesn't exist without looking, and never searches the web for it.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const README = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "README.md");
let sections = null;
let live = () => ({});

/** main.js: () => ({ settings: [{title, desc, group}], commands: [{title, keys, group}], shortcuts: [{keys, action}] }) */
export function setManualLive(fn) { live = typeof fn === "function" ? fn : () => ({}); }

/** The README as sections: { title: "Heading > Sub", text }. Code-heavy developer sections are kept too. */
export function readmeSections(md = null) {
  if (!md && sections) return sections;
  const src = md ?? (() => { try { return fs.readFileSync(README, "utf8"); } catch { return ""; } })();
  const out = [];
  let trail = [], buf = [];
  const flush = () => { const text = buf.join("\n").trim(); if (text && trail.length) out.push({ title: trail.filter(Boolean).join(" > "), text }); buf = []; };
  let inCode = false;
  for (const line of src.split("\n")) {
    if (/^```/.test(line)) inCode = !inCode;
    const h = !inCode && line.match(/^(#{1,4})\s+(.*)/);
    if (h) { flush(); const lvl = h[1].length; trail = trail.slice(0, lvl - 1); trail[lvl - 1] = h[2].replace(/[*_`]/g, "").trim(); continue; }
    buf.push(line);
  }
  flush();
  // Long sections become several pieces: one per "- **Feature:**" bullet (titled with it), else by paragraph.
  const pieces = [];
  for (const s of out) {
    if (s.text.length <= 2400) { pieces.push(s); continue; }
    const bullets = s.text.split(/\n(?=- \*\*)/);
    if (bullets.length > 3) {
      for (const b of bullets) {
        const name = b.match(/^- \*\*([^*]{2,80}?):?\*\*/)?.[1]?.replace(/:$/, "");
        for (let i = 0; i < b.length; i += 2400) pieces.push({ title: name ? `${s.title} > ${name}` : s.title, text: b.slice(i, i + 2400).trim() });
      }
      continue;
    }
    const paras = s.text.split(/\n(?=\s*\n)/);
    let cur = "";
    for (const p of paras) { if ((cur + p).length > 2400 && cur) { pieces.push({ title: s.title, text: cur.trim() }); cur = ""; } cur += p + "\n"; }
    if (cur.trim()) pieces.push({ title: s.title, text: cur.trim() });
  }
  if (!md) sections = pieces;
  return pieces;
}

function liveDocs() {
  let l = {};
  try { l = live() ?? {}; } catch {}
  const docs = [];
  for (const r of l.settings ?? []) if (r?.title) docs.push({ title: `Setting: ${r.title}${r.group ? ` (Settings → ${r.group})` : ""}`, text: [r.desc, r.options ? `Choices: ${r.options}` : ""].filter(Boolean).join(" ") || r.title, kind: "setting" });
  for (const c of l.commands ?? []) if (c?.title) docs.push({ title: `Ctrl+K command: ${c.title}`, text: [c.sub, c.keys ? `Shortcut: ${c.keys}` : "", c.keywords ? `(${c.keywords})` : ""].filter(Boolean).join(" ") || c.title, kind: "command" });
  if (l.shortcuts?.length) docs.push({ title: "Keyboard shortcuts", text: l.shortcuts.map((s) => `${s.keys}: ${s.action}`).join("\n"), kind: "shortcuts" });
  return docs;
}

const STOP = new Set("a an the and or of to in on for with is are be it this that how do does i can you my me what where which there use using ghost prime ghostprime browser".split(" "));
const stem = (w) => w.replace(/(ing|ed|es|s)$/, "");
const words = (s) => String(s ?? "").toLowerCase().match(/[a-z0-9+#.:/-]{2,}/g)?.map((w) => w.replace(/[.:/-]+$/, "")).filter((w) => w && !STOP.has(w)).map(stem) ?? [];

/** The best-matching manual pieces for a question, as text the model can read. */
export function searchManual(query, { limit = 8, maxChars = 14000 } = {}) {
  const docs = [...readmeSections(), ...liveDocs()];
  const q = [...new Set(words(query))];
  if (!q.length) return { hits: [], text: overview() };
  const N = docs.length;
  const df = new Map(q.map((w) => [w, docs.filter((d) => (d._w ??= new Set(words(`${d.title} ${d.text}`))).has(w)).length]));
  const scored = docs.map((d) => {
    const tw = new Set(words(d.title)); d._w ??= new Set(words(`${d.title} ${d.text}`));
    let sc = 0;
    for (const w of q) { if (!d._w.has(w)) continue; const idf = Math.log(1 + N / (1 + df.get(w))); sc += idf * (tw.has(w) ? 3 : 1); }
    const phrase = String(query).toLowerCase().trim();
    if (phrase.length > 4 && `${d.title} ${d.text}`.toLowerCase().includes(phrase)) sc += 4;
    return { d, sc };
  }).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, limit);
  let used = 0; const parts = [];
  for (const { d } of scored) { const t = `## ${d.title}\n${d.text}`.slice(0, 3000); if (used + t.length > maxChars) break; used += t.length; parts.push(t); }
  return { hits: scored.map(({ d }) => d), text: parts.length ? parts.join("\n\n") : `Nothing in the manual matches "${query}". Sections:\n${overview()}` };
}

/** The manual's table of contents (top-level headings). */
export function overview() {
  const tops = [...new Set(readmeSections().map((s) => s.title.split(" > ").slice(0, 2).join(" > ")))];
  return tops.slice(0, 160).map((t) => `- ${t}`).join("\n");
}

/** Is a question about Ghost-Prime itself (its features, settings, how to do something in it)? */
export const aboutGhostPrime = (q) => /\bghost[\s-]?prime\b|\bthis browser\b|\bghost:\/\/|\bin ghost\b|\bthe ghost (browser|buddy|sidebar)\b|\byour (features|settings|shortcuts|capabilities)\b|\bwhat can you do\b/i.test(String(q ?? ""));
