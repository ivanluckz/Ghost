import { EventEmitter } from "node:events";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readJson, writeJsonAtomic } from "./json-file.js";

// Scheduled tasks: "every Monday at 9, download my bank statement". A schedule is a prompt
// (often "Run my skill …") and when to run it; at that time it starts as a background job
// (electron/jobs.js). The agent makes them with its schedule_task tool, from your words.
//
// when: { every: "day" | "week" | "month" | "hour" | "minutes", at: "HH:MM", days: [0-6] (0 = Sunday),
//         date: 1-31, minutes: N }
// A run missed while the app was closed (within the last 12 hours) runs once when it opens.

const TICK_MS = 30_000;
const CATCH_UP_MS = 12 * 3600_000;
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The next time a schedule is due, strictly after `from`. */
export function nextRun(when, from = new Date()) {
  const [h, m] = String(when.at ?? "09:00").split(":").map(Number);
  const at = (d) => { const x = new Date(d); x.setHours(h || 0, m || 0, 0, 0); return x; };
  const f = new Date(from);
  switch (when.every) {
    case "minutes": return new Date(f.getTime() + Math.max(5, when.minutes ?? 60) * 60_000);
    case "hour": { const x = new Date(f); x.setMinutes(m || 0, 0, 0); if (x <= f) x.setHours(x.getHours() + 1); return x; }
    case "week": {
      const days = when.days?.length ? when.days : [1];
      for (let i = 0; i <= 7; i++) { const d = at(new Date(f.getFullYear(), f.getMonth(), f.getDate() + i)); if (days.includes(d.getDay()) && d > f) return d; }
      return at(new Date(f.getFullYear(), f.getMonth(), f.getDate() + 7));
    }
    case "month": {
      for (let i = 0; i < 3; i++) {
        const y = f.getFullYear(), mo = f.getMonth() + i, last = new Date(y, mo + 1, 0).getDate();
        const d = at(new Date(y, mo, Math.min(when.date ?? 1, last)));
        if (d > f) return d;
      }
      return at(new Date(f.getFullYear(), f.getMonth() + 1, 1));
    }
    default: { const d = at(f); if (d <= f) d.setDate(d.getDate() + 1); return d; } // "day"
  }
}

/** "every Monday and Thursday at 09:00" */
export function describeWhen(when) {
  const t = when.at ?? "09:00";
  switch (when.every) {
    case "minutes": return `every ${when.minutes ?? 60} minutes`;
    case "hour": return `every hour at :${String(t.split(":")[1] ?? "00").padStart(2, "0")}`;
    case "week": return `every ${(when.days?.length ? when.days : [1]).map((d) => DAY_NAMES[d]).join(" and ")} at ${t}`;
    case "month": { const n = when.date ?? 1; const s = n % 10 === 1 && n !== 11 ? "st" : n % 10 === 2 && n !== 12 ? "nd" : n % 10 === 3 && n !== 13 ? "rd" : "th"; return `monthly on the ${n}${s} at ${t}`; }
    default: return `every day at ${t}`;
  }
}

export class Schedules extends EventEmitter {
  constructor({ dir, jobs }) {
    super();
    this.jobs = jobs;
    this.file = path.join(dir, "schedules.json");
    this.items = readJson(this.file, []); // a damaged file is set aside, never overwritten (electron/json-file.js)
    if (!Array.isArray(this.items)) this.items = [];
    const now = Date.now();
    for (const s of this.items) {
      if (!s.enabled) continue;
      if (s.nextRun && s.nextRun < now) {
        if (now - s.nextRun < CATCH_UP_MS) setTimeout(() => this.#fire(s, true), 8000); // let the window settle first
        else s.nextRun = nextRun(s.when).getTime();
      }
    }
    this.#save();
    this.timer = setInterval(() => this.tick(), TICK_MS);
  }

  list() { return this.items.map((s) => ({ ...s, whenText: describeWhen(s.when) })); }

  // owner: { app, … } for a schedule a mini app made (electron/app-agent.js); it fires through ownerFire(s) instead of starting a job here.
  add({ title, prompt, when, owner = null }) {
    const s = { id: randomUUID(), title: String(title ?? prompt).slice(0, 80), prompt: String(prompt), when: normalize(when), enabled: true,
      created: Date.now(), lastRun: null, nextRun: null, ...(owner ? { owner } : {}) };
    s.nextRun = nextRun(s.when).getTime();
    this.items.push(s);
    this.#save();
    return { ...s, whenText: describeWhen(s.when) };
  }

  find(idOrName) {
    const k = String(idOrName ?? "").toLowerCase().trim();
    return this.items.find((s) => s.id === idOrName) ?? this.items.find((s) => s.title.toLowerCase() === k)
      ?? (this.items.filter((s) => s.title.toLowerCase().includes(k)).length === 1 ? this.items.find((s) => s.title.toLowerCase().includes(k)) : null);
  }

  setEnabled(id, on) {
    const s = this.find(id);
    if (!s) return;
    s.enabled = !!on;
    if (on) s.nextRun = nextRun(s.when).getTime();
    this.#save();
  }

  remove(id) {
    const s = this.find(id);
    if (!s) return false;
    this.items = this.items.filter((x) => x !== s);
    this.#save();
    return true;
  }

  runNow(id) { const s = this.find(id); if (s) this.#fire(s, false); }

  tick(now = Date.now()) {
    if (this.isPaused?.()) return; // gaming mode: due tasks run when it ends
    for (const s of this.items) if (s.enabled && s.nextRun && s.nextRun <= now) this.#fire(s, false);
  }

  #fire(s, late) {
    s.lastRun = Date.now();
    s.nextRun = nextRun(s.when).getTime();
    this.#save();
    if (s.owner) { this.ownerFire?.(s, late); return; }
    this.jobs.start({ prompt: s.prompt, title: `${s.title}${late ? " (missed run)" : ""}`, source: "schedule", scheduleId: s.id });
  }

  #save() {
    try { writeJsonAtomic(this.file, this.items, 1); } catch {}
    this.emit("change", this.list());
  }
}

function normalize(w = {}) {
  const every = ["day", "week", "month", "hour", "minutes"].includes(w.every) ? w.every : "day";
  const at = /^\d{1,2}:\d{2}$/.test(w.at ?? "") ? w.at.padStart(5, "0") : "09:00";
  return { every, at,
    ...(every === "week" ? { days: [...new Set((w.days ?? [1]).map(Number).filter((d) => d >= 0 && d <= 6))].sort() } : {}),
    ...(every === "month" ? { date: Math.min(31, Math.max(1, Number(w.date) || 1)) } : {}),
    ...(every === "minutes" ? { minutes: Math.max(5, Number(w.minutes) || 60) } : {}) };
}
