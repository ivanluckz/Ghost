import { createHash } from "node:crypto";
import { describeSteps } from "./skills.js";

// Habit autopilot, the detector (no Electron, no network: tested by test/habits.js). It reads the
// lightweight browsing events electron/habits.js logs on this computer and finds routines: the same
// sites (and, on sites the user allowed, the same recorded actions) at least `minRuns` times, at about
// the same time of day, on the same weekday ("Mondays ~9:00") or every day / every weekday.
//
// Events (sorted by t, ms):
//   { t, kind: "visit", site: "host/path-pattern", url, title }   a tab arrived on a site
//   { t, kind: "action", site, step }                              a recorder step (electron/recorder-preload.cjs)
// A pattern:
//   { id, kind: "weekly" | "daily" | "weekdays", days: [0-6], at: "HH:MM", sites: [{ site, url, title }],
//     actions: { [site]: [step…] }, runs, opportunities, confidence (0-1), firstRun, lastRun, spreadMin }

export const DEFAULTS = {
  minRuns: 3,          // a routine happened at least this many times (on different days)
  sessionGapMs: 30 * 60_000, // a pause this long starts a new browsing session
  windowMin: 90,       // the runs of one routine start within this many minutes of each other
  minSteps: 2,         // at least two sites, or one site with recorded actions
  siteShare: 0.6,      // a site belongs to the routine when it's in this share of the time slot's sessions
  coverage: 0.75,      // a session is a run when it has this share of the routine's sites
  minConfidence: 0.5,  // below this a pattern is listed but never offered
  retentionDays: 30,
};

const DAY = 86_400_000;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** A site's pattern: its host (no www) and the first path segment when it names a place, not an id. */
export function patternOf(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const host = u.host.replace(/^www\./, "").toLowerCase();
  const seg = u.pathname.split("/").filter(Boolean)[0] ?? "";
  const stable = seg && seg.length <= 32 && !/\d{3,}/.test(seg) && !/^[0-9a-f-]{16,}$/i.test(seg) && !/[=@]/.test(seg);
  return stable ? `${host}/${seg.toLowerCase()}` : host;
}

/** Events newer than the retention window (raw events are kept for 30 days). */
export function prune(events, now = Date.now(), days = DEFAULTS.retentionDays) {
  const cut = now - days * DAY;
  return events.filter((e) => e.t >= cut);
}

const minuteOfDay = (t) => { const d = new Date(t); return d.getHours() * 60 + d.getMinutes(); };
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`; };
const median = (xs) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const hhmm = (min) => { const m = Math.round(min / 5) * 5 % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };

/** Browsing sessions: events with no pause longer than gap between them. */
export function sessionsOf(events, gap = DEFAULTS.sessionGapMs) {
  const out = [];
  let cur = null;
  for (const e of [...events].sort((a, b) => a.t - b.t)) {
    if (!cur || e.t - cur.end > gap) { cur = { start: e.t, end: e.t, events: [], sites: [], first: new Map(), urls: new Map(), actions: new Map() }; out.push(cur); }
    cur.end = e.t;
    cur.events.push(e);
    if (!e.site) continue;
    if (e.kind === "visit") {
      if (!cur.first.has(e.site)) { cur.first.set(e.site, e.t); cur.sites.push(e.site); }
      cur.urls.set(e.site, { url: e.url ?? `https://${e.site}`, title: e.title ?? "" });
    } else if (e.kind === "action" && e.step) {
      if (!cur.actions.has(e.site)) cur.actions.set(e.site, []);
      cur.actions.get(e.site).push(e.step);
    }
  }
  return out;
}

// Sessions grouped by the time of day they start: each group spans at most windowMin minutes.
function clusterByTime(sessions, windowMin) {
  const sorted = [...sessions].sort((a, b) => minuteOfDay(a.start) - minuteOfDay(b.start));
  const groups = [];
  for (const s of sorted) {
    const g = groups.at(-1);
    if (g && minuteOfDay(s.start) - minuteOfDay(g[0].start) <= windowMin) g.push(s); else groups.push([s]);
  }
  return groups;
}

// Opportunities: the days between the first run and now on which the routine could have happened.
function opportunities(kind, days, firstRun, now) {
  let n = 0;
  const d = new Date(firstRun); d.setHours(0, 0, 0, 0);
  const end = new Date(now); end.setHours(23, 59, 59, 999);
  for (; d <= end; d.setDate(d.getDate() + 1)) {
    const w = d.getDay();
    if (kind === "daily" || (kind === "weekdays" && w >= 1 && w <= 5) || (kind === "weekly" && days.includes(w))) n++;
  }
  return Math.max(1, n);
}

const idOf = (kind, days, sites) => createHash("sha1").update(`${kind}|${[...days].sort().join(",")}|${[...sites].sort().join(" ")}`).digest("hex").slice(0, 12);

