// The MYP study tutors (README "Study tutors"): the exam simulator (ghost://exam) and Explain it back
// (ghost://explain). The logic and prompts are in src/tutor.js, the MYP data in src/myp.js; this file is
// the app side: pages, sessions, the invigilator, distraction lock, voice, the Library and the knowledge graph.
//
// ACADEMIC INTEGRITY (hard rule, shown on both pages and in every prompt): practice and feedback only.
// Nothing here writes or completes graded coursework; feedback describes strengths, gaps and next steps
// against the criteria (never a rewritten answer); questions are original practice questions made from
// the student's own notes (never real past papers); every band is an "indicative practice band".
//
//   ghost://exam                 build an exam: subject, criteria (A-D with the subject's names), topic or
//                                sources (Library items, knowledge-graph units, pasted notes, links), length,
//                                difficulty, question styles, lock distractions / invigilator / spoken warnings
//   ghost://exam?view=take&id=…  the timed exam, full window (focus mode): countdown (also on the island),
//                                answers autosaved; at the end (or Submit) it's marked
//   ghost://exam?view=result&id=…  indicative band per criterion, feedback quoting the student, what a higher band
//                                would include, a Ghost Render visual; Retake / Focus on the weakest criterion
//   ghost://exam?view=history    every practice exam
//   ghost://explain              Explain it back: talk (conversation mode + local Whisper) or type; each round a
//                                one-line summary, correct points, gaps, misconceptions and ONE follow-up question;
//                                at the end a score per sub-idea, two next steps and a diagram with the gaps
//   …/m/<file>?t=  the pages' scripts (read-only) · …/api (POST, token) · …/state?t=&id=
//
//   The invigilator: the ghost buddy wears round glasses (electron/ghost-wardrobe.js setExam), sits in the
//   window's top-right corner, and gives time warnings (half time, 10 min, 1 min) in its bubble
//   (ghost-events "line", kind "exam") and out loud (voice-input say → Kokoro).
//   Lock distractions: other tabs muted, island messages on do-not-disturb, gaming mode off, Shadow quiet;
//   all put back afterwards.
//   Knowledge graph (electron/knowledge.js, optional): results go to recordResult(conceptId, score, "exam" |
//   "explain"); its units are offered as exam topics; it hands "Quiz me" / explain-back to us (registerTutor).
//
// INTEGRATION (main.js): tutor = setupTutor({ dir: account.dir, root: ROOT, settings, saveSettings, llm, library: () => library,
//   tabs, timer, gaming: () => gaming, messages: () => messages, shadow: () => shadow, voiceInput: () => voiceInput,
//   buddy: () => ghostBuddy, wardrobe: () => wardrobe, openInternal, theme: () => store.theme, focusMode: (on) => setFocusMode(on),
//   aiReady, win: () => win }); extraPage → tutor.page(url, o); palette → tutor.commands(); islandAct "tutor-*" → tutor.islandAct(action).
// Test knobs: GP_TUTOR_MINUTE_MS (how long an exam "minute" lasts), GP_TEST_GHOST_EVENTS=1 (prints the invigilator's lines).

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { parseJson } from "../src/llm.js";
import { mypForPage, subjectName, subjectId } from "../src/myp.js";
import { validateExamSpec, EXAM_SYSTEM, examPrompt, materialOf, parseExam, MARK_SYSTEM, markPrompt, parseMarking, feedbackGrs, examMarkdown,
  EXPLAIN_SYSTEM, EXPLAIN_FINAL_SYSTEM, EXPLAIN_MODES, explainTurnPrompt, explainFinalPrompt, parseExplainTurn, parseExplainFinal, conceptGrs, explainMarkdown,
  warningPlan, DISCLAIMER, LENGTHS, DIFFICULTIES } from "../src/tutor.js";
import { wrapUntrusted } from "../src/untrusted.js";
import { ghostEvents } from "./ghost-events.js";
import { internalKit as K } from "./internal.js";

/** The live tutor, for modules set up before or without main.js passing it (electron/slash.js). */
export const tutorLive = { api: null };

const MINUTE_MS = Math.max(50, Number(process.env.GP_TUTOR_MINUTE_MS) || 60000);
const UI_FILES = new Set(["tutor-page.js", "ghost-render-core.js", "ghost-render.js"]);
const MAX_KEEP = 60;

