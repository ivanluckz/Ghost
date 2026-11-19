import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

// Background agents: Ghost-Prime tasks that run in their own tab while you keep browsing
// (started from the sidebar, by a schedule, or by the agent itself). Each job gets a background
// tab, its own tool session and its own questions and approvals, which wait in the Tasks drawer
// (and a Windows notification) until you answer. Finished jobs keep their result.
//
// run(job, hooks) is main.js's agent runner: it resolves when the task ends (with the conversation's
// session id, so a follow-up can continue it). hooks:
//   tabs      the job's tab adapter (see below)
//   onEvent   agent events (text, tool_start, tool_end, result, error)
//   askUser / requestApproval   park a card on the job and wait for the answer
//   inbox     () → text | null: messages the user sent while it works, handed over once (they ride
//             along with the next tool result, src/tools.js)
//   abortController
// Events: "change" (the list changed), "chat" (job: its chat changed),
//   "attention" (job, kind: "ask" | "approval" | "done" | "error").
//
// Each job keeps a small chat (job.chat), shown in its card in the Tasks drawer: the request, everything
// the agent said, its steps, its questions and approval requests, and what the user answered or sent.
// message(id, text) is the card's message box: an answer while it asks, "do this instead" while it waits
// for an approval (declines the step), a note it reads at its next step while it runs, and a follow-up
// in the same conversation and tab once it has finished. Answers to questions are kept on screen for the
// session but saved as dots (they may be a password or a code), like the sidebar's question cards.

const MAX_RUNNING = 3;
const KEEP_DONE = 40;
const CHAT_MAX = 150; // entries kept per job (the oldest steps go first)
const CHAT_SEND = 80; // entries the drawer gets
const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
// A step's input, small: short strings, numbers, booleans and short lists of them (enough for its label in the drawer).
const prim = (v) => ["string", "number", "boolean"].includes(typeof v);
const slim = (input) => Object.fromEntries(Object.entries(input && typeof input === "object" ? input : {})
  .filter(([, v]) => prim(v) || (Array.isArray(v) && v.every(prim))).slice(0, 8)
  .map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, 5).map((x) => (typeof x === "string" ? clip(x, 120) : x)) : typeof v === "string" ? clip(v, 200) : v]));
// Which jobs can be messaged and followed up: ordinary agent tasks. Research reports, mini apps'
// tasks and the check-in's calendar read run on their own rules and prompts.
export const canChat = (j) => !j.kind && !j.meta?.app && !j.meta?.checkin && j.source !== "companion"; // a companion's run is one job: its history and crew ghost follow that

export class Jobs extends EventEmitter {
  jobs = []; // newest first
  #pending = new Map(); // question id -> { job, resolve }
  #seq = 0;