// The routine in one time slot's sessions, or null.
function routineIn(group, kind, o, now) {
  const counts = new Map();
  for (const s of group) for (const site of s.sites) counts.set(site, (counts.get(site) ?? 0) + 1);
  const core = [...counts].filter(([, n]) => n >= o.minRuns && n >= o.siteShare * group.length).map(([site]) => site);
  if (!core.length) return null;
  const need = Math.max(1, Math.ceil(o.coverage * core.length));
  // One run per day: the session with most of the routine's sites.
  const byDay = new Map();
  for (const s of group) {
    const have = core.filter((c) => s.first.has(c)).length;
    if (have < need) continue;
    const k = dayKey(s.start);
    if (!byDay.has(k) || byDay.get(k).have < have) byDay.set(k, { s, have });
  }
  const runs = [...byDay.values()].sort((a, b) => a.s.start - b.s.start);
  if (runs.length < o.minRuns) return null;
  // The routine starts at its first site in each run.
  const starts = runs.map(({ s }) => Math.min(...core.filter((c) => s.first.has(c)).map((c) => s.first.get(c))));
  const mins = starts.map(minuteOfDay);
  const mid = median(mins);
  const spreadMin = Math.max(...mins.map((m) => Math.abs(m - mid)));
  if (spreadMin > o.windowMin / 2 + 15) return null;
  // Sites in their usual order (median position across runs).
  const rank = (c) => median(runs.filter(({ s }) => s.first.has(c)).map(({ s }) => s.sites.indexOf(c)));
  const ordered = [...core].sort((a, b) => rank(a) - rank(b));
  const latest = (c) => [...runs].reverse().find(({ s }) => s.urls.has(c))?.s.urls.get(c) ?? { url: `https://${c}`, title: "" };
  // Recorded actions, where there are any: the latest run's, per site.
  const actions = {};
  for (const c of ordered) {
    const run = [...runs].reverse().find(({ s }) => s.actions.get(c)?.length);
    if (run) actions[c] = run.s.actions.get(c).slice(0, 60);
  }
  const nActions = Object.values(actions).reduce((n, a) => n + a.length, 0);
  if (ordered.length + (nActions ? 1 : 0) < o.minSteps) return null;
  const weekdays = [...new Set(runs.map(({ s }) => new Date(s.start).getDay()))].sort();
  return { kind, weekdays, core: ordered, sites: ordered.map((c) => ({ site: c, ...latest(c) })), actions, runs: runs.length,
    firstRun: starts[0], lastRun: starts.at(-1), atMin: mid, spreadMin: Math.round(spreadMin),
    coverage: runs.reduce((n, r) => n + r.have / core.length, 0) / runs.length, now };
}

function finish(r, kind, days, o) {
  const opp = opportunities(kind, days, r.firstRun, r.now);
  const ratio = Math.min(1, r.runs / opp);
  const tight = 1 - Math.min(1, r.spreadMin / 60) * 0.3;
  const confidence = Math.round(Math.min(1, ratio * tight * (0.7 + 0.3 * r.coverage)) * 100) / 100;
  return { id: idOf(kind, days, r.core), kind, days, at: hhmm(r.atMin), sites: r.sites, actions: r.actions, runs: r.runs, opportunities: opp,
    confidence, firstRun: r.firstRun, lastRun: r.lastRun, spreadMin: r.spreadMin, offerable: confidence >= o.minConfidence };
}

const jaccard = (a, b) => { const A = new Set(a), B = new Set(b); let i = 0; for (const x of A) if (B.has(x)) i++; return i / (A.size + B.size - i || 1); };
const daysOf = (p) => (p.kind === "daily" ? [0, 1, 2, 3, 4, 5, 6] : p.kind === "weekdays" ? [1, 2, 3, 4, 5] : p.days);

