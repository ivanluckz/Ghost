// A background task's chat (electron/jobs.js): what it said, its steps, questions and approvals, and the
// message box: an answer, "do this instead" (declines the approval), a note it gets with its next step,
// notes left over when it finishes (a follow-up), a follow-up after it's done (same conversation), what
// can't be messaged, and answers saved as dots. A scripted runner stands in for the agent; no app, no AI.
//   node test/jobs-chat.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { Jobs, canChat } from "../electron/jobs.js";

let failures = 0;
const check = (label, cond, extra = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}`);
  if (!cond) { failures++; if (extra) console.log(`   ${String(extra).slice(0, 900)}`); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = fn(); if (v) return v; await sleep(10); } return null; };

// Tabs: just enough of electron/tabs.js for a job.
class FakeTabs extends EventEmitter {
  tabs = new Map(); #n = 0;
  create(url) { const id = `t${++this.#n}`; this.tabs.set(id, { id, url }); this.emit("change"); return id; }
  list() { return [...this.tabs.values()].map((t) => ({ id: t.id, title: "", url: t.url ?? "" })); }
  close(id) { this.tabs.delete(id); this.emit("change"); }
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-jobs-chat-"));
const tabs = new FakeTabs();
const runs = []; // [{ job, prompt: followUp ?? prompt, sid }]
const scripts = new Map(); // a job's prompt → async (hooks, job) => sid
const jobs = new Jobs({ dir, tabs, run: async (job, hooks) => {
  runs.push({ id: job.id, followUp: job.followUp, sid: job.sid, turns: job.turns });
  const key = [...scripts.keys()].find((k) => job.prompt.includes(k));
  return scripts.get(key)?.(hooks, job);
} });
const chatOf = (job) => jobs.chat(job.id);
const roles = (job) => chatOf(job).map((m) => m.role).join(",");

// ---------- What it says and does, a question and its answer ----------
let gotAnswer = null;
scripts.set("ASK", async (h) => {
  h.onEvent({ type: "text", text: "Looking for the flight." });
  h.onEvent({ type: "tool_start", name: "navigate", input: { url: "https://example.com/flights", junk: { big: "x".repeat(5000) } } });
  h.onEvent({ type: "tool_start", name: "select_option", input: { ref: "e3", values: ["Kigali", "Nairobi"] } });
  gotAnswer = await h.askUser("Which date: the 3rd or the 4th?");
  h.onEvent({ type: "text", text: `Booked for the ${gotAnswer}.` });
  h.onEvent({ type: "result", subtype: "success" });
  return "sid-1";
});
const a = jobs.start({ prompt: "ASK: find me a flight", source: "sidebar" });
check("the chat starts with the request, in the user's words", chatOf(a)[0]?.role === "you" && chatOf(a)[0].task && chatOf(a)[0].text === "ASK: find me a flight", JSON.stringify(chatOf(a)[0]));
await until(() => a.status === "waiting");
check("what it said, its steps and its question are in the chat, in order", roles(a) === "you,agent,step,step,ask", roles(a));
const step = chatOf(a).find((m) => m.role === "step");
check("a step keeps a small input (no big objects)", step.name === "navigate" && step.input.url === "https://example.com/flights" && !("junk" in step.input), JSON.stringify(step));
check("short lists stay (for labels like \"Selecting …\")", JSON.stringify(chatOf(a)[3].input.values) === JSON.stringify(["Kigali", "Nairobi"]), JSON.stringify(chatOf(a)[3]));
check("list() carries no chat, just its size and whether it can be messaged", (() => { const l = jobs.list().find((j) => j.id === a.id); return !("chat" in l) && !("inbox" in l) && l.chatLen === 5 && l.canChat === true; })());
check("the message box answers its question", jobs.message(a.id, "4th") === "answered");
await until(() => a.status === "done");
check("the run got the answer", gotAnswer === "4th");
check("the answer and the reply are in the chat", roles(a) === "you,agent,step,step,ask,you,agent" && chatOf(a)[5].answer && chatOf(a)[5].text === "4th", JSON.stringify(chatOf(a).slice(4)));
check("its session id is kept for follow-ups", a.sid === "sid-1");

// ---------- A follow-up after it's done: same conversation ----------
scripts.set("ASK", async (h, job) => { h.onEvent({ type: "text", text: `Follow-up: ${job.followUp}` }); return "sid-2"; });
check("a message to a finished task is a follow-up", jobs.message(a.id, "also a hotel near the airport") === "follow-up");
await until(() => a.status === "done" && runs.length === 2);
check("the follow-up runs with its words, the earlier session and turn 2", runs[1]?.followUp === "also a hotel near the airport" && runs[1].sid === "sid-1" && runs[1].turns === 2, JSON.stringify(runs[1]));
check("its reply lands in the same chat; the new session id is kept", chatOf(a).at(-1).text === "Follow-up: also a hotel near the airport" && a.sid === "sid-2" && !a.followUp);

// ---------- An approval: "do this instead" declines it and the note reaches the agent ----------
let approved = null, said = null;
scripts.set("APPROVE", async (h) => {
  h.onEvent({ type: "tool_start", name: "click", input: { ref: "e9" } });
  approved = await h.requestApproval({ action: "Place order: USB hub", details: "Total: $24.99 · Ship to: Home" });
  said = h.inbox(); // the next tool result carries it (src/tools.js wrap)
  h.onEvent({ type: "text", text: "Okay, the cheaper one." });
  return "sid-3";
});
const b = jobs.start({ prompt: "APPROVE: buy a hub", source: "sidebar" });
await until(() => b.status === "waiting");
const ask = chatOf(b).at(-1);
check("the approval request is in the chat with its details", ask.role === "approval" && ask.text === "Place order: USB hub" && /\$24\.99/.test(ask.details), JSON.stringify(ask));
check("a message while it waits for an OK declines it", jobs.message(b.id, "Get the cheaper one instead") === "declined");
await until(() => b.status === "done");
check("the approval was declined", approved === false);
check("the note went to the agent, marked as the user's", /A message from the user/.test(said ?? "") && /declined the step/.test(said) && /Get the cheaper one instead/.test(said), said);
const note = chatOf(b).find((m) => m.role === "you" && m.declined);
check("the chat shows it as said instead (no extra 'Declined' line), delivered", note && !note.queued && note.delivered && !chatOf(b).some((m) => m.decision === false), JSON.stringify(chatOf(b)));

// ---------- A note while it runs, read at its next step ----------
let release, delivered = null;
scripts.set("NOTE", async (h) => {
  h.onEvent({ type: "tool_start", name: "snapshot", input: {} });
  await new Promise((r) => { release = r; });
  delivered = h.inbox();
  h.onEvent({ type: "tool_start", name: "click", input: { ref: "e2" } });
  h.onEvent({ type: "text", text: "Done, in blue." });
});
const c = jobs.start({ prompt: "NOTE: paint it", source: "sidebar" });
await until(() => release);
check("a message while it runs waits for its next step", jobs.message(c.id, "make it blue") === "queued" && chatOf(c).at(-1).queued === true);
check("…and nothing is handed over twice", (release(), await until(() => c.status === "done"), /make it blue/.test(delivered ?? "")) && chatOf(c).find((m) => m.text === "make it blue").queued === false, delivered);

// ---------- Notes it never read become a follow-up ----------
let hold;
scripts.set("LATE", async (h, job) => {
  if (job.followUp) { h.onEvent({ type: "text", text: `Got it: ${job.followUp}` }); return "sid-late-2"; }
  await new Promise((r) => { hold = r; });
  h.onEvent({ type: "text", text: "All done." });
  return "sid-late";
});
let attention = [];
jobs.on("attention", (j, kind) => attention.push(`${j.prompt.slice(0, 4)}:${kind}`));
const d = jobs.start({ prompt: "LATE: tidy up", source: "sidebar" });
await until(() => hold);
jobs.message(d.id, "and close the old tabs");
hold();
await until(() => runs.filter((r) => r.id === d.id).length === 2 && d.status === "done");
const dRuns = runs.filter((r) => r.id === d.id);
check("a note sent after its last step runs as a follow-up", dRuns[1]?.followUp === "and close the old tabs" && dRuns[1].sid === "sid-late", JSON.stringify(dRuns));
check("…with one 'done', at the very end", attention.filter((x) => x.startsWith("LATE")).join() === "LATE:done", attention.join());

// ---------- Stopped first: the note is marked not delivered ----------
scripts.set("STOP", (h) => new Promise((resolve) => { h.abortController.signal.addEventListener("abort", () => resolve()); }));
const e = jobs.start({ prompt: "STOP: wait forever", source: "sidebar" });
await until(() => e.status === "running");
jobs.message(e.id, "never mind");
jobs.stop(e.id);
await until(() => e.status === "stopped");
check("a note it never got is marked 'not delivered' when it stops", chatOf(e).find((m) => m.text === "never mind")?.undelivered === true, JSON.stringify(chatOf(e)));

// ---------- What can't be messaged ----------
check("research reports, apps and the check-in can't be messaged", [{ kind: "research" }, { meta: { app: "x" } }, { meta: { checkin: "calendar" } }].every((j) => !canChat(j)) && canChat({ meta: { shadow: "x" } }));
let rAnswer = null;
scripts.set("RESEARCHQ", async (h) => { rAnswer = await h.askUser("Which year?"); });
const r = jobs.start({ prompt: "RESEARCHQ", source: "agent", kind: "research" });
await until(() => r.status === "waiting");
check("…but a question of theirs can still be answered from the box", jobs.message(r.id, "2026") === "answered" && (await until(() => rAnswer === "2026")));
await until(() => r.status === "done");
check("…and a finished one takes no follow-up", jobs.message(r.id, "more") === null && runs.filter((x) => x.id === r.id).length === 1);

// ---------- The request: the user's words, or the title ----------
const t = jobs.start({ prompt: "When Gmail gets an invoice… (internal guard text for the AI)", title: "Save invoices", source: "trigger" });
check("a trigger's task shows its title, not the instructions for the AI", chatOf(t)[0].text === "Save invoices");
jobs.stop(t.id);

// ---------- Saved: answers as dots; reloaded jobs keep their chat ----------
await sleep(700); // jobs.json is written 500 ms after the last change
const saved = JSON.parse(fs.readFileSync(path.join(dir, "jobs.json"), "utf8"));
const sa = saved.find((j) => j.id === a.id);
check("an answer to a question is saved as dots", sa.chat.find((m) => m.answer)?.text === "••••••" && !JSON.stringify(sa).includes("\"4th\""), JSON.stringify(sa.chat));
check("notes and follow-ups are saved as typed; no inbox on disk", sa.chat.some((m) => m.text === "also a hotel near the airport") && saved.every((j) => !("inbox" in j)));
const again = new Jobs({ dir, tabs, run: async () => {} });
const ra = again.jobs.find((j) => j.id === a.id);
check("reloaded: the chat is back", ra.chat.length === sa.chat.length && Array.isArray(ra.inbox) && ra.turns === 2);
// An old jobs.json (before chats): one is made from its request and answer.
fs.writeFileSync(path.join(dir, "jobs.json"), JSON.stringify([{ id: "old", prompt: "compare laptops", title: "compare laptops", source: "sidebar", status: "done", created: 1, finished: 2, steps: [], text: "The ThinkPad." }]));
const old = new Jobs({ dir, tabs, run: async () => {} }).jobs[0];
check("an old job gets a chat from its request and answer", old.chat.map((m) => `${m.role}:${m.text}`).join("|") === "you:compare laptops|agent:The ThinkPad.", JSON.stringify(old.chat));

fs.rmSync(dir, { recursive: true, force: true });
// ---------- Follow-ups and the queue, a companion's run, the old answer ----------
{
  check("a companion's background run takes no follow-ups (its history follows one run)", !canChat({ source: "companion" }) && canChat({ source: "agent" }));
  const q = new Jobs({ dir: fs.mkdtempSync(path.join(os.tmpdir(), "gp-jobs-q-")), tabs: new FakeTabs(), run: async () => null });
  q.isPaused = () => true; // hold the queue while it's set up
  const older = q.start({ prompt: "OLDER" }), newer = q.start({ prompt: "NEWER" });
  older.status = "done"; older.text = "the first answer";
  await sleep(5);
  q.message(older.id, "and one more thing");
  check("a follow-up joins the back of the queue (after tasks queued before it)", newer.queuedAt < older.queuedAt, JSON.stringify([newer.queuedAt, older.queuedAt]));
  const order = [];
  q.run = async (job) => { order.push(job.prompt); return null; };
  q.isPaused = () => false; q.pump();
  await until(() => order.length === 2);
  check("…and runs after them", order.join(",") === "NEWER,OLDER", order.join(","));
  check("the old answer is kept aside, not shown again as the follow-up's result", older.lastText === "the first answer" && older.text === "", JSON.stringify([older.lastText, older.text]));
  check("a follow-up whose tab was closed knows it", older.tabGone === true);
}

console.log(failures ? `\n${failures} failed` : "\nAll job chat checks passed");
process.exit(failures ? 1 : 0);
