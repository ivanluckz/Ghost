import * as electron from "electron"; // ipcMain, Menu; the pure helpers below also run in plain Node (tests)
import { parseJson } from "../src/llm.js";

// Plan preview: before a multi-step task runs, Ghost-Prime shows its plan as an editable card
// (ui/fx-plan.js): reorder, edit, delete or add steps, then Run plan or Cancel. The plan comes
// from one quick model call (llm). The approved steps go to the agent with the task, and it ticks
// them off with the plan_progress tool, so the card shows where it is.
//
// Modes (settings.planMode, and a per-message override from the Plan chip by the prompt):
//   "always"  every task gets a plan, except simple questions
//   "auto"    only tasks that look long: several actions or sites (the default)
//   "never"   no plans
// Background tasks get the same: the card waits in the Tasks drawer, and the job starts on Run.
//
// deps: { win, settings, saveSettings, send, llm, aiReady() → an AI is set up, runTask(prompt, { plan }), isShown(holder) → the sidebar shows that chat }
// Each tab's sidebar chat (electron/tab-chats.js) keeps its own plan (holder.plan); the sidebar's card follows the shown one.

export const MODES = ["always", "auto", "never"];
const MAX_STEPS = 12;
const PLAN_MS = 25_000; // how long "Planning…" may take before the task runs without a plan

const VERBS = /\b(find|search|look up|compare|book|buy|order|purchase|fill( in| out)?|send|email|message|reply|post|download|upload|sign (up|in)|log ?in|subscribe|add|remove|delete|create|make|write|draft|schedule|check|open|go to|visit|read|summari[sz]e|collect|gather|list|save|copy|paste|share|pay|apply|register|cancel|update|change|compile|extract|export|translate|reserve|rent|track)\b/gi;
const SEQUENCE = /\b(then|after that|afterwards|next|finally|and also|once (that'?s|it'?s) done|as well as|followed by)\b|;|\n\s*[-*\d]/gi;
const SITE = /\b[a-z0-9-]+\.(com|org|net|io|co|uk|de|fr|dev|app|ai|gov|edu)\b|\bhttps?:\/\//gi;
const QUESTION = /^(what|who|whom|whose|when|where|why|how|which|is|are|am|was|were|do|does|did|can|could|should|would|will|has|have|tell me|explain|define)\b/i;

/** A simple question: never planned, whatever the mode. */
export function isSimpleQuestion(text) {
  const t = String(text ?? "").trim();
  if (!t) return true;
  const verbs = new Set((t.match(VERBS) ?? []).map((v) => v.toLowerCase()));
  if (t.length < 25 && verbs.size === 0) return true;
  return QUESTION.test(t) && t.length < 140 && verbs.size <= 1 && !(t.match(SEQUENCE) ?? []).length;
}

/** Whether a request looks like a multi-step task ("Only for long tasks"). */
export function looksLong(text) {
  const t = String(text ?? "").trim();
  if (isSimpleQuestion(t)) return false;
  const verbs = new Set((t.match(VERBS) ?? []).map((v) => v.toLowerCase()));
  const seq = (t.match(SEQUENCE) ?? []).length;
  const sites = new Set((t.match(SITE) ?? []).map((s) => s.toLowerCase())).size;
  if (sites >= 2) return true;
  if (verbs.size >= 3) return true;
  if (verbs.size >= 2 && (seq >= 1 || t.length > 120)) return true;
  return seq >= 2;
}

/** Whether to plan this request in this mode (before any model call). */
export function wantsPlan(text, mode) {
  if (mode === "never") return false;
  if (mode === "always") return !isSimpleQuestion(text);
  return looksLong(text);
}

/** Steps from the UI or the model: trimmed strings, no blanks, at most MAX_STEPS. */
export function cleanSteps(steps) {
  if (!Array.isArray(steps)) return [];
  return steps.map((s) => String(typeof s === "object" && s ? s.text ?? "" : s ?? "").replace(/\s+/g, " ").replace(/^\s*\d+[.)]\s*/, "").trim().slice(0, 300))
    .filter(Boolean).slice(0, MAX_STEPS);
}

/** The task as the agent gets it, with the approved plan. */
export function withPlan(prompt, steps) {
  if (!steps?.length) return prompt;
  return `${prompt}\n\n<approved_plan>\nThe user reviewed and approved this plan. Follow it in order. After you finish each step, call plan_progress with its number (and a few words on what happened). If a step turns out to be impossible or unnecessary, say so, call plan_progress for it anyway, and carry on with the rest. Don't add big steps the user didn't approve; ask with ask_user instead.\n${steps.map((s, i) => `${i + 1}. ${s}`).join("\n")}\n</approved_plan>`;
}

const SYSTEM = `You write short plans for a browser agent (it can open sites, click, type, read pages, fill forms, and ask the user). Given the user's request, reply with JSON only: {"steps": ["…", "…"]}.
- 2 to 8 steps, each one short line starting with a verb, specific to the request (name the sites and things involved).
- Plan only what the user asked; no "confirm with the user" filler. Include a final step for reporting the result when it helps.
- If the request is a simple question or a single action, reply {"steps": []}.`;

