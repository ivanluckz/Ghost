import { EventEmitter } from "node:events";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { readJson, writeJsonAtomic } from "./json-file.js";

// Background agents: Ghost-Prime tasks that run in their own tab while you keep browsing
// (started from the sidebar, by a schedule, or by the agent itself). Each job gets a background
// tab, its own tool session and its own questions and approvals, which wait in the Tasks drawer
// (and a Windows notification) until you answer. Finished jobs keep their result.
//
// run(job, hooks) is main.js's agent runner: it resolves when the task ends. hooks:
//   tabs      the job's tab adapter (see below)
//   onEvent   agent events (text, tool_start, tool_end, result, error)
//   askUser / requestApproval   park a card on the job and wait for the answer
//   abortController
// Events: "change" (the list changed), "attention" (job, kind: "ask" | "approval" | "done" | "error").

const MAX_RUNNING = 3;
const KEEP_DONE = 40;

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
      this.jobs = readJson(this.file, []).map((j) => (j.status === "running" || j.status === "queued" || j.status === "waiting"
        ? { ...j, status: "stopped", pending: null } : j));
    } catch { this.jobs = []; }
    tabs.on("change", () => { for (const j of this.jobs) if (j.tabId && !tabs.tabs.has(j.tabId)) j.tabId = null; });
  }

  get running() { return this.jobs.filter((j) => j.status === "running" || j.status === "waiting"); }

  /** Starts (or queues) a task. source: "sidebar" | "agent" | "schedule". kind: null (an agent task) | "research" (electron/research.js). */
  start({ prompt, title, url = null, source = "sidebar", scheduleId = null, kind = null, meta = null, plan = null, taint = null }) { // taint: what the run that started it had read (src/untrusted.js)
    const job = { id: randomUUID(), title: (title || prompt).replace(/\s+/g, " ").trim().slice(0, 80), prompt, url, source, scheduleId, kind, meta, plan, taint, // plan: [{ text, done, note }] (plans.js)
      status: "queued", created: Date.now(), started: null, finished: null, steps: [], text: "", error: null, pending: null, tabId: null, cost: null };
    this.jobs.unshift(job);
    this.#changed();
    this.#pump();
    return job;
  }

  stop(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job) return;
    if (job.status === "queued") { job.status = "stopped"; this.#changed(); return; }
    job.abort?.abort();
    for (const [qid, p] of this.#pending) if (p.job === job) { this.#pending.delete(qid); p.resolve(p.kind === "approval" ? false : "The user stopped this task."); }
  }

  remove(id) {
    const job = this.jobs.find((j) => j.id === id);
    if (!job || job.status === "running" || job.status === "waiting") return;
    this.jobs = this.jobs.filter((j) => j !== job);
    this.#changed();
  }

  /** The user's answer to a job's question (text) or approval (boolean). */
  answer(qid, value) {
    const p = this.#pending.get(qid);
    if (!p) return;
    this.#pending.delete(qid);
    p.job.pending = null;
    p.job.status = "running";
    p.job.steps.push({ kind: "answered", text: p.kind === "approval" ? (value ? "Approved" : "Declined") : "Answered", at: Date.now() });
    this.#changed();
    p.resolve(value);
  }

  /** What the UI shows: no functions, no abort controllers. */
  list() {
    return this.jobs.map(({ abort, ...j }) => ({ ...j, steps: j.steps.slice(-6) }));
  }

  /** Starts queued tasks (after gaming mode, which holds them: isPaused). */
  pump() { this.#pump(); }

  #pump() {
    if (this.isPaused?.()) return;
    while (this.running.length < MAX_RUNNING) {
      const next = this.jobs.findLast((j) => j.status === "queued");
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
    // A mini app's task (meta.app) only has the tabs it opened and the ones those opened, not the user's, and starts on a blank page.
    const own = job.meta?.app ? new Set() : null;
    const mine = (id) => tabs.tabs.has(id) && (!own || own.has(id));
    const open = (url) => { job.tabId = tabs.create(url ?? (own ? "about:blank" : undefined), { activate: false }); own?.add(job.tabId); return job.tabId; };
    const popup = (id, openerId) => { if (own?.has(openerId)) own.add(id); };
    tabs.on("popup", popup);
    const ensureTab = () => (job.tabId && tabs.tabs.has(job.tabId) ? job.tabId : open(job.url));
    const jobTabs = {
      activeId: ensureTab,
      list: () => tabs.list().filter((t) => mine(t.id)).map((t) => ({ ...t, active: t.id === job.tabId })),
      create: open,
      activate: (id) => { if (mine(id)) job.tabId = id; },
      close: (id) => { if (mine(id)) tabs.close(id); },
    };
    const park = (kind, payload) => new Promise((resolve) => {
      const qid = `j${++this.#seq}`;
      this.#pending.set(qid, { job, resolve, kind });
      job.pending = { id: qid, kind, ...payload };
      job.status = "waiting";
      this.#changed();
      this.emit("attention", job, kind);
    });
    try {
      await this.run(job, {
        tabs: jobTabs,
        abortController: job.abort,
        askUser: (question) => park("ask", { question }),
        requestApproval: (req) => park("approval", req).then(Boolean),
        onEvent: (e) => {
          if (e.type === "text") job.text = e.text;
          else if (e.type === "tool_start") job.steps.push({ kind: "tool", name: e.name, input: e.input, at: Date.now() });
          else if (e.type === "error") job.error = e.message;
          else if (e.type === "result") { job.cost = e.cost ?? null; if (e.subtype === "stopped") job.stopped = true; }
          if (job.steps.length > 60) job.steps.splice(0, job.steps.length - 60);
          this.#changed();
        },
      });
      job.status = job.abort.signal.aborted || job.stopped ? "stopped" : job.error ? "error" : "done";
    } catch (err) {
      job.error = err.message;
      job.status = job.abort.signal.aborted ? "stopped" : "error";
    } finally {
      tabs.off("popup", popup);
      job.finished = Date.now();
      job.pending = null;
      delete job.abort;
      this.#changed();
      if (job.status === "done" || job.status === "error") this.emit("attention", job, job.status);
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
      try { writeJsonAtomic(this.file, this.jobs.map(({ abort, ...j }) => j), 1); } catch {}
    }, 500);
  }
}
