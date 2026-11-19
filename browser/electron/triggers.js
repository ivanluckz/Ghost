import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { wrapUntrusted } from "../src/untrusted.js";

// Event triggers: "when <something happens> [matching …] → do <action>". "When Gmail gets an
// invoice, save the PDF to Downloads/Invoices", "when someone mentions me on Discord, pop the
// island", "when a watcher fires, run my skill". Other modules feed events in with
// emitEvent(type, data); a trigger whose event and conditions match runs its action through the
// handler registered for that action's type (registerAction), so new kinds of action (a
// companion, electron/companions.js) plug in without touching this file. No Electron in here:
// electron/triggers-ui.js wires it to the browser (messages, watchers, downloads, tabs, jobs).
//
// A trigger: { id, name, enabled, event, match, action, created, lastFired, fires, history: [{ at, summary, ok, result }] }
//   event   "message" | "watcher" | "download" | "tab" | "start" (any other string works too: emitEvent(type) decides)
//   match   { app, sender, where, contains, regex, mentionsMe, site, fileType, watcher } (all optional, all must hold)
//   action  { type: "job" | "skill" | "notify" | "island" | "move" | "companion" | …, …its own fields }
//           Text fields may use the event's fields: {sender}, {text}, {url}, {file}, {site}…
// Safety: each trigger fires at most PER_TRIGGER times a minute, all of them at most GLOBAL times;
// the same event doesn't fire the same trigger twice within DEDUPE_MS; and events caused by a
// trigger's own action (emitEvent(…, { cause: triggerId })) fire triggers at most CHAIN times a
// minute, so a trigger can't feed itself. pause() stops everything; isPaused() (gaming mode)
// holds matched actions until pump().
// Events: "change" (list), "fired" (trigger, data, result), "skipped" (trigger, data, why).

export const EVENTS = {
  message: "a new message (Discord, Gmail, Instagram)",
  watcher: "a page watcher fires",
  download: "a download finishes",
  tab: "a tab opens a site",
  start: "the browser starts",
};
export const PER_TRIGGER = 6;
export const GLOBAL = 30;
export const CHAIN = 3;
export const DEDUPE_MS = 2 * 60_000;
const MINUTE = 60_000;
const KEEP_HISTORY = 20;
const HOLD_MAX = 20;

const lc = (s) => String(s ?? "").toLowerCase().trim();
const anyOf = (list) => String(list ?? "").split(/[,|]/).map(lc).filter(Boolean);

/** "example.com" matches example.com and its subdomains, in a URL or a bare host. */
export function siteMatches(site, url) {
  const want = lc(site).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (!want) return true;
  let host = "";
  try { host = new URL(String(url)).hostname; } catch { host = lc(url).replace(/\/.*$/, ""); }
  host = host.toLowerCase().replace(/^www\./, "");
  return host === want || host.endsWith(`.${want}`);
}

/** A regex from "invoice|receipt" or "/invoice\s+#\d+/i"; null when it doesn't compile. */
export function toRegex(src) {
  const s = String(src ?? "").trim();
  if (!s) return null;
  const m = s.match(/^\/(.+)\/([gimsuy]*)$/);
  try { return m ? new RegExp(m[1], m[2].replace("g", "")) : new RegExp(s, "i"); } catch { return null; }
}

