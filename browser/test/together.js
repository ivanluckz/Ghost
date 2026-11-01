// Unit tests for "together" (src/together.js) and the daily check-in's builder (src/checkin.js):
// the journal (dedupe, forget), streaks, the mood, the weekly recap, personality hints, the
// line checks (no guilt, no made-up numbers), and check-in lines only from real data.
//   node test/together.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Journal, streaks, computeMood, weeklyRecap, styleHint, linePrompt, checkLine, fallbackLine, taskKind, dayKey, PERSONALITIES, STYLE_GUIDE } from "../src/together.js";
import { buildCheckin, shouldShow, inWindow, parseCalendar, prefsOf, parseDue } from "../src/checkin.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 600)}`); }
};
const D = 86400_000;
const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 11, 1, 15); // a Sunday afternoon
const ev = (kind, ts, extra = {}) => ({ id: Math.random().toString(36), kind, at: ts, day: dayKey(ts), ...extra });

// ---------- The journal ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-together-"));
try {
  const j = new Journal(dir);
  const a = j.record("task", { title: "Find Python courses" }, { key: "job:1" });
  check("recording keeps the event", a?.kind === "task" && j.events.length === 1);
  check("the same key is recorded once", j.record("task", { title: "again" }, { key: "job:1" }) === null && j.events.length === 1);
  check("unknown kinds are ignored", j.record("hack", {}) === null);
  j.record("focus", { minutes: 49.6, title: "50-minute focus session" });
  check("minutes are whole numbers", j.events[1].minutes === 50);
  check("it's saved on disk", new Journal(dir).events.length === 2);
  check("list is newest first", j.list()[0].kind === "focus");
  check("one event can be forgotten", j.remove(a.id) && new Journal(dir).events.length === 1);
  j.setMeta({ checkinDay: "2026-11-01" });
  j.forget();
  const back = new Journal(dir);
  check("Forget everything empties it, meta too", back.events.length === 0 && Object.keys(back.meta).length === 0);
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

check("assignment-like titles count as assignments", taskKind("Finish the English essay draft") === "assignment" && taskKind("Science lab report") === "assignment" && taskKind("Find cheap SSDs") === "task");

// ---------- Streaks ----------
const days = [ev("focus", at(2026, 10, 29)), ev("task", at(2026, 10, 30)), ev("focus", at(2026, 10, 31)), ev("assignment", at(2026, 11, 1, 9))];
check("days in a row ending today", streaks(days, NOW).current === 4 && streaks(days, NOW).today);
check("yesterday still counts (today isn't over)", streaks(days.slice(0, 3), NOW).current === 3 && !streaks(days.slice(0, 3), NOW).today);
check("a gap breaks the current streak but keeps the best", (() => { const s = streaks([ev("task", at(2026, 10, 20)), ev("task", at(2026, 10, 21)), ev("task", at(2026, 10, 22)), ev("task", at(2026, 10, 31, 9))], NOW); return s.current === 1 && s.best === 3; })());
check("games alone don't make a streak", streaks([ev("game", at(2026, 10, 31)), ev("game", at(2026, 11, 1))], NOW).current === 0);
check("focus-only streak", streaks(days, NOW, { kinds: new Set(["focus"]) }).current === 1 && streaks(days.slice(0, 3), at(2026, 10, 31, 20), { kinds: new Set(["focus"]) }).current === 1);
check("no events, no streak", streaks([], NOW).current === 0 && streaks([], NOW).best === 0);

// ---------- The mood ----------
check("focused during a focus session", computeMood([], NOW, { focusing: true }).mood === "focused");
check("excited while gaming", computeMood([], NOW, { gaming: true }).mood === "excited");
check("proud after two wins in 3 hours", computeMood([ev("task", NOW - 3600_000), ev("focus", NOW - 600_000)], NOW).mood === "proud");
check("…but not for wins from yesterday", computeMood([ev("task", NOW - D), ev("focus", NOW - D)], NOW).mood === "happy");
check("excited just after a game", computeMood([ev("game", NOW - 10 * 60_000)], NOW).mood === "excited");
check("sleepy late at night", computeMood([], at(2026, 11, 1, 23)).mood === "sleepy" && computeMood([], at(2026, 11, 2, 3)).mood === "sleepy");
check("sleepy after a long quiet spell", computeMood([], NOW, { idleMinutes: 60 }).mood === "sleepy");
check("happy otherwise", computeMood([], NOW).mood === "happy");
check("focus wins over everything", computeMood([ev("task", NOW - 60_000), ev("task", NOW - 60_000)], at(2026, 11, 1, 23), { focusing: true, gaming: true }).mood === "focused");

// ---------- The weekly recap ----------
const week = [ev("assignment", NOW - 2 * D), ev("assignment", NOW - 3 * D), ev("assignment", NOW - 4 * D), ev("focus", NOW - D, { minutes: 50 }), ev("task", NOW - 10 * D)];
const w = weeklyRecap(week, NOW);
check("the recap counts this week only", w.counts.assignment === 3 && w.counts.focus === 1 && w.counts.task === 0 && w.counts.focusMinutes === 50, JSON.stringify(w));
check("…and says it plainly", /we finished 3 assignments and 1 focus session 🔥/.test(w.text), w.text);
check("nothing this week, no recap", weeklyRecap([ev("task", NOW - 10 * D)], NOW) === null);

// ---------- Personality and lines ----------
check("each personality has its own hint", new Set(["chill", "hype", "coach"].map((p) => styleHint(p))).size === 3);
check("custom uses the user's words", /calm senpai/.test(styleHint("custom", "a calm senpai who loves Minecraft")) && styleHint("custom", "") === PERSONALITIES.chill.hint);
check("unknown personalities fall back to chill", styleHint("evil") === PERSONALITIES.chill.hint);
const lp = linePrompt("celebrate", { title: "Essay" }, "hype");
check("the prompt carries the style guide and the hint", lp.system.startsWith(STYLE_GUIDE) && lp.system.includes(PERSONALITIES.hype.hint) && JSON.parse(lp.prompt).facts.title === "Essay");
check("a good line passes", checkLine("GG, the essay is done! 🔥", { title: "Essay" }) === "GG, the essay is done! 🔥");
check("quotes around it are taken off", checkLine("“nice work.”", {}) === "nice work.");
check("guilt-trips are refused", checkLine("You should have started earlier, but ok.", {}) === null && checkLine("Only managed one task today?", {}) === null);
check("made-up numbers are refused", checkLine("That's your 7th assignment this week!", { title: "Essay" }) === null);
check("…numbers from the facts are fine", checkLine("3 assignments done, nice.", { count: 3 }) === "3 assignments done, nice.");
check("long lines are refused", checkLine("word ".repeat(30), {}) === null);
check("templates follow the personality", fallbackLine("celebrate", {}, "hype") !== fallbackLine("celebrate", {}, "coach") && checkLine(fallbackLine("streak", { days: 4 }, "hype"), { days: 4 }) !== null);
check("templates never use numbers they weren't given", ["greeting", "celebrate", "focus", "checkin", "recap"].every((k) => ["chill", "hype", "coach"].every((p) => checkLine(fallbackLine(k, {}, p), {}) !== null)));

// ---------- The check-in ----------
const p = prefsOf({});
check("check-in defaults: on, quiet, all sources", p.on && !p.spoken && Object.values(p.sources).every(Boolean) && p.dueDays === 3);
check("only http(s) calendar pages", prefsOf({ calendarUrl: "javascript:alert(1)" }).calendarUrl === "" && prefsOf({ calendarUrl: "https://school.managebac.com/student" }).calendarUrl.startsWith("https://"));
check("the time window, also across midnight", inWindow(at(2026, 11, 1, 8), "05:00", "23:30") && !inWindow(at(2026, 11, 1, 3), "05:00", "23:30") && inWindow(at(2026, 11, 1, 1), "22:00", "02:00"));
check("once a day", shouldShow({ lastDay: "2026-10-31", today: "2026-11-01", now: NOW, prefs: {} }) && !shouldShow({ lastDay: "2026-11-01", today: "2026-11-01", now: NOW, prefs: {} }));
check("…unless forced, and never when off", shouldShow({ lastDay: "2026-11-01", today: "2026-11-01", now: NOW, prefs: {}, force: true }) && !shouldShow({ lastDay: null, today: "2026-11-01", now: NOW, prefs: { on: false } }));
check("no data, no lines", buildCheckin({}, { now: NOW }).lines.length === 0 && buildCheckin({}, { now: NOW }).speech === "");
check("empty sources give no lines", buildCheckin({ calendar: { items: [] }, schedules: [], waiting: [], done: [], watchers: [], messages: { unread: 0 }, research: [], deal: null, recap: null }, { now: NOW }).lines.length === 0);
const cal = parseCalendar({ items: [{ title: "Unit 3 essay", due: "2026-11-02", course: "English" }, { title: "Bad", due: "soon" }, { title: "", due: "2026-11-03" }, { title: "Lab", due: "2026-11-03T08:30" }] });
check("calendar items need a title and a date", cal.length === 2 && cal[0].title === "Unit 3 essay" && parseDue("2026-11-03T08:30") === new Date(2026, 10, 3, 8, 30).getTime());
const ci = buildCheckin({
  calendar: { url: "https://school.example/tasks", items: [...cal, { title: "Far away", due: NOW + 20 * D }] },
  done: [{ title: "Find Python courses" }], messages: { unread: 2, firstId: "m1" }, deal: { title: "Hollow Knight -50%", url: "https://store.example/hk", game: "Hollow Knight" },
  recap: { title: "While you were away", lines: ["Replied to Sam."] }, weekly: { text: "This week we finished 3 assignments 🔥", streakText: "Top streak: 4 days in a row" },
}, { now: NOW });
const ids = ci.lines.map((l) => l.id);
check("lines only for sources with data", ids.join() === "weekly,due-calendar,done,messages,deal,away", ids.join());
check("what's due is the nearest, with how many more inside the window", /^Due tomorrow: Unit 3 essay \(English\) · \+1 more$/.test(ci.lines[1].text), ci.lines[1].text);
check("each line has a target", ci.lines.every((l) => l.target?.type) && ci.lines.find((l) => l.id === "deal").target.url === "https://store.example/hk" && ci.lines.find((l) => l.id === "messages").target.id === "m1");
check("the spoken summary is the first three lines", /^Here's your check-in\. This week/.test(ci.speech) && !/Hollow/.test(ci.speech));
check("a source turned off gives no line", !buildCheckin({ deal: { title: "x", url: "https://x.y" } }, { now: NOW, prefs: { sources: { deal: false } } }).lines.length);
check("a deal needs a real link", !buildCheckin({ deal: { title: "x", url: "javascript:1" } }, { now: NOW }).lines.length);

console.log(failures ? `\n${failures} failure(s)` : "\nAll together checks passed");
process.exit(failures ? 1 : 0);
