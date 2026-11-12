// Tasks and skills: the task list, taught skills, recordings and tab clean-up.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { Notification, dialog, ipcMain } from "electron";
import { Jobs } from "./jobs.js";
import { Research } from "./research.js";
import { Duels } from "./duels.js";
import { MODELS } from "../src/runner.js";
import { Schedules } from "./schedules.js";
import { Watchers, describeCondition } from "./watchers.js";
import { parseJson } from "../src/llm.js";
import { describeSteps } from "../src/skills.js";
import fs from "node:fs";
import { S } from "./state.js";
import { INPUTS_SYSTEM, PARTITION, archiveApi, saveSettings, send, settings } from "./main.js";
import { authReady, currentAuth, llm, runJob } from "./agent-run.js";

// Everything the Tasks drawer shows, sent whenever any of it changes (at most every 150 ms).
export function sendTasks() {
  S.tasksTimer ??= setTimeout(() => {
    S.tasksTimer = null;
    send("tasks:state", { jobs: S.jobs.list(), schedules: S.schedules.list(), watchers: S.watchers.list() });
  }, 150);
}

// A Windows notification; clicking it brings the window forward and runs onClick.
export function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body: String(body ?? "").slice(0, 240), silent: false });
  n.on("click", () => { if (S.win) { if (S.win.isMinimized()) S.win.restore(); S.win.show(); S.win.focus(); } onClick?.(); });
  n.show();
}

export function setupTasks() {
  S.jobs = new Jobs({ dir: S.account.dir, tabs: S.tabs, run: runJob });
  S.research = new Research({ dir: S.account.dir, jobs: S.jobs, tabs: S.tabs, llm, store: S.store, send, partition: PARTITION, win: () => S.win, spaces: () => S.spaces, library: () => S.library });
  try { // agent duels (electron/duels.js); models: the AIs a side can be pinned to
    S.duels = new Duels({ dir: S.account.dir, jobs: S.jobs, tabs: S.tabs, llm, store: S.store, send, notify, win: () => S.win, library: () => S.library, permissions: () => S.permissions, openTab: (url) => S.tabs.create(url),
      models: () => [...(S.account.hasKey() || S.account.hasToken() ? MODELS.filter((m) => m.group === "latest").map((m) => ({ id: `claude:${m.id}`, label: `Claude ${m.label}`, auth: S.account.hasKey() ? "key" : "token", model: m.id })) : []),
        ...S.aiProviders.list().filter((p) => p.connected).map((p) => ({ id: p.id, label: `${p.short ?? p.label} · ${p.model}`, auth: p.id, model: p.model }))] });
  } catch (err) { console.warn("[duels] not available:", err?.message ?? err); }
  S.schedules = new Schedules({ dir: S.account.dir, jobs: S.jobs });
  S.watchers = new Watchers({ dir: S.account.dir, partition: PARTITION });
  S.jobs.on("change", sendTasks);
  S.schedules.on("change", sendTasks);
  S.watchers.on("change", sendTasks);
  const openTasks = () => send("tasks:open");
  S.jobs.on("attention", (job, kind) => {
    if (kind === "ask") notify(`Ghost-Prime needs an answer · ${job.title}`, job.pending?.question, openTasks);
    else if (kind === "approval") notify(`Approve? · ${job.title}`, job.pending?.action, openTasks);
    else if (kind === "done") notify(`Done · ${job.title}`, job.text || "Finished.", openTasks);
    else if (kind === "error") notify(`Couldn't finish · ${job.title}`, job.error, openTasks);
    send("tasks:attention", { id: job.id, kind });
  });
  S.watchers.on("triggered", (w) => {
    notify(`${w.label} ${describeCondition(w)}`, `Now: ${w.kind === "number" ? w.last.value : w.last.text.slice(0, 120)}`, () => { S.tabs.create(w.url); });
    send("tasks:attention", { id: w.id, kind: "watch" });
  });
  const own = (e) => e.sender === S.win?.webContents;
  ipcMain.on("tasks:get", (e) => { if (own(e)) sendTasks(); });
  ipcMain.on("jobs:start", (e, { prompt, plan } = {}) => {
    if (!own(e) || !String(prompt ?? "").trim()) return;
    if (!authReady(currentAuth())) { send("agent:event", { type: "setup", prompt }); return; }
    if (S.companions?.startFromPrompt(String(prompt))) return; // "@Iris …" with Background on
    S.jobs.start({ prompt: String(prompt).trim(), source: "sidebar", plan: plan ? S.plans.jobPlan(plan) : null });
  });
  ipcMain.on("jobs:stop", (e, id) => { if (own(e)) S.jobs.stop(id); });
  ipcMain.on("jobs:remove", (e, id) => { if (own(e)) S.jobs.remove(id); });
  ipcMain.on("jobs:answer", (e, { id, value } = {}) => { if (own(e)) S.jobs.answer(id, value); });
  ipcMain.on("jobs:open", (e, id) => { const j = S.jobs.jobs.find((x) => x.id === id); if (own(e) && j?.tabId) S.tabs.activate(j.tabId); });
  // A task's chat in its card (ui/app.js): the drawer watches the chats it has open and gets each one
  // as it changes (at most every 120 ms); the message box goes to jobs.message (answer, instead, note, follow-up).
  const watched = new Set(), chatTimers = new Map();
  const sendChat = (id) => { const chat = S.jobs.chat(id); if (chat) send("jobs:chat", { id, chat }); };
  S.jobs.on("chat", (job) => {
    if (!watched.has(job.id) || chatTimers.has(job.id)) return;
    chatTimers.set(job.id, setTimeout(() => { chatTimers.delete(job.id); sendChat(job.id); }, 120));
  });
  ipcMain.on("jobs:watch", (e, { id, on } = {}) => {
    if (!own(e) || typeof id !== "string") return;
    if (on) { watched.add(id); sendChat(id); } else watched.delete(id);
  });
  ipcMain.on("jobs:message", (e, { id, text } = {}) => { if (own(e)) S.jobs.message(id, text); });
  ipcMain.on("schedules:toggle", (e, { id, on } = {}) => { if (own(e)) S.schedules.setEnabled(id, on); });
  ipcMain.on("schedules:run", (e, id) => { if (own(e)) S.schedules.runNow(id); });
  ipcMain.on("schedules:remove", (e, id) => { if (own(e)) S.schedules.remove(id); });
  ipcMain.on("watchers:remove", (e, id) => { if (own(e)) S.watchers.remove(id); });
  ipcMain.on("watchers:check", (e, id) => { const w = S.watchers.find(id); if (own(e) && w) S.watchers.check(w); });
  ipcMain.on("watchers:open", (e, id) => { const w = S.watchers.find(id); if (own(e) && w) S.tabs.create(w.url); });
  ipcMain.on("archive:undo", (e, batch) => { if (own(e)) archiveApi.restore(S.tabArchive.batch(batch).map((i) => i.id)); });
  // The "This page is in …" bar.
  ipcMain.on("translate:accept", (e, { tabId } = {}) => { if (own(e)) S.pageTools.translate(S.tabs.tabs.get(tabId)?.wc); });
  ipcMain.on("translate:never", (e, { from } = {}) => {
    if (!own(e) || !/^[a-z]{2,3}$/.test(from ?? "")) return;
    settings.translateNever = [...new Set([...(settings.translateNever ?? []), from])];
    saveSettings();
  });
}

