// The MYP exam simulator (README "Exam simulator", ghost://exam). The logic and prompts are in
// src/tutor.js, the MYP data in src/myp.js; this file is the app side: the page, exams, the invigilator,
// distraction lock, voice and the Library.
//
// ACADEMIC INTEGRITY (hard rule, shown on the page and in every prompt): practice and feedback only.
// Nothing here writes or completes graded coursework; feedback describes strengths, gaps and next steps
// against the criteria (never a rewritten answer); questions are original practice questions made from
// the student's own notes (never real past papers); every band is an "indicative practice band".
//
//   ghost://exam                 build an exam: subject, criteria (A-D with the subject's names), topic or
//                                sources (Library items, pasted notes, links), length,
//                                difficulty, question styles, lock distractions / invigilator / spoken warnings
//   ghost://exam?view=take&id=…  the timed exam, full window (focus mode): countdown (also on the island),
//                                answers autosaved; at the end (or Submit) it's marked
//   ghost://exam?view=result&id=…  indicative band per criterion, feedback quoting the student, what a higher band
//                                would include, a Ghost Render visual; Retake / Focus on the weakest criterion
//   ghost://exam?view=history    every practice exam
//   …/m/<file>?t=  the page's scripts (read-only) · …/api (POST, token) · …/state?t=&id=
//
//   The invigilator: the ghost buddy sits in the window's top-right corner and gives time warnings
//   (half time, 10 min, 1 min) in its bubble
//   (ghost-events "line", kind "exam") and out loud (voice-input say → Kokoro).
//   Lock distractions: other tabs muted, gaming mode off;
//   all put back afterwards.
//
// INTEGRATION (main.js): tutor = setupTutor({ dir: account.dir, root: ROOT, settings, saveSettings, llm, library: () => library,
//   tabs, timer, gaming: () => gaming, voiceInput: () => voiceInput,
//   buddy: () => ghostBuddy, openInternal, theme: () => store.theme, focusMode: (on) => setFocusMode(on),
//   aiReady, win: () => win }); extraPage → tutor.page(url, o); palette → tutor.commands(); islandAct "tutor-*" → tutor.islandAct(action).
// Test knobs: GP_TUTOR_MINUTE_MS (how long an exam "minute" lasts), GP_TEST_GHOST_EVENTS=1 (prints the invigilator's lines).

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { parseJson } from "../src/llm.js";
import { mypForPage } from "../src/myp.js";
import { validateExamSpec, EXAM_SYSTEM, examPrompt, materialOf, parseExam, MARK_SYSTEM, markPrompt, parseMarking, feedbackGrs, examMarkdown,
  warningPlan, DISCLAIMER, LENGTHS, DIFFICULTIES } from "../src/tutor.js";
import { ghostEvents } from "./ghost-events.js";
import { internalKit as K } from "./internal.js";
import { readJson, writeJsonAtomic } from "./json-file.js";

/** The live tutor, for modules set up before or without main.js passing it (electron/slash.js). */
export const tutorLive = { api: null };

const MINUTE_MS = Math.max(50, Number(process.env.GP_TUTOR_MINUTE_MS) || 60000);
const UI_FILES = new Set(["tutor-page.js", "ghost-render-core.js", "ghost-render.js"]);
const MAX_KEEP = 60;

