// The study knowledge graph's store (README "Study knowledge graph"): concepts, the links between them,
// the sources each came from, MYP subjects/units, and a mastery score that rises with good answers and
// decays slowly over time (spaced-repetition style). Plain Node, no Electron and no AI: electron/knowledge.js
// does the watching (pages you study, highlights, Library saves, Watch-along) and the concept extraction,
// and serves ghost://concepts and ghost://palace. Kept only on this PC, in knowledge.json.
//
//   const kg = new KnowledgeStore({ file, now })
//   kg.enabled / kg.setOptions({ enabled, allow, dwellS })       opt-in, off by default
//   kg.list({ unitId, subject, weak, due, q, limit }) → concepts (with .mastery = the decayed value now)
//   kg.get(id) → concept + { unit, links: [{ id, name, mastery }] }
//   kg.search(q) → concepts ranked by name/summary words
//   kg.upsert({ name, summary, subject, unit, unitId, related, flashcards, source }) → { concept, created }
//   kg.addSource(idOrName, source) → concept | null          source: { kind, title, url, ref, text }
//   kg.recordResult(id, score 0..1, kind) → concept | null    kind: quiz | flashcard | explain | exam | review
//   kg.units() / createUnit({ subject, name }) / renameUnit(id, { subject, name }) / moveConcept(id, unitId)
//   kg.link(a, b, why) / kg.forget({ conceptId | unitId | all })
//   kg.on("change", ({ type, id }) => …)

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// IB MYP subject groups, with the short names students use ("I&S – Industrial Revolution").
export const SUBJECTS = [
  { id: "langlit", name: "Language & literature", short: "Lang & lit", hue: 340, k: "english literature poetry novel essay language and literature" },
  { id: "langacq", name: "Language acquisition", short: "Lang acq", hue: 300, k: "french spanish german chinese mandarin language acquisition vocabulary grammar" },
  { id: "is", name: "Individuals & societies", short: "I&S", hue: 28, k: "history geography economics individuals and societies i&s civics politics revolution war empire" },
  { id: "sciences", name: "Sciences", short: "Sciences", hue: 190, k: "science physics chemistry biology electricity cell atom energy force" },
  { id: "maths", name: "Mathematics", short: "Maths", hue: 220, k: "math maths mathematics algebra geometry trigonometry probability statistics function equation" },
  { id: "arts", name: "Arts", short: "Arts", hue: 270, k: "art arts music drama visual art dance film" },
  { id: "phe", name: "Physical & health education", short: "PHE", hue: 140, k: "pe phe physical health education fitness sport nutrition" },
  { id: "design", name: "Design", short: "Design", hue: 50, k: "design technology coding programming computer science product digital design cycle" },
  { id: "other", name: "Other", short: "Other", hue: 0, k: "" },
];
const SUBJECT_BY = new Map(SUBJECTS.flatMap((s) => [[s.id, s], [s.name.toLowerCase(), s], [s.short.toLowerCase(), s]]));

export const KINDS = ["page", "highlight", "library", "flashcard", "watchalong", "quiz", "note"];
export const RESULT_KINDS = { quiz: 0.35, flashcard: 0.25, explain: 0.45, exam: 0.5, review: 0.15 };
export const DEFAULT_ALLOW = ["*.edu", "*.ac.*", "*.sch.*", "*.k12.*", "wikipedia.org", "khanacademy.org", "bbc.co.uk", "britannica.com", "ibo.org",
  "managebac.com", "toddle.app", "coursera.org", "edx.org", "brilliant.org", "quizlet.com", "physicsclassroom.com", "mathsisfun.com", "desmos.com",
  "chemguide.co.uk", "savemyexams.com", "kognity.com", "ck12.org", "openstax.org", "nationalgeographic.com", "history.com", "w3schools.com", "developer.mozilla.org"];

const START_MASTERY = 0.22; // a concept you only read about
const STABILITY0 = 3; // days before it starts to fade noticeably
const FLOOR = 0.35; // what's never quite forgotten (a fraction of what was learned)
const MAX_STABILITY = 45; // days: even a well-known concept comes back for review within about six weeks
const DAY = 86400_000;
const MAX_CONCEPTS = 3000, MAX_SOURCES = 40, MAX_RESULTS = 60, MAX_CARDS = 30;

