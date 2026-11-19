import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readJson, writeJsonAtomic } from "../electron/json-file.js";

// "Together": Ghost-Prime's relationship memory. A local, private, deletable journal of the
// meaningful things you did with it (tasks finished, assignments, flashcards, focus sessions,
// streaks, games played, skills learned), derived from events the app already has. From it:
// streaks, the ghost's mood, the Sunday recap, and the facts its short lines may use.
// The ghost's lines (greetings, celebrations, the check-in) follow a strict style guide and
// the chosen personality; a line that guilt-trips or states a number that isn't in the facts
// is thrown away for a plain template. No Electron here (electron/together.js wires it).
// Kept in together.json next to GHOST.md. Tests: test/together.js.

export const MAX_EVENTS = 2000;
export const KINDS = {
  task: { label: "Task finished", icon: "check", win: true },
  assignment: { label: "Assignment done", icon: "book", win: true },
  flashcards: { label: "Flashcards made", icon: "cards", win: true },
  focus: { label: "Focus session", icon: "timer", win: true },
  streak: { label: "Streak", icon: "fire", win: true },
  game: { label: "Played", icon: "game", win: false },
  skill: { label: "Skill learned", icon: "spark", win: true },
  trick: { label: "Trick learned", icon: "spark", win: true },
  research: { label: "Research finished", icon: "book", win: true },
};
export const WIN_KINDS = new Set(Object.entries(KINDS).filter(([, v]) => v.win).map(([k]) => k));
const clip = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Local calendar day, "2026-10-31". */
export function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const dayBefore = (key) => { const [y, m, d] = key.split("-").map(Number); return dayKey(new Date(y, m - 1, d - 1, 12).getTime()); };

const ASSIGNMENT = /\b(assignment|homework|essay|worksheet|lab report|coursework|project|criterion|criteria|ia\b|personal project|summative|formative)\b/i;
/** A finished background task → its journal kind: an assignment when its title says so. */
export const taskKind = (title) => (ASSIGNMENT.test(String(title ?? "")) ? "assignment" : "task");

export class Journal {
  constructor(dir) {
    this.file = path.join(dir, "together.json");
    let data = null;
    data = readJson(this.file, {}) ?? {}; // a damaged file is set aside, never overwritten (electron/json-file.js)
    this.events = Array.isArray(data?.events) ? data.events : [];
    this.meta = data?.meta && typeof data.meta === "object" ? data.meta : {};
  }
  #save() { try { writeJsonAtomic(this.file, { version: 1, events: this.events, meta: this.meta }); } catch (err) { console.warn("[together] save:", err.message); } }

