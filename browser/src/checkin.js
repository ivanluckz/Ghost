// The daily check-in: a short card after the unlock greeting (or the first open of the day) with
// what's due, what changed, one game deal and what Ghost-Prime did while you were away.
// buildCheckin() only turns data it's given into lines: a source with nothing in it gives no
// line, and nothing is ever made up. No Electron here (electron/checkin.js gathers the data).

export const DEFAULT_PREFS = { on: true, spoken: false, sources: { due: true, changed: true, deal: true, away: true }, from: "05:00", to: "23:30", dueDays: 3, calendarUrl: "" };
const clip = (s, n) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return ""; } };

export function prefsOf(p = {}) {
  const d = DEFAULT_PREFS;
  const time = (v, def) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(String(v ?? "")) ? String(v) : def);
  let cal = "";
  try { const u = new URL(String(p.calendarUrl ?? "").trim()); if (/^https?:$/.test(u.protocol)) cal = u.href; } catch {}
  return { on: p.on !== false, spoken: !!p.spoken, sources: { ...d.sources, ...(p.sources ?? {}) }, from: time(p.from, d.from), to: time(p.to, d.to),
    dueDays: [1, 3, 7, 14].includes(Number(p.dueDays)) ? Number(p.dueDays) : d.dueDays, calendarUrl: cal };
}

const minutesOf = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
/** Is now inside "from"–"to" (may wrap past midnight)? */
export function inWindow(now, from, to) {
  const d = new Date(now), m = d.getHours() * 60 + d.getMinutes(), a = minutesOf(from), b = minutesOf(to);
  return a <= b ? m >= a && m <= b : m >= a || m <= b;
}

/** Show it now? Once a day, inside the window, when it's on; force: "show again". */
export function shouldShow({ lastDay, today, now = Date.now(), prefs, force = false }) {
  if (force) return true;
  const p = prefsOf(prefs);
  return p.on && lastDay !== today && inWindow(now, p.from, p.to);
}

/** "2026-11-02" or "2026-11-02T15:00" → a timestamp (local), or null. */
export function parseDue(s) {
  const m = String(s ?? "").trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/);
  if (!m) return null;
  const t = new Date(+m[1], +m[2] - 1, +m[3], m[4] ? +m[4] : 23, m[5] ? +m[5] : 59).getTime();
  return Number.isFinite(t) ? t : null;
}
export function whenText(ts, now = Date.now()) {
  const d = new Date(ts), n = new Date(now);
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400_000);
  return days <= 0 ? "today" : days === 1 ? "tomorrow" : d.toLocaleDateString(undefined, { weekday: "long" });
}

/** The school calendar job's reply → [{ title, due, course }] (only well-formed items). */
export function parseCalendar(out) {
  const items = Array.isArray(out?.items) ? out.items : Array.isArray(out) ? out : [];
  return items.slice(0, 20).map((i) => ({ title: clip(i?.title, 100), due: parseDue(i?.due), course: clip(i?.course, 40) }))
    .filter((i) => i.title && i.due);
}

/**
 * src (every field optional; missing or empty = no line):
 *   calendar: { url, items: [{ title, due, course }] }   schedules: [{ title, nextRun }]
 *   waiting: [{ title }]   done: [{ title }]   watchers: [{ label, url }]   messages: { unread, firstId }
 *   research: [{ id, title }]   deal: { title, url, game }   recap: { title, lines }   weekly: { text, streakText }
 * → { lines: [{ id, kind, icon, text, target }], speech }
 */
export function buildCheckin(src = {}, { now = Date.now(), prefs } = {}) {
  const p = prefsOf(prefs);
  const lines = [];
  const add = (id, kind, icon, text, target) => lines.push({ id, kind, icon, text, target });
  if (src.weekly?.text) add("weekly", "weekly", "fire", `${src.weekly.text}${src.weekly.streakText ? ` · ${src.weekly.streakText}` : ""}`, { type: "internal", name: "together" });
  if (p.sources.due) {
    const until = now + p.dueDays * 86400_000;
    const cal = (src.calendar?.items ?? []).filter((i) => i.due >= now - 3600_000 && i.due <= until).sort((a, b) => a.due - b.due);
    if (cal.length) {
      const first = cal[0];
      add("due-calendar", "due", "book", `Due ${whenText(first.due, now)}: ${clip(first.title, 60)}${first.course ? ` (${first.course})` : ""}${cal.length > 1 ? ` · +${cal.length - 1} more` : ""}`,
        src.calendar.url ? { type: "url", url: src.calendar.url } : { type: "internal", name: "together" });
    }
    const sch = (src.schedules ?? []).filter((s) => s.nextRun && s.nextRun >= now && s.nextRun <= Math.min(until, now + 86400_000)).sort((a, b) => a.nextRun - b.nextRun);
    if (sch.length) {
      const t = new Date(sch[0].nextRun).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      add("due-schedules", "due", "clock", `${whenText(sch[0].nextRun, now) === "today" ? "Today" : "Tomorrow"} at ${t}: “${clip(sch[0].title, 50)}”${sch.length > 1 ? ` · +${sch.length - 1} more` : ""}`, { type: "tasks" });
    }
    if (src.waiting?.length) add("waiting", "due", "ask", `${src.waiting.length === 1 ? `“${clip(src.waiting[0].title, 50)}” is` : `${src.waiting.length} tasks are`} waiting for your answer`, { type: "tasks" });
  }
  if (p.sources.changed) {
    if (src.done?.length) add("done", "changed", "check", `Finished: “${clip(src.done[0].title, 50)}”${src.done.length > 1 ? ` · +${src.done.length - 1} more` : ""}`, { type: "tasks" });
    if (src.watchers?.length) add("watchers", "changed", "eye", `Watcher fired: ${clip(src.watchers[0].label, 50)}${src.watchers.length > 1 ? ` · +${src.watchers.length - 1} more` : ""}`,
      src.watchers[0].url ? { type: "url", url: src.watchers[0].url } : { type: "tasks" });
    if (src.messages?.unread > 0) add("messages", "changed", "chat", `${src.messages.unread} message${src.messages.unread === 1 ? "" : "s"} waiting`, src.messages.firstId ? { type: "message", id: src.messages.firstId } : { type: "internal", name: "messages" });
    if (src.research?.length) add("research", "changed", "book", `Research finished: “${clip(src.research[0].title, 50)}”${src.research.length > 1 ? ` · +${src.research.length - 1} more` : ""}`,
      { type: "internal", name: "research", query: src.research[0].id ? `/${src.research[0].id}` : "" });
  }
  if (p.sources.deal && src.deal?.title && /^https?:/.test(src.deal.url ?? "")) {
    add("deal", "deal", "tag", `Deal${src.deal.game ? ` for ${clip(src.deal.game, 30)}` : ""}: ${clip(src.deal.title, 60)}${hostOf(src.deal.url) ? ` (${hostOf(src.deal.url)})` : ""}`, { type: "url", url: src.deal.url });
  }
  if (p.sources.away && src.recap?.title) {
    add("away", "away", "ghost", `${clip(src.recap.title, 40)}${src.recap.lines?.[0] ? `: ${clip(src.recap.lines[0], 70)}` : ""}`, { type: "internal", name: "away" });
  }
  // About ten seconds aloud: the first three lines.
  const speech = lines.length ? `Here's your check-in. ${lines.slice(0, 3).map((l) => l.text.replace(/[“”]/g, "").replace(/ · \+(\d+) more/, ", and $1 more")).join(". ")}.` : "";
  return { lines, speech };
}
