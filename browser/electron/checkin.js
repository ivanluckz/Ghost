import fs from "node:fs";
import path from "node:path";
import { ghostEvents } from "./ghost-events.js";
import { parseJson } from "../src/llm.js";
import { buildCheckin, shouldShow, prefsOf, parseCalendar, whenText } from "../src/checkin.js";
import { dayKey } from "../src/together.js";

// The daily check-in (rules: src/checkin.js). After the unlock greeting (electron/lock.js), or the
// first open of the day when the lock is off, the island opens on a short glass card for about
// ten seconds (ui/checkin-island.js), optionally read aloud with the natural voice: what's due
// (the school calendar page you set, read once a day by a background task under your permission
// rules; your schedules; tasks waiting for an answer), what changed (tasks and research that
// finished, watchers that fired, messages waiting), one game deal (the sidekick's cache) and the
// Ghost Mode recap. Every line opens what it's about. Lines with no data are left out; nothing is
// made up. Once a day; Ctrl+K → "Show the daily check-in again".
//
// ctx: { settings, saveSettings, together, jobs, schedules, watchers, messages(), research(), ghostMode(), userData, lock,
//        aiReady(), showIsland(), hideIsland(), refreshIsland(), tabs, openInternal, openTasks(), win(), send }
// → { show({ force }), islandState(), act(action, arg), summary(of), prefs(), setPrefs(p), commands(), hubControls() }

const FRESH_MS = 10 * 60_000; // the card stays in the island this long (it closes itself after ~10 s)