  /**
   * Records one event. key: a dedupe key (the same key is recorded once). → the event, or null.
   * data: { title?, minutes?, game?, days?, ref? } (only these are kept).
   */
  record(kind, data = {}, { at = Date.now(), key = null } = {}) {
    if (!KINDS[kind]) return null;
    if (key && this.events.some((e) => e.key === key)) return null;
    const e = { id: randomUUID(), kind, at, day: dayKey(at) };
    if (key) e.key = String(key).slice(0, 120);
    if (data.title) e.title = clip(data.title, 120);
    if (Number.isFinite(data.minutes)) e.minutes = Math.max(0, Math.round(data.minutes));
    if (data.game) e.game = clip(data.game, 60);
    if (Number.isFinite(data.days)) e.days = Math.max(0, Math.round(data.days));
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.#save();
    return e;
  }
  list({ limit = 200, kind = null } = {}) { return this.events.filter((e) => !kind || e.kind === kind).slice(-limit).reverse(); }
  remove(id) { const n = this.events.length; this.events = this.events.filter((e) => e.id !== id); if (n !== this.events.length) this.#save(); return n !== this.events.length; }
  setMeta(patch) { Object.assign(this.meta, patch); this.#save(); }
  /** "Forget everything": the journal and what it remembers about check-ins. */
  forget() { this.events = []; this.meta = {}; this.#save(); }
}

/**
 * Streaks of days in a row. kinds: which events count (default: any win). A streak is still
 * "current" when its last day is today or yesterday (today isn't over yet).
 * → { current, best, today: bool }
 */
export function streaks(events, now = Date.now(), { kinds = WIN_KINDS } = {}) {
  const days = [...new Set(events.filter((e) => kinds.has(e.kind)).map((e) => e.day ?? dayKey(e.at)))].sort();
  let best = 0, run = 0, prev = null;
  for (const d of days) { run = prev && dayBefore(d) === prev ? run + 1 : 1; best = Math.max(best, run); prev = d; }
  const set = new Set(days);
  const today = dayKey(now);
  let current = 0, d = set.has(today) ? today : dayBefore(today);
  while (set.has(d)) { current++; d = dayBefore(d); }
  return { current, best, today: set.has(today) };
}

/**
 * The ghost's mood from recent activity. ctx: { focusing, gaming, hour (0–23), idleMinutes }.
 * focused while a focus session runs; excited while gaming (or right after a game); proud after
 * two or more wins in the last 3 hours; sleepy late at night or after a long quiet spell; else happy.
 * → { mood, why }
 */
export function computeMood(events, now = Date.now(), ctx = {}) {
  const hour = ctx.hour ?? new Date(now).getHours();
  if (ctx.focusing) return { mood: "focused", why: "a focus session is running" };
  if (ctx.gaming) return { mood: "excited", why: "gaming mode is on" };
  const recent = events.filter((e) => now - e.at < 3 * 3600_000);
  const wins = recent.filter((e) => WIN_KINDS.has(e.kind));
  if (wins.length >= 2) return { mood: "proud", why: `${wins.length} things done in the last 3 hours` };
  if (recent.some((e) => e.kind === "game" && now - e.at < 30 * 60_000)) return { mood: "excited", why: "you just played" };
  if (hour >= 23 || hour < 6) return { mood: "sleepy", why: "it's late" };
  if ((ctx.idleMinutes ?? 0) >= 45) return { mood: "sleepy", why: "it's been quiet for a while" };
  if (wins.length === 1) return { mood: "happy", why: "something got done" };
  return { mood: "happy", why: "just hanging out" };
}

/** The week that ends on now's day (the last 7 days) → counts, top streak and a line, or null when nothing happened. */
export function weeklyRecap(events, now = Date.now()) {
  const from = now - 7 * 86400_000;
  const week = events.filter((e) => e.at >= from && e.at <= now);
  if (!week.length) return null;
  const n = (k) => week.filter((e) => e.kind === k).length;
  const counts = { assignment: n("assignment"), task: n("task"), focus: n("focus"), focusMinutes: week.filter((e) => e.kind === "focus").reduce((s, e) => s + (e.minutes ?? 0), 0),
    flashcards: n("flashcards"), game: n("game"), skill: n("skill") + n("trick"), research: n("research") };
  const top = streaks(events, now).best;
  const bits = [];
  if (counts.assignment) bits.push(`${counts.assignment} assignment${counts.assignment === 1 ? "" : "s"}`);
  if (counts.task) bits.push(`${counts.task} task${counts.task === 1 ? "" : "s"}`);
  if (counts.focus) bits.push(`${counts.focus} focus session${counts.focus === 1 ? "" : "s"}`);
  if (counts.flashcards) bits.push(`${counts.flashcards} flashcard set${counts.flashcards === 1 ? "" : "s"}`);
  if (counts.skill) bits.push(`${counts.skill} new skill${counts.skill === 1 ? "" : "s"}`);
  if (counts.game) bits.push(`${counts.game} gaming session${counts.game === 1 ? "" : "s"}`);
  if (!bits.length) return null;
  const list = bits.length > 1 ? `${bits.slice(0, -1).join(", ")} and ${bits.at(-1)}` : bits[0];
  const text = `This week we finished ${list}${counts.assignment || counts.focus ? " 🔥" : ""}`;
  return { from, to: now, counts, topStreak: top, text, streakText: top >= 2 ? `Top streak: ${top} days in a row` : "" };
}

// ---------- Personality and the ghost's lines ----------
export const PERSONALITIES = {
  chill: { label: "Chill", hint: "Chill: relaxed, warm, low-key, like a calm friend. Lowercase is fine. No exclamation marks unless it's a big win." },
  hype: { label: "Hype", hint: "Hype: energetic and excited, like a hype-man teammate. Gamer slang is fine (gg, let's go). One exclamation mark is fine." },
  coach: { label: "Strict study coach", hint: "Strict study coach: brief, focused and direct, like a good coach. Encouraging, never harsh; points to the next small step." },
  custom: { label: "Custom", hint: "" },
};
export const personalityOf = (p) => (PERSONALITIES[p] ? p : "chill");
/** The style hint the AI gets for this personality (custom: the user's own words, trimmed). */
export function styleHint(personality, custom = "") {
  const p = personalityOf(personality);
  if (p === "custom") { const c = clip(custom, 300); return c ? `Custom personality, in the user's words: ${c}` : PERSONALITIES.chill.hint; }
  return PERSONALITIES[p].hint;
}

export const STYLE_GUIDE = `You write ONE short line for Ghost-Prime's little ghost to say to the user: a student who codes and games.
Rules:
- At most 18 words. One sentence, maybe two very short ones.
- Friendly and on their side. Never guilt-trip, nag, shame or compare; never mention what they didn't do or "only" did.
- Use ONLY the facts given. Never invent numbers, stats, names, grades or events. If a number isn't in the facts, don't use one.
- At most one emoji. No hashtags, no quotes around the line, no "As an AI".
Reply with only the line.`;

/** kind: "greeting" | "celebrate" | "checkin" | "recap". facts: plain values only. → { system, prompt } */
export function linePrompt(kind, facts = {}, personality = "chill", custom = "") {
  return { system: `${STYLE_GUIDE}\nPersonality: ${styleHint(personality, custom)}`, prompt: JSON.stringify({ kind, facts }) };
}

const GUILT = /\b(should have|shouldn'?t have|only (managed|did)|disappoint|lazy|slacking|you failed|failure|you forgot|behind schedule|no excuses?|wasted?|shame|guilty|why didn'?t you|you never)\b/i;
/**
 * The AI's line → the line, or null when it breaks the style guide: too long, guilt-trippy, or
 * a number that isn't in the facts.
 */
export function checkLine(text, facts = {}) {
  let s = clip(String(text ?? "").split("\n").find((l) => l.trim()) ?? "", 400).replace(/^["“'‘]+|["”'’]+$/g, "").trim();
  if (!s || s.length > 160 || s.split(/\s+/).length > 24) return null;
  if (GUILT.test(s) || /\bas an ai\b/i.test(s) || /#\w/.test(s)) return null;
  const allowed = new Set((JSON.stringify(facts).match(/\d+(?:\.\d+)?/g) ?? []));
  for (const num of s.match(/\d+(?:\.\d+)?/g) ?? []) if (!allowed.has(num)) return null;
  return s;
}

/** A line without the AI: the same rules, from fixed words and the facts. */
export function fallbackLine(kind, facts = {}, personality = "chill") {
  const p = personalityOf(personality) === "custom" ? "chill" : personalityOf(personality);
  const what = facts.title ? `“${clip(facts.title, 60)}”` : null;
  const L = {
    greeting: { chill: "hey, good to see you. here's what's up.", hype: "You're back! Let's make today count!", coach: "Welcome back. Here's what's on today." },
    celebrate: {
      chill: what ? `nice, ${what} is done.` : "nice work, that's done.",
      hype: what ? `GG! ${what} is done! 🔥` : "GG, that's done! 🔥",
      coach: what ? `${what} done. Good work. On to the next one.` : "Done. Good work. On to the next one.",
    },
    focus: { chill: "focus session done. take a breather.", hype: "Focus session cleared! Break time! 🔥", coach: "Session complete. Take your break, then go again." },
    streak: {
      chill: facts.days ? `${facts.days} days in a row now. nice.` : "another day on the streak. nice.",
      hype: facts.days ? `${facts.days}-day streak! Let's go! 🔥` : "Streak's alive! Let's go! 🔥",
      coach: facts.days ? `${facts.days} days in a row. Keep the rhythm.` : "Streak kept. Keep the rhythm.",
    },
    checkin: { chill: "here's your day at a glance.", hype: "Here's the game plan for today!", coach: "Today's briefing:" },
    recap: { chill: "here's our week.", hype: "What a week! Look at this!", coach: "Weekly review:" },
  };
  const row = L[kind] ?? L.greeting;
  return row[p] ?? row.chill;
}

/** The facts for a celebration of one journal event (only what's in it). */
export function celebrateFacts(e, { streak = 0 } = {}) {
  const f = { what: KINDS[e.kind]?.label ?? e.kind };
  if (e.title) f.title = e.title;
  if (e.minutes) f.minutes = e.minutes;
  if (e.game) f.game = e.game;
  if (streak >= 2) f.streakDays = streak;
  return f;
}