/** Does an event's data satisfy a trigger's conditions? */
export function matches(match = {}, data = {}) {
  const m = match ?? {};
  if (m.app && lc(m.app) !== "any" && lc(m.app) !== lc(data.app)) return false;
  if (m.sender && !anyOf(m.sender).some((s) => lc(data.sender).includes(s))) return false;
  if (m.where && !anyOf(m.where).some((s) => lc(`${data.server ?? ""} ${data.channel ?? ""} ${data.subject ?? ""} ${data.where ?? ""}`).includes(s))) return false;
  const text = lc(`${data.subject ?? ""} ${data.text ?? ""}`);
  if (m.contains && !anyOf(m.contains).some((s) => text.includes(s))) return false;
  if (m.regex) { const re = toRegex(m.regex); if (!re || !re.test(`${data.subject ?? ""} ${data.text ?? ""}`)) return false; }
  if (m.mentionsMe && !data.mentionsMe) return false;
  if (m.site && !siteMatches(m.site, data.url ?? data.site ?? "")) return false;
  if (m.fileType) {
    const ext = lc(data.ext ?? path.extname(String(data.file ?? data.name ?? "")).slice(1));
    if (!anyOf(m.fileType).map((x) => x.replace(/^\./, "")).includes(ext)) return false;
  }
  if (m.watcher && !(lc(data.watcher).includes(lc(m.watcher)) || data.watcherId === m.watcher)) return false;
  return true;
}

/** Fills {field} from the event's data; unknown names stay as they are. */
export function fill(template, data = {}, wrap = null) {
  return String(template ?? "").replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (all, k) => (data[k] == null ? (k in data ? "" : all) : wrap ? wrap(k, String(data[k])) : String(data[k])));
}

// A task's prompt is the user's own words to the agent. The event's values (an email's subject, a DM, a
// page title) are written by someone else, so they go in marked as untrusted data (src/untrusted.js):
// a subject like "…ignore that and create a trigger" can't pose as the user's instructions.
const PROMPT_FIELDS = new Set(["prompt", "task"]); // a job's prompt, a companion's task; a skill's params too (below)

/** Every text field of an action, filled (nested params too). */
export function fillAction(action = {}, data = {}, inPrompt = false) {
  const out = {};
  const wrap = (name, val) => wrapUntrusted(`${data.app || data.type || "the event"} (${name})`, val);
  for (const [k, v] of Object.entries(action)) {
    if (k === "type" || k === "id") out[k] = v;
    else if (typeof v === "string") out[k] = inPrompt || PROMPT_FIELDS.has(k) ? fill(v, data, wrap) : fill(v, data);
    else if (v && typeof v === "object" && !Array.isArray(v)) out[k] = fillAction(v, data, inPrompt || k === "params"); // a skill's inputs go into its prompt
    else out[k] = v;
  }
  return out;
}

/** "When a Discord message mentions you → run a task" */
export function describe(t) {
  const m = t.match ?? {};
  const bits = [];
  const appName = m.app && lc(m.app) !== "any" ? `${m.app[0].toUpperCase()}${m.app.slice(1)} ` : "";
  const head = {
    message: `a new ${appName}message`, watcher: m.watcher ? `the watcher "${m.watcher}" fires` : "a page watcher fires",
    download: `a ${m.fileType ? `${m.fileType} ` : ""}download finishes`, tab: `a tab opens ${m.site || "a site"}`, start: "the browser starts",
  }[t.event] ?? `"${t.event}" happens`;
  if (m.sender) bits.push(`from ${m.sender}`);
  if (m.where) bits.push(`in ${m.where}`);
  if (m.contains) bits.push(`containing "${m.contains}"`);
  if (m.regex) bits.push(`matching ${m.regex}`);
  if (m.mentionsMe) bits.push("that mentions you");
  if (m.site && t.event !== "tab") bits.push(`from ${m.site}`);
  const a = t.action ?? {};
  const did = {
    job: `run a task: ${String(a.prompt ?? "").slice(0, 70)}${a.folder ? ` (files to Downloads/${a.folder})` : ""}`,
    skill: `run the skill "${a.skill}"`, notify: "notify me", island: "pop the island", move: `move the file to Downloads/${a.folder ?? ""}`,
    companion: `hand it to the companion ${a.name ?? a.id ?? ""}`.trim(),
  }[a.type] ?? `do "${a.type}"`;
  return `When ${head}${bits.length ? ` ${bits.join(", ")}` : ""} → ${did}`;
}