const str = (v, n) => String(v ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const clamp01 = (v) => Math.max(0, Math.min(1, Number(v) || 0));

// ---------- Names: normalising and fuzzy matching (no embeddings) ----------
const STOPW = new Set(["the", "a", "an", "of", "and", "in", "on", "to", "for", "law", "s"]);
const stem = (w) => (w.length > 4 ? w.replace(/(ies)$/, "y").replace(/(sses)$/, "ss").replace(/([^s])s$/, "$1") : w);
/** "The Ohm's Law (V = IR)" → "ohm law"; used as the dedupe key. */
export function normName(name) {
  const s = String(name ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/\([^)]*\)/g, " ").replace(/['’`]s\b/g, "").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = s.split(" ").filter(Boolean).map(stem);
  while (words.length > 1 && ["the", "a", "an"].includes(words[0])) words.shift();
  return words.join(" ");
}
const wordsOf = (key) => key.split(" ").filter((w) => w && !STOPW.has(w));
// Edit distance with swapped letters counting once (optimal string alignment): "mitochondira" is one typo.
function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let pp = null, prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (pp && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], pp[j - 2] + 1);
    }
    pp = prev; prev = cur;
  }
  return prev[n];
}
// Is `short` an acronym of the words in `key`? Initials ("ac" = alternating current), or letters taken in
// order starting with the first word's initial and ending inside the last word ("dna" = deoxyribonucleic acid).
function isAcronym(short, key) {
  const w = wordsOf(key);
  if (short.length < 2 || short.length > 6 || w.length < 2 || !/^[a-z0-9]+$/.test(short)) return false;
  if (w.map((x) => x[0]).join("") === short) return true;
  if (short[0] !== w[0][0] || !w.at(-1).includes(short.at(-1))) return false;
  const all = w.join("");
  let i = 0;
  for (const ch of all) if (ch === short[i]) i++;
  return i === short.length;
}
/** How alike two names are, 0..1 (1 = the same concept). */
export function nameSimilarity(a, b) {
  const ka = normName(a), kb = normName(b);
  if (!ka || !kb) return 0;
  if (ka === kb) return 1;
  const ca = ka.replace(/ /g, ""), cb = kb.replace(/ /g, "");
  if (ca === cb) return 0.98; // "photo synthesis" / "photosynthesis"
  // An acronym of the other ("dna" / "deoxyribonucleic acid"), or the parenthetical one: "Deoxyribonucleic acid (DNA)".
  const paren = (s) => (String(s).match(/\(([^)]+)\)/)?.[1] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (isAcronym(ca, kb) || isAcronym(cb, ka)) return 0.9;
  if ((paren(a) && paren(a) === cb) || (paren(b) && paren(b) === ca)) return 0.95;
  const wa = new Set(wordsOf(ka)), wb = new Set(wordsOf(kb));
  const inter = [...wa].filter((w) => wb.has(w)).length, uni = new Set([...wa, ...wb]).size || 1;
  const jac = inter / uni;
  const edit = 1 - lev(ca, cb) / Math.max(ca.length, cb.length);
  // Short names need a closer spelling ("cell" ≠ "cello"), long ones tolerate typos ("mitochondira").
  const editOk = Math.min(ca.length, cb.length) >= 6 ? edit : edit - 0.12;
  return Math.max(jac * 0.95, editOk);
}
export const MERGE_AT = 0.84;

export function subjectOf(v) {
  const s = String(v ?? "").toLowerCase().trim();
  if (!s) return SUBJECTS.at(-1);
  if (SUBJECT_BY.has(s)) return SUBJECT_BY.get(s);
  if (/^i\s*&\s*s|individuals|societ|history|geograph|econom/.test(s)) return SUBJECT_BY.get("is");
  if (/scien|physic|chemi|biolog/.test(s)) return SUBJECT_BY.get("sciences");
  if (/math/.test(s)) return SUBJECT_BY.get("maths");
  if (/lit|english/.test(s)) return SUBJECT_BY.get("langlit");
  if (/acqui|french|spanish|german|mandarin|chinese/.test(s)) return SUBJECT_BY.get("langacq");
  if (/design|comput|cod|program|tech/.test(s)) return SUBJECT_BY.get("design");
  if (/\bpe\b|phe|physical|health|sport/.test(s)) return SUBJECT_BY.get("phe");
  if (/art|music|drama|dance|film/.test(s)) return SUBJECT_BY.get("arts");
  return SUBJECTS.at(-1);
}

