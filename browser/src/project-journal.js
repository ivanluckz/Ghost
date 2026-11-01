// Process-journal autopilot for the MYP Personal Project: the pure part (no Electron, no network;
// tested by test/project.js). electron/project.js logs evidence of the student's own process and
// draws ghost://project; this file holds the Personal Project data, citation formatting (APA 7 and
// MLA 9), research-session detection, daily/weekly grouping, reflection prompts (questions only)
// and the Markdown / HTML export.
//
// Academic integrity: nothing here writes for the student. Prompts are questions; citations are
// formatting of facts the page or the student gave; the export contains logged evidence and the
// student's own words, each under its own heading, and nothing an AI wrote.

// ---------- Personal Project data (same wording as Mentor Mira and the Process Journal app,
// scripts/market-items/study.js and scripts/market-items/apps/process-journal.html) ----------
export const CRITERIA = {
  A: { title: "Planning", desc: "State a learning goal and explain its connection to personal interests; state an intended product and develop appropriate success criteria; present a clear, detailed plan." },
  B: { title: "Applying skills", desc: "Explain how ATL skills helped achieve the learning goal and helped produce the product." },
  C: { title: "Reflecting", desc: "Explain the impact of the project on yourself or your learning; evaluate the product against the success criteria." },
};
export const ATL = {
  communication: { title: "Communication", desc: "Exchanging thoughts and information; reading, writing and using language to gather and communicate information" },
  social: { title: "Social", desc: "Collaboration" },
  "self-management": { title: "Self-management", desc: "Organization, affective skills (mindfulness, perseverance, emotional management, self-motivation, resilience) and reflection" },
  research: { title: "Research", desc: "Information literacy and media literacy" },
  thinking: { title: "Thinking", desc: "Critical thinking, creative thinking and transfer" },
};
export const GLOBAL_CONTEXTS = ["Identities and relationships", "Orientation in space and time", "Personal and cultural expression",
  "Scientific and technical innovation", "Globalization and sustainability", "Fairness and development"];

// Reflection prompts: questions only (the Process Journal app's, plus a few about sources).
export const PROMPTS = {
  A: ["How will you know your product is a success? Which success criteria are measurable?", "What do you already know about your topic, and what do you still need to find out?",
    "What does your timeline look like for the next two weeks, and what could go wrong?", "Why does this goal matter to you, and how does it connect to your global context?"],
  B: ["Which ATL skill did you use today, and what evidence shows it?", "What source did you use, and how reliable is it?",
    "What problem did you hit, and how did you solve it?", "What feedback did you get, and what did you change because of it?"],
  C: ["How has your understanding of the topic changed since you started?", "Which success criterion is hardest to meet right now, and why?",
    "What would you do differently if you started again?", "How have you grown as a learner through this project?"],
};
const SOURCE_PROMPTS = [
  (t) => `What did you learn about your topic from “${t}”? How will it change your plan?`,
  (t) => `How reliable is “${t}”? Who made it, when, and why might they have made it?`,
  (t) => `What in “${t}” surprised you, or disagreed with another source?`,
];
const GENERAL_PROMPTS = ["What did you do in this session, and what will you do next?", "What was the most useful thing you found today, and why?",
  "What question do you still have after today's work?"];

/** The reflection questions for one day: its criteria's prompts, then questions about its sources. Questions only. */
export function promptsFor({ crit = [], sources = [] } = {}) {
  const out = [];
  for (const t of sources.slice(0, 2)) for (const f of SOURCE_PROMPTS) out.push(f(clip(t, 90)));
  for (const c of crit.length ? crit : []) out.push(...(PROMPTS[c] ?? []));
  if (!crit.length) out.push(...GENERAL_PROMPTS, ...PROMPTS.B.slice(0, 2));
  return [...new Set(out)].filter(isQuestion);
}
export const isQuestion = (s) => typeof s === "string" && /\?\s*$/.test(s.trim()) && s.length <= 300;