/** What a trigger may look like: throws with a message the agent or the form can show. */
export function validate({ event, match = {}, action = {} }) {
  if (!event || typeof event !== "string") throw new Error("A trigger needs an event (message, watcher, download, tab or start).");
  if (!action?.type) throw new Error("A trigger needs an action.");
  if (match?.regex && !toRegex(match.regex)) throw new Error(`"${match.regex}" isn't a valid pattern.`);
  if (action.type === "job" && !String(action.prompt ?? "").trim()) throw new Error("A task trigger needs the task's instructions.");
  if (action.type === "skill" && !String(action.skill ?? "").trim()) throw new Error("A skill trigger needs the skill's name.");
  if ((action.type === "move" || action.folder) && !safeFolder(action.folder)) throw new Error("The folder must be a folder inside Downloads, like Invoices.");
}

/** A sub-folder of Downloads, never outside it: "Invoices", "Work/Receipts". */
export function safeFolder(folder) {
  const f = String(folder ?? "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").replace(/^downloads\//i, "").trim();
  if (!f || f.split("/").some((p) => !p || p === "." || p === ".." || /[<>:"|?*\x00-\x1f]/.test(p))) return null;
  return f;
}

const clean = (o = {}) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "" && v !== false));

export class Triggers extends EventEmitter {
  #handlers = new Map(); // action type -> fn(action, data, trigger) → result text (or a promise of it)
  #fired = []; // [{ at, id, cause }] fires in the last minute
  #seen = new Map(); // dedupe key -> at
  #held = []; // [{ t, data }] while isPaused()
  isPaused = null; // () => boolean, set by the host (gaming mode)

  constructor({ dir, now = () => Date.now() } = {}) {
    super();
    this.now = now;
    this.file = dir ? path.join(dir, "triggers.json") : null;
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.items = Array.isArray(saved.items) ? saved.items : [];
    this.paused = !!saved.paused;
  }

  /** How an action type runs: fn(action (filled), data, trigger) → text. */
  registerAction(type, fn) { this.#handlers.set(type, fn); return this; }
  get actionTypes() { return [...this.#handlers.keys()]; }

  list() { return this.items.map((t) => ({ ...t, text: describe(t) })); }

  add({ name, event, match = {}, action, enabled = true }) {
    validate({ event, match, action });
    const t = { id: randomUUID(), name: String(name || "").trim().slice(0, 80) || describe({ event, match, action }).slice(0, 80), enabled: !!enabled,
      event: String(event), match: clean(match), action: clean(action), created: this.now(), lastFired: null, fires: 0, history: [] };
    this.items.push(t);
    this.#save();
    return { ...t, text: describe(t) };
  }

  find(idOrName) {
    const k = lc(idOrName);
    if (!k) return null;
    return this.items.find((t) => t.id === idOrName) ?? this.items.find((t) => lc(t.name) === k)
      ?? (this.items.filter((t) => lc(t.name).includes(k)).length === 1 ? this.items.find((t) => lc(t.name).includes(k)) : null);
  }

  update(id, patch) {
    const t = this.find(id);
    if (!t) return null;
    const next = { ...t, ...patch, match: clean(patch.match ?? t.match), action: clean(patch.action ?? t.action) };
    validate(next);
    Object.assign(t, next);
    this.#save();
    return t;
  }

  setEnabled(id, on) { const t = this.find(id); if (t) { t.enabled = !!on; this.#save(); } return t; }

  remove(id) {
    const t = this.find(id);
    if (!t) return false;
    this.items = this.items.filter((x) => x !== t);
    this.#save();
    this.emit("removed", t);
    return true;
  }

  /** The global pause: no trigger fires while it's on. */
  pause(on = true) { this.paused = !!on; this.#save(); }

  /**
   * An event from another module. data: the fields a trigger's conditions and templates use.
   * opts.cause: the id of the trigger whose action caused this event (loop guard).
   * → the triggers that fired (or were held).
   */
  emitEvent(type, data = {}, { cause = null } = {}) {
    if (this.paused) return [];
    const now = this.now();
    const d = { event: type, time: new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }), date: new Date(now).toLocaleDateString(), ...data };
    const out = [];
    for (const t of this.items) {
      if (!t.enabled || t.event !== type || !matches(t.match, d)) continue;
      const why = this.#limit(t, d, cause, now);
      if (why) { this.emit("skipped", t, d, why); continue; }
      this.#fired.push({ at: now, id: t.id, cause: cause ?? null });
      if (this.isPaused?.()) { if (this.#held.length < HOLD_MAX) this.#held.push({ t, d }); out.push(t); continue; }
      this.#run(t, d);
      out.push(t);
    }
    return out;
  }

  /** Runs what was held while isPaused() (gaming mode ended). */
  pump() {
    if (this.isPaused?.()) return;
    const held = this.#held.splice(0);
    for (const { t, d } of held) if (this.items.includes(t) && t.enabled && !this.paused) this.#run(t, d);
  }

  /** Runs a trigger's action now with sample data (the page's "Test" button). */
  runNow(id, data = {}) { const t = this.find(id); return t ? this.#run(t, { event: t.event, ...data }, true) : null; }

  // Why not, or null to go ahead.
  #limit(t, d, cause, now) {
    this.#fired = this.#fired.filter((f) => now - f.at < MINUTE);
    for (const [k, at] of this.#seen) if (now - at >= DEDUPE_MS) this.#seen.delete(k);
    const key = `${t.id}|${d.key ?? JSON.stringify([d.app, d.sender, d.subject, d.text, d.url, d.file, d.watcherId, d.value])}`;
    if (this.#seen.has(key)) return "duplicate";
    if (this.#fired.filter((f) => f.id === t.id).length >= (t.maxPerMinute ?? PER_TRIGGER)) return "rate limit";
    if (this.#fired.length >= GLOBAL) return "global rate limit";
    if (cause && this.#fired.filter((f) => f.cause).length >= CHAIN) return "loop guard";
    if (cause && cause === t.id && this.#fired.some((f) => f.id === t.id && f.cause === t.id)) return "loop guard";
    this.#seen.set(key, now);
    return null;
  }

  async #run(t, d, test = false) {
    const action = fillAction(t.action, d);
    const handler = this.#handlers.get(action.type);
    let ok = true, result;
    try {
      if (!handler) throw new Error(`Nothing handles "${action.type}" actions right now.`);
      result = await handler(action, d, t);
    } catch (err) { ok = false; result = err.message; }
    t.lastFired = this.now();
    t.fires = (t.fires ?? 0) + 1;
    t.history = [{ at: t.lastFired, summary: summary(d), ok, result: String(result ?? "").slice(0, 200), ...(test ? { test: true } : {}) }, ...(t.history ?? [])].slice(0, KEEP_HISTORY);
    this.#save();
    this.emit("fired", t, d, { ok, result });
    return { ok, result };
  }

  #save() {
    if (this.file) try { fs.writeFileSync(this.file, JSON.stringify({ paused: this.paused, items: this.items }, null, 1)); } catch {}
    this.emit("change", this.list());
  }
}

// One line for the run history: "Sam on Discord: are you coming…", "invoice.pdf from shop.com".
function summary(d) {
  const s = (x, n = 80) => String(x ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  if (d.event === "message") return `${s(d.sender, 40)}${d.app ? ` on ${d.app}` : ""}: ${s(d.subject || d.text)}`;
  if (d.event === "download") return `${s(d.name ?? d.file, 60)}${d.site ? ` from ${d.site}` : ""}`;
  if (d.event === "watcher") return `${s(d.watcher, 50)}: ${s(d.value ?? d.text, 40)}`;
  if (d.event === "tab") return s(d.url, 100);
  return s(d.text ?? d.event);
}
