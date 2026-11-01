import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { SECRET } from "./memory.js";

// Companions: named, persistent specialists ("Inbox Iris", "Study Sam") that Ghost-Prime
// becomes for a task. A companion is a name, an emoji and colour, a role, standing
// instructions, the sites it works on, the skills it may use, its own notes (learned on
// earlier runs) and, optionally, a schedule. Running one is an ordinary agent run whose
// request starts with the companion's brief (companionPrompt), in the sidebar ("@Iris …")
// or as a background job; each run is kept in the companion's history.
// Kept in companions.json and companion-runs.json next to GHOST.md. electron/companions.js
// wires them to the app (jobs, schedules, ghost://companions, triggers).

const MAX_COMPANIONS = 40;
const MAX_NOTES = 40;
const KEEP_RUNS = 30; // per companion
const clean = (s, n) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const block = (s, n) => String(s ?? "").replace(/\r/g, "").trim().slice(0, n);
const scrub = (s) => s.replace(/\b(?:\d[ -]?){13,19}\b/g, "‹removed›").replace(/\bsk-ant-[\w-]+/gi, "‹removed›");
const COLOR_RE = /^#[0-9a-f]{6}$/i;
export const COMPANION_COLORS = ["#e5484d", "#f76b15", "#ffc53d", "#46a758", "#12a594", "#3e63dd", "#8e4ec6", "#d6409f"];

// Starter companions for a student, creator and gamer. One click adds a copy to customise.
export const TEMPLATES = [
  { key: "inbox-iris", name: "Inbox Iris", emoji: "📬", color: "#3e63dd", role: "Triages Gmail and drafts replies",
    sites: ["mail.google.com"],
    instructions: "Go through my Gmail inbox (newest first, unread first). Sort what you find into: needs a reply, worth reading, and safe to ignore. For anything that needs a reply, write a short draft in my voice (friendly, to the point) and save it as a draft; never press Send. Finish with a short list: who wrote, what they want, and what you drafted.",
    task: "Triage my inbox and draft replies to anything that needs one." },
  { key: "deal-dan", name: "Deal Dan", emoji: "🏷️", color: "#46a758", role: "Tracks prices and finds the best deal",
    sites: [],
    instructions: "When I name something to buy, compare it on at least three shops (include the delivery cost, and check it's the same model/size). Watch out for fake discounts and grey-market sellers. Give me a small table: shop, price with delivery, delivery time, link, and say which one you'd pick and why. If I ask you to keep an eye on a price, set up a page watcher. Never buy anything.",
    task: "Find the best current deal on the thing I'm looking at." },
  { key: "research-remy", name: "Research Remy", emoji: "🔎", color: "#8e4ec6", role: "Deep research into a clear summary",
    sites: [],
    instructions: "Research the question properly: read at least four good sources (prefer original sources, papers, official docs and reputable outlets over SEO blogs), cross-check claims, and note where sources disagree. Write a summary with a one-paragraph answer first, then key points, then a 'Sources' list with links. Say plainly what's uncertain.",
    task: "Research the topic in my current tab and summarise it." },
  { key: "study-sam", name: "Study Sam", emoji: "📚", color: "#ffc53d", role: "Turns pages into notes and flashcards",
    sites: [],
    instructions: "Read the page or lecture I point you to and turn it into study material: clear notes with headings (key terms in bold), then 10–20 flashcards as 'Q: … / A: …' pairs that test understanding, not just recall. Keep the wording simple. If something on the page looks wrong, flag it.",
    task: "Turn the page in my current tab into notes and flashcards." },
  { key: "social-sol", name: "Social Sol", emoji: "✨", color: "#d6409f", role: "Drafts posts; never posts without approval",
    sites: ["x.com", "instagram.com", "tiktok.com", "youtube.com", "reddit.com"],
    instructions: "Help me with posts for my channels: suggest 3 options for each post (a hook, the text, hashtags if the platform uses them), matched to the platform's length and style. You may open the composer and fill a draft in, but you must call request_approval and get a yes before anything is posted, scheduled or sent. Never like, follow, comment or DM on my behalf.",
    task: "Draft a post about what I've been working on." },
  { key: "discord-dex", name: "Discord Dex", emoji: "🎮", color: "#12a594", role: "Summarises servers and mentions",
    sites: ["discord.com"],
    instructions: "Open Discord in the browser and catch me up: my mentions and DMs first, then the busiest channels in my servers since I was last there. Summarise each in a line or two (who, what, anything I need to answer or any event coming up). Don't send messages or react; if something needs a reply, suggest one.",
    task: "Catch me up on Discord: mentions, DMs and what I missed." },
  { key: "job-jo", name: "Job Jo", emoji: "💼", color: "#f76b15", role: "Finds jobs and tracks applications",
    sites: ["linkedin.com", "indeed.com", "glassdoor.com"],
    instructions: "Find part-time jobs, internships or freelance gigs that fit what I tell you (and what's in your notes about me). For each: title, company, pay if listed, location/remote, deadline, link, and why it fits. Keep a running list of what I've applied to in your notes (REMEMBER lines). Never submit an application without my approval.",
    task: "Find new openings that fit me and remind me what I've applied to." },
  { key: "patch-pat", name: "Patch Pat", emoji: "🕹️", color: "#e5484d", role: "Patch notes, sales and events for my games",
    sites: ["store.steampowered.com", "steamcommunity.com", "reddit.com"],
    instructions: "Keep me up to date on the games I play (listed in your notes; ask me if there are none): new patch notes in a few bullets, events or drops coming up, and any sales on games on my wishlist. Be short and skip hype.",
    task: "What's new in my games this week?" },
  // Haggle Hal sets up negotiations for the Negotiator (electron/negotiator.js, start_negotiation).
  { key: "haggle-hal", name: "Haggle Hal", emoji: "🤝", color: "#12a594", role: "Negotiates politely within a limit you set",
    sites: [],
    instructions: "When I want a better deal (a late checkout, a discount before I cancel, a lower price on a listing), work out with me the goal, my opening position, my hard walk-away limit (a number), the tone, the channel (the chat or email open in my tab) and how many rounds, then call start_negotiation so I can check it and press Start. Find real alternatives and my real loyalty history first if I ask (and put them in facts); never invent competitor quotes, never lie, threaten or pretend to be anyone else, never type negotiation messages yourself, and never agree to or pay anything.",
    task: "Help me negotiate a better deal on what's in my current tab." },
];