export function setupCheckin(ctx) {
  const J = ctx.together.journal;
  const prefs = () => prefsOf(ctx.settings.checkin);
  const setPrefs = (p) => { ctx.settings.checkin = prefsOf({ ...prefs(), ...p, sources: { ...prefs().sources, ...(p.sources ?? {}) } }); ctx.saveSettings(); ctx.refreshIsland?.(); };
  let card = null; // { id, at, title, lines, speech, spoken, dismissed }
  let showing = false;

  // Watchers that fired, kept for the next check-in (at most 10).
  ctx.watchers?.on("triggered", (w) => { J.setMeta({ fired: [...(J.meta.fired ?? []), { label: w.label, url: w.url, at: Date.now() }].slice(-10) }); });

  // ---------- The school calendar: a background task, once a day ----------
  function fetchCalendar() {
    const p = prefs();
    if (!p.sources.due || !p.calendarUrl || ctx.lock?.locked || !ctx.aiReady?.()) return null;
    if (J.meta.calendarTry === dayKey() || (J.meta.calendar?.day === dayKey() && J.meta.calendar?.url === p.calendarUrl)) return null;
    J.setMeta({ calendarTry: dayKey() });
    const job = ctx.jobs.start({ title: "Read your school calendar", url: p.calendarUrl, source: "checkin", meta: { checkin: "calendar" },
      prompt: `Read the school calendar or task list on the page that's open (${p.calendarUrl}). List the upcoming assignments, deadlines and events you can see on it. Only read: don't click anything that changes data, and never submit, send or delete anything. If you need to sign in, ask me. Don't invent anything that isn't on the page. Reply with ONLY JSON: {"items":[{"title":"…","due":"YYYY-MM-DD or YYYY-MM-DDTHH:MM","course":"…"}]} (at most 15 items; {"items":[]} if you can't read it).` });
    J.setMeta({ calendarJob: job.id });
    return job;
  }
  ctx.jobs?.on("attention", (job, kind) => {
    if (job.meta?.checkin !== "calendar" || job.id !== J.meta.calendarJob || kind !== "done") return;
    let items = [];
    try { items = parseCalendar(parseJson(job.text)); } catch {}
    J.setMeta({ calendar: { day: dayKey(), url: prefs().calendarUrl, items, at: Date.now() } });
    if (card && !card.dismissed && Date.now() - card.at < FRESH_MS) { card = { ...card, ...build(card.since) }; ctx.refreshIsland?.(); }
  });

  // ---------- What the card says ----------
  function sidekickDeal() {
    try {
      const intel = JSON.parse(fs.readFileSync(path.join(ctx.userData, "sidekick-intel.json"), "utf8"));
      const recent = Object.values(intel).filter((v) => v && !v.dismissed && v.deals?.length && Date.now() - new Date(`${v.day}T12:00`).getTime() < 2 * 86400_000)
        .sort((a, b) => String(b.day).localeCompare(String(a.day)));
      const v = recent[0];
      return v ? { title: v.deals[0].title, url: v.deals[0].url, game: v.game } : null;
    } catch { return null; }
  }
  function sources(since) {
    const now = Date.now();
    const jobs = ctx.jobs?.jobs ?? [];
    const msgs = ctx.messages?.();
    const unread = msgs ? msgs.list().filter((m) => !m.read) : [];
    const recap = ctx.ghostMode?.()?.state?.recap;
    const cal = J.meta.calendar && J.meta.calendar.url === prefs().calendarUrl ? J.meta.calendar : null;
    const isSunday = new Date(now).getDay() === 0;
    const weekly = isSunday && J.meta.weeklyDay !== dayKey(now) ? ctx.together.weekly(now) : null;
    return {
      calendar: cal ? { url: cal.url, items: cal.items } : null,
      schedules: (ctx.schedules?.list() ?? []).filter((s) => s.enabled !== false),
      waiting: jobs.filter((j) => j.status === "waiting"),
      done: jobs.filter((j) => j.status === "done" && j.finished > since && j.source !== "checkin"),
      watchers: (J.meta.fired ?? []).filter((w) => w.at > since),
      messages: { unread: unread.length, firstId: unread[0]?.id ?? null },
      research: (ctx.research?.()?.list() ?? []).filter((r) => r.status === "done" && (r.finished ?? 0) > since),
      deal: sidekickDeal(),
      recap: recap && recap.at > since && now - recap.at < 12 * 3600_000 ? { title: recap.title, lines: recap.lines } : null,
      weekly,
    };
  }
  function build(since) {
    const r = buildCheckin(sources(since), { prefs: ctx.settings.checkin });
    return { lines: r.lines, speech: r.speech, weekly: r.lines.some((l) => l.id === "weekly") };
  }

  /** Shows the card when it's due today (or always with force). → the card, or null. */
  async function show({ force = false } = {}) {
    if (showing) return null;
    const today = dayKey();
    if (!shouldShow({ lastDay: J.meta.checkinDay, today, prefs: ctx.settings.checkin, force })) return null;
    if (ctx.lock?.locked) return null;
    showing = true;
    try {
      const since = J.meta.checkinAt ?? Date.now() - 24 * 3600_000;
      const b = build(since);
      fetchCalendar(); // for today's card if it's quick, else tomorrow's
      if (!b.lines.length && !force) return null; // nothing to say: no card (and it may still show later today)
      const head = await ctx.together.line("checkin", { lines: b.lines.length }, { timeoutMs: 2500 });
      card = { id: `c-${Date.now().toString(36)}`, at: Date.now(), since, title: head.text, ...b, spoken: prefs().spoken, dismissed: false,
        empty: !b.lines.length ? "Nothing new since your last check-in." : "" };
      J.setMeta({ checkinDay: today, checkinAt: Date.now(), ...(b.weekly ? { weeklyDay: today } : {}) });
      ghostEvents.emit("checkin", { lines: b.lines.map((l) => ({ id: l.id, kind: l.kind, text: l.text })) });
      ctx.refreshIsland?.();
      ctx.showIsland?.();
      return card;
    } finally { showing = false; }
  }

  const islandState = () => (card && !card.dismissed && Date.now() - card.at < FRESH_MS
    ? { id: card.id, at: card.at, title: card.title, lines: card.lines.map(({ id, icon, text, kind }) => ({ id, icon, text, kind })), speech: card.speech, spoken: card.spoken, empty: card.empty } : null);

  function open(line) {
    const t = line?.target;
    if (!t) return;
    if (t.type === "url") ctx.tabs.create(t.url);
    else if (t.type === "tasks") ctx.openTasks?.();
    else if (t.type === "message") ctx.messages?.()?.open(String(t.id));
    else if (t.type === "internal") ctx.openInternal?.(t.name, t.query ?? "");
  }
  function act(action, arg) {
    if (action === "ev-checkin-open") {
      const line = card?.lines.find((l) => l.id === String(arg));
      if (card) card.dismissed = true;
      ctx.hideIsland?.();
      open(line);
      ctx.refreshIsland?.();
      return;
    }
    if (action === "ev-checkin-done" || action === "ev-checkin-timeout") {
      if (card) card.dismissed = true;
      if (action === "ev-checkin-done" || !ctx.islandFocused?.()) ctx.hideIsland?.(); // someone using the island keeps it open
      else ctx.refreshIsland?.();
      ctx.refreshIsland?.();
    }
  }

  /** A summary of today or tomorrow from what's known (the "summary" trick step). Never invents. */
  function summary(of = "tomorrow") {
    const now = Date.now();
    const day = of === "today" ? dayKey(now) : dayKey(now + 86400_000);
    const cal = (J.meta.calendar?.items ?? []).filter((i) => dayKey(i.due) === day);
    const sch = (ctx.schedules?.list() ?? []).filter((s) => s.enabled !== false && s.nextRun && dayKey(s.nextRun) === day);
    const parts = [...cal.map((i) => `**${i.title}**${i.course ? ` (${i.course})` : ""} is due ${whenText(i.due, now)}`),
      ...sch.map((s) => `“${s.title}” runs at ${new Date(s.nextRun).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`)];
    if (!parts.length) return `Nothing on ${of === "today" ? "today's" : "tomorrow's"} list that I know of${prefs().calendarUrl ? "" : " (add your school calendar page on ghost://together to see deadlines)"}.`;
    return `${of === "today" ? "Today" : "Tomorrow"}: ${parts.join("; ")}.`;
  }

  // When it shows: after the unlock greeting, else soon after start; and on the first focus of a new day.
  const later = (ms) => setTimeout(() => { show().catch((err) => console.warn("[checkin]", err.message)); }, ms);
  ctx.lock?.on?.("unlock", () => later(5600)); // the greeting covers the window for up to ~5 s
  if (!ctx.lock?.locked) later(Number(process.env.GP_TEST_CHECKIN_DELAY) || 3500);
  ctx.win?.()?.on?.("focus", () => { if (J.meta.checkinDay !== dayKey()) later(800); });

  const commands = () => [
    { id: "checkin:again", title: "Show the daily check-in again", sub: "What's due, what changed, a deal, while you were away", group: "Media & island", icon: "sun", run: () => show({ force: true }), keywords: "check-in checkin daily briefing today due agenda morning show again" },
    { id: "checkin:settings", title: "Daily check-in settings", sub: "On/off, spoken, sources, school calendar · ghost://together", group: "Media & island", icon: "sun", run: () => ctx.openInternal?.("together", "#checkin"), keywords: "check-in checkin daily settings calendar managebac toddle sources spoken" },
  ];
  const hubControls = () => ({
    checkinOn: { title: "Daily check-in", desc: "After the unlock greeting (or the first open of the day), a short card: what's due, what changed, a deal, while you were away.", k: "check-in checkin daily briefing morning due",
      get: () => prefs().on, set: (v) => setPrefs({ on: !!v }) },
    checkinVoice: { title: "Say the check-in out loud", desc: "About ten seconds, with the natural voice.", k: "check-in checkin voice speak spoken",
      get: () => prefs().spoken, set: (v) => setPrefs({ spoken: !!v }) },
  });

  return { show, islandState, act, summary, prefs, setPrefs, commands, hubControls, get card() { return card; } };
}
