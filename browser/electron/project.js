import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BrowserWindow, powerMonitor, shell } from "electron";
import * as J from "../src/project-journal.js";
import { internalKit as K } from "./internal.js";
import { readJson, writeJsonAtomic } from "./json-file.js";

// Process-journal autopilot for the MYP Personal Project (ghost://project). The student sets up the
// project (title, learning goal, product, success criteria, milestones, global context) and an
// allow-list of research sites; while logging is on, Ghost-Prime quietly records evidence of the
// student's OWN process on those sites only: page visits (title, URL, time, active time), searches,
// highlights, Library saves and downloads, plus pages logged by hand and quick notes. It groups them
// into daily entries with research sessions, tags (PP criteria A/B/C, ATL skills), reflection
// QUESTIONS and a box for the student's own reflection, a sources list with APA 7 / MLA 9
// citations, progress against milestones (drawn with Ghost Render), and a Markdown / PDF export
// that keeps "logged evidence" and "student's writing" apart.
//
// Privacy model: off until a project exists AND the student turns
// logging on; only allow-listed domains (and what they log by hand); nothing while the agent works
// in a tab; on this computer only (pp-journal.json in Ghost-Prime's private folder); pause, per-item
// and per-day delete, a retention limit for logged evidence, and Forget everything.
// Academic integrity: it never writes reflections or the report. The only AI call is the optional
// "Suggest questions" button, which keeps questions only and never reaches the export.
//
// ctx: { dir, root, tabs, highlights, library, downloads, downloadsDir(), llm, aiReady(), send, notify, openInternal,
//        refreshIsland, win(), store, agentTab(id), copy(text), knowledge() (optional, electron/knowledge.js when present) }
// → { page, commands, state, logPage, active }
// Test hooks: GP_PROJECT_TICK_MS (active-time tick), GP_PROJECT_IDLE_S (idle cut-off), GP_PROJECT_NUDGE_MS (nudge check),
// GP_PROJECT_NUDGE_MIN_AGE_MS (how old the project must be before the first nudge).

const TICK_MS = Number(process.env.GP_PROJECT_TICK_MS) || 5000;
const IDLE_S = Number(process.env.GP_PROJECT_IDLE_S) || 180; // no active time once the PC has been idle this long
const NUDGE_MS = Number(process.env.GP_PROJECT_NUDGE_MS) || 3600_000;
const NUDGE_MIN_AGE = process.env.GP_PROJECT_NUDGE_MIN_AGE_MS != null ? Number(process.env.GP_PROJECT_NUDGE_MIN_AGE_MS) : 2 * 86_400_000;
const NUDGE_GAP = 6.5 * 86_400_000; // at most one nudge a week
const MAX_EVENTS = 20_000;
const MERGE_MS = 2 * 60_000; // back on the same page within this long: the same visit
const RETENTION = [30, 90, 180, 365];
// The study knowledge graph (electron/knowledge.js), when it is there: journal days link to its concepts. Guarded.
let knowledgeApi = () => null;
import("./knowledge.js").then((m) => { if (typeof m.knowledgeApi === "function") knowledgeApi = m.knowledgeApi; }).catch(() => {});
const str = (v, n) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const text = (v, n) => String(v ?? "").replace(/\r\n/g, "\n").trim().slice(0, n);

// Citation facts from a page's own metadata (read in an isolated world; the page can't see it, and
// whatever it says is only text that the student can correct on the Sources tab).
const META_JS = `(() => {
  const m = (n) => [...document.querySelectorAll('meta[name="' + n + '" i],meta[property="' + n + '" i]')].map((e) => e.content).filter(Boolean);
  const ld = [];
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) { try { const j = JSON.parse(s.textContent); for (const x of [].concat(j && j['@graph'] ? j['@graph'] : j)) ld.push(x); } catch {} }
  const art = ld.find((x) => x && /Article|WebPage|Report|Posting|Blog|News|Scholarly/i.test([].concat(x['@type'] || '').join(' ')));
  const name = (a) => (typeof a === 'string' ? a : a && a.name) || '';
  const ldAuthors = art ? [].concat(art.author || []).map(name).filter(Boolean) : [];
  let authors = m('citation_author').concat(m('dc.creator'));
  if (!authors.length) authors = ldAuthors.length ? ldAuthors : m('author').concat(m('article:author').filter((a) => !/^https?:/.test(a)));
  const pub = m('citation_publication_date')[0] || m('citation_date')[0] || m('article:published_time')[0] || m('dc.date')[0] || (art && (art.datePublished || art.dateCreated)) || m('date')[0]
    || (document.querySelector('time[datetime]') || {}).dateTime || '';
  const site = m('og:site_name')[0] || (art && art.publisher && name(art.publisher)) || m('application-name')[0] || m('citation_journal_title')[0] || '';
  return { authors: authors.slice(0, 12), published: pub, site, title: m('citation_title')[0] || document.title || m('og:title')[0] || '' };
})()`;