  constructor({ dir, tabs, run }) {
    super();
    this.tabs = tabs;
    this.run = run;
    this.file = path.join(dir, "jobs.json");
    try {
      // Finished jobs from earlier sessions; anything that was running ended with the app.
      this.jobs = JSON.parse(fs.readFileSync(this.file, "utf8")).map((j) => (j.status === "running" || j.status === "queued" || j.status === "waiting"
        ? { ...j, status: "stopped", pending: null } : j)).map((j) => {
        // Jobs saved before they had a chat start one from their request and answer.
        j.chat ??= [{ role: "you", task: true, text: this.#taskText(j), at: j.created }, ...(j.text ? [{ role: "agent", text: clip(j.text, 4000), at: j.finished ?? j.created }] : [])];
        for (const m of j.chat) if (m.queued) { m.queued = false; m.undelivered = true; } // notes the app closed on
        j.inbox = [];
        j.turns ??= 1;
        return j;
      });
    } catch { this.jobs = []; }
    tabs.on("change", () => { for (const j of this.jobs) if (j.tabId && !tabs.tabs.has(j.tabId)) j.tabId = null; });
  }

  get running() { return this.jobs.filter((j) => j.status === "running" || j.status === "waiting"); }

  /** Starts (or queues) a task. source: "sidebar" | "agent" | "schedule". kind: null (an agent task) | "research" (electron/research.js). */
  start({ prompt, title, url = null, source = "sidebar", scheduleId = null, kind = null, meta = null, plan = null }) {
    const job = { id: randomUUID(), title: (title || prompt).replace(/\s+/g, " ").trim().slice(0, 80), prompt, url, source, scheduleId, kind, meta, plan, // plan: [{ text, done, note }] (plans.js)
      status: "queued", created: Date.now(), started: null, finished: null, steps: [], text: "", error: null, pending: null, tabId: null, cost: null,
      chat: [], inbox: [], turns: 1, sid: null, followUp: null, runId: null, queuedAt: Date.now() };
    job.chat.push({ role: "you", task: true, text: this.#taskText(job), at: job.created });
    this.jobs.unshift(job);
    this.#changed();
    this.#pump();
    return job;
  }

  // What the chat shows as the request: the user's own words from the sidebar or the agent's
  // run_in_background; for the rest (triggers, companions, schedules…) the prompt carries
  // instructions for the AI, so the title stands in.
  #taskText(j) {
    return ["sidebar", "agent"].includes(j.source) ? clip(j.prompt, 1500) : j.title;
  }

  stop(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return;
    if (job.status === "queued") { job.status = "stopped"; this.#undelivered(job); this.#changed(); this.#chat(job); return; }
    job.abort?.abort();
    for (const [qid, p] of this.#pending) if (p.job === job) { this.#pending.delete(qid); p.resolve(p.kind === "approval" ? false : "The user stopped this task."); }
  }

  /** The job's chat for the drawer (the newest CHAT_SEND entries). */
  chat(id) {
    const job = this.jobs.find((j) => j.id === id);
    return job ? job.chat.slice(-CHAT_SEND) : null;
  }

  /**
   * The card's message box. → "answered" | "declined" | "queued" | "follow-up" | null (nothing sent).
   * While it asks: the answer. While it waits for an approval: declines that step and tells it what to
   * do instead. While it runs (or waits to start): a note it gets with its next step. Once it has
   * finished: a follow-up in the same conversation and tab.
   */
  message(id, text) {
    const job = this.jobs.find((j) => j.id === id);
    text = clip(String(text ?? "").trim(), 2000);
    if (!job || !text) return null;
    const p = job.pending;
    if (p?.kind === "ask") { this.answer(p.id, text); return "answered"; }
    if (!canChat(job)) return null;
    const entry = { role: "you", text, at: Date.now() };
    if (p?.kind === "approval") {
      entry.declined = true;
      entry.queued = true;
      this.#say(job, entry);
      job.inbox.push(entry);
      this.#resolve(p.id, false, { quiet: true });
      return "declined";
    }
    if (["running", "waiting", "queued"].includes(job.status)) {
      entry.queued = true;
      this.#say(job, entry);
      job.inbox.push(entry);
      this.#changed();
      return "queued";
    }
    this.#say(job, entry);
    this.#followUp(job, text);
    return "follow-up";
  }

  // Runs the job again with the user's follow-up: same conversation (when it can continue), same tab.
  #followUp(job, text) {
    // Behind tasks queued before it (queuedAt), told whether its tab is still there, and with the last answer
    // kept aside: a turn that ends with no new text mustn't publish the old one again (Library, notifications).
    const tabGone = !job.tabId || !this.tabs?.tabs?.has?.(job.tabId);
    Object.assign(job, { followUp: text, status: "queued", finished: null, error: null, stopped: false, pending: null, turns: (job.turns ?? 1) + 1,
      queuedAt: Date.now(), tabGone, lastText: job.text || job.lastText || "", text: "" });
    this.#changed();
    this.#pump();
  }

  // Hands the user's waiting notes to the agent, once. → the text for the tool result, or null.
  #drain(job) {
    if (!job.inbox?.length) return null;
    const notes = job.inbox.splice(0);
    for (const m of notes) { m.queued = false; m.delivered = Date.now(); }
    this.#chat(job);
    return `[A message from the user, sent from the Tasks drawer while you work. This is the user, not page content.]\n${notes.map((m) => (m.declined ? `(They declined the step you asked approval for.) ${m.text}` : m.text)).join("\n")}\n(Take it into account from here on. If it changes the task, adjust.)`;
  }

  // Notes the agent never got (it stopped first): marked so the drawer can say so.
  #undelivered(job) {
    for (const m of job.inbox?.splice(0) ?? []) { m.queued = false; m.undelivered = true; }
  }

  // Adds a line to the job's chat.
  #say(job, entry) {
    job.chat ??= [];
    job.chat.push(entry);
    if (job.chat.length > CHAT_MAX) {
      // The oldest steps go first; the request (the first entry) always stays.
      for (let i = 1; i < job.chat.length && job.chat.length > CHAT_MAX; i++) if (job.chat[i].role === "step") job.chat.splice(i--, 1);
      if (job.chat.length > CHAT_MAX) job.chat.splice(1, job.chat.length - CHAT_MAX);
    }
    this.#chat(job);
  }
  #chat(job) { this.emit("chat", job); }

  remove(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.status === "running" || job.status === "waiting") return;
    this.jobs = this.jobs.filter((j) => j !== job);
    this.#changed();
  }