export async function suggestInputs(skill) {
  try {
    const out = parseJson(await llm({ system: INPUTS_SYSTEM, prompt: JSON.stringify({ name: skill.name, steps: skill.steps }), maxTokens: 3000 }));
    if (!Array.isArray(out.steps) || out.steps.length !== skill.steps.length || !Array.isArray(out.params)) return;
    const updated = S.skills.update(skill.id, { params: out.params, steps: out.steps, description: out.description });
    if (updated?.params.length) send("recorder:inputs", { name: updated.name, params: updated.params });
  } catch (err) { console.warn("[skills] inputs:", err.message); }
}

// Running a skill: one with inputs asks for them first (a small form in the sidebar).
export function runSkillFlow(skill) {
  if (skill.params?.length) { S.win?.webContents.focus(); send("skill:form", { name: skill.name, params: skill.params }); }
  else runSkill(skill);
}

export function runSkill(skill) {
  S.win?.webContents.focus();
  send("ui:ask", { text: `Run my skill "${skill.name}".`, run: true });
}

export function startRecording() {
  if (S.recorder.recording) return;
  S.recorder.start();
}

// Saves the recording as a skill. Tells the UI what happened either way.
export function saveRecording(name) {
  const steps = S.recorder.stop();
  const lines = describeSteps(steps ?? []);
  // Only where it started isn't a skill.
  if (lines.length < 2) { send("recorder:saved", { error: "Nothing was recorded, so there was nothing to save. Start again and do the task while it records." }); return; }
  try {
    const skill = S.skills.save({ name: String(name ?? "").trim() || `Skill from ${new Date().toLocaleDateString()}`, steps: lines, source: "shown" });
    send("recorder:saved", { id: skill.id, name: skill.name, steps: lines.filter((l) => !/^\s/.test(l)).length });
    if (authReady(currentAuth())) suggestInputs(skill);
  } catch (err) {
    send("recorder:saved", { error: err.message });
  }
}

// Smart tab cleanup: Ghost-Prime groups the tabs and archives the finished ones (archive_tabs).
export function cleanUpTabs() {
  S.win?.webContents.focus();
  send("ui:ask", { text: "Clean up my tabs: group them by task, archive the ones I'm done with (each with a one-line summary), and keep the ones I'm still using. Then tell me what you archived.", run: true });
}

// Share a skill as a file, or open one (ghost://skills).
export async function saveSkillFile(name, text) {
  const r = await dialog.showSaveDialog(S.win, { title: "Save skill", defaultPath: `${String(name).replace(/[\\/:*?"<>|]+/g, " ").trim() || "skill"}.ghostskill`,
    filters: [{ name: "Ghost-Prime skill", extensions: ["ghostskill"] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, text);
  return true;
}

export async function pickSkillFile() {
  const r = await dialog.showOpenDialog(S.win, { title: "Import a skill", properties: ["openFile"], filters: [{ name: "Ghost-Prime skill", extensions: ["ghostskill", "txt"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return fs.statSync(r.filePaths[0]).size > 2_000_000 ? null : fs.readFileSync(r.filePaths[0], "utf8");
}

// "Ask about all open tabs": the composer gets a start the user finishes.
export function askAboutTabs() {
  S.win?.webContents.focus();
  send("ui:ask", { text: "Using all my open tabs, ", prefill: true });
}