// ---------- Small helpers ----------
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
export const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };
export const pageKey = (url) => { try { const u = new URL(url); u.hash = ""; return u.href; } catch { return String(url ?? ""); } };
export const cleanHost = (s) => String(s ?? "").trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "").slice(0, 120);
/** host is the allowed domain or one of its subdomains (port included when the rule has one). */
export function hostAllowed(host, allow = []) {
  const h = String(host ?? "").toLowerCase().replace(/^www\./, "");
  if (!h) return false;
  const bare = h.replace(/:\d+$/, "");
  return allow.some((a) => (a.includes(":") ? h === a : bare === a || bare.endsWith(`.${a}`)));
}
export const pad = (n) => String(n).padStart(2, "0");
export const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const dayOf = (key) => { const [y, m, d] = String(key).split("-").map(Number); return new Date(y, m - 1, d); };
/** Monday of t's week, as a day key. */
export const weekKey = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return dayKey(d); };
export const minutes = (ms) => Math.round((ms ?? 0) / 60_000);
export function durText(ms) {
  const m = minutes(ms);
  if (!ms || ms < 30_000) return ms ? "under a minute" : "";
  if (m < 60) return `${Math.max(1, m)} min`;
  return `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ""}`.trim();
}
const LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MLA_MONTHS = ["Jan.", "Feb.", "Mar.", "Apr.", "May", "June", "July", "Aug.", "Sept.", "Oct.", "Nov.", "Dec."];
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const longDate = (t) => { const d = new Date(t); return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${LONG_MONTHS[d.getMonth()]} ${d.getFullYear()}`; };
export const hhmm = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// ---------- Searches ----------
const ENGINES = [
  [/(^|\.)google\.[a-z.]+$/, /^\/search/, "q", "Google"], [/^scholar\.google\.[a-z.]+$/, /^\/scholar/, "q", "Google Scholar"],
  [/(^|\.)bing\.com$/, /^\/search/, "q", "Bing"], [/(^|\.)duckduckgo\.com$/, /^\/(html\/?)?$/, "q", "DuckDuckGo"],
  [/(^|\.)wikipedia\.org$/, /^\/(w\/index\.php|wiki\/Special:Search)/, "search", "Wikipedia"], [/(^|\.)youtube\.com$/, /^\/results/, "search_query", "YouTube"],
  [/(^|\.)ecosia\.org$/, /^\/search/, "q", "Ecosia"], [/(^|\.)search\.brave\.com$/, /^\/search/, "q", "Brave"],
];
/** A search made on a known engine (or a /search?q= page): { engine, q, known } or null. */
export function searchOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.hostname.replace(/^www\./, "").toLowerCase();
  for (const [h, p, k, name] of ENGINES) if (h.test(host) && p.test(u.pathname)) { const q = u.searchParams.get(k); return q?.trim() ? { engine: name, q: clip(q, 200), known: true } : null; }
  if (/search/i.test(u.pathname)) for (const k of ["q", "query", "search", "s"]) { const q = u.searchParams.get(k); if (q?.trim()) return { engine: host, q: clip(q, 200), known: false }; }
  return null;
}

// ---------- Research sessions ----------
export const RESEARCH_KINDS = new Set(["visit", "search", "highlight", "library", "download", "manual"]);
/**
 * Runs of research activity with no gap longer than gapMs (from one event's end to the next's start).
 * A run counts as a research session with at least minEvents research events or minActiveMs of active time.
 * → [{ start, end, events, sources, activeMs, ids }]
 */
export function researchSessions(events, { gapMs = 20 * 60_000, minEvents = 2, minActiveMs = 10 * 60_000 } = {}) {
  const list = (events ?? []).filter((e) => RESEARCH_KINDS.has(e.kind)).sort((a, b) => a.t - b.t);
  const out = [];
  let cur = null;
  for (const e of list) {
    const end = e.t + (e.dur ?? 0);
    if (cur && e.t - cur.end <= gapMs) { cur.items.push(e); cur.end = Math.max(cur.end, end); }
    else { if (cur) out.push(cur); cur = { start: e.t, end, items: [e] }; }
  }
  if (cur) out.push(cur);
  return out.map((s) => ({ start: s.start, end: s.end, events: s.items.length, ids: s.items.map((e) => e.id),
    sources: new Set(s.items.filter((e) => e.kind === "visit" || e.kind === "manual").map((e) => pageKey(e.url))).size,
    activeMs: s.items.reduce((n, e) => n + (e.dur ?? 0), 0) }))
    .filter((s) => s.events >= minEvents || s.activeMs >= minActiveMs);
}

/** Events (and notes) grouped into days, newest first: [{ key, events, notes, activeMs, sessions }] */
export function groupDays(events = [], notes = [], opts) {
  const days = new Map();
  const get = (k) => { if (!days.has(k)) days.set(k, { key: k, events: [], notes: [], activeMs: 0 }); return days.get(k); };
  for (const e of events) { const d = get(dayKey(e.t)); d.events.push(e); d.activeMs += e.dur ?? 0; }
  for (const n of notes) get(dayKey(n.t)).notes.push(n);
  return [...days.values()].sort((a, b) => b.key.localeCompare(a.key)).map((d) => ({ ...d,
    events: d.events.sort((a, b) => a.t - b.t), notes: d.notes.sort((a, b) => a.t - b.t), sessions: researchSessions(d.events, opts) }));
}

/** Days grouped by week (Monday first), newest first: [{ key, days, activeMs, sessions }] */
export function groupWeeks(days) {
  const weeks = new Map();
  for (const d of days) {
    const k = weekKey(dayOf(d.key));
    if (!weeks.has(k)) weeks.set(k, { key: k, days: [], activeMs: 0, sessions: 0 });
    const w = weeks.get(k);
    w.days.push(d); w.activeMs += d.activeMs; w.sessions += d.sessions.length;
  }
  return [...weeks.values()].sort((a, b) => b.key.localeCompare(a.key));
}

// ---------- Citations ----------
const PARTICLES = new Set(["van", "von", "de", "da", "del", "della", "der", "di", "du", "la", "le", "dos", "das", "ter", "ten", "bin", "al"]);
const ORG_WORDS = /\b(inc|ltd|llc|plc|co|corp|corporation|company|university|college|school|institute|institution|association|society|organi[sz]ation|agency|department|ministry|council|committee|foundation|museum|library|centre|center|news|press|times|post|journal|magazine|bbc|cnn|nasa|unesco|unicef|who|un|team|staff|editors|board|office|government|bureau|group|network|wikipedia|national|international|world|global)\b/i;

/** "Jane Q. Doe", "Doe, Jane Q." → { last, given: ["Jane", "Q."], suffix } ; an organisation → { org } */
export function parseName(raw) {
  let s = String(raw ?? "").replace(/\s+/g, " ").replace(/^(by|written by)\s+/i, "").trim();
  if (!s) return null;
  if (/^\{.*\}$/.test(s)) return { org: s.slice(1, -1).trim() }; // {Name} forces an organisation
  if (ORG_WORDS.test(s) || /[0-9&@]/.test(s) || s.split(" ").filter((w) => !PARTICLES.has(w.toLowerCase())).length > 4 || (!s.includes(" ") && !s.includes(","))) return { org: s };
  let suffix = "";
  const suf = s.match(/,?\s+(Jr\.?|Sr\.?|II|III|IV)$/i);
  if (suf) { suffix = /^[js]r/i.test(suf[1]) ? `${suf[1][0].toUpperCase()}${suf[1][1].toLowerCase()}.` : suf[1].toUpperCase(); s = s.slice(0, suf.index).trim(); }
  let last, given;
  if (s.includes(",")) { const [l, g] = s.split(",", 2); last = l.trim(); given = g.trim().split(" ").filter(Boolean); }
  else {
    const parts = s.split(" ");
    let i = parts.length - 1;
    while (i > 1 && PARTICLES.has(parts[i - 1].toLowerCase())) i--;
    last = parts.slice(i).join(" ");
    given = parts.slice(0, i);
  }
  return last ? { last, given, suffix } : { org: s };
}
const initial = (g) => g.split("-").map((p) => `${p.replace(/\./g, "")[0]?.toUpperCase() ?? ""}.`).join("-");
function apaName(n) {
  if (n.org) return n.org;
  const ini = n.given.map(initial).join(" ");
  return `${n.last}${ini ? `, ${ini}` : ""}${n.suffix ? `, ${n.suffix}` : ""}`;
}
function apaAuthors(names) {
  const a = names.map(apaName);
  if (a.length === 1) return a[0];
  if (a.length === 2) return `${a[0]}, & ${a[1]}`;
  if (a.length <= 20) return `${a.slice(0, -1).join(", ")}, & ${a.at(-1)}`;
  return `${a.slice(0, 19).join(", ")}, . . . ${a.at(-1)}`;
}
function mlaAuthors(names) {
  const first = (n) => (n.org ? n.org : `${n.last}, ${n.given.join(" ")}${n.suffix ? `, ${n.suffix}` : ""}`.replace(/, $/, ""));
  const rest = (n) => (n.org ? n.org : `${n.given.join(" ")} ${n.last}${n.suffix ? `, ${n.suffix}` : ""}`.trim());
  if (names.length === 1) return first(names[0]);
  if (names.length === 2) return `${first(names[0])}, and ${rest(names[1])}`;
  return `${first(names[0])}, et al`;
}
const endDot = (s) => (/[.?!]$/.test(s) ? s : `${s}.`);

/** "2024-03-05", "2024-03", "2024", ISO times, "March 5, 2024" → { y, m?, d? } (no time-zone shift for plain dates). */
export function parseDate(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") { const d = new Date(v); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:[T ].*)?$/);
  if (m) { const y = +m[1], mo = m[2] ? +m[2] : undefined, d = m[3] ? +m[3] : undefined; if (y > 1000 && y < 3000 && (!mo || (mo >= 1 && mo <= 12))) return { y, ...(mo ? { m: mo } : {}), ...(d ? { d } : {}) }; return null; }
  m = s.match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
  if (m) return { y: +m[1], m: +m[2], d: +m[3] };
  const t = Date.parse(s);
  if (!Number.isNaN(t)) { const d = new Date(t); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate() }; }
  return null;
}
const apaDate = (p) => (!p ? "n.d." : `${p.y}${p.m ? `, ${LONG_MONTHS[p.m - 1]}${p.d ? ` ${p.d}` : ""}` : ""}`);
const apaLong = (p) => `${LONG_MONTHS[p.m - 1]} ${p.d}, ${p.y}`;
const mlaDate = (p) => (!p ? "" : `${p.d && p.m ? `${p.d} ` : ""}${p.m ? `${MLA_MONTHS[p.m - 1]} ` : ""}${p.y}`);
const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/**
 * A source as a citation. source: { url, title, site, authors: ["Jane Doe" | "{Org}"], published, accessed (ms or date) }
 * style: "apa" (APA 7) or "mla" (MLA 9). fmt: "text" (default), "md" (italics as *…*) or "html" (<i>…</i>, escaped).
 * Titles are kept as the page gives them (no automatic sentence case: proper nouns would break).
 */
export function cite(source, style = "apa", fmt = "text") {
  const esc = fmt === "html" ? escHtml : (s) => s;
  const it = (s) => (fmt === "md" ? `*${s.replace(/\*/g, "\\*")}*` : fmt === "html" ? `<i>${escHtml(s)}</i>` : s);
  const title = clip(source.title || source.url || "Untitled", 300);
  const site = clip(source.site || "", 120);
  const url = String(source.url ?? "");
  const names = (source.authors ?? []).map(parseName).filter(Boolean);
  const pub = parseDate(source.published);
  const acc = parseDate(source.accessed ?? Date.now());
  if (style === "mla") {
    const authorList = names.length === 1 && names[0].org && same(names[0].org, site) ? [] : names; // org = publisher: start with the title
    const parts = [];
    if (authorList.length) parts.push(esc(endDot(mlaAuthors(authorList))));
    parts.push(esc(`"${/[.?!]$/.test(title) ? title : `${title}.`}"`));
    const container = [site && !same(site, title) ? it(site) : "", pub ? esc(mlaDate(pub)) : "", esc(url.replace(/^https?:\/\//, ""))].filter(Boolean);
    let s = `${parts.join(" ")} ${container.join(", ")}.`;
    if (acc) s += ` ${esc(`Accessed ${mlaDate(acc)}.`)}`;
    return s;
  }
  // APA 7: Author. (Date). *Title*. Site. Retrieved Month D, YYYY, from URL
  const siteIsAuthor = names.length === 1 && names[0].org && same(names[0].org, site);
  const date = `(${apaDate(pub)}).`;
  const ttl = it(title) + (/[.?!]$/.test(title) ? "" : ".");
  const tail = [site && !siteIsAuthor && !same(site, title) ? esc(endDot(site)) : "", acc ? esc(`Retrieved ${apaLong(acc)}, from ${url}`) : esc(url)].filter(Boolean).join(" ");
  if (names.length) return `${esc(endDot(apaAuthors(names)))} ${esc(date)} ${ttl} ${tail}`;
  return `${ttl} ${esc(date)} ${tail}`; // no author: the title moves to the author's place
}
export const STYLES = { apa: "APA 7", mla: "MLA 9" };

// ---------- Export ----------
export function escHtml(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]); }
const mdEsc = (s) => String(s ?? "").replace(/([\\`*_[\]<>#])/g, "\\$1");
const mdBlock = (s) => String(s ?? "").split(/\r?\n/).map((l) => mdEsc(l)).join("  \n");
const EVIDENCE = {
  visit: (e) => `Visited “${e.title || e.url}” (${hostOf(e.url)})${e.dur ? `, ${durText(e.dur)} active` : ""}`,
  manual: (e) => `Logged by hand: “${e.title || e.url}” (${hostOf(e.url)})`,
  search: (e) => `Searched ${e.engine ? `${e.engine} ` : ""}for “${e.q}”`,
  highlight: (e) => `Highlighted on “${e.title || hostOf(e.url)}”: “${clip(e.text, 400)}”`,
  library: (e) => `Saved to the Library: “${e.title}”${e.libKind ? ` (${e.libKind})` : ""}`,
  download: (e) => `Downloaded ${e.name}${e.url ? ` from ${hostOf(e.url)}` : ""}`,
};
export const evidenceLine = (e) => (EVIDENCE[e.kind] ?? ((x) => x.kind))(e);

/** The journal as data the Markdown and HTML exports share. state: electron/project.js's state. */
export function exportModel(state, { style = "apa", onlyWritten = false } = {}) {
  const days = groupDays(state.events ?? [], state.notes ?? []).map((d) => {
    const entry = state.days?.[d.key] ?? {};
    const writing = [];
    if (entry.reflection?.trim()) writing.push({ kind: "reflection", text: entry.reflection.trim(), t: entry.reflectedAt });
    for (const n of d.notes) writing.push({ kind: "note", text: n.text, t: n.t });
    for (const e of d.events) if (e.kind === "highlight" && e.note?.trim()) writing.push({ kind: "hlnote", text: e.note.trim(), t: e.t, on: e.text });
    return { ...d, crit: entry.crit ?? [], atl: entry.atl ?? [], writing };
  }).filter((d) => !onlyWritten || d.writing.length).reverse(); // oldest first, like a journal
  const sources = Object.values(sourcesOf(state)).sort((a, b) => (a.authors?.[0] ?? a.title ?? "").localeCompare(b.authors?.[0] ?? b.title ?? ""));
  return { project: state.project ?? {}, days, sources: sources.map((s) => ({ ...s, cite: (fmt) => cite(s, style, fmt) })), style };
}

/** Sources still backed by at least one logged visit, keyed by page: { [key]: source + { visits, lastAt } } */
export function sourcesOf(state) {
  const out = {};
  for (const e of state.events ?? []) {
    if (e.kind !== "visit" && e.kind !== "manual" && e.kind !== "highlight") continue;
    const k = pageKey(e.url);
    const s = state.sources?.[k] ?? {};
    const o = out[k] ?? (out[k] = { key: k, url: e.url, title: e.title, site: hostOf(e.url), authors: [], ...s, visits: 0, lastAt: 0 });
    if (e.kind !== "highlight") o.visits++;
    o.lastAt = Math.max(o.lastAt, e.t);
    if (!s.accessed) o.accessed = o.lastAt;
    if (!o.title) o.title = e.title;
  }
  return out;
}

const INTEGRITY_NOTE = "“Logged evidence” was recorded automatically by Ghost-Prime while I worked: pages I visited and for how long, searches, highlights, items saved and files downloaded. “Student's writing” is my own notes and reflections, in my own words. No part of this journal was written by an AI.";

export function toMarkdown(state, opts = {}) {
  const m = exportModel(state, opts);
  const p = m.project;
  const L = [];
  L.push(`# Process journal: ${mdEsc(p.title || "Personal Project")}`, "", `_Exported ${longDate(opts.now ?? Date.now())} · citations in ${STYLES[m.style]}_`, "", `> **About this document.** ${INTEGRITY_NOTE}`, "");
  L.push("## Project (student's writing)", "");
  if (p.goal) L.push(`- **Learning goal:** ${mdEsc(p.goal)}`);
  if (p.product) L.push(`- **Product:** ${mdEsc(p.product)}`);
  if (p.context) L.push(`- **Global context:** ${mdEsc(p.context)}`);
  if (p.criteria?.length) { L.push("- **Success criteria:**"); for (const c of p.criteria) L.push(`  - [${c.met ? "x" : " "}] ${mdEsc(c.text)}`); }
  if (p.milestones?.length) { L.push("- **Milestones:**"); for (const x of p.milestones) L.push(`  - [${x.done ? "x" : " "}] ${x.due ? `${x.due}: ` : ""}${mdEsc(x.title)}`); }
  L.push("", "## Journal", "");
  if (!m.days.length) L.push("_No entries yet._", "");
  for (const d of m.days) {
    L.push(`### ${longDate(dayOf(d.key))}`, "");
    const tags = [d.crit.length ? `Criteria: ${d.crit.map((c) => `${c} ${CRITERIA[c]?.title ?? ""}`).join(", ")}` : "", d.atl.length ? `ATL skills: ${d.atl.map((a) => ATL[a]?.title ?? a).join(", ")}` : ""].filter(Boolean);
    if (tags.length) L.push(`_${tags.join(" · ")}_`, "");
    L.push("#### Logged evidence (recorded automatically)", "");
    if (d.activeMs) L.push(`- Time on project sites: ${durText(d.activeMs)}`);
    for (const s of d.sessions) L.push(`- Research session ${hhmm(s.start)}–${hhmm(s.end)}: ${s.events} item${s.events === 1 ? "" : "s"}, ${s.sources} source${s.sources === 1 ? "" : "s"}`);
    for (const e of d.events) L.push(`- ${hhmm(e.t)} · ${mdEsc(evidenceLine(e))}${e.url && e.kind !== "search" ? ` <${e.url}>` : ""}`);
    if (!d.events.length) L.push("- _Nothing logged this day._");
    L.push("", "#### Student's writing (my own words)", "");
    if (!d.writing.length) L.push("_Nothing written for this day yet._");
    for (const w of d.writing) {
      if (w.kind === "reflection") L.push("**Reflection:**", "", mdBlock(w.text), "");
      else if (w.kind === "note") L.push(`- Note (${hhmm(w.t)}): ${mdBlock(w.text)}`);
      else L.push(`- Note on a highlight (“${mdEsc(clip(w.on, 80))}”): ${mdBlock(w.text)}`);
    }
    L.push("");
  }
  L.push(`## Sources (${STYLES[m.style]})`, "");
  if (!m.sources.length) L.push("_No sources logged yet._");
  for (const s of m.sources) L.push(`- ${s.cite("md")}`);
  L.push("");
  return L.join("\n");
}

export function toHtml(state, opts = {}) {
  const m = exportModel(state, opts);
  const p = m.project;
  const e = escHtml;
  const rows = [];
  for (const d of m.days) {
    const tags = [d.crit.length ? `Criteria: ${d.crit.map((c) => `${c} ${CRITERIA[c]?.title ?? ""}`).join(", ")}` : "", d.atl.length ? `ATL skills: ${d.atl.map((a) => ATL[a]?.title ?? a).join(", ")}` : ""].filter(Boolean);
    rows.push(`<section class="day"><h3>${e(longDate(dayOf(d.key)))}</h3>${tags.length ? `<p class="tags">${e(tags.join(" · "))}</p>` : ""}
      <div class="ev"><h4>Logged evidence <small>recorded automatically</small></h4><ul>
      ${d.activeMs ? `<li>Time on project sites: ${e(durText(d.activeMs))}</li>` : ""}
      ${d.sessions.map((s) => `<li>Research session ${hhmm(s.start)}–${hhmm(s.end)}: ${s.events} items, ${s.sources} sources</li>`).join("")}
      ${d.events.map((x) => `<li><span class="t">${hhmm(x.t)}</span> ${e(evidenceLine(x))}${x.url && x.kind !== "search" ? ` <span class="u">${e(x.url)}</span>` : ""}</li>`).join("") || "<li><i>Nothing logged this day.</i></li>"}</ul></div>
      <div class="sw"><h4>Student's writing <small>my own words</small></h4>
      ${d.writing.map((w) => w.kind === "reflection" ? `<p class="refl"><b>Reflection:</b><br>${e(w.text).replace(/\n/g, "<br>")}</p>`
        : w.kind === "note" ? `<p>Note (${hhmm(w.t)}): ${e(w.text).replace(/\n/g, "<br>")}</p>` : `<p>Note on a highlight (“${e(clip(w.on, 80))}”): ${e(w.text)}</p>`).join("") || "<p><i>Nothing written for this day yet.</i></p>"}</div></section>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Process journal: ${e(p.title || "Personal Project")}</title><style>
  body { font: 11pt/1.5 Georgia, "Times New Roman", serif; color: #111; margin: 0; padding: 18mm 16mm; }
  h1 { font-size: 20pt; margin: 0 0 4px; } h2 { font-size: 14pt; margin: 22px 0 8px; border-bottom: 1px solid #ccc; padding-bottom: 3px; }
  h3 { font-size: 12pt; margin: 18px 0 4px; } h4 { font: 600 9.5pt/1.3 system-ui, sans-serif; text-transform: uppercase; letter-spacing: .06em; margin: 8px 0 4px; color: #444; }
  h4 small { text-transform: none; letter-spacing: 0; font-weight: 400; color: #777; }
  .meta, .tags { color: #555; font-size: 9.5pt; margin: 0; } .about { border-left: 3px solid #999; padding: 6px 10px; background: #f5f5f5; font-size: 9.5pt; }
  .day { break-inside: avoid-page; } .ev { font: 9.5pt/1.45 system-ui, sans-serif; color: #333; } .ev ul { margin: 0; padding-left: 18px; }
  .ev .t { font-family: Consolas, monospace; color: #666; } .ev .u { color: #777; word-break: break-all; }
  .sw { border-left: 3px solid #2a6; padding: 2px 10px; margin-top: 6px; } .sw p { margin: 4px 0; }
  .src li { margin-bottom: 6px; padding-left: 2em; text-indent: -2em; list-style: none; } .src { padding: 0; }
  </style></head><body>
  <h1>Process journal: ${e(p.title || "Personal Project")}</h1><p class="meta">Exported ${e(longDate(opts.now ?? Date.now()))} · citations in ${STYLES[m.style]}</p>
  <p class="about"><b>About this document.</b> ${e(INTEGRITY_NOTE)}</p>
  <h2>Project <small style="font-weight:400;font-size:10pt;color:#777">student's writing</small></h2><ul>
  ${p.goal ? `<li><b>Learning goal:</b> ${e(p.goal)}</li>` : ""}${p.product ? `<li><b>Product:</b> ${e(p.product)}</li>` : ""}${p.context ? `<li><b>Global context:</b> ${e(p.context)}</li>` : ""}
  ${p.criteria?.length ? `<li><b>Success criteria:</b><ul>${p.criteria.map((c) => `<li>${c.met ? "☑" : "☐"} ${e(c.text)}</li>`).join("")}</ul></li>` : ""}
  ${p.milestones?.length ? `<li><b>Milestones:</b><ul>${p.milestones.map((x) => `<li>${x.done ? "☑" : "☐"} ${x.due ? `${e(x.due)}: ` : ""}${e(x.title)}</li>`).join("")}</ul></li>` : ""}</ul>
  <h2>Journal</h2>${rows.join("") || "<p><i>No entries yet.</i></p>"}
  <h2>Sources (${STYLES[m.style]})</h2><ul class="src">${m.sources.map((s) => `<li>${s.cite("html")}</li>`).join("") || "<li><i>No sources logged yet.</i></li>"}</ul>
  </body></html>`;
}

/** This week's numbers for the gentle nudge: { sessions, unreflected (days with sessions and no reflection) } */
export function weekStats(state, now = Date.now()) {
  const from = now - 7 * 86_400_000;
  const days = groupDays((state.events ?? []).filter((e) => e.t >= from && e.t <= now));
  const withSessions = days.filter((d) => d.sessions.length);
  return { sessions: withSessions.reduce((n, d) => n + d.sessions.length, 0), unreflected: withSessions.filter((d) => !state.days?.[d.key]?.reflection?.trim()).length,
    activeMs: days.reduce((n, d) => n + d.activeMs, 0) };
}
export function nudgeLine({ sessions }) {
  return `${sessions} research session${sessions === 1 ? "" : "s"} this week. Add a reflection when you're ready?`;
}