export function setupTutor(deps) {
  const { root, settings, saveSettings } = deps;
  const file = path.join(deps.dir, "tutor.json");
  const prefs = () => ({ lock: true, invigilator: true, voice: true, mode: "gentle", rounds: 3, explainVoice: true, ...(settings.tutor ?? {}) });
  const setPrefs = (p) => { settings.tutor = { ...prefs(), ...p }; saveSettings(); };
  let db = { exams: [], explains: [] };
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); db = { exams: Array.isArray(j.exams) ? j.exams : [], explains: Array.isArray(j.explains) ? j.explains : [] }; } catch {}
  // An exam that was running when the app closed can be finished (answers were autosaved); generating/marking start over.
  for (const r of db.exams) if (r.phase === "generating" || r.phase === "marking") { r.phase = r.exam ? (r.answers && r.phase === "marking" ? "running" : "ready") : "error"; r.error ??= r.phase === "error" ? "Ghost-Prime closed while it was being written." : null; }
  for (const s of db.explains) if (!["done", "error"].includes(s.phase)) { s.phase = s.turns?.length ? "ended" : "error"; }
  let saveTimer = null;
  const persist = (now = false) => {
    clearTimeout(saveTimer);
    const write = () => { try { db.exams = db.exams.slice(0, MAX_KEEP); db.explains = db.explains.slice(0, MAX_KEEP); fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(db)); } catch (err) { console.warn("[tutor] couldn't save:", err.message); } };
    if (now) write(); else saveTimer = setTimeout(write, 400);
  };
  const examById = (id) => db.exams.find((r) => r.id === id) ?? null;
  const explainById = (id) => db.explains.find((s) => s.id === id) ?? null;
  const knowledge = () => { try { return deps.knowledge?.() ?? knowledgeMod?.knowledgeApi?.() ?? null; } catch { return null; } };
  let knowledgeMod = null;
  import("./knowledge.js").then((m) => {
    knowledgeMod = m;
    m.onKnowledge?.((k) => { try { k.registerTutor?.({ quiz: (c) => { openExamFor(c); return true; }, explainBack: (c) => { openExplain({ conceptId: c?.id }); return true; } }); } catch {} });
  }).catch(() => {}); // the knowledge graph is optional

  const ask = async (system, prompt, maxTokens = 4000) => {
    let last;
    for (let i = 0; i < 2; i++) {
      try { return parseJson(await deps.llm({ system, prompt: i ? `${prompt}\n\n(Answer with the JSON only.)` : prompt, maxTokens })); }
      catch (err) { last = err; if (/Connect Ghost-Prime|Private mode/.test(err.message)) break; }
    }
    throw last;
  };
  const say = (text, source = "tutor") => { try { return deps.voiceInput?.()?.say?.(text, source) ?? Promise.resolve(); } catch { return Promise.resolve(); } };
  const buddy = () => { try { return deps.buddy?.() ?? null; } catch { return null; } };
  const play = (name) => { try { buddy()?.play?.(name); } catch {} };

  // ---------- Material: Library items, knowledge units and concepts, pasted notes, links ----------
  const lib = () => { try { return deps.library?.() ?? null; } catch { return null; } };
  function itemText(it) {
    if (!it) return "";
    const parts = [it.content ?? ""];
    if (it.items?.length) parts.push(it.items.map((x) => `- ${x}`).join("\n"));
    if (it.rows?.length) parts.push([it.columns ?? [], ...it.rows].map((r) => r.join(" | ")).join("\n"));
    if (it.links?.length) parts.push(it.links.map((l) => `${l.title || l.url}${l.note ? `: ${l.note}` : ""}`).join("\n"));
    return parts.filter(Boolean).join("\n").slice(0, 12000);
  }
  function conceptText(c) {
    if (!c) return "";
    return [`${c.name}: ${c.summary ?? ""}`, ...(c.flashcards ?? []).slice(0, 8).map((f) => `Q: ${f.q} A: ${f.a}`), ...(c.sources ?? []).filter((s) => s.text).slice(0, 2).map((s) => s.text.slice(0, 1500))].join("\n");
  }
  async function fetchText(url) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0 Ghost-Prime study tutor" } });
      const html = (await r.text()).slice(0, 400000);
      return html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 8000);
    } catch { return ""; }
  }
  /** Fills each source's text (Library item, concept, unit) and fetches the links. */
  async function gather(spec) {
    const out = [];
    const k = knowledge();
    for (const s of spec.sources) {
      if (s.text && s.kind === "text") { out.push(s); continue; }
      if (s.kind === "library") { const it = lib()?.get?.(s.id); if (it) out.push({ ...s, title: s.title || it.title, text: itemText(it) }); }
      else if (s.kind === "concept" && k) { const c = k.get?.(s.id); if (c) out.push({ ...s, title: s.title || c.name, text: conceptText(c) }); }
      else if (s.kind === "unit" && k) {
        const cs = k.list?.({ unitId: s.id, limit: 20 }) ?? [];
        const u = (k.units?.() ?? []).find((x) => x.id === s.id);
        if (cs.length) out.push({ ...s, title: s.title || u?.label || "Unit", text: cs.map(conceptText).join("\n\n").slice(0, 12000), concepts: cs.map((c) => c.id) });
      } else if (s.text) out.push(s);
    }
    for (const url of spec.urls) { const text = await fetchText(url); if (text) out.push({ kind: "url", id: url, title: url, text }); }
    return out;
  }

  // ---------- The exam ----------
  const pub = (r) => r && ({ id: r.id, phase: r.phase, error: r.error ?? null, spec: { ...r.spec, notes: r.spec.notes ? `${r.spec.notes.slice(0, 200)}${r.spec.notes.length > 200 ? "…" : ""}` : "", sources: r.spec.sources.map(({ kind, id, title }) => ({ kind, id, title })) },
    exam: r.exam ? { ...r.exam, questions: r.exam.questions.map((q) => (r.phase === "done" ? q : { ...q, points: undefined })) } : null,
    answers: r.answers ?? {}, savedAt: r.savedAt ?? null, started: r.started ?? null, endsAt: r.endsAt ?? null, durationMs: r.durationMs ?? null, now: Date.now(),
    submittedAt: r.submittedAt ?? null, result: r.result ?? null, grs: r.grs ?? null, libraryId: r.libraryId ?? null, invigilator: r.invigilator ?? [], mastery: r.mastery ?? [],
    created: r.created, title: r.exam?.title ?? null, timeUp: !!r.timeUp });

  function createExam(input) {
    const v = validateExamSpec(input);
    if (!v.ok) return { ok: false, errors: v.errors };
    if (!deps.aiReady?.()) return { ok: false, errors: ["Connect Ghost-Prime to an AI first (Memory & account in the app menu)."] };
    setPrefs({ lock: v.spec.lock, invigilator: v.spec.invigilator, voice: v.spec.voice });
    const r = { id: `x-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, spec: v.spec, phase: "generating", created: Date.now(), answers: {}, invigilator: [] };
    db.exams.unshift(r);
    persist();
    generate(r);
    return { ok: true, id: r.id };
  }
  async function generate(r) {
    try {
      const sources = await gather(r.spec);
      r.spec.sources = sources.map((s) => ({ ...s, text: s.text.slice(0, 12000) }));
      r.exam = parseExam(await ask(EXAM_SYSTEM, examPrompt(r.spec, materialOf(r.spec)), 6000), r.spec);
      r.phase = "ready";
    } catch (err) { r.phase = "error"; r.error = String(err?.message ?? err).slice(0, 300); }
    persist();
  }

  let live = null; // the running exam: { id, timers, mode }
  function startExam(id) {
    const r = examById(id);
    if (!r || !r.exam) return { ok: false, error: "That exam isn't ready." };
    if (r.phase === "running" && live?.id === id) return { ok: true };
    if (live && live.id !== id) finishMode();
    r.durationMs = r.durationMs ?? r.spec.minutes * MINUTE_MS;
    const left = r.phase === "running" && r.endsAt ? Math.max(1000, r.endsAt - Date.now()) : r.durationMs;
    if (r.phase !== "running") { r.started = Date.now(); r.endsAt = r.started + r.durationMs; r.phase = "running"; }
    else r.endsAt = Date.now() + left;
    live = { id, timers: [], mode: enterMode(r) };
    // Time warnings and the end.
    const elapsed = r.durationMs - left;
    for (const w of warningPlan(r.durationMs, MINUTE_MS)) {
      if (w.at <= elapsed || (r.invigilator ?? []).some((x) => x.id === w.id)) continue;
      live.timers.push(setTimeout(() => warn(r, w), w.at - elapsed));
    }
    // 2 s of grace after the clock hits 0:00, so the page's last save (it saves at most every 0.7 s) lands first.
    live.timers.push(setTimeout(() => { if (examById(id)?.phase === "running") { r.timeUp = true; invigilate(r, "end", "Time's up. Pens down: I'm marking it now."); submitExam(id); } }, left + 2000));
    try { deps.timer?.start?.(left / 60000, { kind: "timer", label: "Practice exam" }); } catch {}
    persist();
    return { ok: true };
  }
  function invigilate(r, id, text) {
    (r.invigilator ??= []).push({ id, text, at: Date.now() });
    if (!r.spec.invigilator) return;
    ghostEvents.emit("line", { kind: "exam", id, text });
    play(id === "start" ? "nod" : id === "end" ? "wave" : "point");
    if (r.spec.voice) say(text, "exam");
  }
  const warn = (r, w) => { if (examById(r.id)?.phase === "running") { invigilate(r, w.id, w.text); persist(); } };

  /** Exam mode: full window, the invigilator, and (if asked) distractions locked. Returns how to undo it. */
  function enterMode(r) {
    const undo = [];
    try { deps.focusMode?.(true); undo.push(() => deps.focusMode?.(false)); } catch {}
    if (r.spec.lock) {
      const tabs = deps.tabs;
      for (const t of tabs?.tabs?.values?.() ?? []) {
        const wc = t.wc;
        if (!wc || wc.isDestroyed() || /^ghost:\/\/exam/.test(wc.getURL())) continue;
        const was = wc.audioMuted;
        wc.setAudioMuted(true);
        undo.push(() => { if (!wc.isDestroyed()) wc.setAudioMuted(was); });
      }
      try { tabs?.notify?.(); } catch {}
      try { const m = deps.messages?.(); if (m?.setPrefs) { const was = !!m.prefs?.dnd; m.setPrefs({ dnd: true }); undo.push(() => m.setPrefs({ dnd: was })); } } catch {}
      try { const g = deps.gaming?.(); if (g?.isOn) g.set(false); } catch {}
      try { const s = deps.shadow?.(); if (s?.setPrefs) { const was = s.prefs?.()?.on; if (was !== false) { s.setPrefs({ on: false }); undo.push(() => s.setPrefs({ on: was ?? true })); } } } catch {}
    }
    if (r.spec.invigilator) {
      try { deps.wardrobe?.()?.setExam?.(true); undo.push(() => deps.wardrobe?.()?.setExam?.(false)); } catch {}
      try {
        const b = buddy(), w = deps.win?.();
        if (b?.petMove && w && !w.isDestroyed()) {
          const before = b.state?.pos, c = w.getContentBounds();
          b.petMove({ x: c.x + c.width - 90, y: c.y + 120 });
          if (before) undo.push(() => b.petMove(before));
        }
      } catch {}
      invigilate(r, "start", `I'm your invigilator for this ${r.spec.minutes}-minute practice exam. Read each question carefully. You may begin.`);
    }
    return undo;
  }
  function finishMode() {
    if (!live) return;
    for (const t of live.timers) clearTimeout(t);
    for (const u of live.mode.reverse()) { try { u(); } catch {} }
    try { if (deps.timer?.state?.label === "Practice exam") deps.timer.stop(); } catch {}
    live = null;
  }

  function saveAnswers(id, answers) {
    const r = examById(id);
    if (!r || !["running", "ready"].includes(r.phase)) return { ok: false };
    for (const [k, v] of Object.entries(answers ?? {})) if (r.exam?.questions.some((q) => String(q.n) === String(k))) r.answers[k] = String(v ?? "").slice(0, 20000);
    r.savedAt = Date.now();
    persist();
    return { ok: true, savedAt: r.savedAt };
  }
  function submitExam(id, answers) {
    const r = examById(id);
    if (!r || r.phase !== "running") return { ok: false, error: "This exam isn't running." };
    if (answers) saveAnswers(id, answers);
    r.phase = "marking"; r.submittedAt = Date.now();
    if (live?.id === id) finishMode();
    persist(true);
    mark(r);
    return { ok: true };
  }
  async function mark(r) {
    try {
      r.result = parseMarking(await ask(MARK_SYSTEM, markPrompt(r.spec, r.exam, r.answers), 6000), r.spec, r.exam, r.answers);
      r.grs = feedbackGrs(r.spec, r.result);
      r.phase = "done";
      saveExamToLibrary(r);
      r.mastery = feed(r.result.criteria.length ? r.result.criteria.reduce((a, c) => a + (c.band ?? 0), 0) / (8 * r.result.criteria.length) : 0, "exam",
        { topic: r.spec.topic, subject: r.spec.subjectId, concepts: r.spec.sources.flatMap((s) => (s.kind === "concept" ? [s.id] : s.concepts ?? [])) });
      ghostEvents.emit("celebrate", { kind: "exam", title: "Practice exam marked", text: r.result.criteria.map((c) => `${c.letter} ${c.band}/8`).join(" · ") });
    } catch (err) { r.phase = "error"; r.error = `Marking failed: ${String(err?.message ?? err).slice(0, 240)}`; }
    persist(true);
  }
  function saveExamToLibrary(r) {
    try {
      const L = lib();
      if (!L?.add) return;
      const title = `Practice exam: ${r.spec.subject}${r.spec.topic ? ` — ${r.spec.topic}` : r.exam?.title ? ` — ${r.exam.title}` : ""}`;
      const item = { kind: "report", title, content: examMarkdown(r), tags: ["practice-exam", "myp", r.spec.subjectId, ...r.spec.criteria.map((c) => `criterion-${c.toLowerCase()}`)],
        source: { kind: "tutor", id: r.id, title: "Exam simulator" } };
      if (r.libraryId && L.get?.(r.libraryId)) L.update(r.libraryId, item); else r.libraryId = L.add(item)?.id ?? null;
    } catch (err) { console.warn("[tutor] library:", err.message); }
  }
  /** Mastery to the knowledge graph (when it's there): the named concepts, else the best match for the topic. */
  function feed(score, kind, { topic, subject, concepts = [], summary = "" }) {
    const k = knowledge();
    if (!k?.recordResult) return [{ recorded: false, why: "The knowledge graph isn't available." }];
    const out = [];
    let ids = [...new Set(concepts.filter(Boolean))];
    if (!ids.length && topic) {
      const hit = (k.search?.(topic) ?? [])[0];
      if (hit) ids = [hit.id];
      else if (k.enabled && subject && subject !== "other") { const c = k.addSource?.(topic, { kind: "note", title: kind === "explain" ? "Explain it back" : "Practice exam", text: summary.slice(0, 2000), subject, unit: topic }); if (c?.id) ids = [c.id]; }
    }
    for (const id of ids.slice(0, 12)) { try { const c = k.recordResult(id, Math.max(0, Math.min(1, score)), kind); out.push({ conceptId: id, name: c?.name ?? k.get?.(id)?.name ?? null, score, kind, recorded: !!c }); } catch (err) { out.push({ conceptId: id, recorded: false, why: err.message }); } }
    return out.length ? out : [{ recorded: false, why: "No matching concept in the knowledge graph." }];
  }
  function retakeSpec(id, focus) {
    const r = examById(id);
    if (!r) return null;
    const s = { ...r.spec };
    if (focus && r.result?.weakest) s.criteria = [r.result.weakest];
    return s;
  }
  function openExamFor(concept) { const id = concept?.id; deps.openInternal?.("exam", id ? `?concept=${encodeURIComponent(id)}` : ""); }

  // ---------- Explain it back ----------
  let E = null; // the session in progress
  const pubE = (s) => s && ({ id: s.id, topic: s.topic, mode: s.mode, modeLabel: EXPLAIN_MODES[s.mode]?.label, rounds: s.rounds, voice: !!s.voice, phase: s.phase, error: s.error ?? null,
    turns: s.turns, final: s.final ?? null, grs: s.grs ?? null, libraryId: s.libraryId ?? null, mastery: s.mastery ?? [], note: s.note ?? "", started: s.started, sources: (s.sources ?? []).map(({ kind, id, title }) => ({ kind, id, title })) });
  async function startExplain(o = {}) {
    if (!deps.aiReady?.()) return { ok: false, error: "Connect Ghost-Prime to an AI first (Memory & account in the app menu)." };
    if (E && !["done", "error", "ended"].includes(E.phase)) endExplain("replaced");
    const k = knowledge();
    const concept = o.conceptId && k?.get ? k.get(o.conceptId) : null;
    const topic = String(o.topic ?? "").trim().slice(0, 160) || concept?.name || "";
    if (!topic) return { ok: false, error: "Say what topic you'll explain." };
    const mode = EXPLAIN_MODES[o.mode] ? o.mode : prefs().mode;
    const rounds = Math.max(1, Math.min(6, Number(o.rounds) || prefs().rounds));
    setPrefs({ mode, rounds, explainVoice: o.voice !== false });
    const sources = await gather({ sources: [...(Array.isArray(o.sources) ? o.sources : []), ...(concept ? [{ kind: "concept", id: concept.id }] : []), ...(o.notes ? [{ kind: "text", title: "Pasted notes", text: String(o.notes).slice(0, 12000) }] : [])].slice(0, 8), urls: [] });
    const s = E = { id: `e-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, topic, mode, rounds, conceptId: concept?.id ?? null, subject: subjectId(o.subject) !== "other" ? subjectId(o.subject) : (concept?.subject ?? null),
      sources: sources.map(({ kind, id, title }) => ({ kind, id, title })), material: sources.map((x) => wrapUntrusted(x.title || x.kind, x.text)).join("\n\n").slice(0, 10000),
      phase: "listening", turns: [], started: Date.now(), voice: false, note: "" };
    db.explains.unshift(s);
    if (o.voice !== false) {
      const vi = deps.voiceInput?.();
      if (vi?.startConversation) {
        try { const m = await import("./voice-input.js"); m.MODES.explain ??= { label: "Explain it back", hint: "" }; } catch {}
        vi.setRouter((text, ro) => (E === s && ro?.source === "conversation" && !["done", "error", "ended", "finishing"].includes(s.phase) ? turnExplain(s, text, { spoken: true }) : vi.defaultRoute(text, ro)));
        s.voice = !!vi.startConversation("explain");
        if (!s.voice) { vi.setRouter(null); s.note = "Speech-to-text isn't set up yet, so type your explanation (ghost://voice-input downloads the offline Whisper model)."; }
      } else s.note = "Voice input isn't available here: type your explanation.";
    }
    play("wave");
    ghostEvents.emit("line", { kind: "explain", text: `Explain ${topic} to me in your own words. I'm listening.` });
    persist();
    return { ok: true, id: s.id };
  }
  /** One round: what the student said → summary, correct points, gaps, misconceptions, ONE follow-up. → the spoken reply */
  async function turnExplain(s, text, { spoken = false } = {}) {
    const said = String(text ?? "").trim();
    if (!said || s !== E || !["listening", "speaking"].includes(s.phase)) return null;
    s.phase = "thinking";
    if (!spoken) play("think");
    persist();
    let t;
    try { t = parseExplainTurn(await ask(EXPLAIN_SYSTEM, explainTurnPrompt(s, said), 1500), said); }
    catch (err) { s.phase = "listening"; s.error = `Couldn't read that round: ${err.message}`; persist(); return `Sorry, that didn't work: ${err.message}`; }
    s.error = null;
    s.turns.push(t);
    const last = s.turns.length >= s.rounds;
    s.phase = last ? "finishing" : "listening";
    persist();
    if (last) setTimeout(() => finishExplain(s), 50);
    const reply = last ? `${t.speech} That was the last round: think about that one while I sum up.` : t.speech;
    if (!spoken) { play("nod"); if (s.voice || prefs().explainVoice) say(reply, "explain"); }
    return reply;
  }
  async function finishExplain(s = E) {
    if (!s || ["done", "error"].includes(s.phase) || s.finishing) return;
    s.finishing = true;
    if (!s.turns.length) { endExplain("empty"); return; }
    s.phase = "finishing";
    persist();
    try {
      s.final = parseExplainFinal(await ask(EXPLAIN_FINAL_SYSTEM, explainFinalPrompt(s), 1500), s);
      s.grs = conceptGrs(s.topic, s.final);
      s.phase = "done";
      try {
        const L = lib();
        if (L?.add) s.libraryId = L.add({ kind: "report", title: `Explain it back: ${s.topic}`, content: explainMarkdown(s), tags: ["explain-back", "myp", "voice-tutor"], source: { kind: "tutor", id: s.id, title: "Explain it back" } })?.id ?? null;
      } catch (err) { console.warn("[tutor] library:", err.message); }
      s.mastery = feed(s.final.overall, "explain", { topic: s.topic, subject: s.subject, concepts: [s.conceptId], summary: s.final.summary });
      ghostEvents.emit("celebrate", { kind: "explain", title: "Explain it back", text: `${Math.round(s.final.overall * 100)}% on ${s.topic}` });
      // Spoken wrap-up: wait for the last reply to finish, end the call, then say it.
      const vi = deps.voiceInput?.();
      if (s.voice && vi) {
        for (let i = 0; i < 60 && vi.conversation?.phase && vi.conversation.phase !== "listening"; i++) await new Promise((r) => setTimeout(r, 250));
        vi.setRouter(null);
        if (vi.conversation) vi.endConversation("explain-done");
        say(s.final.speech, "explain");
      } else if (prefs().explainVoice) say(s.final.speech, "explain");
    } catch (err) { s.phase = "error"; s.error = `The summary failed: ${String(err?.message ?? err).slice(0, 240)}`; }
    persist(true);
  }
  function endExplain(reason = "ended") {
    const s = E;
    if (!s) return;
    const vi = deps.voiceInput?.();
    try { vi?.setRouter?.(null); if (s.voice && vi?.conversation) vi.endConversation(reason); } catch {}
    if (!["done", "error"].includes(s.phase)) s.phase = s.turns.length ? "ended" : "error";
    if (s.phase === "error" && !s.error) s.error = "Ended before any explanation.";
    persist();
  }
  function openExplain(o = {}) {
    const q = new URLSearchParams();
    if (o.topic) q.set("topic", o.topic);
    if (o.conceptId) q.set("concept", o.conceptId);
    deps.openInternal?.("explain", q.toString() ? `?${q}` : "");
  }

  // ---------- Pages ----------
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  function libraryChoices() {
    try { return (lib()?.list?.({ limit: 80 }) ?? []).filter((x) => ["report", "list", "table"].includes(x.kind)).map((x) => ({ id: x.id, title: x.title, kind: x.kind, tags: x.tags, created: x.created })); } catch { return []; }
  }
  function knowledgeChoices() {
    const k = knowledge();
    if (!k) return null;
    try { return { units: (k.units?.() ?? []).slice(0, 60).map((u) => ({ id: u.id, label: u.label, subject: u.subject, count: u.count })), concepts: (k.list?.({ limit: 80 }) ?? []).map((c) => ({ id: c.id, name: c.name, unit: c.unit, level: c.level })) }; } catch { return null; }
  }
  function boot(host, url) {
    const q = url.searchParams;
    const base = { host, token: K.token, disclaimer: DISCLAIMER, myp: mypForPage(), lengths: LENGTHS, difficulties: DIFFICULTIES, modes: Object.fromEntries(Object.entries(EXPLAIN_MODES).map(([k, v]) => [k, v.label])),
      prefs: prefs(), library: libraryChoices(), knowledge: knowledgeChoices(), view: q.get("view") || "build", id: q.get("id") || null };
    if (host === "exam") {
      const from = q.get("retake") || q.get("focus");
      base.prefill = from ? retakeSpec(from, !!q.get("focus")) : q.get("topic") ? { topic: q.get("topic").slice(0, 200) } : null;
      if (q.get("concept")) { const c = knowledge()?.get?.(q.get("concept")); if (c) base.prefill = { subject: subjectName(c.subjectName ?? c.subject) ?? undefined, topic: c.name, sources: [{ kind: "concept", id: c.id, title: c.name }], criteria: ["A"] }; }
      if (base.view === "history") base.history = db.exams.slice(0, MAX_KEEP).map((r) => ({ id: r.id, phase: r.phase, created: r.created, subject: r.spec.subject, topic: r.spec.topic, criteria: r.spec.criteria, minutes: r.spec.minutes,
        title: r.exam?.title ?? null, bands: r.result?.criteria.map((c) => ({ letter: c.letter, band: c.band })) ?? null }));
      if (base.id) base.record = pub(examById(base.id));
    } else {
      base.topic = q.get("topic") || "";
      const c = q.get("concept") ? knowledge()?.get?.(q.get("concept")) : null;
      if (c) { base.topic = c.name; base.conceptId = c.id; }
      base.session = pubE(E) ?? null;
      base.recent = db.explains.slice(0, 8).map((s) => ({ id: s.id, topic: s.topic, phase: s.phase, started: s.started, overall: s.final?.overall ?? null }));
      if (base.id) base.session = pubE(explainById(base.id));
    }
    return base;
  }
  function pageHtml(host, url) {
    const b = boot(host, url);
    const data = JSON.stringify(b).replace(/</g, "\\u003c");
    const take = host === "exam" && b.view === "take";
    const t = encodeURIComponent(K.token);
    return K.page({ title: host === "exam" ? (take ? "Practice exam" : "Exam simulator") : "Explain it back", theme: deps.theme?.() ?? "night", wrapClass: `tu-wrap${take ? " tu-take" : ""}`,
      style: `${take ? ".gp-side, .gp-crumb { display: none !important; } .gp-shell { grid-template-columns: minmax(0, 1fr) !important; }" : ""}`,
      body: `<link rel="stylesheet" href="ghost://assets/ghost-render.css"><link rel="stylesheet" href="ghost://assets/tutor.css">
<div id="tu-app" class="tu-app" data-host="${host}" data-view="${K.esc(b.view)}"><p class="tu-loading">Loading…</p></div>
<script id="tu-boot" type="application/json">${data}</script>
<script src="ghost://${host}/m/ghost-render-core.js?t=${t}"></script>
<script src="ghost://${host}/m/ghost-render.js?t=${t}"></script>
<script src="ghost://${host}/m/tutor-page.js?t=${t}"></script>` });
  }
  async function api(host, form) {
    let d = {};
    try { d = JSON.parse(String(form?.get("data") ?? "{}")); } catch {}
    if (host === "exam") {
      switch (d.op) {
        case "create": return json(createExam(d.spec ?? {}));
        case "start": return json(startExam(d.id));
        case "save": return json(saveAnswers(d.id, d.answers));
        case "submit": return json(submitExam(d.id, d.answers));
        case "delete": { if (live?.id === d.id) finishMode(); db.exams = db.exams.filter((r) => r.id !== d.id); persist(); return json({ ok: true }); }
        case "abandon": { const r = examById(d.id); if (r && r.phase === "running") { if (live?.id === d.id) finishMode(); r.phase = "ready"; r.started = null; r.endsAt = null; persist(); } return json({ ok: true }); }
        default: return json({ ok: false, error: "unknown op" }, 400);
      }
    }
    switch (d.op) {
      case "start": return json(await startExplain(d));
      case "say": { const s = E; if (!s || s.id !== d.id) return json({ ok: false, error: "This session has ended." }); const reply = await turnExplain(s, d.text); return json({ ok: !!reply, reply, session: pubE(s) }); }
      case "finish": { const s = E; if (s && s.id === d.id) { if (s.turns.length) finishExplain(s); else endExplain("button"); } return json({ ok: true }); }
      case "end": endExplain("button"); return json({ ok: true });
      default: return json({ ok: false, error: "unknown op" }, 400);
    }
  }
  function staticFile(url) {
    const f = decodeURIComponent(url.pathname).replace(/^\/m\//, "");
    if (!UI_FILES.has(f)) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(path.join(root, "ui", f), "utf8"), { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
  }
  async function page(url, o = {}) {
    if (url.host !== "exam" && url.host !== "explain") return null;
    const action = o.action ?? "";
    if (action === "m") return staticFile(url);
    if (action === "api") return api(url.host, o.form);
    if (action === "state") {
      const id = url.searchParams.get("id");
      return json(url.host === "exam" ? { ok: true, record: pub(examById(id)) } : { ok: true, session: pubE(id ? explainById(id) : E) });
    }
    if (action) return K.back(`ghost://${url.host}`);
    return K.html(pageHtml(url.host, url));
  }

  const commands = () => {
    const g = "Create", k = "myp ib study practice revision exam test";
    const running = live && examById(live.id);
    return [
      { id: "tutor-exam", title: "Start a practice exam…", sub: "MYP-style timed exam from your notes, marked against criteria A–D (indicative practice band)", group: g, icon: "clock",
        run: () => deps.openInternal?.("exam"), keywords: `${k} exam simulator mock timed criteria band invigilator` },
      ...(running ? [{ id: "tutor-exam-back", title: "Back to my practice exam", sub: `${running.spec.subject} · time is running`, group: g, icon: "clock", run: () => deps.openInternal?.("exam", `?view=take&id=${running.id}`), keywords: `${k} exam back` }] : []),
      { id: "tutor-exam-history", title: "Open practice exam history", sub: "Past practice exams, bands and feedback", group: g, icon: "note", run: () => deps.openInternal?.("exam", "?view=history"), keywords: `${k} exam history results` },
      { id: "tutor-explain", title: "Explain it back…", sub: "Explain a topic out loud; the ghost finds gaps and asks one tough question", group: g, icon: "brain",
        run: () => openExplain(), keywords: `${k} explain back voice tutor feynman teach talk out loud` },
    ];
  };
  function islandAct(action) {
    if (action === "tutor-explain") return openExplain();
    if (action === "tutor-exam") return live ? deps.openInternal?.("exam", `?view=take&id=${live.id}`) : deps.openInternal?.("exam");
  }
  function islandState() {
    const r = live && examById(live.id);
    return r ? { exam: { id: r.id, endsAt: r.endsAt, subject: r.spec.subject } } : null;
  }
  // On start-up, an exam that was running resumes its clock (answers were autosaved).
  setTimeout(() => { const r = db.exams.find((x) => x.phase === "running"); if (r) { if (Date.now() >= r.endsAt) { r.timeUp = true; submitExam(r.id); } else startExam(r.id); } }, 3000).unref?.();

  const api_ = { page, commands, islandAct, islandState, openExplain, startExplain, finishExplain, endExplain, createExam, startExam, submitExam, saveAnswers,
    openExam: (q = "") => deps.openInternal?.("exam", q), get exams() { return db.exams; }, get explains() { return db.explains; }, get session() { return pubE(E); },
    shutdown: () => { finishMode(); endExplain("quit"); persist(true); } };
  tutorLive.api = api_;
  return api_;
}