/** Finds the routines in an event stream. now: the clock (tests pass a fixed one). */
export function detect(events, opts = {}) {
  const o = { ...DEFAULTS, ...opts };
  const now = o.now ?? Date.now();
  const sessions = sessionsOf(prune(events, now, o.retentionDays), o.sessionGapMs).filter((s) => s.sites.length);
  const found = [];
  // Every day / every weekday: a time slot whose runs fall on at least three different weekdays.
  for (const g of clusterByTime(sessions, o.windowMin)) {
    const r = routineIn(g, "daily", o, now);
    if (!r || r.weekdays.length < 3) continue;
    const kind = r.weekdays.length >= 4 && r.weekdays.every((w) => w >= 1 && w <= 5) ? "weekdays" : "daily";
    found.push(finish(r, kind, kind === "weekdays" ? [1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6], o));
  }
  // Weekly: the same weekday, the same time, on different weeks.
  const weekly = [];
  for (let w = 0; w < 7; w++) {
    for (const g of clusterByTime(sessions.filter((s) => new Date(s.start).getDay() === w), o.windowMin)) {
      const r = routineIn(g, "weekly", o, now);
      if (!r) continue;
      // Covered by a daily routine at about the same time.
      if (found.some((d) => Math.abs(minutesOf(d.at) - r.atMin) <= 60 && r.core.every((c) => d.sites.some((s) => s.site === c)))) continue;
      weekly.push({ r, w });
    }
  }
  // The same routine on several weekdays (Mondays and Thursdays) is one pattern.
  const merged = [];
  for (const x of weekly) {
    const m = merged.find((y) => jaccard(y.r.core, x.r.core) === 1 && Math.abs(y.r.atMin - x.r.atMin) <= 60);
    if (m) {
      m.days.push(x.w);
      m.r = { ...m.r, runs: m.r.runs + x.r.runs, firstRun: Math.min(m.r.firstRun, x.r.firstRun), lastRun: Math.max(m.r.lastRun, x.r.lastRun),
        spreadMin: Math.max(m.r.spreadMin, x.r.spreadMin), coverage: (m.r.coverage + x.r.coverage) / 2,
        actions: x.r.lastRun > m.r.lastRun && Object.keys(x.r.actions).length ? x.r.actions : m.r.actions };
    } else merged.push({ r: x.r, days: [x.w] });
  }
  for (const m of merged) found.push(finish(m.r, "weekly", m.days.sort(), o));
  // A routine that's part of a bigger one found at the same time is that one.
  const sitesOf = (p) => p.sites.map((s) => s.site);
  const within = (a, b) => a !== b && sitesOf(a).every((s) => sitesOf(b).includes(s)) && sitesOf(b).length > sitesOf(a).length
    && daysOf(a).some((w) => daysOf(b).includes(w)) && Math.abs(minutesOf(a.at) - minutesOf(b.at)) <= 60;
  return found.filter((p) => !found.some((q) => within(p, q))).sort((a, b) => b.confidence - a.confidence || b.runs - a.runs);
}

const minutesOf = (at) => { const [h, m] = String(at).split(":").map(Number); return h * 60 + m; };

/** True when the user already said "never" to this routine (or one very like it). */
export function isSuppressed(p, dismissed = []) {
  return dismissed.some((d) => d.id === p.id || (jaccard(d.sites ?? [], p.sites.map((s) => s.site)) >= 0.6
    && daysOf(d).some((w) => daysOf(p).includes(w))));
}

const short = (site) => site.replace(/\/.*$/, (m) => (m.length > 1 ? m : ""));

/** "Mondays ~9:00", "Every day ~8:30", "Weekdays ~17:00". */
export function whenText(p) {
  if (p.kind === "daily") return `Every day ~${p.at}`;
  if (p.kind === "weekdays") return `Weekdays ~${p.at}`;
  return `${p.days.map((d) => `${DAY_NAMES[d]}s`).join(" and ")} ~${p.at}`;
}

/** "Mondays ~9:00: opens 4 sites (a, b, c, d), then 3 recorded steps" */
export function describePattern(p) {
  const n = p.sites.length;
  const acts = Object.values(p.actions ?? {}).reduce((k, a) => k + a.length, 0);
  const names = p.sites.slice(0, 4).map((s) => short(s.site)).join(", ") + (n > 4 ? ", …" : "");
  return `${whenText(p)}: opens ${n === 1 ? "1 site" : `${n} sites`} (${names})${acts ? `, then ${acts} recorded step${acts === 1 ? "" : "s"}` : ""}`;
}

/** "You do this every Monday", for the island. */
export function offerLine(p) {
  if (p.kind === "daily") return "You do this every day";
  if (p.kind === "weekdays") return "You do this every weekday";
  return `You do this every ${p.days.map((d) => DAY_NAMES[d]).join(" and ")}`;
}

/** The inferred steps, as plain-language lines a skill keeps (editable before saving). */
export function inferredSteps(p) {
  const out = [];
  for (const s of p.sites) {
    out.push(`Open ${s.url}${s.title ? ` ("${String(s.title).slice(0, 80)}")` : ""}`);
    const acts = p.actions?.[s.site];
    if (acts?.length) out.push(...describeSteps(acts).filter((l) => !/^Start on /.test(l)).map((l) => (/^\s/.test(l) ? l : `   ${l}`)));
  }
  if (!Object.keys(p.actions ?? {}).length) out.push("Look over each page and tell me what's new or needs attention since last time (keep it short).");
  return out;
}

/** The schedule for a pattern (electron/schedules.js `when`). */
export function scheduleOf(p) {
  if (p.kind === "daily") return { every: "day", at: p.at };
  if (p.kind === "weekdays") return { every: "week", at: p.at, days: [1, 2, 3, 4, 5] };
  return { every: "week", at: p.at, days: p.days };
}

/** A name for the skill: "Monday dashboards", "Every-day routine". */
export function suggestName(p) {
  const when = p.kind === "weekly" ? p.days.map((d) => DAY_NAMES[d]).join(" & ") : p.kind === "weekdays" ? "Weekday" : "Daily";
  const first = short(p.sites[0]?.site ?? "").split(/[./]/).filter((x) => !/^(com|org|net|co|io|app|www|127|0|1|localhost)$/.test(x) && !/^\d+(:\d+)?$/.test(x))[0] ?? "";
  return `${when} routine${first ? `: ${first}` : ""}${p.sites.length > 1 ? ` + ${p.sites.length - 1} more` : ""}`.slice(0, 80);
}