/** The model's plan for a request: a list of steps, or [] when it doesn't need one. */
export async function makePlan(llm, text, { context = "", signal } = {}) {
  const reply = await llm({ system: SYSTEM, prompt: `${context ? `${context}\n\n` : ""}Request: ${text}`, maxTokens: 700, signal });
  const j = parseJson(reply);
  return cleanSteps(Array.isArray(j) ? j : j?.steps ?? j?.plan);
}

/** Progress state for one run's plan: [{ text, done, note }]. */
export function planState(steps) {
  return cleanSteps(steps).map((text) => ({ text, done: false, note: "" }));
}

/** What the plan_progress tool does with a plan's state; returns the text the agent gets back. */
export function markStep(plan, step, note = "") {
  if (!plan?.length) return "There's no approved plan for this task, so there's nothing to tick off.";
  const n = Math.round(Number(step));
  if (!(n >= 1 && n <= plan.length)) return `There's no step ${step}: the plan has steps 1 to ${plan.length}.`;
  plan[n - 1].done = true;
  if (note) plan[n - 1].note = String(note).slice(0, 200);
  const next = plan.findIndex((s) => !s.done);
  return next < 0 ? `Step ${n} done. That was the last step: wrap up and report.` : `Step ${n} done. Next: step ${next + 1}, ${plan[next].text}`;
}

export function setupPlans({ win, settings, saveSettings, send, llm, aiReady, runTask, isShown = () => true }) {
  const { ipcMain, Menu } = electron;
  const own = (e) => e.sender === win()?.webContents;
  const mode = () => (MODES.includes(settings.planMode) ? settings.planMode : "auto");

  // The UI asks before sending: { steps } to show the card, or { steps: null } to just run.
  ipcMain.handle("plan:make", async (e, { text, mode: override } = {}) => {
    if (!own(e)) return { steps: null };
    const m = MODES.includes(override) ? override : mode();
    // Not in "PC app" chat mode, where the sidebar's messages run in the app.
    if (!wantsPlan(text, m) || !aiReady() || settings.chatSource === "app") return { steps: null, mode: m };
    if (/^\s*(?:please\s+)?(?:teach|make|create|add|new|save)\b[^:]{0,24}\btrick\b/i.test(String(text))) return { steps: null, mode: m }; // a trick to draft, not a task (electron/tricks.js)
    try {
      // A plan is optional: an AI that's slow to write one shouldn't hold the task back
      // ("Planning…" spun forever on a stuck provider). Past this, the task just runs unplanned.
      const steps = await makePlan(llm, String(text), { signal: AbortSignal.timeout(PLAN_MS) });
      return { steps: steps.length >= (m === "always" ? 1 : 2) ? steps : null, mode: m };
    } catch (err) {
      return { steps: null, mode: m, error: err.message };
    }
  });
  ipcMain.handle("plan:mode", (e) => (own(e) ? mode() : "auto"));
  ipcMain.on("plan:run", (e, { text, steps } = {}) => {
    if (!own(e) || !String(text ?? "").trim()) return;
    const clean = cleanSteps(steps);
    runTask(String(text).trim(), { plan: clean.length ? clean : null });
  });
  // Right-click on the Plan chip: the default for every message.
  ipcMain.on("plan:menu", (e) => {
    if (!own(e)) return;
    const radio = (id, label) => ({ label, type: "radio", checked: mode() === id, click: () => { settings.planMode = id; saveSettings(); send("plan:mode", id); } });
    Menu.buildFromTemplate([{ label: "Show the plan before a task", enabled: false },
      radio("always", "Always"), radio("auto", "Only for long tasks"), radio("never", "Never")]).popup({ window: win() });
  });

  // The sidebar's plan card shows the plan of the chat it shows.
  const publish = (holder) => { if (isShown(holder)) send("plan:state", holder.plan ? { steps: holder.plan } : null); };
  return {
    /** runTask: the prompt the agent gets; the chat's (holder's) plan for plan_progress. */
    start(prompt, plan, holder = {}) {
      holder.plan = plan?.length ? planState(plan) : null;
      publish(holder);
      return withPlan(prompt, holder.plan?.map((s) => s.text));
    },
    /** createBrowserServer's plan host for a sidebar chat's tools (one set per chat, reused across its tasks). */
    hostFor: (holder) => ({ progress: (step, note) => { const r = markStep(holder.plan, step, note); publish(holder); return r; } }),
    /** The sidebar switched to this chat (another tab): its plan's progress, if it has one. */
    show: (holder) => publish(holder),
    /** A background job's plan: its state lives on the job (job.plan), shown in the Tasks drawer. */
    jobPlan: (steps) => { const s = planState(steps); return s.length ? s : null; },
    withPlan: (prompt, plan) => withPlan(prompt, plan.map((s) => s.text)),
    jobHost: (job) => ({ progress: (step, note) => markStep(job.plan, step, note) }),
  };
}