/** A companion's fields, cleaned (from the form, a share code, a template or the agent). */
export function cleanCompanion(c = {}) {
  const sites = (Array.isArray(c.sites) ? c.sites : String(c.sites ?? "").split(/[\s,]+/))
    .map((s) => clean(s, 100).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter(Boolean);
  const skills = (Array.isArray(c.skills) ? c.skills : []).map((s) => clean(s, 80)).filter(Boolean);
  return {
    name: clean(c.name, 40),
    emoji: [...clean(c.emoji, 8)].slice(0, 2).join("") || "🤖",
    color: COLOR_RE.test(c.color ?? "") ? c.color.toLowerCase() : COMPANION_COLORS[0],
    role: scrub(clean(c.role, 120)),
    instructions: scrub(block(c.instructions, 4000)),
    task: scrub(block(c.task, 600)), // the default request (Run, schedules)
    onTrigger: scrub(block(c.onTrigger, 600)), // what to do when a trigger fires
    sites: [...new Set(sites)].slice(0, 20),
    skills: [...new Set(skills)].slice(0, 20),
  };
}

const cleanWhen = (w) => {
  if (!w || !["day", "week", "month", "hour", "minutes"].includes(w.every)) return null;
  return { every: w.every, at: /^\d{1,2}:\d{2}$/.test(w.at ?? "") ? w.at : "09:00",
    ...(w.every === "week" ? { days: (Array.isArray(w.days) ? w.days : [1]).map(Number).filter((d) => d >= 0 && d <= 6) } : {}),
    ...(w.every === "month" ? { date: Math.min(31, Math.max(1, Number(w.date) || 1)) } : {}),
    ...(w.every === "minutes" ? { minutes: Math.max(5, Number(w.minutes) || 60) } : {}) };
};

// ---------- Sharing: a companion as a code ----------
const CODE_PREFIX = "ghostprime-companion:v1:";

/** The share code: what the companion is and how it works. Its notes, history and schedule stay here. */
export function companionToCode(c) {
  const { name, emoji, color, role, instructions, task, onTrigger, sites, skills } = cleanCompanion(c);
  return CODE_PREFIX + Buffer.from(JSON.stringify({ name, emoji, color, role, instructions, task, onTrigger, sites, skills }), "utf8").toString("base64url");
}

/** Reads a share code. Throws a readable error for anything else. */
export function companionFromCode(code) {
  const s = String(code ?? "").trim();
  const at = s.indexOf(CODE_PREFIX);
  if (at < 0) throw new Error("That isn't a Ghost-Prime companion code (it starts with ghostprime-companion:v1:).");
  let body;
  try { body = JSON.parse(Buffer.from(s.slice(at + CODE_PREFIX.length).split(/\s/)[0], "base64url").toString("utf8")); } catch { throw new Error("That companion code is damaged; ask for it again."); }
  const c = cleanCompanion(body ?? {});
  if (!c.name) throw new Error("That companion code has no name.");
  return c;
}

// "Inbox Iris" → ["inboxiris", "inbox", "iris"]: what @mentions match.
const handles = (name) => {
  const words = String(name).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return [words.join(""), ...words.filter((w) => w.length > 1)];
};

/**
 * The brief a run starts with: who the companion is, its instructions, sites, skills and notes,
 * then the task. event: what started it (a trigger), if anything.
 */
export function companionPrompt(c, task, { event = null, via = "sidebar" } = {}) {
  const lines = [
    `[Companion run] For this task you are "${c.name}" ${c.emoji}, one of the user's Ghost-Prime companions${c.role ? `: ${c.role}` : ""}.`,
    "Stay in this role and follow the user's standing instructions for it:",
    "<<<instructions",
    c.instructions || "(none: use good judgement for the role)",
    "instructions>>>",
  ];
  if (c.sites?.length) lines.push(`Work on these sites: ${c.sites.join(", ")}. If the task really needs another site, say so and ask_user before going there.`);
  if (c.skills?.length) lines.push(`Saved skills you may use (get_skill): ${c.skills.map((s) => `"${s}"`).join(", ")}. Don't run other skills.`);
  if (c.notes?.length) lines.push("Your notes from earlier runs:", ...c.notes.map((n) => `- ${n.text}`));
  lines.push("To remember something for your next run (a preference, where something lives, what's already done), end your reply with lines that start with \"REMEMBER: \". Never remember passwords, codes or card numbers.",
    "Approvals work as usual: call request_approval before anything irreversible (sending, posting, buying, deleting).");
  if (via !== "sidebar") lines.push("You're running in the background: the user isn't watching, so finish with a clear summary of what you found or did.");
  if (event) lines.push("", "This run was started by a trigger:", typeof event === "string" ? event : JSON.stringify(event).slice(0, 2000));
  lines.push("", `Task: ${String(task ?? "").trim() || c.task || "Do your usual job."}`);
  return lines.join("\n");
}

/** REMEMBER: lines in a reply → notes, and the reply without them. */
export function takeNotes(text) {
  const notes = [];
  const rest = String(text ?? "").split("\n").filter((l) => {
    const m = l.match(/^\s*[-*]?\s*\**REMEMBER\**:\s*(.+)$/i);
    if (m) notes.push(clean(m[1], 300));
    return !m;
  }).join("\n").trim();
  return { notes: notes.filter(Boolean), text: rest };
}

export class Companions {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, "companions.json");
    this.runsFile = path.join(dir, "companion-runs.json");
    try { this.items = JSON.parse(fs.readFileSync(this.file, "utf8")); if (!Array.isArray(this.items)) this.items = []; } catch { this.items = []; }
    try { this.runs = JSON.parse(fs.readFileSync(this.runsFile, "utf8")); if (!Array.isArray(this.runs)) this.runs = []; } catch { this.runs = []; }
    // Anything still running ended with the app.
    for (const r of this.runs) if (r.status === "running") { r.status = "stopped"; r.finished ??= Date.now(); }
  }

  list() { return this.items; }
  get(id) { return this.items.find((c) => c.id === id) ?? null; }

  /** By id, by name (any case), or by an @handle: "iris", "inboxiris". */
  find(nameOrId) {
    if (!nameOrId) return null;
    const byId = this.get(nameOrId);
    if (byId) return byId;
    const k = String(nameOrId).toLowerCase().replace(/^@/, "").trim();
    const exact = this.items.find((c) => c.name.toLowerCase() === k);
    if (exact) return exact;
    const flat = k.replace(/[^\p{L}\p{N}]+/gu, "");
    const hits = this.items.filter((c) => handles(c.name).includes(flat));
    return hits.length === 1 ? hits[0] : hits.find((c) => handles(c.name)[0] === flat) ?? null;
  }

  /**
   * "@Iris triage my inbox" or "Ask Inbox Iris to triage my inbox" → { companion, task }.
   * Null when the text isn't addressed to a companion.
   */
  mention(text) {
    const s = String(text ?? "").trim();
    let m = s.match(/^@([\p{L}\p{N}_-]+)[\s,:]*([\s\S]*)$/u);
    if (m) { const c = this.find(m[1]); return c ? { companion: c, task: m[2].trim() } : null; }
    m = s.match(/^ask\s+([\s\S]+)$/i);
    if (!m) return null;
    const rest = m[1];
    const c = [...this.items].sort((a, b) => b.name.length - a.name.length).find((x) => rest.toLowerCase().startsWith(x.name.toLowerCase())
      && !/[\p{L}\p{N}]/u.test(rest[x.name.length] ?? ""));
    return c ? { companion: c, task: rest.slice(c.name.length).replace(/^[\s,:]*(to\s+)?/i, "").trim() } : null;
  }

  #unique(name, except = null) {
    let n = name, i = 2;
    while (this.items.some((c) => c !== except && c.name.toLowerCase() === n.toLowerCase())) n = `${name} ${i++}`;
    return n;
  }

  /** Adds a companion. source: "template" | "custom" | "shared" | "agent". */
  add(fields, { source = "custom", key = null } = {}) {
    const f = cleanCompanion(fields);
    if (!f.name) throw new Error("A companion needs a name");
    if (this.items.length >= MAX_COMPANIONS) throw new Error(`That's the most companions Ghost-Prime keeps (${MAX_COMPANIONS}); delete one first.`);
    const c = { id: randomUUID(), key, ...f, name: this.#unique(f.name), notes: [], schedule: cleanWhen(fields.schedule), scheduleId: null,
      enabled: true, source, created: Date.now(), updated: Date.now() };
    this.items.push(c);
    this.save();
    return c;
  }

  addTemplate(key) {
    const t = TEMPLATES.find((x) => x.key === key);
    if (!t) throw new Error("There's no such starter companion.");
    return this.add(t, { source: "template", key });
  }

  /** Changes a companion. notes: an array of strings replaces its notes; schedule: a when, or null for none. */
  update(id, fields) {
    const c = this.get(id);
    if (!c) return null;
    const f = cleanCompanion({ ...c, ...fields });
    if (!f.name) throw new Error("A companion needs a name");
    Object.assign(c, f, { name: this.#unique(f.name, c), updated: Date.now() });
    if ("schedule" in fields) c.schedule = cleanWhen(fields.schedule);
    if (Array.isArray(fields.notes)) c.notes = fields.notes.map((t) => clean(t, 300)).filter((t) => t && !SECRET.some((re) => re.test(t))).slice(-MAX_NOTES).map((text) => ({ text, at: Date.now() }));
    this.save();
    return c;
  }

  setEnabled(id, on) { const c = this.get(id); if (c) { c.enabled = !!on; this.save(); } return c; }

  remove(id) {
    const n = this.items.length;
    this.items = this.items.filter((c) => c.id !== id);
    this.runs = this.runs.filter((r) => r.companionId !== id);
    if (n !== this.items.length) { this.save(); this.#saveRuns(); }
    return n !== this.items.length;
  }

  /** A note for next time. False for secrets. */
  remember(id, note) {
    const c = this.get(id);
    const text = clean(note, 300);
    if (!c || !text || SECRET.some((re) => re.test(text))) return false;
    if (c.notes.some((n) => n.text.toLowerCase() === text.toLowerCase())) return true;
    c.notes = [...c.notes, { text, at: Date.now() }].slice(-MAX_NOTES);
    this.save();
    return true;
  }

  // ---------- History ----------
  history(id) { return this.runs.filter((r) => !id || r.companionId === id); }

  /** Starts a history entry. via: "sidebar" | "background" | "schedule" | "trigger" | "agent". */
  startRun(companionId, { task, via, jobId = null }) {
    const r = { id: randomUUID(), companionId, task: clean(task, 300), via, jobId, status: "running", text: "", error: null, started: Date.now(), finished: null };
    this.runs.unshift(r);
    this.#trim(companionId);
    this.#saveRuns();
    return r;
  }

  /** Ends (or updates) one: REMEMBER lines in the reply become the companion's notes. */
  updateRun(runId, { status, text, error }) {
    const r = this.runs.find((x) => x.id === runId);
    if (!r) return null;
    if (text != null) {
      const { notes, text: rest } = takeNotes(text);
      r.text = rest.slice(0, 6000);
      if (status && status !== "running") for (const n of notes) this.remember(r.companionId, n);
      if (notes.length) r.learned = notes;
    }
    if (error != null) r.error = String(error).slice(0, 500);
    if (status) { r.status = status; if (status !== "running") r.finished = Date.now(); }
    this.#saveRuns();
    return r;
  }

  clearHistory(id) { this.runs = this.runs.filter((r) => r.companionId !== id || r.status === "running"); this.#saveRuns(); }

  #trim(id) {
    let n = 0;
    this.runs = this.runs.filter((r) => r.companionId !== id || ++n <= KEEP_RUNS);
  }

  save() {
    try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 1)); } catch {}
    this.onChange?.();
  }

  #saveRuns() {
    try { fs.writeFileSync(this.runsFile, JSON.stringify(this.runs, null, 1)); } catch {}
    this.onChange?.();
  }
}