export function setupProject(ctx) {
  const { dir, tabs, send, openInternal } = ctx;
  const file = path.join(dir, "pp-journal.json");
  const blank = () => ({ project: null, logging: false, paused: false, nudges: true, logSearches: false, retentionDays: 365, style: "apa",
    allow: [], events: [], sources: {}, notes: [], days: {}, lastNudgeAt: 0 });
  const state = blank();
  Object.assign(state, readJson(file, {})); // a damaged file is set aside, never overwritten (electron/json-file.js)
  let notice = ""; // a one-off line for the next render
  const exported = new Set(); // files this session wrote (Show in folder only opens these)

  let saveTimer = null;
  const save = (now = false) => {
    if (now) { clearTimeout(saveTimer); saveTimer = null; }
    const write = () => { state.events = state.events.slice(-MAX_EVENTS); try { writeJsonAtomic(file, state); } catch (err) { console.warn("[project] save:", err.message); } };
    if (now) write(); else if (!saveTimer) saveTimer = setTimeout(() => { saveTimer = null; write(); }, 600); // throttled: the active-time tick must not starve it
  };
  const active = () => !!state.project && !!state.logging && !state.paused;
  const allowed = (url) => /^https?:/i.test(String(url ?? "")) && J.hostAllowed(J.hostOf(url), state.allow);
  const tabIdOf = (wc) => { for (const [id, t] of tabs.tabs) if (t.wc === wc) return id; return null; };
  const agentTab = (wc) => { const id = tabIdOf(wc); return !id || !!ctx.agentTab?.(id); };
  const log = (e) => { const ev = { id: randomUUID().slice(0, 12), t: Date.now(), ...e }; state.events.push(ev); save(); return ev; };
  const source = (url) => { const k = J.pageKey(url); return state.sources[k] ?? (state.sources[k] = { authors: [] }); };

  // ---------- Retention: logged evidence older than the limit goes (the student's writing stays) ----------
  function prune() {
    const cut = Date.now() - (state.retentionDays || 365) * 86_400_000;
    const n = state.events.length;
    state.events = state.events.filter((e) => e.t >= cut);
    const keep = new Set(state.events.filter((e) => e.url).map((e) => J.pageKey(e.url)));
    for (const k of Object.keys(state.sources)) if (!keep.has(k)) delete state.sources[k];
    if (state.events.length !== n) save();
  }
  prune();
  setInterval(prune, 3600_000).unref?.();

  // ---------- Visits, with active time ----------
  const open = new Map(); // webContents -> the visit event it's on
  const close = (wc) => { const e = open.get(wc); if (e) { e.end = Date.now(); open.delete(wc); save(); } };
  async function readMeta(wc, e) {
    const s = source(e.url);
    if (s.metaAt || s.edited) return;
    const m = await wc.executeJavaScriptInIsolatedWorld(1078, [{ code: META_JS }]).catch(() => null);
    if (!m || typeof m !== "object") return;
    const names = [...new Map((Array.isArray(m.authors) ? m.authors : []).map((a) => str(a, 80)).filter((a) => a && !/^https?:/.test(a)).map((a) => [a.toLowerCase(), a])).values()].slice(0, 12);
    Object.assign(s, { authors: s.authors?.length ? s.authors : names, published: s.published || str(m.published, 40), site: s.site || str(m.site, 120),
      title: s.title || str(m.title, 300) || e.title, metaAt: Date.now() });
    save();
  }
  function nav(wc, url) {
    const prev = open.get(wc);
    if (prev && J.pageKey(prev.url) === J.pageKey(url)) return;
    close(wc);
    if (!active() || agentTab(wc) || !/^https?:/i.test(url)) return;
    const search = J.searchOf(url);
    if (search && (allowed(url) || (search.known && state.logSearches))) { log({ kind: "search", engine: search.engine, q: search.q, url: url.slice(0, 600) }); return; }
    if (!allowed(url)) return;
    const key = J.pageKey(url);
    // Back on the same page a moment later (a reload, back/forward): carry on with the same visit.
    const again = [...state.events].reverse().find((x) => x.kind === "visit" && J.pageKey(x.url) === key && x.end && Date.now() - x.end < MERGE_MS);
    const e = again ?? log({ kind: "visit", url: key.slice(0, 600), title: "", dur: 0 });
    delete e.end;
    open.set(wc, e);
    source(url).accessed = Date.now();
  }
  const watch = (wc) => {
    wc.on("did-navigate", (_e, url) => nav(wc, url));
    wc.on("did-navigate-in-page", (_e, url, isMain) => { if (isMain) nav(wc, url); });
    wc.on("page-title-updated", (_e, title) => { const e = open.get(wc); if (e && title) { e.title = str(title, 300); save(); } });
    wc.on("did-finish-load", () => { const e = open.get(wc); if (e) { if (!e.title) e.title = str(wc.getTitle(), 300); readMeta(wc, e); } });
    wc.once("destroyed", () => close(wc));
  };
  for (const t of tabs.tabs.values()) watch(t.wc);
  tabs.on("created", watch);

  let lastTick = Date.now();
  setInterval(() => {
    const now = Date.now(), dt = Math.min(now - lastTick, TICK_MS * 3);
    lastTick = now;
    if (!active()) return;
    const w = ctx.win?.();
    if (!w || w.isDestroyed() || !w.isVisible() || w.isMinimized()) return;
    let idle = 0;
    try { idle = powerMonitor.getSystemIdleTime(); } catch {}
    if (idle > IDLE_S) return;
    const e = tabs.active && open.get(tabs.active.wc);
    if (e) { e.dur = (e.dur ?? 0) + dt; save(); }
  }, TICK_MS).unref?.();

  // ---------- Highlights, the Library, downloads ----------
  const hl = ctx.highlights;
  if (hl?.add) {
    const add = hl.add.bind(hl), update = hl.update.bind(hl), remove = hl.remove.bind(hl);
    hl.add = (o) => {
      const h = add(o);
      try { if (active() && allowed(h.page)) log({ kind: "highlight", url: h.page, title: h.title, text: h.text, note: h.note ?? "", hlId: h.id }); } catch {}
      return h;
    };
    hl.update = (id, patch) => {
      const h = update(id, patch);
      try { const e = state.events.find((x) => x.hlId === id); if (h && e) { e.note = h.note ?? ""; save(); } } catch {}
      return h;
    };
    hl.remove = (id) => { remove(id); const n = state.events.length; state.events = state.events.filter((x) => x.hlId !== id); if (n !== state.events.length) save(); };
  }
  const activeTabAllowed = () => { const t = tabs.active; return !!t && !agentTab(t.wc) && allowed(t.wc.getURL()); };
  ctx.library?.on?.("change", ({ type, item } = {}) => {
    if (type !== "add" || !item || !active()) return;
    const site = (item.sites ?? []).map((s) => (/^[a-z]+:/i.test(s) ? s : `https://${s}`)).find(allowed);
    if (!site && !activeTabAllowed()) return;
    // The title only: what's inside may have been written by the AI, so it never enters the journal.
    log({ kind: "library", title: str(item.title || "Untitled", 200), libKind: item.kind, libId: item.id, url: site ?? tabs.active?.wc.getURL() });
  });
  ctx.downloads?.on?.("done", (d) => {
    if (!active() || d?.state !== "completed" || !(allowed(d.url) || activeTabAllowed())) return;
    log({ kind: "download", name: str(d.name, 200), url: allowed(d.url) ? d.url : tabs.active?.wc.getURL() });
  });

  // ---------- By hand ----------
  function logPage(wc = tabs.active?.wc) {
    if (!state.project) return { ok: false, message: "Set up your project first (ghost://project)." };
    const url = wc?.getURL?.() ?? "";
    if (!/^https?:/i.test(url)) return { ok: false, message: "Only web pages can go in the journal." };
    const e = log({ kind: "manual", url: J.pageKey(url).slice(0, 600), title: str(wc.getTitle(), 300) });
    source(url).accessed = Date.now();
    readMeta(wc, e);
    return { ok: true, message: `Logged “${e.title || J.hostOf(url)}” in your process journal.` };
  }
  const addNote = (t) => { const s = text(t, 4000); if (!s) return null; const n = { id: randomUUID().slice(0, 12), t: Date.now(), text: s }; state.notes.push(n); save(); return n; };

  // ---------- Gentle weekly nudge ----------
  function nudge() {
    if (!state.project || !state.logging || state.paused || !state.nudges) return false;
    const now = Date.now();
    if (now - (state.lastNudgeAt ?? 0) < NUDGE_GAP || now - (state.project.createdAt ?? 0) < NUDGE_MIN_AGE) return false;
    const s = J.weekStats(state, now);
    if (!s.sessions || !s.unreflected) return false;
    state.lastNudgeAt = now;
    save();
    send("island:message", { id: null, label: "Process journal", sender: "Process journal", where: "Personal Project", preview: J.nudgeLine(s) });
    return true;
  }
  setInterval(nudge, NUDGE_MS).unref?.();

  // ---------- The optional AI: reflection QUESTIONS only ----------
  async function suggestQuestions(day) {
    if (!ctx.aiReady?.()) throw new Error("Connect an AI first (ghost://memory). The built-in questions work without one.");
    const d = J.groupDays(state.events).find((x) => x.key === day);
    const titles = [...new Set((d?.events ?? []).filter((e) => e.title).map((e) => e.title))].slice(0, 8);
    const entry = state.days[day] ?? {};
    const out = await ctx.llm({ maxTokens: 300,
      system: "You suggest reflection QUESTIONS for a student's MYP Personal Project process journal. Reply with exactly three open questions, one per line, nothing else. Never answer them, never write a reflection, never suggest what the student could say, and never include example sentences. Each line must be a single question ending with a question mark.",
      prompt: `Learning goal: ${state.project?.goal ?? ""}\nProduct: ${state.project?.product ?? ""}\nCriteria tagged today: ${(entry.crit ?? []).join(", ") || "none"}\nPages looked at today (titles only):\n${titles.map((t) => `- ${t}`).join("\n") || "- none"}` });
    const qs = String(out ?? "").split(/\r?\n/).map((l) => l.replace(/^\s*([-*•]|\d+[.)])\s*/, "").trim()).filter((l) => J.isQuestion(l) && (l.match(/\?/g) ?? []).length === 1).slice(0, 3);
    if (!qs.length) throw new Error("The AI didn't send back usable questions. The built-in ones are still there.");
    (state.days[day] ??= {}).aiQs = qs;
    save();
  }

  // ---------- Export ----------
  const stamp = () => J.dayKey(Date.now());
  const safe = (s) => String(s || "Personal Project").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  const outDir = () => { const d = ctx.downloadsDir?.() ?? os.homedir(); fs.mkdirSync(d, { recursive: true }); return d; };
  function exportMd(opts) {
    const f = path.join(outDir(), `Process journal - ${safe(state.project?.title)} - ${stamp()}.md`);
    fs.writeFileSync(f, J.toMarkdown(state, opts));
    exported.add(f);
    return f;
  }
  async function exportPdf(opts) {
    const tmp = path.join(os.tmpdir(), `gp-journal-${randomUUID()}.html`);
    fs.writeFileSync(tmp, J.toHtml(state, opts));
    const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, partition: "gp-journal-export" } });
    try {
      await w.loadFile(tmp);
      const pdf = await w.webContents.printToPDF({ printBackground: true, pageSize: "A4", margins: { marginType: "default" } });
      const f = path.join(outDir(), `Process journal - ${safe(state.project?.title)} - ${stamp()}.pdf`);
      fs.writeFileSync(f, pdf);
      exported.add(f);
      return f;
    } finally { w.destroy(); fs.rm(tmp, () => {}); }
  }

  // ---------- Forms ----------
  function saveSetup(form) {
    const old = state.project ?? {};
    const keep = (list, t) => list?.find((x) => x.text === t || x.title === t);
    const criteria = text(form.get("criteria"), 4000).split("\n").map((l) => str(l.replace(/^\s*([-*•]|\[.?\])\s*/, ""), 300)).filter(Boolean).slice(0, 20)
      .map((t) => keep(old.criteria, t) ?? { id: randomUUID().slice(0, 8), text: t, met: false });
    const milestones = text(form.get("milestones"), 4000).split("\n").map((l) => l.trim()).filter(Boolean).slice(0, 14).map((l) => {
      const m = l.match(/^(\d{4}-\d{2}-\d{2})\s*[-–:|]?\s*(.+)$/);
      const title = str(m ? m[2] : l, 200), due = m ? m[1] : "";
      const k = keep(old.milestones, title);
      return k ? { ...k, due } : { id: randomUUID().slice(0, 8), title, due, done: false };
    });
    const title = str(form.get("title"), 160);
    if (!title) throw new Error("Give your project a title.");
    state.project = { createdAt: old.createdAt ?? Date.now(), title, goal: text(form.get("goal"), 1000), product: text(form.get("product"), 1000),
      context: J.GLOBAL_CONTEXTS.includes(form.get("context")) ? form.get("context") : "", criteria, milestones };
    save();
  }
  function saveEntry(form) {
    const day = String(form.get("day") ?? "");
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("That day isn't in the journal.");
    const e = state.days[day] ??= {};
    e.crit = form.getAll("crit").filter((c) => J.CRITERIA[c]);
    e.atl = form.getAll("atl").filter((a) => J.ATL[a]);
    if (form.has("reflection")) { const r = text(form.get("reflection"), 20_000); if (r !== (e.reflection ?? "")) { e.reflection = r; e.reflectedAt = Date.now(); } }
    save();
    return day;
  }
  function saveSource(form) {
    const k = String(form.get("key") ?? "");
    if (!J.sourcesOf(state)[k]) throw new Error("That source isn't in the journal.");
    const s = state.sources[k] ??= { authors: [] };
    s.authors = text(form.get("authors"), 1200).split(/\n|;/).map((a) => str(a, 80)).filter(Boolean).slice(0, 25);
    s.published = str(form.get("published"), 40);
    s.site = str(form.get("site"), 120);
    s.title = str(form.get("title"), 300) || s.title;
    s.edited = true;
    save();
  }
  function forget(all) {
    for (const wc of [...open.keys()]) open.delete(wc);
    if (all) { Object.assign(state, blank()); }
    else { state.events = []; state.sources = {}; }
    save(true);
  }

  // ---------- ghost://project ----------
  function page(url, { action, form }) {
    if (url.host !== "project") return null;
    const p = (k) => url.searchParams.get(k) ?? form?.get(k) ?? "";
    const view = p("view");
    const done = (n, q = "") => { notice = n; return K.back(`ghost://project${q || (view ? `?view=${encodeURIComponent(view)}` : "")}`); };
    const day = p("day");
    try {
      switch (action) {
        case "gr.js": return new Response(["ghost-render-core.js", "ghost-render.js"].map((f) => fs.readFileSync(path.join(ctx.root, "ui", f), "utf8")).join("\n;\n"),
          { headers: { "content-type": "text/javascript; charset=utf-8" } });
        case "setup": if (form) { const first = !state.project; saveSetup(form); return done(first ? "Project saved. Next: add the sites you research on and turn logging on." : "Project saved.", first ? "?view=privacy" : "?view=setup"); } break;
        case "logging-on": if (!state.project) return done("Set up your project first."); if (!state.allow.length) return done("Add at least one site first: only sites on your list are logged.", "?view=privacy"); state.logging = true; state.paused = false; save(); return done("Logging is on for the sites on your list.");
        case "logging-off": state.logging = false; for (const wc of [...open.keys()]) close(wc); save(); return done("Logging is off. Nothing new is recorded.");
        case "pause": state.paused = true; for (const wc of [...open.keys()]) close(wc); save(); return done("Paused. Nothing is recorded until you resume.");
        case "resume": state.paused = false; save(); return done("Logging again.");
        case "allow": { const h = J.cleanHost(p("host")); if (h && /^[a-z0-9.-]+(:\d+)?$/.test(h) && !state.allow.includes(h)) { state.allow.push(h); save(); } return done(h ? `Added ${h}.` : "Type a site like en.wikipedia.org.", "?view=privacy"); }
        case "disallow": state.allow = state.allow.filter((a) => a !== p("host")); save(); return done("Removed. What was already logged stays until you delete it.", "?view=privacy");
        case "searches": state.logSearches = p("on") === "1"; save(); return done(state.logSearches ? "Searches on Google, Bing, DuckDuckGo, Scholar, Wikipedia and YouTube are logged too." : "Only searches on your sites are logged.", "?view=privacy");
        case "nudges": state.nudges = p("on") === "1"; save(); return done(state.nudges ? "A gentle weekly reminder is on." : "No reminders.", "?view=privacy");
        case "retention": { const d = Number(p("days")); if (RETENTION.includes(d)) { state.retentionDays = d; prune(); save(); } return done(`Logged evidence is kept for ${state.retentionDays} days.`, "?view=privacy"); }
        case "style": state.style = p("s") === "mla" ? "mla" : "apa"; save(); return done("", `?view=${view || "sources"}`);
        case "note": if (form) { addNote(form.get("text")); return done("Note added.", "?view=journal"); } break;
        case "note-delete": state.notes = state.notes.filter((n) => n.id !== p("id")); save(); return done("Note deleted.");
        case "event-delete": { const e = state.events.find((x) => x.id === p("id")); state.events = state.events.filter((x) => x.id !== p("id")); for (const [wc, o] of open) if (o === e) open.delete(wc); save(); return done("Deleted from the journal.", `?view=journal#d-${e ? J.dayKey(e.t) : ""}`); }
        case "day-delete": {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) break;
          state.events = state.events.filter((e) => J.dayKey(e.t) !== day); state.notes = state.notes.filter((n) => J.dayKey(n.t) !== day); delete state.days[day];
          for (const [wc, o] of open) if (J.dayKey(o.t) === day) open.delete(wc);
          save(); return done("That day's entry is deleted.");
        }
        case "entry": if (form) { const d = saveEntry(form); return done("Saved.", `?view=journal#d-${d}`); } break;
        case "prompt": if (/^\d{4}-\d{2}-\d{2}$/.test(day)) { const e = state.days[day] ??= {}; e.prompt = (e.prompt ?? 0) + 1; save(); } return done("", `?view=journal#d-${day}`);
        case "ask-ai": return suggestQuestions(day).then(() => done("", `?view=journal#d-${day}`), (err) => done(err.message, `?view=journal#d-${day}`));
        case "milestone": { const m = state.project?.milestones?.find((x) => x.id === p("id")); if (m) { m.done = !m.done; save(); } return done("", "?view=journal"); }
        case "criterion": { const c = state.project?.criteria?.find((x) => x.id === p("id")); if (c) { c.met = !c.met; save(); } return done("", "?view=setup"); }
        case "source": if (form) { saveSource(form); return done("Citation details saved.", "?view=sources"); } break;
        case "source-delete": { const k = p("key"); state.events = state.events.filter((e) => !e.url || J.pageKey(e.url) !== k); delete state.sources[k]; save(); return done("Source and its visits deleted.", "?view=sources"); }
        case "copy": { const all = J.exportModel(state, { style: state.style }).sources; const list = p("key") ? all.filter((s) => s.key === p("key")) : all;
          ctx.copy?.(list.map((s) => s.cite("text")).join("\n")); return done(list.length === 1 ? "Citation copied." : `${list.length} citations copied.`, "?view=sources"); }
        case "export-md": { const f = exportMd({ style: state.style, onlyWritten: p("only") === "1" }); return done(`Saved ${path.basename(f)} to your Downloads folder.`, `?view=export&file=${encodeURIComponent(f)}`); }
        case "export-pdf": return exportPdf({ style: state.style, onlyWritten: p("only") === "1" }).then((f) => done(`Saved ${path.basename(f)} to your Downloads folder.`, `?view=export&file=${encodeURIComponent(f)}`),
          (err) => done(`Couldn't make the PDF: ${err.message}`, "?view=export"));
        case "show": { const f = p("file"); if (exported.has(f)) shell.showItemInFolder(f); return done("", "?view=export"); }
        case "print": return K.html(J.toHtml(state, { style: state.style, onlyWritten: p("only") === "1" }));
        case "forget-evidence": forget(false); return done("Deleted all logged evidence. Your project, notes and reflections are still here.");
        case "forget-all": forget(true); return done("Forgot everything: the project, the sites, logged evidence, notes and reflections.");
        default: if (action) return K.back("ghost://project"); // (a favicon request must not eat the notice)
      }
    } catch (err) { return done(err.message); }
    const n = notice; notice = "";
    return K.html(render(url, n));
  }

  // ---------- Drawing ----------
  const KIND_ICON = { visit: "◷", manual: "✚", search: "⌕", highlight: "✎", library: "▤", download: "↓" };
  function render(url, n) {
    const { esc, token } = K;
    const view = state.project ? url.searchParams.get("view") || "journal" : "setup";
    const a = (act, label, cls = "gp-btn-glass", q = "") => `<a class="gp-btn ${cls} sm" href="ghost://project/${act}?t=${token}${q}">${label}</a>`;
    const tab = (v, label) => `<a class="ptab${view === v ? " on" : ""}" href="ghost://project?view=${v}">${label}</a>`;
    const confirm = url.searchParams.get("confirm");
    const status = !state.project ? "No project yet" : !state.logging ? "Logging is off" : state.paused ? "Paused" : `Logging ${state.allow.length} site${state.allow.length === 1 ? "" : "s"}`;
    const integrity = `<div class="integrity" role="note"><b>Your words, your work.</b> This journal records evidence of <i>your</i> process (what you researched, when, your sources, highlights and notes) and helps you organise it. It never writes your reflections or your report. It can suggest questions to think about and format citations.</div>`;
    const head = `<h1>Process journal<span>.</span></h1>
      <p class="lede">${state.project ? `${esc(state.project.title)} · ` : ""}MYP Personal Project: evidence of your process, kept on this computer.</p>
      ${integrity}
      ${n ? `<div class="confirm"><p>${esc(n)}</p></div>` : ""}
      ${confirm === "all" ? `<div class="confirm" role="alert"><p>Forget everything? Your project, sites, logged evidence, notes and reflections are deleted from this computer. Export first if you want to keep them.</p><a class="gp-btn gp-btn-glass sm" href="ghost://project?view=privacy">Cancel</a>${a("forget-all", "Forget everything", "gp-btn-primary")}</div>` : ""}
      ${confirm === "evidence" ? `<div class="confirm" role="alert"><p>Delete all logged evidence (visits, searches, highlights, saves, downloads)? Your project, notes and reflections stay.</p><a class="gp-btn gp-btn-glass sm" href="ghost://project?view=privacy">Cancel</a>${a("forget-evidence", "Delete logged evidence", "gp-btn-primary")}</div>` : ""}
      ${state.project ? `<div class="statusbar"><span class="dot ${active() ? "on" : ""}"></span><b>${status}</b>
        ${state.logging ? (state.paused ? a("resume", "Resume", "gp-btn-primary") : a("pause", "Pause logging")) : a("logging-on", "Turn logging on", "gp-btn-primary")}
        <span class="grow"></span><span class="hint">Any page: Ctrl+K → <b>Log this page to my project journal</b></span></div>
        <nav class="ptabs">${tab("journal", "Journal")}${tab("sources", "Sources")}${tab("export", "Export")}${tab("setup", "Project")}${tab("privacy", "Sites &amp; privacy")}</nav>` : ""}`;
    const body = { journal: journalView, sources: sourcesView, export: exportView, setup: setupView, privacy: privacyView }[view]?.(url, a) ?? journalView(url, a);
    return K.page({ title: "Process journal", theme: ctx.store?.theme, style: STYLE, body: head + body });
  }

  function progressCard() {
    const p = state.project;
    const ms = (p.milestones ?? []).slice().sort((x, y) => (x.due || "9").localeCompare(y.due || "9"));
    const days = [];
    for (let i = 13; i >= 0; i--) days.push(J.dayKey(Date.now() - i * 86_400_000));
    const perDay = Object.fromEntries(days.map((k) => [k, 0]));
    for (const e of state.events) { const k = J.dayKey(e.t); if (k in perDay) perDay[k] += e.dur ?? 0; }
    const counts = { A: 0, B: 0, C: 0 };
    for (const d of Object.values(state.days)) for (const c of d.crit ?? []) counts[c]++;
    const done = ms.filter((m) => m.done).length;
    const grs = [
      ...(ms.length ? [{ t: "timeline", items: ms.map((m) => [`${m.done ? "✓ " : ""}${m.due || "No date"}`, m.title]) }] : []),
      { t: "chart", kind: "bar", h: "Minutes on project sites, last 14 days", labels: days.map((k) => k.slice(8)), data: days.map((k) => J.minutes(perDay[k])), unit: "min" },
    ];
    const msRows = ms.map((m) => `<a class="ms${m.done ? " done" : ""}" href="ghost://project/milestone?t=${K.token}&id=${m.id}" title="Mark ${m.done ? "not done" : "done"}"><i>${m.done ? "✓" : ""}</i><span>${K.esc(m.title)}</span><time>${K.esc(m.due)}</time></a>`).join("");
    return `<div class="card prog"><div class="ph"><p class="day">Progress</p><span class="meta">${done}/${ms.length} milestones · entries tagged A ${counts.A} · B ${counts.B} · C ${counts.C}</span></div>
      <link rel="stylesheet" href="ghost://assets/ghost-render.css"><div id="gr-host" class="gr-host"></div>
      ${msRows ? `<div class="mslist">${msRows}</div>` : `<p class="desc">Add milestones on the Project tab to see them on the timeline.</p>`}
      <script type="application/json" id="gr-data">${JSON.stringify(grs).replace(/</g, "\\u003c")}</script>
      <script src="ghost://project/gr.js?t=${K.token}"></script>
      <script>(() => { try { const host = document.getElementById("gr-host"); const r = window.GhostRender.create(host, { instant: true });
        for (const raw of JSON.parse(document.getElementById("gr-data").textContent)) { const v = window.GhostRenderCore.validate(raw); if (v.el) r.add(v.el); } r.end(); } catch (e) { console.warn("ghost render", e); } })();</script></div>`;
  }

  function concepts(d) {
    try {
      const k = ctx.knowledge?.() ?? knowledgeApi();
      const fn = k && k.search;
      if (typeof fn !== "function") return "";
      const qs = [...new Set(d.events.map((e) => e.title || e.q || "").filter(Boolean))].slice(0, 6);
      const found = [...new Set(qs.flatMap((q) => [].concat(fn.call(k, q) ?? []).slice(0, 3))
        .map((c) => (typeof c === "string" ? c : c?.name ?? c?.title ?? c?.label)).filter(Boolean))].slice(0, 6);
      return found.length ? `<p class="concepts">Linked concepts: ${found.map((c) => `<a class="chip" href="ghost://concepts?q=${encodeURIComponent(c)}">${K.esc(c)}</a>`).join("")}</p>` : "";
    } catch { return ""; }
  }

  function dayCard(d, a) {
    const { esc, token } = K;
    const entry = state.days[d.key] ?? {};
    const titles = [...new Set(d.events.filter((e) => (e.kind === "visit" || e.kind === "manual") && e.title).map((e) => e.title))];
    const qs = [...(entry.aiQs ?? []), ...J.promptsFor({ crit: entry.crit ?? [], sources: titles })];
    const q = qs[(entry.prompt ?? 0) % qs.length];
    const row = (e) => `<div class="ev"><span class="k" title="${e.kind}">${KIND_ICON[e.kind] ?? "·"}</span><time>${J.hhmm(e.t)}</time>
      <div class="main">${e.kind === "search" ? `<span>Searched${e.engine ? ` ${esc(e.engine)}` : ""}: <b>${esc(e.q)}</b></span>`
        : e.kind === "highlight" ? `<span>Highlighted on <a href="${esc(e.url)}">${esc(e.title || J.hostOf(e.url))}</a></span><q>${esc(e.text)}</q>${e.note ? `<small class="mine">Your note: ${esc(e.note)}</small>` : ""}`
        : e.kind === "library" ? `<span>Saved to the Library: <b>${esc(e.title)}</b></span>`
        : e.kind === "download" ? `<span>Downloaded <b>${esc(e.name)}</b></span>`
        : `<a href="${esc(e.url)}">${esc(e.title || e.url)}</a>`}
        ${e.url && e.kind !== "search" ? `<small>${esc(J.hostOf(e.url))}${e.kind === "manual" ? " · logged by hand" : ""}</small>` : ""}</div>
      ${e.dur ? `<span class="dur">${esc(J.durText(e.dur))}</span>` : ""}<a class="x" title="Delete from the journal" href="ghost://project/event-delete?t=${token}&id=${e.id}">✕</a></div>`;
    const chk = (name, v, label, on, title = "") => `<label class="tg${on ? " on" : ""}" title="${esc(title)}"><input type="checkbox" name="${name}" value="${v}"${on ? " checked" : ""}> ${label}</label>`;
    return `<div class="card dcard" id="d-${d.key}">
      <div class="dh"><h2>${esc(J.longDate(J.dayOf(d.key)))}</h2><span class="meta">${d.activeMs ? `${esc(J.durText(d.activeMs))} on project sites · ` : ""}${d.sessions.length} research session${d.sessions.length === 1 ? "" : "s"}</span>
        <a class="x" title="Delete this day's entry" href="ghost://project/day-delete?t=${token}&day=${d.key}">Delete day</a></div>
      <div class="cols"><section class="evid"><p class="lbl">Logged evidence <small>recorded automatically</small></p>
        ${d.sessions.map((s) => `<div class="sess">Research session ${J.hhmm(s.start)}–${J.hhmm(s.end)} · ${s.events} items · ${s.sources} source${s.sources === 1 ? "" : "s"}</div>`).join("")}
        ${d.events.map(row).join("") || '<p class="desc">Nothing logged this day.</p>'}${concepts(d)}</section>
      <section class="mine"><p class="lbl">Your writing <small>only you write here</small></p>
        <form method="post" action="ghost://project/entry"><input type="hidden" name="t" value="${token}"><input type="hidden" name="day" value="${d.key}">
          <div class="tags">${Object.entries(J.CRITERIA).map(([k, c]) => chk("crit", k, `${k} · ${c.title}`, entry.crit?.includes(k), c.desc)).join("")}</div>
          <div class="tags">${Object.entries(J.ATL).map(([k, c]) => chk("atl", k, c.title, entry.atl?.includes(k), c.desc)).join("")}</div>
          <p class="q"><span>A question to think about</span>${esc(q)}</p>
          <div class="qa"><a href="ghost://project/prompt?t=${token}&day=${d.key}">Another question</a> · <a href="ghost://project/ask-ai?t=${token}&day=${d.key}" title="Sends your goal and today's page titles to your AI. It only sends back questions.">Suggest questions with AI</a></div>
          <textarea name="reflection" rows="5" placeholder="Your reflection, in your own words. What did you do, what did you learn, what will you do next and why?">${esc(entry.reflection ?? "")}</textarea>
          <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit">Save</button>${entry.reflectedAt ? `<span class="meta">Saved ${esc(J.hhmm(entry.reflectedAt))} ${esc(J.dayKey(entry.reflectedAt))}</span>` : ""}</div></form>
        ${d.notes.map((x) => `<div class="note"><time>${J.hhmm(x.t)}</time><p>${esc(x.text)}</p><a class="x" href="ghost://project/note-delete?t=${token}&id=${x.id}" title="Delete note">✕</a></div>`).join("")}
      </section></div></div>`;
  }

  function journalView(url, a) {
    const by = url.searchParams.get("by") === "week" ? "week" : "day";
    const all = url.searchParams.get("all") === "1";
    let days = J.groupDays(state.events, state.notes);
    // Today is always there, so a note or reflection has a place to go.
    const today = J.dayKey(Date.now());
    if (!days.some((d) => d.key === today)) days.unshift({ key: today, events: [], notes: [], activeMs: 0, sessions: [] });
    const more = !all && days.length > 21;
    if (more) days = days.slice(0, 21);
    const ws = J.weekStats(state);
    const list = by === "week"
      ? J.groupWeeks(days).map((w) => `<p class="week">Week of ${K.esc(J.longDate(J.dayOf(w.key)).replace(/^\w+ /, ""))} · ${K.esc(J.durText(w.activeMs) || "0 min")} · ${w.sessions} research session${w.sessions === 1 ? "" : "s"}</p>${w.days.map((d) => dayCard(d, a)).join("")}`).join("")
      : days.map((d) => dayCard(d, a)).join("");
    return `${progressCard()}
      <div class="card notef" id="note"><form method="post" action="ghost://project/note" class="nf"><input type="hidden" name="t" value="${K.token}">
        <input class="hf" name="text" placeholder="Quick note: an idea, a decision, who you talked to…"${url.searchParams.get("note") ? " autofocus" : ""}><button class="gp-btn gp-btn-glass sm" type="submit">Add note</button></form></div>
      <div class="bar2"><span class="meta">This week: ${ws.sessions} research session${ws.sessions === 1 ? "" : "s"} · ${K.esc(J.durText(ws.activeMs) || "0 min")}</span><span class="grow"></span>
        <a class="seg${by === "day" ? " on" : ""}" href="ghost://project?view=journal">By day</a><a class="seg${by === "week" ? " on" : ""}" href="ghost://project?view=journal&by=week">By week</a></div>
      ${list}${more ? `<p class="desc"><a href="ghost://project?view=journal&all=1${by === "week" ? "&by=week" : ""}">Show older days</a></p>` : ""}`;
  }

  function sourcesView(url, a) {
    const { esc, token } = K;
    const st = state.style;
    const sources = J.exportModel(state, { style: st }).sources;
    const edit = url.searchParams.get("edit");
    return `<div class="bar2"><span class="meta">${sources.length} source${sources.length === 1 ? "" : "s"}, cited in ${J.STYLES[st]} with the date you accessed each</span><span class="grow"></span>
      <a class="seg${st === "apa" ? " on" : ""}" href="ghost://project/style?t=${token}&s=apa&view=sources">APA 7</a><a class="seg${st === "mla" ? " on" : ""}" href="ghost://project/style?t=${token}&s=mla&view=sources">MLA 9</a>
      ${sources.length ? a("copy", "Copy all") : ""}</div>
      <div class="card">${sources.map((s) => `<div class="src"><p class="cite">${s.cite("html")}</p>
        <div class="srcm"><small>${s.visits} visit${s.visits === 1 ? "" : "s"} · last ${esc(J.dayKey(s.lastAt))}${s.authors?.length ? "" : " · no author found: add one if the page names it"}</small><span class="grow"></span>
          ${a("copy", "Copy", "gp-btn-ghost", `&key=${encodeURIComponent(s.key)}`)}<a class="gp-btn gp-btn-ghost sm" href="ghost://project?view=sources&edit=${encodeURIComponent(s.key)}#e">Edit details</a>${a("source-delete", "Delete", "gp-btn-ghost", `&key=${encodeURIComponent(s.key)}`)}</div>
        ${edit === s.key ? `<form id="e" method="post" action="ghost://project/source" class="sf"><input type="hidden" name="t" value="${token}"><input type="hidden" name="key" value="${esc(s.key)}">
          <label>Title<input class="hf" name="title" value="${esc(s.title)}"></label><label>Authors (one per line; {Name} for an organisation)<textarea class="hf" name="authors" rows="3">${esc((s.authors ?? []).join("\n"))}</textarea></label>
          <label>Published (YYYY-MM-DD, YYYY-MM or YYYY; empty if none)<input class="hf" name="published" value="${esc(s.published ?? "")}"></label><label>Website name<input class="hf" name="site" value="${esc(s.site ?? "")}"></label>
          <div class="btns"><button class="gp-btn gp-btn-primary sm">Save</button><a class="gp-btn gp-btn-glass sm" href="ghost://project?view=sources">Cancel</a></div></form>` : ""}</div>`).join("")
        || K.emptyState("No sources yet.", "Pages you visit on your project sites, or log by hand, show up here with a citation.")}</div>
      <p class="desc">Citations use what the page says about itself (author, date, site name). Check them against the page, and fix anything with <b>Edit details</b>. Titles are kept as the page writes them; APA asks for sentence case, so adjust capitals if your school wants it.</p>`;
  }

  function exportView(url, a) {
    const f = url.searchParams.get("file");
    return `<div class="card pad"><h2>Export your process journal</h2>
      <p>The export has your project details, then each day with <b>Logged evidence</b> (recorded automatically: visits with time spent, searches, highlights, saves, downloads, research sessions) kept apart from <b>Student's writing</b> (your notes and reflections, word for word), then your sources in ${J.STYLES[state.style]}. It never contains text an AI wrote, and the suggested questions are left out.</p>
      <div class="btns">${a("export-md", "Save as Markdown", "gp-btn-primary")}${a("export-pdf", "Save as PDF", "gp-btn-primary")}<a class="gp-btn gp-btn-glass sm" href="ghost://project/print?t=${K.token}" target="_blank">Printable view</a></div>
      <div class="btns" style="margin-top:8px">${a("export-md", "Markdown: only days I wrote about", "gp-btn-ghost", "&only=1")}${a("export-pdf", "PDF: only days I wrote about", "gp-btn-ghost", "&only=1")}</div>
      ${f ? `<p class="desc">${K.esc(f)} ${a("show", "Show in folder", "gp-btn-ghost", `&file=${encodeURIComponent(f)}`)}</p>` : ""}
      <p class="desc">Markdown opens in Word or Google Docs (paste it, or import it), so you can copy evidence into your report. The citation style follows the Sources tab.</p></div>`;
  }

  function setupView() {
    const { esc, token } = K;
    const p = state.project ?? {};
    return `<div class="card pad"><h2>${state.project ? "Your project" : "Set up your Personal Project"}</h2>
      <p class="desc">Everything here is your own writing, and it goes at the top of the export. Mentor Mira (ghost://market) can coach you on goals and success criteria; the words stay yours.</p>
      <form method="post" action="ghost://project/setup" class="sf"><input type="hidden" name="t" value="${token}">
        <label>Project title<input class="hf" name="title" value="${esc(p.title ?? "")}" placeholder="e.g. A bee hotel for our school garden" required></label>
        <label>Learning goal (what you want to learn, and why it interests you)<textarea class="hf" name="goal" rows="2">${esc(p.goal ?? "")}</textarea></label>
        <label>Product or outcome (what you will make)<textarea class="hf" name="product" rows="2">${esc(p.product ?? "")}</textarea></label>
        <label>Global context<select class="hf" name="context"><option value="">Choose one…</option>${J.GLOBAL_CONTEXTS.map((g) => `<option${p.context === g ? " selected" : ""}>${g}</option>`).join("")}</select></label>
        <label>Success criteria for the product (one per line; make them specific and measurable)<textarea class="hf" name="criteria" rows="4">${esc((p.criteria ?? []).map((c) => c.text).join("\n"))}</textarea></label>
        <label>Milestones (one per line: YYYY-MM-DD then what, e.g. 2026-11-30 Finish my research plan)<textarea class="hf" name="milestones" rows="4">${esc((p.milestones ?? []).map((m) => `${m.due ? `${m.due} ` : ""}${m.title}`).join("\n"))}</textarea></label>
        <div class="btns"><button class="gp-btn gp-btn-primary sm" type="submit" id="pp-save">Save project</button></div></form>
      ${p.criteria?.length ? `<p class="lbl" style="margin-top:14px">Success criteria</p>${p.criteria.map((c) => `<a class="ms${c.met ? " done" : ""}" href="ghost://project/criterion?t=${token}&id=${c.id}"><i>${c.met ? "✓" : ""}</i><span>${esc(c.text)}</span></a>`).join("")}` : ""}
      <p class="lbl" style="margin-top:14px">The three criteria</p>${Object.entries(J.CRITERIA).map(([k, c]) => `<p class="desc"><b>${k} · ${c.title}</b> (0–8): ${esc(c.desc)}</p>`).join("")}</div>`;
  }

  function privacyView(url, a) {
    const { esc, token } = K;
    const oldest = state.events.reduce((m, e) => Math.min(m, e.t), Infinity);
    return `<div class="card pad"><h2>${state.logging ? (state.paused ? "Paused" : "Logging is on") : "Logging is off"}</h2>
      <ul class="explain"><li><b>Off until you turn it on</b>, and only once a project exists.</li>
        <li>Only the <b>sites on your list</b> are logged: the page title, address, when, and how long the tab was in front of you. Other sites are never recorded. Pages you log by hand are added too.</li>
        <li>Highlights, Library saves and downloads are logged when they come from those sites. For Library items only the title is kept, because what's inside may have been written by the AI.</li>
        <li>Nothing is logged in tabs where Ghost-Prime's agent is working: that isn't your process.</li>
        <li><b>On this computer only</b> (<code class="gp-code">pp-journal.json</code> in Ghost-Prime's private folder). Nothing is sent anywhere. The only AI call is <b>Suggest questions with AI</b>, when you press it.</li>
        <li>Delete any item or day, pause any time, and <b>Forget everything</b> below.</li></ul>
      <div class="btns">${!state.logging ? a("logging-on", "Turn logging on", "gp-btn-primary") : `${a("logging-off", "Turn logging off")}${state.paused ? a("resume", "Resume", "gp-btn-primary") : a("pause", "Pause logging")}`}</div></div>
      <div class="card"><p class="day">Sites to log</p>${state.allow.map((h) => `<div class="row"><div class="main"><b>${esc(h)}</b><small>and its subdomains</small></div>${a("disallow", "Remove", "gp-btn-glass", `&host=${encodeURIComponent(h)}`)}</div>`).join("")
        || '<p class="desc" style="padding:4px 12px">No sites yet. Add the ones you research on (e.g. en.wikipedia.org, your library database, a museum site).</p>'}
        <form method="get" action="ghost://project/allow" class="nf"><input type="hidden" name="t" value="${token}"><input class="hf" name="host" placeholder="en.wikipedia.org" spellcheck="false"><button class="gp-btn gp-btn-glass sm" type="submit">Add site</button></form></div>
      <div class="card pad"><h2>Options</h2>
        <div class="opt"><div><b>Also log searches</b><small>Your queries on Google, Bing, DuckDuckGo, Google Scholar, Wikipedia and YouTube (searches on your own sites are always logged)</small></div>${a("searches", state.logSearches ? "On" : "Off", state.logSearches ? "gp-btn-primary" : "gp-btn-glass", `&on=${state.logSearches ? 0 : 1}`)}</div>
        <div class="opt"><div><b>Gentle weekly reminder</b><small>At most once a week on the island, only after research sessions without a reflection</small></div>${a("nudges", state.nudges ? "On" : "Off", state.nudges ? "gp-btn-primary" : "gp-btn-glass", `&on=${state.nudges ? 0 : 1}`)}</div>
        <div class="opt"><div><b>Keep logged evidence for</b><small>Older visits and searches are deleted; your notes and reflections stay until you delete them</small></div><span>${RETENTION.map((d) => a("retention", `${d} days`, state.retentionDays === d ? "gp-btn-primary" : "gp-btn-ghost", `&days=${d}`)).join("")}</span></div></div>
      <div class="card danger-zone"><h2>Your journal data</h2><p>${state.events.length} logged item${state.events.length === 1 ? "" : "s"}${Number.isFinite(oldest) ? ` since ${esc(J.dayKey(oldest))}` : ""}, ${state.notes.length} note${state.notes.length === 1 ? "" : "s"}, ${Object.values(state.days).filter((d) => d.reflection).length} reflection${Object.values(state.days).filter((d) => d.reflection).length === 1 ? "" : "s"}.</p>
        <div class="btns"><a class="gp-btn gp-btn-glass sm" href="ghost://project?view=privacy&confirm=evidence">Delete logged evidence</a><a class="gp-btn gp-btn-glass sm" href="ghost://project?view=privacy&confirm=all">Forget everything</a></div></div>`;
  }

  // ---------- The command palette ----------
  const commands = () => [
    { id: "project", title: "Open my Personal Project journal", sub: state.project ? `${state.project.title} · ${active() ? "logging" : state.paused ? "paused" : "not logging"}` : "MYP process journal: set up your project",
      group: "Agent & tasks", icon: "note", run: () => openInternal("project"), keywords: "personal project pp myp process journal reflection criteria atl sources citation apa mla evidence" },
    ...(state.project ? [
      { id: "project-log", title: "Log this page to my project journal", sub: "Adds it to today's entry as a source", group: "Page tools", icon: "note",
        run: () => { const r = logPage(); send("island:message", { id: null, label: "Process journal", sender: "Process journal", where: "Personal Project", preview: r.message }); },
        keywords: "personal project journal log page source evidence cite" },
      { id: "project-note", title: "Add a note to my project journal…", group: "Page tools", icon: "note", run: () => openInternal("project", "?view=journal&note=1#note"), keywords: "personal project journal quick note idea" },
      state.logging && !state.paused
        ? { id: "project-pause", title: "Pause project journal logging", group: "Privacy & safety", icon: "note", run: () => { state.paused = true; for (const wc of [...open.keys()]) close(wc); save(); }, keywords: "personal project journal pause logging privacy" }
        : { id: "project-resume", title: state.logging ? "Resume project journal logging" : "Turn on project journal logging…", group: "Privacy & safety", icon: "note",
          run: () => { if (state.logging) { state.paused = false; save(); } else openInternal("project", "?view=privacy"); }, keywords: "personal project journal resume logging" },
    ] : []),
  ];

  return { page, commands, state, logPage, active, nudge, addNote };
}