export function setupTutor(deps) {
  const { root, settings, saveSettings } = deps;
  const file = path.join(deps.dir, "tutor.json");
  const prefs = () => { const t = settings.tutor ?? {}; return { lock: t.lock ?? true, invigilator: t.invigilator ?? true, voice: t.voice ?? true }; };
  const setPrefs = (p) => { settings.tutor = { ...prefs(), ...p }; saveSettings(); };
  // tutor.json: { exams }. Anything else in the file (sessions from older versions) is kept as it is.
  let db = { exams: [] }, other = {};
  const j = readJson(file, null); // a damaged file is set aside, never overwritten (electron/json-file.js)
  if (j && typeof j === "object") { other = j; db = { exams: Array.isArray(j.exams) ? j.exams : [] }; }
  // An exam that was running when the app closed can be finished (answers were autosaved); generating/marking start over.
  for (const r of db.exams) if (r.phase === "generating" || r.phase === "marking") { r.phase = r.exam ? (r.answers && r.phase === "marking" ? "running" : "ready") : "error"; r.error ??= r.phase === "error" ? "Ghost-Prime closed while it was being written." : null; }
  let saveTimer = null;
  const persist = (now = false) => {
    clearTimeout(saveTimer);
    const write = () => { try { db.exams = db.exams.slice(0, MAX_KEEP); fs.mkdirSync(path.dirname(file), { recursive: true }); writeJsonAtomic(file, { ...other, exams: db.exams }); } catch (err) { console.warn("[tutor] couldn't save:", err.message); } };
    if (now) write(); else saveTimer = setTimeout(write, 400);
  };
  const examById = (id) => db.exams.find((r) => r.id === id) ?? null;

  const ask = async (system, prompt, maxTokens = 4000) => {
    let last;
    for (let i = 0; i < 2; i++) {
      try { return parseJson(await deps.llm({ system, prompt: i ? `${prompt}\n\n(Answer with the JSON only.)` : prompt, maxTokens })); }
      catch (err) { last = err; if (/Connect Ghost-Prime/.test(err.message)) break; }
    }
    throw last;
  };
  const say = (text, source = "tutor") => { try { return deps.voiceInput?.()?.say?.(text, source) ?? Promise.resolve(); } catch { return Promise.resolve(); } };
  const buddy = () => { try { return deps.buddy?.() ?? null; } catch { return null; } };
  const play = (name) => { try { buddy()?.play?.(name); } catch {} };

  // ---------- Material: Library items, pasted notes, links ----------
  const lib = () => { try { return deps.library?.() ?? null; } catch { return null; } };
  function itemText(it) {
    if (!it) return "";
    const parts = [it.content ?? ""];
    if (it.items?.length) parts.push(it.items.map((x) => `- ${x}`).join("\n"));
    if (it.rows?.length) parts.push([it.columns ?? [], ...it.rows].map((r) => r.join(" | ")).join("\n"));
    if (it.links?.length) parts.push(it.links.map((l) => `${l.title || l.url}${l.note ? `: ${l.note}` : ""}`).join("\n"));
    return parts.filter(Boolean).join("\n").slice(0, 12000);
  }
  async function fetchText(url) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(8000), headers: { "user-agent": "Mozilla/5.0 Ghost-Prime study tutor" } });
      const html = (await r.text()).slice(0, 400000);
      return html.replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim().slice(0, 8000);
    } catch { return ""; }
  }
  /** Fills each Library source's text and fetches the links. */
  async function gather(spec) {
    const out = [];
    for (const s of spec.sources) {
      if (s.text && s.kind === "text") { out.push(s); continue; }
      if (s.kind === "library") { const it = lib()?.get?.(s.id); if (it) out.push({ ...s, title: s.title || it.title, text: itemText(it) }); }
      else if (s.text) out.push(s);
    }
    for (const url of spec.urls) { const text = await fetchText(url); if (text) out.push({ kind: "url", id: url, title: url, text }); }
    return out;
  }

  // ---------- The exam ----------
  const pub = (r) => r && ({ id: r.id, phase: r.phase, error: r.error ?? null, spec: { ...r.spec, notes: r.spec.notes ? `${r.spec.notes.slice(0, 200)}${r.spec.notes.length > 200 ? "…" : ""}` : "", sources: r.spec.sources.map(({ kind, id, title }) => ({ kind, id, title })) },
    exam: r.exam ? { ...r.exam, questions: r.exam.questions.map((q) => (r.phase === "done" ? q : { ...q, points: undefined })) } : null,
    answers: r.answers ?? {}, savedAt: r.savedAt ?? null, started: r.started ?? null, endsAt: r.endsAt ?? null, durationMs: r.durationMs ?? null, now: Date.now(),
    submittedAt: r.submittedAt ?? null, result: r.result ?? null, grs: r.grs ?? null, libraryId: r.libraryId ?? null, invigilator: r.invigilator ?? [],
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
      try { const g = deps.gaming?.(); if (g?.isOn) g.set(false); } catch {}
    }
    if (r.spec.invigilator) {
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
  function retakeSpec(id, focus) {
    const r = examById(id);
    if (!r) return null;
    const s = { ...r.spec };
    if (focus && r.result?.weakest) s.criteria = [r.result.weakest];
    return s;
  }
  // ---------- The page ----------
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  function libraryChoices() {
    try { return (lib()?.list?.({ limit: 80 }) ?? []).filter((x) => ["report", "list", "table"].includes(x.kind)).map((x) => ({ id: x.id, title: x.title, kind: x.kind, tags: x.tags, created: x.created })); } catch { return []; }
  }
  function boot(url) {
    const q = url.searchParams;
    const base = { token: K.token, disclaimer: DISCLAIMER, myp: mypForPage(), lengths: LENGTHS, difficulties: DIFFICULTIES,
      prefs: prefs(), library: libraryChoices(), view: q.get("view") || "build", id: q.get("id") || null };
    const from = q.get("retake") || q.get("focus");
    base.prefill = from ? retakeSpec(from, !!q.get("focus")) : q.get("topic") ? { topic: q.get("topic").slice(0, 200) } : null;
    if (base.view === "history") base.history = db.exams.slice(0, MAX_KEEP).map((r) => ({ id: r.id, phase: r.phase, created: r.created, subject: r.spec.subject, topic: r.spec.topic, criteria: r.spec.criteria, minutes: r.spec.minutes,
      title: r.exam?.title ?? null, bands: r.result?.criteria.map((c) => ({ letter: c.letter, band: c.band })) ?? null }));
    if (base.id) base.record = pub(examById(base.id));
    return base;
  }
  function pageHtml(url) {
    const b = boot(url);
    const data = JSON.stringify(b).replace(/</g, "\\u003c");
    const take = b.view === "take";
    const t = encodeURIComponent(K.token);
    return K.page({ title: take ? "Practice exam" : "Exam simulator", theme: deps.theme?.() ?? "night", wrapClass: `tu-wrap${take ? " tu-take" : ""}`,
      style: `${take ? ".gp-side, .gp-crumb { display: none !important; } .gp-shell { grid-template-columns: minmax(0, 1fr) !important; }" : ""}`,
      body: `<link rel="stylesheet" href="ghost://assets/ghost-render.css"><link rel="stylesheet" href="ghost://assets/tutor.css">
<div id="tu-app" class="tu-app" data-view="${K.esc(b.view)}"><p class="tu-loading">Loading…</p></div>
<script id="tu-boot" type="application/json">${data}</script>
<script>// The bar with the clock and the invigilator's note come later, from tutor-page.js: they are the two pieces of glass here.
new MutationObserver(() => document.querySelectorAll(".tu-examhead:not([data-lg]), .tu-toast:not([data-lg])").forEach((el) => { el.dataset.lg = "bar"; })).observe(document.body, { childList: true, subtree: true });</script>
<script src="ghost://exam/m/ghost-render-core.js?t=${t}"></script>
<script src="ghost://exam/m/ghost-render.js?t=${t}"></script>
<script src="ghost://exam/m/tutor-page.js?t=${t}"></script>` });
  }
  async function api(form) {
    let d = {};
    try { d = JSON.parse(String(form?.get("data") ?? "{}")); } catch {}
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
  function staticFile(url) {
    const f = decodeURIComponent(url.pathname).replace(/^\/m\//, "");
    if (!UI_FILES.has(f)) return new Response("Not found", { status: 404 });
    return new Response(fs.readFileSync(path.join(root, "ui", f), "utf8"), { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" } });
  }
  async function page(url, o = {}) {
    if (url.host !== "exam") return null;
    const action = o.action ?? "";
    if (action === "m") return staticFile(url);
    if (action === "api") return api(o.form);
    if (action === "state") return json({ ok: true, record: pub(examById(url.searchParams.get("id"))) });
    if (action) return K.back("ghost://exam");
    return K.html(pageHtml(url));
  }

  const commands = () => {
    const g = "Create", k = "myp ib study practice revision exam test";
    const running = live && examById(live.id);
    return [
      { id: "tutor-exam", title: "Start a practice exam…", sub: "MYP-style timed exam from your notes, marked against criteria A–D (indicative practice band)", group: g, icon: "clock",
        run: () => deps.openInternal?.("exam"), keywords: `${k} exam simulator mock timed criteria band invigilator` },
      ...(running ? [{ id: "tutor-exam-back", title: "Back to my practice exam", sub: `${running.spec.subject} · time is running`, group: g, icon: "clock", run: () => deps.openInternal?.("exam", `?view=take&id=${running.id}`), keywords: `${k} exam back` }] : []),
      { id: "tutor-exam-history", title: "Open practice exam history", sub: "Past practice exams, bands and feedback", group: g, icon: "note", run: () => deps.openInternal?.("exam", "?view=history"), keywords: `${k} exam history results` },
    ];
  };
  function islandAct(action) {
    if (action === "tutor-exam") return live ? deps.openInternal?.("exam", `?view=take&id=${live.id}`) : deps.openInternal?.("exam");
  }
  function islandState() {
    const r = live && examById(live.id);
    return r ? { exam: { id: r.id, endsAt: r.endsAt, subject: r.spec.subject } } : null;
  }
  // On start-up, an exam that was running resumes its clock (answers were autosaved).
  setTimeout(() => { const r = db.exams.find((x) => x.phase === "running"); if (r) { if (Date.now() >= r.endsAt) { r.timeUp = true; submitExam(r.id); } else startExam(r.id); } }, 3000).unref?.();

  const api_ = { page, commands, islandAct, islandState, createExam, startExam, submitExam, saveAnswers,
    openExam: (q = "") => deps.openInternal?.("exam", q), get exams() { return db.exams; },
    shutdown: () => { finishMode(); persist(true); } };
  tutorLive.api = api_;
  return api_;
}