/** Does a host match the allow list (entries: "example.com" matches it and its subdomains; "*.edu", "*.ac.*" are patterns)? */
export function hostAllowed(host, list) {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  if (!h) return false;
  for (const raw of list ?? []) {
    const e = String(raw).toLowerCase().trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
    if (!e) continue;
    if (e.includes("*")) {
      const re = new RegExp(`^${e.split(".").map((p) => (p === "*" ? "[^.]+(?:\\.[^.]+)*?" : p.replace(/[-]/g, "\\-"))).join("\\.")}$`);
      if (re.test(h)) return true;
      // "*.edu" also matches "mit.edu" (its own suffix) — the regex above does; "*.ac.*" matches "ox.ac.uk".
    } else if (h === e || h.endsWith(`.${e}`)) return true;
  }
  return false;
}

// ---------- Mastery ----------
/** The mastery now, after the time since the last review (a forgetting curve with a floor). */
export function masteryAt(c, now = Date.now()) {
  const m = clamp01(c.m ?? START_MASTERY), S = Math.max(0.5, c.stability ?? STABILITY0);
  const days = Math.max(0, (now - (c.reviewedAt ?? c.createdAt ?? now)) / DAY);
  const R = Math.exp(-days / S);
  return clamp01(m * (FLOOR + (1 - FLOOR) * R));
}
/** Due for review: it has faded noticeably since the last review, or it's still weak. */
export function isDue(c, now = Date.now()) {
  const days = (now - (c.reviewedAt ?? c.createdAt ?? now)) / DAY;
  return days >= Math.max(0.5, c.stability ?? STABILITY0) || masteryAt(c, now) < 0.4;
}
export const level = (m) => (m >= 0.7 ? "strong" : m >= 0.4 ? "ok" : "weak");
/** One result applied to a concept (pure; returns the new { m, stability, reviewedAt }). */
export function applyResult(c, score, kind, now = Date.now()) {
  const s = clamp01(score), w = RESULT_KINDS[kind] ?? 0.3;
  const cur = masteryAt(c, now);
  // An EMA towards the score, a little stronger for a right answer on a weak concept.
  const m = clamp01(cur + w * (s - cur) + (s >= 0.6 ? 0.04 : 0));
  let S = Math.max(0.5, c.stability ?? STABILITY0);
  S = s >= 0.6 ? Math.min(MAX_STABILITY, S * (1.3 + s)) : Math.max(0.5, S * (0.55 + 0.3 * s));
  return { m, stability: Math.round(S * 100) / 100, reviewedAt: now };
}