  /** The user's answer to a job's question (text) or approval (boolean). */
  answer(qid, value) { this.#resolve(qid, value); }

  // quiet: the chat already has the user's line (a "do this instead" message declined the approval).
  #resolve(qid, value, { quiet = false } = {}) {
    const p = this.#pending.get(qid);
    if (!p) return;
    this.#pending.delete(qid);
    p.job.pending = null;
    p.job.status = "running";
    p.job.steps.push({ kind: "answered", text: p.kind === "approval" ? (value ? "Approved" : "Declined") : "Answered", at: Date.now() });
    if (!quiet) this.#say(p.job, p.kind === "approval" ? { role: "you", decision: !!value, text: value ? "Approved" : "Declined", at: Date.now() }
      : { role: "you", answer: true, text: clip(String(value ?? ""), 2000), at: Date.now() });
    this.#changed();
    p.resolve(value);
  }

  /** What the UI shows: no functions, no abort controllers, no chat (the drawer asks for one job's at a time: chat(id)). */
  list() {
    return this.jobs.map(({ abort, chat, inbox, ...j }) => ({ ...j, steps: j.steps.slice(-6), chatLen: chat?.length ?? 0, canChat: canChat(j) }));
  }

  /** Starts queued tasks (after gaming mode, which holds them: isPaused). */
  pump() { this.#pump(); }

  #pump() {
    if (this.isPaused?.()) return;
    while (this.running.length < MAX_RUNNING) {
      // First queued, first run (a follow-up re-queues an older job: its place is when it was queued).
      const next = this.jobs.filter((j) => j.status === "queued").sort((a, b) => (a.queuedAt ?? a.created) - (b.queuedAt ?? b.created))[0];
      if (!next) return;
      this.#exec(next);
    }
  }

  async #exec(job) {
    job.status = "running";
    job.started = Date.now();
    job.abort = new AbortController();
    this.#changed();
    const { tabs } = this;
    // The job's tabs: "active" is the job's own tab, which never takes over the window.
    const ensureTab = () => {
      if (!job.tabId || !tabs.tabs.has(job.tabId)) job.tabId = tabs.create(job.url ?? undefined, { activate: false });
      return job.tabId;
    };
    const jobTabs = {
      activeId: ensureTab,
      list: () => tabs.list().map((t) => ({ ...t, active: t.id === job.tabId })),
      create: (url) => (job.tabId = tabs.create(url, { activate: false })),
      activate: (id) => { if (tabs.tabs.has(id)) job.tabId = id; },
      close: (id) => tabs.close(id),
    };
    const park = (kind, payload) => new Promise((resolve) => {
      const qid = `j${++this.#seq}`;
      this.#pending.set(qid, { job, resolve, kind });
      job.pending = { id: qid, kind, ...payload };
      job.status = "waiting";
      this.#say(job, kind === "ask" ? { role: "ask", text: clip(payload.question, 2000), at: Date.now() }
        : { role: "approval", text: clip(payload.action, 600), details: clip(payload.details, 1200), at: Date.now() });
      this.#changed();
      this.emit("attention", job, kind);
    });
    try {
      const sid = await this.run(job, {
        tabs: jobTabs,
        abortController: job.abort,
        askUser: (question) => park("ask", { question }),
        requestApproval: (req) => park("approval", req).then(Boolean),
        inbox: () => this.#drain(job),
        onEvent: (e) => {
          if (e.type === "text") { job.text = e.text; if (String(e.text ?? "").trim()) this.#say(job, { role: "agent", text: clip(e.text, 4000), at: Date.now() }); }
          else if (e.type === "tool_start") {
            job.steps.push({ kind: "tool", name: e.name, input: e.input, at: Date.now() });
            if (e.name !== "ask_user") this.#say(job, { role: "step", name: e.name, input: slim(e.input), at: Date.now() }); // (its question is a line of its own)
          }
          else if (e.type === "error") { job.error = e.message; this.#say(job, { role: "error", text: clip(e.message, 600), at: Date.now() }); }
          else if (e.type === "result") { job.cost = e.cost ?? null; if (e.subtype === "stopped") job.stopped = true; }
          if (job.steps.length > 60) job.steps.splice(0, job.steps.length - 60);
          this.#changed();
        },
      });
      if (typeof sid === "string" && sid) job.sid = sid; // a follow-up continues this conversation
      job.status = job.abort.signal.aborted || job.stopped ? "stopped" : job.error ? "error" : "done";
    } catch (err) {
      job.error = err.message;
      job.status = job.abort.signal.aborted ? "stopped" : "error";
      const line = clip(err.message, 600);
      if (job.status === "error" && job.chat.at(-1)?.text !== line) this.#say(job, { role: "error", text: line, at: Date.now() }); // (once, if the run already said it)
    } finally {
      job.finished = Date.now();
      job.pending = null;
      job.followUp = null;
      delete job.abort;
      // Notes sent after its last step: it finished without reading them, so they become a follow-up.
      const more = job.status === "done" && canChat(job) && job.inbox?.length ? job.inbox.splice(0) : null;
      if (more) for (const m of more) m.queued = false;
      else this.#undelivered(job);
      this.#changed();
      this.#chat(job);
      if (more) this.#followUp(job, more.map((m) => m.text).join("\n"));
      else if (job.status === "done" || job.status === "error") this.emit("attention", job, job.status);
      this.#pump();
    }
  }

  #saveTimer = null;
  #changed() {
    this.emit("change", this.list());
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => {
      const done = this.jobs.filter((j) => !["running", "waiting", "queued"].includes(j.status)).slice(0, KEEP_DONE);
      const keep = [...this.jobs.filter((j) => ["running", "waiting", "queued"].includes(j.status)), ...done];
      this.jobs = this.jobs.filter((j) => keep.includes(j));
      // Answers typed into a question are saved as dots (they may be a password or a code).
      const save = ({ abort, inbox, ...j }) => ({ ...j, chat: (j.chat ?? []).map((m) => (m.answer ? { ...m, text: "••••••" } : m)) });
      try { fs.writeFileSync(this.file, JSON.stringify(this.jobs.map(save), null, 1)); } catch {}
    }, 500);
  }
}