const STYLE = `
  .integrity { margin: 0 0 16px; padding: 12px 16px; border-radius: 14px; font-size: 13px; line-height: 1.5; color: var(--gp-text-2);
    background: color-mix(in srgb, #3ecf8e 10%, var(--gp-glass-1)); box-shadow: inset 0 0 0 1px color-mix(in srgb, #3ecf8e 38%, transparent); }
  .integrity b { color: var(--gp-text-1); }
  .statusbar { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; margin: 0 0 12px; font-size: 13px; }
  .statusbar .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--gp-text-3); } .statusbar .dot.on { background: #3ecf8e; box-shadow: 0 0 8px #3ecf8e; }
  .statusbar .hint { color: var(--gp-text-3); font-size: 12px; } .grow { flex: 1; }
  .ptabs, .bar2 { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin: 0 0 16px; }
  .ptab, .seg { padding: 7px 13px; border-radius: 999px; font-size: 12.5px; color: var(--gp-text-2); text-decoration: none; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .ptab.on, .seg.on { color: var(--gp-text-1); background: var(--gp-accent-tint); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
  .meta { color: var(--gp-text-3); font-size: 12px; } .desc { color: var(--gp-text-3); font-size: 12.5px; margin: 6px 12px; }
  .pad { padding: 16px 18px; } .pad h2, .dh h2 { margin: 0 0 6px; font: 600 15px/1.3 var(--gp-ui); }
  .lbl { margin: 0 0 8px; font: 600 11px/1 var(--gp-ui); letter-spacing: .08em; text-transform: uppercase; color: var(--gp-text-3); } .lbl small { text-transform: none; letter-spacing: 0; font-weight: 400; }
  .prog { padding: 8px 12px 12px; } .ph { display: flex; align-items: baseline; gap: 10px; } .ph .day { padding-left: 2px; }
  .gr-host { margin: 4px 4px 8px; } .gr-host .gr-el { opacity: 1; transform: none; }
  .mslist { display: flex; flex-direction: column; gap: 2px; }
  .ms { display: flex; gap: 10px; align-items: center; padding: 6px 8px; border-radius: 10px; text-decoration: none; color: var(--gp-text-1); font-size: 13px; }
  .ms:hover { background: var(--gp-hover); } .ms i { width: 16px; height: 16px; border-radius: 5px; display: grid; place-items: center; font-style: normal; font-size: 11px; box-shadow: inset 0 0 0 1.5px var(--gp-line-2); }
  .ms.done i { background: #3ecf8e; color: #062; box-shadow: none; } .ms.done span { color: var(--gp-text-3); text-decoration: line-through; } .ms span { flex: 1; } .ms time { font: 11px var(--gp-mono); color: var(--gp-text-3); }
  .notef { padding: 8px; } .nf { display: flex; gap: 8px; padding: 6px; }
  .hf { width: 100%; box-sizing: border-box; min-height: 34px; padding: 7px 12px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: inherit; font-size: 13px; outline: 0; }
  .nf .hf { flex: 1; } textarea.hf { resize: vertical; line-height: 1.5; }
  .week { margin: 22px 4px 8px; font: 600 12px/1 var(--gp-ui); letter-spacing: .06em; text-transform: uppercase; color: var(--gp-accent-ink); }
  .dcard { padding: 14px 16px; } .dh { display: flex; align-items: baseline; gap: 12px; flex-wrap: wrap; margin-bottom: 10px; } .dh .x { margin-left: auto; }
  .cols { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 16px; } @media (max-width: 760px) { .cols { grid-template-columns: 1fr; } }
  .mine { padding: 10px 12px; border-radius: 12px; background: color-mix(in srgb, #3ecf8e 6%, transparent); box-shadow: inset 3px 0 0 #3ecf8e; }
  .sess { display: inline-block; margin: 0 6px 6px 0; padding: 4px 10px; border-radius: 999px; font-size: 11.5px; color: var(--gp-accent-ink); background: var(--gp-accent-tint); }
  .ev { display: flex; gap: 8px; align-items: flex-start; padding: 6px 4px; border-radius: 8px; font-size: 13px; } .ev:hover { background: var(--gp-hover); }
  .ev .k { width: 16px; text-align: center; color: var(--gp-text-3); } .ev time { font: 11px/1.9 var(--gp-mono); color: var(--gp-text-3); }
  .ev .main { gap: 2px; } .ev .main a { font-size: 13px; } .ev q { display: block; color: var(--gp-text-2); font-style: italic; font-size: 12.5px; white-space: normal; }
  .ev small.mine { background: none; box-shadow: none; padding: 0; color: #3ecf8e; }
  .dur { flex: none; font: 11px/1.9 var(--gp-mono); color: var(--gp-text-2); } .x { color: var(--gp-text-3); text-decoration: none; font-size: 11.5px; opacity: .6; } .x:hover { opacity: 1; color: var(--gp-danger); }
  .tags { display: flex; flex-wrap: wrap; gap: 5px; margin-bottom: 6px; }
  .tg { display: inline-flex; gap: 5px; align-items: center; padding: 4px 9px; border-radius: 999px; font-size: 11.5px; color: var(--gp-text-2); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); cursor: pointer; }
  .tg input { margin: 0; accent-color: var(--gp-accent); } .tg.on { color: var(--gp-text-1); box-shadow: inset 0 0 0 1px var(--gp-line-accent); background: var(--gp-accent-tint); }
  .q { margin: 10px 0 2px; font-size: 13px; font-style: italic; color: var(--gp-text-1); } .q span { display: block; font: 600 10.5px/1.6 var(--gp-ui); font-style: normal; letter-spacing: .06em; text-transform: uppercase; color: var(--gp-text-3); }
  .qa { font-size: 11.5px; margin-bottom: 8px; } .qa a { color: var(--gp-accent-ink); }
  .mine textarea { width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 10px; border: 0; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 13px/1.5 var(--gp-ui); resize: vertical; }
  .btns { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-top: 6px; }
  .note { display: flex; gap: 8px; align-items: baseline; margin-top: 8px; font-size: 13px; } .note p { flex: 1; margin: 0; white-space: pre-wrap; } .note time { font: 11px var(--gp-mono); color: var(--gp-text-3); }
  .concepts { font-size: 12px; color: var(--gp-text-3); } .concepts .chip { margin-left: 4px; color: var(--gp-accent-ink); }
  .src { padding: 10px 12px; border-bottom: 1px solid var(--gp-line-1, var(--gp-line-2)); } .src:last-child { border-bottom: 0; }
  .cite { margin: 0 0 4px; padding-left: 2em; text-indent: -2em; font: 13.5px/1.55 Georgia, "Times New Roman", serif; color: var(--gp-text-1); }
  .srcm { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; } .srcm small { color: var(--gp-text-3); font-size: 11.5px; }
  .sf { display: flex; flex-direction: column; gap: 10px; margin-top: 10px; } .sf label { display: flex; flex-direction: column; gap: 4px; font-size: 12px; color: var(--gp-text-3); }
  .explain { margin: 8px 0 12px 18px; padding: 0; color: var(--gp-text-2); font-size: 13px; line-height: 1.6; }
  .opt { display: flex; gap: 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--gp-line-2); } .opt:last-child { border-bottom: 0; }
  .opt > div { flex: 1; display: flex; flex-direction: column; font-size: 13px; } .opt small { color: var(--gp-text-3); font-size: 12px; } .opt span { display: flex; gap: 4px; flex-wrap: wrap; }`;