// ---------- The store ----------
export class KnowledgeStore extends EventEmitter {
  #saveTimer = null;
  constructor({ file = null, now = () => Date.now() } = {}) {
    super();
    this.setMaxListeners(50);
    this.file = file;
    this.now = now;
    let d = {};
    if (file) try { d = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    this.opts = { enabled: false, allow: [...DEFAULT_ALLOW], study: [], dwellS: 45, ...(d.opts ?? {}) };
    this.unitList = Array.isArray(d.units) ? d.units : [];
    this.concepts = Array.isArray(d.concepts) ? d.concepts : [];
    this.links = Array.isArray(d.links) ? d.links : [];
  }

  get enabled() { return !!this.opts.enabled; }
  setOptions(o = {}) {
    if (typeof o.enabled === "boolean") this.opts.enabled = o.enabled;
    if (Array.isArray(o.allow)) this.opts.allow = [...new Set(o.allow.map((x) => str(x, 120).toLowerCase()).filter(Boolean))].slice(0, 300);
    if (Array.isArray(o.study)) this.opts.study = [...new Set(o.study.map((x) => str(x, 2000)).filter(Boolean))].slice(-500);
    if (Number.isFinite(Number(o.dwellS))) this.opts.dwellS = Math.max(3, Math.min(900, Number(o.dwellS)));
    this.#changed({ type: "options" });
    return { ...this.opts };
  }

  #changed(ev) {
    if (this.file) {
      clearTimeout(this.#saveTimer);
      this.#saveTimer = setTimeout(() => this.flush(), 400);
    }
    this.emit("change", ev);
  }
  flush() {
    clearTimeout(this.#saveTimer);
    if (!this.file) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, opts: this.opts, units: this.unitList, concepts: this.concepts, links: this.links }));
      fs.renameSync(tmp, this.file);
    } catch {}
  }

  // ----- Units -----
  units() {
    return this.unitList.map((u) => {
      const sub = subjectOf(u.subject), cs = this.concepts.filter((c) => c.unitId === u.id);
      const ms = cs.map((c) => masteryAt(c, this.now()));
      return { ...u, subjectName: sub.name, subjectShort: sub.short, hue: sub.hue, label: `${sub.short} – ${u.name}`, count: cs.length,
        mastery: ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : null, weak: ms.filter((m) => m < 0.4).length };
    }).sort((a, b) => a.subjectName.localeCompare(b.subjectName) || a.name.localeCompare(b.name));
  }
  unit(id) { return this.unitList.find((u) => u.id === id) ?? null; }
  /** The unit for (subject, name): an existing one with a similar name in that subject, else a new one. */
  findOrCreateUnit({ subject, name }) {
    const sub = subjectOf(subject);
    const n = str(name, 80) || "General";
    const same = this.unitList.filter((u) => subjectOf(u.subject).id === sub.id);
    let best = null, bestS = 0;
    for (const u of same) { const s = nameSimilarity(u.name, n); if (s > bestS) { best = u; bestS = s; } }
    if (best && bestS >= 0.8) return best;
    return this.createUnit({ subject: sub.id, name: n });
  }
  createUnit({ subject, name }) {
    let n = str(name, 80) || "New unit";
    if (n === n.toLowerCase()) n = n[0].toUpperCase() + n.slice(1); // "electricity" → "Electricity"
    const u = { id: `u-${randomUUID().slice(0, 8)}`, subject: subjectOf(subject).id, name: n, createdAt: this.now() };
    this.unitList.push(u);
    this.#changed({ type: "unit", id: u.id });
    return u;
  }
  renameUnit(id, { subject, name } = {}) {
    const u = this.unit(id);
    if (!u) return null;
    if (name != null && str(name, 80)) u.name = str(name, 80);
    if (subject != null) u.subject = subjectOf(subject).id;
    this.#changed({ type: "unit", id });
    return u;
  }
  moveConcept(id, unitId) {
    const c = this.#c(id);
    if (!c || !this.unit(unitId)) return null;
    c.unitId = unitId; c.updatedAt = this.now();
    this.#changed({ type: "update", id });
    return c;
  }

  // ----- Concepts -----
  #c(id) { return this.concepts.find((c) => c.id === id) ?? null; }
  #view(c) {
    const now = this.now(), m = masteryAt(c, now), u = this.unit(c.unitId), sub = subjectOf(u?.subject);
    return { id: c.id, name: c.name, summary: c.summary, unitId: c.unitId, unit: u ? u.name : null, subject: sub.id, subjectName: sub.name, subjectShort: sub.short, hue: sub.hue,
      mastery: Math.round(m * 1000) / 1000, level: level(m), due: isDue(c, now), lastReviewed: c.reviewedAt ?? null, createdAt: c.createdAt, updatedAt: c.updatedAt,
      sourceCount: c.sources.length, sources: c.sources, flashcards: c.flashcards ?? [], results: c.results ?? [], aliases: c.aliases ?? [] };
  }
  /** The closest existing concept to a name (same subject first), or null. */
  match(name, { subject } = {}) {
    const key = normName(name);
    if (!key) return null;
    const exact = this.concepts.find((c) => c.key === key || (c.aliases ?? []).some((a) => normName(a) === key));
    if (exact) return exact;
    const sub = subject ? subjectOf(subject).id : null;
    let best = null, bestS = 0;
    for (const c of this.concepts) {
      const cs = subjectOf(this.unit(c.unitId)?.subject).id;
      if (sub && cs !== sub && sub !== "other" && cs !== "other") continue; // across subjects only an exact key merges
      const s = Math.max(nameSimilarity(c.name, name), ...(c.aliases ?? []).map((a) => nameSimilarity(a, name)));
      if (s > bestS) { best = c; bestS = s; }
    }
    return bestS >= MERGE_AT ? best : null;
  }
  list({ unitId, subject, weak, due, q, limit = 2000 } = {}) {
    let out = this.concepts.map((c) => this.#view(c));
    if (unitId) out = out.filter((c) => c.unitId === unitId);
    if (subject) { const s = subjectOf(subject).id; out = out.filter((c) => c.subject === s); }
    if (weak) out = out.filter((c) => c.level === "weak");
    if (due) out = out.filter((c) => c.due);
    if (q) return this.search(q, { from: out, limit });
    return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }
  get(id) {
    const c = this.#c(id);
    if (!c) return null;
    const v = this.#view(c);
    v.links = this.links.filter((l) => l.a === id || l.b === id).map((l) => { const o = this.#c(l.a === id ? l.b : l.a); return o ? { id: o.id, name: o.name, mastery: masteryAt(o, this.now()), why: l.why ?? "" } : null; }).filter(Boolean);
    return v;
  }
  search(q, { from = null, limit = 20 } = {}) {
    const qk = normName(q), qw = wordsOf(qk);
    if (!qk) return [];
    const list = from ?? this.concepts.map((c) => this.#view(c));
    return list.map((c) => {
      const sim = Math.max(nameSimilarity(c.name, q), ...c.aliases.map((a) => nameSimilarity(a, q)));
      const hay = normName(`${c.name} ${c.summary} ${c.unit ?? ""} ${c.subjectName}`);
      const hits = qw.filter((w) => hay.includes(w)).length / Math.max(1, qw.length);
      return { c, s: Math.max(sim, hits * 0.8) };
    }).filter((x) => x.s >= 0.4).sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.c);
  }

  /** Adds a concept or merges it into the one it duplicates. → { concept (view), created } */
  upsert({ name, summary = "", subject, unit, unitId, related = [], flashcards = [], source = null, aliases = [] } = {}) {
    const nm = str(name, 90);
    if (!nm || !normName(nm)) return null;
    const u = (unitId && this.unit(unitId)) || this.findOrCreateUnit({ subject, name: unit });
    let c = this.match(nm, { subject: u.subject });
    const created = !c;
    const now = this.now();
    if (!c) {
      if (this.concepts.length >= MAX_CONCEPTS) return null;
      c = { id: `c-${randomUUID().slice(0, 10)}`, name: nm, key: normName(nm), unitId: u.id, summary: str(summary, 600), m: START_MASTERY, stability: STABILITY0,
        createdAt: now, updatedAt: now, reviewedAt: null, sources: [], flashcards: [], results: [], aliases: [] };
      this.concepts.push(c);
    } else {
      if (nm.toLowerCase() !== c.name.toLowerCase() && !(c.aliases ?? []).some((a) => a.toLowerCase() === nm.toLowerCase())) c.aliases = [...(c.aliases ?? []), nm].slice(-8);
      if (str(summary, 600).length > (c.summary?.length ?? 0) * 1.4) c.summary = str(summary, 600); // a fuller summary wins
      c.updatedAt = now;
    }
    for (const a of aliases) { const s = str(a, 90); if (s && !(c.aliases ?? []).includes(s) && s !== c.name) c.aliases = [...(c.aliases ?? []), s].slice(-8); }
    for (const f of flashcards ?? []) this.#card(c, f);
    if (source) this.#source(c, source);
    for (const r of related ?? []) {
      const o = this.match(r, { subject: u.subject });
      if (o && o.id !== c.id) this.#link(c.id, o.id, "");
    }
    this.#changed({ type: created ? "add" : "update", id: c.id });
    return { concept: this.#view(c), created };
  }
  #card(c, f) {
    const q = str(f?.q ?? f?.front, 300), a = str(f?.a ?? f?.back, 600);
    if (!q || !a) return;
    c.flashcards ??= [];
    if (c.flashcards.some((x) => normName(x.q) === normName(q))) return;
    c.flashcards.push({ q, a });
    if (c.flashcards.length > MAX_CARDS) c.flashcards.shift();
  }
  #source(c, s) {
    const kind = KINDS.includes(s?.kind) ? s.kind : "note";
    const src = { id: `s-${randomUUID().slice(0, 8)}`, kind, title: str(s.title, 200), url: str(s.url, 2000), ref: s.ref != null ? str(s.ref, 200) : null,
      text: str(s.text, 400), at: s.at ?? this.now() };
    // The same page / highlight / item again: refresh it, don't pile up.
    const dup = c.sources.findIndex((x) => x.kind === src.kind && ((src.ref && x.ref === src.ref) || (!src.ref && src.url && x.url === src.url)));
    if (dup >= 0) c.sources.splice(dup, 1);
    c.sources.unshift(src);
    if (c.sources.length > MAX_SOURCES) c.sources.length = MAX_SOURCES;
    c.updatedAt = this.now();
  }
  addSource(idOrName, source) {
    let c = this.#c(idOrName) ?? this.match(idOrName);
    if (!c && typeof idOrName === "string" && source?.subject) return this.upsert({ name: idOrName, subject: source.subject, unit: source.unit, source })?.concept ?? null;
    if (!c) return null;
    this.#source(c, source ?? {});
    for (const f of source?.flashcards ?? []) this.#card(c, f);
    this.#changed({ type: "update", id: c.id });
    return this.#view(c);
  }
  addFlashcards(id, cards) { const c = this.#c(id); if (!c) return null; for (const f of cards ?? []) this.#card(c, f); this.#changed({ type: "update", id }); return this.#view(c); }
  recordResult(id, score, kind = "quiz") {
    const c = this.#c(id);
    if (!c || !Number.isFinite(Number(score))) return null;
    const k = RESULT_KINDS[kind] != null ? kind : "quiz";
    const s = Number(score) > 1 ? clamp01(Number(score) / 100) : clamp01(score); // 0..1, or a percentage
    Object.assign(c, applyResult(c, s, k, this.now()));
    c.results = [...(c.results ?? []), { at: this.now(), score: Math.round(s * 1000) / 1000, kind: k }].slice(-MAX_RESULTS);
    if (k === "quiz" || k === "exam" || k === "explain") this.#source(c, { kind: "quiz", title: `${k === "explain" ? "Explain-it-back" : k === "exam" ? "Exam question" : "Quiz"}: ${Math.round(s * 100)}%`, ref: `r-${c.results.length}-${this.now()}` });
    c.updatedAt = this.now();
    this.#changed({ type: "result", id, score: s, kind: k });
    return this.#view(c);
  }
  #link(a, b, why) {
    if (a === b) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const l = this.links.find((l) => l.a === x && l.b === y);
    if (l) { l.w = Math.min(10, (l.w ?? 1) + 1); if (why) l.why = str(why, 120); return; }
    this.links.push({ a: x, b: y, w: 1, why: str(why, 120) });
  }
  link(a, b, why = "") { if (!this.#c(a) || !this.#c(b)) return false; this.#link(a, b, why); this.#changed({ type: "link", id: a }); return true; }
  allLinks() { return this.links.map((l) => ({ ...l })); }

  /** Forget one concept, a whole unit (its concepts too), or everything (options are kept). */
  forget({ conceptId, unitId, all } = {}) {
    if (all) { this.concepts = []; this.links = []; this.unitList = []; this.#changed({ type: "forget", all: true }); return true; }
    let ids = [];
    if (conceptId) ids = this.concepts.filter((c) => c.id === conceptId).map((c) => c.id);
    if (unitId) { ids = this.concepts.filter((c) => c.unitId === unitId).map((c) => c.id); this.unitList = this.unitList.filter((u) => u.id !== unitId); }
    if (!ids.length && !unitId) return false;
    const drop = new Set(ids);
    this.concepts = this.concepts.filter((c) => !drop.has(c.id));
    this.links = this.links.filter((l) => !drop.has(l.a) && !drop.has(l.b));
    this.#changed({ type: "forget", ids, unitId: unitId ?? null });
    return true;
  }
  /** Units left with nothing in them (after a forget or a move) can be tidied away. */
  pruneEmptyUnits() { const before = this.unitList.length; this.unitList = this.unitList.filter((u) => this.concepts.some((c) => c.unitId === u.id)); if (before !== this.unitList.length) this.#changed({ type: "unit" }); }

  /** Everything, for the pages: units, concepts (views) and links. */
  snapshot() { return { units: this.units(), concepts: this.list(), links: this.allLinks(), subjects: SUBJECTS, opts: { ...this.opts } }; }
}

// ---------- Extraction (the AI's part is in electron/knowledge.js; parsing is here, so it's testable) ----------
/** The AI's answer → { subject, unit, concepts: [{ name, summary, related, flashcards }] } (1–5), or null. */
export function parseExtraction(text) {
  let s = String(text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  const i = s.indexOf("{"), j = s.lastIndexOf("}");
  if (i < 0 || j < i) return null;
  let d;
  try { d = JSON.parse(s.slice(i, j + 1)); } catch { return null; }
  const list = Array.isArray(d.concepts) ? d.concepts : [];
  const concepts = list.slice(0, 5).map((c) => (typeof c === "string" ? { name: c } : c)).map((c) => ({
    name: str(c?.name ?? c?.concept, 90), summary: str(c?.summary ?? c?.definition, 600),
    related: (Array.isArray(c?.related) ? c.related : []).map((r) => str(r, 90)).filter(Boolean).slice(0, 6),
    flashcards: (Array.isArray(c?.flashcards) ? c.flashcards : []).slice(0, 4).map((f) => ({ q: str(f?.q ?? f?.front, 300), a: str(f?.a ?? f?.back, 600) })).filter((f) => f.q && f.a),
  })).filter((c) => c.name && normName(c.name));
  if (!concepts.length) return null;
  return { subject: str(d.subject, 60), unit: str(d.unit, 80), concepts };
}
