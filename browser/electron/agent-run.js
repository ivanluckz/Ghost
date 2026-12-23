// Running the agent: tools for a task, one-off runs, jobs, background tasks and the LLM helpers.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { createBrowserServer } from "../src/tools.js";
import { typingDelay } from "../src/typing-speed.js";
import { BrowserSession } from "../src/browser.js";
import { fastModel, isAzure, isProvider } from "../src/providers.js";
import { FAST_MODE_MODEL, HAIKU_MODEL, TOP_MODEL, VISUAL_MODEL } from "../src/llm-stream.js";
import { randomUUID } from "node:crypto";
import { runGemini } from "../src/gemini-runner.js";
import { runOpenAI } from "../src/openai-runner.js";
import { claudeProblem, runAgent } from "../src/runner.js";
import { complete } from "../src/llm.js";
import { streamSee } from "../src/llm-stream.js";
import { completeSee } from "../src/llm-vision.js";
import fs from "node:fs";
import { S } from "./state.js";
import { AGENT_IDLE_MS, NEW_TAB_URL, agentMemory, aiLabel, claudeAuth, currentModel, envFor, modelInfo, pending, portFile, providerConvs, saveSettings, send, settings, status, tasksApi } from "./main.js";
import { refreshIsland, stepText } from "./island.js";
import { autoLine, modeApproval, modeGate, modeNote } from "./agent-mode.js";
import { MAX_RUNS } from "./tab-chats.js";
import { notify } from "./tasks-flow.js";

// The browser tools for one set of tabs: a sidebar chat's (tabsFor, bound to its tab) or a background job's.
export function toolsFor(session, tabsAdapter, { askUser, requestApproval, control: ctl = null, plan = null, onInjection = null, job = null, gate = null, stopped = () => false, source = null, holder = null }) { // stopped: the run was stopped (the type tool ends mid-text) // gate: a stricter permission gate (PLAN mode's, a mini app's) // holder: the sidebar chat these tools are for (electron/tab-chats.js)
  const src = source ?? (job ? "background task" : "sidebar");
  return Object.assign(createBrowserServer(session, {
    tabs: tabsAdapter, control: ctl, askUser, requestApproval, onInjection, // onInjection: a page tried to instruct the AI (src/untrusted.js)
    memory: S.memory, siteNotes: job?.meta?.app ? null : S.siteNotes, skills: S.skills, plan, // the user's notes on a site aren't for an app's task
    typingDelay: (url) => typingDelay(settings.typing, url), stopped,
    permissions: gate ?? S.permissions?.gate({ source: src }),
    tasks: tasksApi,
    connectorTools: S.builds?.connectorTools ?? null, // find_connector, propose_connector, list_connectors (electron/ghost-builds.js)
    research: { start: ({ question }) => S.research?.startText(question, "agent") ?? "Research isn't available yet." }, // start_research
    pause: holder ? (o) => pauseRun(o, holder) : null, // pause_for: a countdown card in this chat (background tasks just sleep)
    history: { search: (q, o) => S.historyIndex.search(q, o) },
    creations: { boost: (o) => S.boosts.fromAgent(o), app: (o) => S.miniApps.fromAgent(o), show: (o) => S.showme?.fromAgent(o) ?? "Show me isn't ready yet.",
      buddy: (o) => S.ghostBuddy?.fromAgent(o) ?? "The ghost buddy isn't available." }, // show_visual: electron/showme.js · buddy_animate: electron/ghost-buddy.js
    library: S.library?.toolApi(job, holder) ?? null, // save_to_library; job: the background task these tools are for (null: a sidebar chat, holder)
    vault: {
      logins: (url) => (S.vault.locked ? null : S.vault.forUrl(url).map(({ id, username, origin, exact }) => ({ id, username, origin, exact }))),
      // Only into this run's tab, and only while it is still on a site this login belongs to.
      fill: (id, url) => {
        const wc = S.tabs.tabs.get(tabsAdapter.activeId())?.wc;
        const login = wc && !S.vault.locked && S.vault.forUrl(wc.getURL()).find((l) => l.id === id);
        if (!login || wc.getURL() !== url) return false;
        wc.send("vault:fill", { username: login.username, password: login.password });
        return true;
      },
    },
  }), { connectorApproval: requestApproval, connectorSource: src }); // for connector calls (runOnce)
}

export function releaseBrowserSoon() {
  clearTimeout(S.browserIdle);
  S.browserIdle = setTimeout(() => {
    if (!S.browser || anyRunning() || S.mcpBusy || S.jobs?.running.length) return releaseBrowserSoon();
    const b = S.browser;
    S.browser = null;
    for (const slot of S.tabChats?.slots.values() ?? []) { slot.tools = null; slot.session = null; }
    S.tabs.off("event", S.toAgent);
    S.downloads.off("event", S.toAgent);
    b.cdp?.close().catch(() => {});
  }, AGENT_IDLE_MS);
}

// The tabs an outside MCP client works with: the one you're looking at. It can't switch to or close a
// tab whose sidebar chat is running (electron/mcp-setup.js refuses calls while the active tab's is).
export const mcpTabs = {
  activeId: () => S.tabs.activeId,
  // readable: what read_tabs reads by default (web pages, not the new-tab page or ghost:// pages).
  list: () => S.tabs.list().map((t) => ({ ...t, active: t.id === S.tabs.activeId, readable: /^(https?|file):/.test(t.url) && !t.url.startsWith(NEW_TAB_URL) })),
  create: (url) => S.tabs.create(url),
  activate: (id) => { if (S.tabChats?.busy(id)) throw new Error("Ghost-Prime's own agent is working in that tab."); S.tabs.activate(id); },
  close: (id) => { if (S.tabChats?.busy(id)) throw new Error("Ghost-Prime's own agent is working in that tab."); S.tabs.close(id); },
};

let attaching = null; // two runs starting at once share one attachment
export async function ensureBrowser() {
  clearTimeout(S.browserIdle);
  if (S.browser) return;
  attaching ??= (async () => {
    const b = await BrowserSession.attach({ cdpUrl: await waitForCdpPort(), tabs: mcpTabs });
    // Dialogs are accepted for the agent in the tabs it is working in (a sidebar chat's run that isn't
    // paused, a background job's); anywhere else they reach you.
    b.handleDialogs = (page) => {
      const ids = new Set([...(S.tabChats?.running() ?? []).filter((s) => !s.control.paused).map((s) => s.tabId), ...S.jobs.running.map((j) => j.tabId)]);
      return [...b.tabPages].some(([id, p]) => p === page && ids.has(id));
    };
    // New tabs and downloads, told to the run in the tab you're looking at.
    S.toAgent = (e) => { const s = S.tabChats?.shown(); if (s?.abortController) s.session?.events.push(e); };
    S.tabs.on("event", S.toAgent);
    S.downloads.on("event", S.toAgent);
    S.browser = b;
  })().finally(() => { attaching = null; });
  await attaching;
}

// ---------- Sidebar chats, one per tab (electron/tab-chats.js) ----------

export const anyRunning = () => !!S.tabChats?.running().length;
/** The active tab's chat (the one the sidebar shows). */
export const shownChat = () => S.tabChats?.shown() ?? null;

// A chat's tabs: "active" is always its own tab, so its run acts there and nowhere else. Opening a tab
// (or switching to a free one) takes the chat along; in the tab you're looking at, that tab comes to the
// front as before, while a run in a background tab opens its tabs in the background. It can't switch to
// or close a tab where another chat is working.
function tabsFor(slot) {
  if (slot.adapter) return slot.adapter;
  const tc = S.tabChats;
  const front = () => S.tabs.activeId === slot.tabId;
  const moved = () => { syncTabChats(); status(); };
  slot.adapter = {
    activeId: () => slot.tabId,
    list: () => S.tabs.list().map((t) => ({ ...t, active: t.id === slot.tabId, readable: /^(https?|file):/.test(t.url) && !t.url.startsWith(NEW_TAB_URL) })),
    create: (url) => {
      let id;
      tc.hold++;
      try { id = S.tabs.create(url, { activate: front() }); tc.move(slot, id); } finally { tc.hold--; }
      moved();
      return id;
    },
    activate: (id) => {
      if (!S.tabs.tabs.has(id) || id === slot.tabId) return;
      const fg = front();
      tc.hold++;
      try {
        if (!tc.move(slot, id)) throw new Error("That tab has its own Ghost-Prime chat. Keep working in this tab, or open a new one.");
        if (fg) S.tabs.activate(id);
      } finally { tc.hold--; }
      moved();
    },
    close: (id) => {
      if (id !== slot.tabId) {
        if (tc.busy(id)) throw new Error("Another Ghost-Prime chat is working in that tab, so it stays open.");
        return S.tabs.close(id);
      }
      // Its own tab: in front, the run carries on in the tab that comes up (when that one is free);
      // in the background, closing it ends the run like any closed tab.
      const fg = front();
      tc.hold++;
      try { S.tabs.close(id); if (fg && S.tabs.activeId) tc.move(slot, S.tabs.activeId); } finally { tc.hold--; }
      moved();
    },
  };
  return slot.adapter;
}

// A chat's browser tools: its own CDP session and tab, its own approvals, plan and pause.
function slotTools(slot) {
  if (slot.tools && slot.session?.cdp === S.browser.cdp) return slot.tools;
  const tabs = tabsFor(slot);
  slot.session = S.browser.withTabs(tabs);
  const pageUrl = () => { const wc = S.tabs?.tabs.get(slot.tabId)?.wc; return wc && !wc.isDestroyed() ? wc.getURL() : ""; }; // for per-site modes
  slot.tools = toolsFor(slot.session, tabs, {
    source: "sidebar", holder: slot,
    stopped: () => slot.abortController?.signal.aborted ?? true, // no run means nothing should still be typing
    control: slot.control, plan: S.plans?.hostFor(slot) ?? null,
    askUser: (question) => askUI("ask", { question }, slot),
    // PLAN / AUTO / FULL (electron/agent-mode.js): FULL answers routine approvals itself and says so in the sidebar.
    requestApproval: modeApproval((req) => askUI("approval", req, slot).then(Boolean), (req) => agentEvent(autoLine(req), slot), pageUrl),
    gate: modeGate(S.permissions?.gate({ source: "sidebar" }), pageUrl), // PLAN refuses anything that changes things
    onInjection: (i) => agentEvent({ type: "injection", ...i }, slot), // the sidebar's "instructions aimed at AI" warning
  });
  return slot.tools;
}

/**
 * Keeps the sidebar on the active tab's chat (S.tabs "change"): redraws it when the active tab changes,
 * and ends the chats of closed tabs. Closing a tab stops its run (as Stop would; the chat stays in
 * the history). The first time (startup) an empty chat isn't redrawn, so nothing changes for one tab.
 */
export function syncTabChats() {
  const tc = S.tabChats;
  if (!tc || tc.hold || !S.tabs) return;
  for (const slot of [...tc.slots.values()]) {
    if (S.tabs.tabs.has(slot.tabId)) continue;
    if (tc.slots.get(slot.tabId) === slot) tc.slots.delete(slot.tabId);
    if (slot.abortController || slot.queued) stopTask(slot);
    S.chats.save(true, slot);
  }
  const shown = tc.shown();
  if (!shown || shown.id === tc.shownId) return;
  const first = tc.shownId === null;
  tc.shownId = shown.id;
  S.chats.holder = shown;
  if (shown.attention === "done") shown.attention = null;
  if (!first || shown.chat?.events.length) showChat(shown);
  status();
}

/** Draws a chat in the sidebar as it stands: its log, its open cards still answerable, its plan. */
export function showChat(slot) {
  const chat = slot.chat;
  send("chat:load", { id: chat?.id ?? null, title: chat?.title ?? "", events: chat?.events ?? [], live: true,
    running: !!slot.abortController, queued: !!slot.queued, pending: [...slot.pending.keys()], resumable: true });
  S.plans?.show(slot);
}

// Starts queued chats while there is room (MAX_RUNS).
function pumpRuns() {
  for (const s of S.tabChats?.queued() ?? []) {
    if (S.tabChats.running().length >= MAX_RUNS) return;
    const q = s.queued;
    s.queued = null;
    s.abortController = new AbortController();
    q.go(true);
  }
}

/** Which chat a CLI or voice request's events go back to: its run, else the one the sidebar shows. */
const eventTarget = (via) => S.tabChats?.running().find((s) => s.via === via) ?? shownChat();

/** After an auth or account change: conversations can't continue on the new one. */
export function resetSessions({ newChat = false } = {}) {
  for (const s of S.tabChats?.slots.values() ?? []) if (!s.abortController && !s.queued) s.sessionId = undefined;
  const sh = shownChat();
  if (newChat && sh && !sh.abortController && !sh.queued) S.chats.startNew(sh);
}

// The tools an outside MCP client (Claude Code, Claude Desktop: electron/mcp-server.js) gets: the web-driving
// ones only. Not the agent's own housekeeping (memory, the password vault, boosts...),
// not upload_file or drop_file (they read files off this computer), not ask_user/request_approval (the client has its own).
export const MCP_TOOLS = ["navigate", "history", "snapshot", "screenshot", "get_text", "read_article", "click", "type", "press_key", "hover",
  "select_option", "select_text", "scroll", "drag", "wait", "evaluate", "tabs", "read_tabs"];
let mcpSet = null;
// The browser connection the MCP tools act through, looked up when a tool runs: so the tool list (what an MCP client
// asks for first, and on connecting) is ready at once, without attaching to every tab over CDP, which can take
// tens of seconds on a busy machine and made clients give up. Attaching happens on the first tool call.
const liveSession = new Proxy({}, {
  get: (_t, k) => { const b = S.browser; const v = b?.[k]; return typeof v === "function" ? v.bind(b) : v; },
  has: (_t, k) => !!S.browser && k in S.browser,
});
export async function mcpTools() {
  if (!mcpSet) {
    const set = toolsFor(liveSession, mcpTabs, {
      source: "Claude (MCP)", stopped: () => false, control: null, plan: null,
      askUser: (question) => askUI("ask", { question }),
      requestApproval: (req) => askUI("approval", req).then(Boolean), // the same card the sidebar shows
      onInjection: (i) => agentEvent({ type: "injection", ...i }),
      gate: S.permissions?.gate({ source: "Claude (MCP)" }), // the user's per-site rules (ghost://permissions)
    });
    set.newTask();
    // Attach (if it isn't yet) when a tool runs, and count calls in flight so the idle release (releaseBrowserSoon)
    // never drops the attachment mid-call, e.g. while the user is deciding on an approval.
    const counted = (t) => ({ ...t, handler: async (a, e) => {
      S.mcpBusy++;
      try { await ensureBrowser(); return await t.handler(a, e); } finally { S.mcpBusy--; releaseBrowserSoon(); }
    } });
    mcpSet = { tools: MCP_TOOLS.map((n) => set.tools.find((t) => t.name === n)).filter(Boolean).map(counted) };
  }
  return mcpSet.tools;
}

// pinned: the AI a fallback runs on (runTask) · model: a Claude model for this run only (hard tasks: Fable 5.2) · taint: what a run before this one had read
// alone: a mini app's task, which gets neither the user's memory (GHOST.md) nor their connectors
export async function runOnce({ prompt, sid, tools: t, abortController: ac, onEvent, auth: pinned = null, model = null, taint = null, alone = false }) {
  const own = !!pinned && authReady(pinned);
  const auth = own ? pinned : currentAuth();
  t.newTask({ prompt, taint }); // a prompt quoting a selected passage, a page or an email starts the run tainted
  const memory = alone ? null : agentMemory();
  if (isProvider(auth)) {
    // Gemini, OpenAI, OpenRouter, Groq…: same tools and events, our own loop.
    const rt = S.aiProviders.runtime(auth);
    if (!providerConvs.has(sid) || !sid.startsWith(`mem:${auth}:`)) sid = `mem:${auth}:${randomUUID()}`; // each AI keeps its own: another one couldn't read it
    const history = providerConvs.get(sid) ?? [];
    providerConvs.set(sid, history);
    const run = rt.kind === "gemini" ? runGemini : runOpenAI;
    await run({ prompt, history, tools: t.tools, abortController: ac, onEvent, memory,
      id: rt.id, key: rt.key, base: rt.base, model: rt.model, label: rt.label, headers: rt.headers, vision: rt.vision, extraBody: rt.extraBody });
    return sid;
  }
  if (sid?.startsWith("mem:")) sid = undefined; // a provider's conversation can't continue on Claude
  await S.connectors?.prepare().catch(() => {}); // signed-in connectors' tokens, refreshed if they're about to run out
  return runAgent({
    prompt, sessionId: sid, server: t.server, toolNames: t.toolNames, abortController: ac,
    model: model ?? currentModel(),
    onEvent: (e) => {
      // Turn API failures into something actionable instead of a chat message.
      if (e.type === "api_error") {
        onEvent({ type: "error", message: claudeProblem(e, auth) });
        return;
      }
      onEvent(e);
    },
    env: envFor(auth),
    requireAuth: auth === "login" ? null : auth,
    memory,
    // The user's MCP servers (ghost://connectors); their calls wait for this run's approval card.
    connectors: alone ? null : S.connectors?.forRun({ requestApproval: t.connectorApproval ?? (async () => false), source: t.connectorSource,
      record: (entry) => S.permissions?.record(entry) }) ?? null,
  });
}

// A request from the sidebar: runs in the active tab's chat (tabId: another tab's), at the same time as
// chats in other tabs, up to MAX_RUNS; past that it waits, shown as queued. Resolves when it has ended.
export async function runTask(prompt, { plan = null, hint = "", tabId = null, via = null } = {}) { // plan: the steps the user approved (electron/plans.js); hint: told to the AI only (voice requests, electron/voice-input.js); via: "cli" | "voice"
  const slot = tabId != null ? S.tabChats?.of(tabId, true) : shownChat();
  if (!slot || slot.abortController || slot.queued) return; // this tab's chat is already busy
  const sl = S.slash?.fromPrompt(prompt); // "/research …", "/flash" (electron/slash.js): done, or the request it stands for
  if (sl === true) return;
  if (typeof sl === "string" && sl.trim()) prompt = sl;
  if (S.everyday?.fromPrompt(prompt)) return; // a trick's phrase, "teach a trick: …" (electron/tricks.js); tricks need no AI
  // Runs on its own API key or login token (isolated), or your Claude Code login if you chose it.
  const auth = currentAuth();
  if (!authReady(auth)) {
    send("agent:event", { type: "setup", prompt });
    return;
  }
  if (S.research?.fromPrompt(prompt)) return; // "Research <question>" starts a report (electron/research.js)
  slot.via = via;
  slot.attention = null;
  S.chats.record({ type: "user", text: prompt }, slot);
  if (plan?.length) S.chats.record({ type: "plan-run", steps: plan }, slot); // redrawn as the running plan card when you come back to the tab (ui/fx-plan.js)
  if (S.tabChats.running().length >= MAX_RUNS) {
    // Full: it waits for a run in another tab to end (pumpRuns), or for Stop.
    const go = await new Promise((resolve) => {
      slot.queued = { at: Date.now(), go: resolve };
      agentEvent({ type: "queued", max: MAX_RUNS }, slot);
      status();
    });
    if (!go) return null;
  } else slot.abortController = new AbortController();
  const ac = slot.abortController;
  const onEvent = (e) => agentEvent(e, slot);
  companion("working");
  status();
  try {
    await ensureBrowser();
    const tools = slotTools(slot);
    const note = modeNote(S.tabs?.tabs.get(slot.tabId)?.wc?.getURL?.() ?? ""); // PLAN or FULL (the tab's site may have its own), told to the AI (electron/agent-mode.js)
    const first = (note ? `${note}\n\n` : "") + (hint ? `${hint}\n\n` : "") + (S.plans ? S.plans.start(prompt, plan, slot) : prompt);
    // The chosen AI first; if it fails and fallback is on (settings.fallback), the next connected
    // one picks the task up from where the browser is, told what was already done.
    // null = the AI picked as usual (runOnce).
    // Hard tasks (settings.hardTasksFable): when the task fails on Claude, it's tried once more on Fable 5.2, the
    // most capable model, before any other AI. { escalate: true } in the chain is that step.
    const escalate = settings.hardTasksFable === true && !isProvider(auth) && currentModel() !== TOP_MODEL;
    const chain = [null, ...(escalate ? [{ escalate: true }] : []), ...fallbackChain(auth)];
    const steps = [];
    for (let i = 0; i < chain.length; i++) {
      const step = chain[i];
      const who = step?.escalate ? auth : step ?? auth;
      let failure = null;
      const last = i === chain.length - 1;
      const tap = (e) => {
        if (e.type === "tool_start") steps.push(`${e.name} ${JSON.stringify(e.input ?? {}).slice(0, 160)}`);
        if (e.type === "error" && !last) { failure ??= e.message; return; } // held: the next AI may take over
        if (e.type === "result" && failure) return; // not a finish
        if (e.type === "result" && e.subtype !== "stopped") S.usage?.add(who, aiLabel(who), who === "azure" ? {} : e); // the monthly usage meter (Azure's tokens are counted request by request)
        onEvent(e);
      };
      try {
        // This tab's conversation continues (its own session id); other tabs' chats have their own.
        const sid = await runOnce({ prompt: i ? continuePrompt(first, steps) : first, sid: i ? undefined : slot.sessionId,
          tools, abortController: ac, onEvent: tap, auth: step?.escalate ? null : step, model: step?.escalate ? TOP_MODEL : null, taint: i ? tools.taint() : null }); // the next AI goes on where this one was
        if (!failure && i === 0) { slot.sessionId = sid; S.chats.setSession(slot.sessionId, auth, slot); }
      } catch (err) {
        if (ac.signal.aborted) break;
        // What a content filter blocked isn't handed to another AI, and without internet no other one answers either.
        if (last || err.kind === "filter" || err.kind === "offline") throw err;
        failure = err.message;
      }
      if (!failure || ac.signal.aborted) break;
      const next = chain[i + 1];
      onEvent({ type: "fallback", from: aiLabel(who), to: next?.escalate ? "Claude Fable 5.2 (most capable)" : aiLabel(next), reason: failure });
    }
  } catch (err) {
    onEvent({ type: "error", message: err.message });
  } finally {
    slot.abortController = null;
    slot.control.resume();
    // Finished while you were in another tab: a dot on its tab until you look.
    if (!S.tabChats.isShown(slot) && S.tabChats.slots.get(slot.tabId) === slot && !slot.pending.size) slot.attention = "done";
    status();
    releaseBrowserSoon();
    pumpRuns();
  }
  return null;
}

// Which AIs a task may fall back to, in order: the user's own order if they set one, else
// Claude (if set up) and then every connected provider. At most three. Azure only when that
// order names it: it is billed, so it never steps in unasked.
export function fallbackChain(auth) {
  if (!settings.fallback) return [];
  const claude = claudeAuth();
  const all = [...(claude ? [claude] : []), ...S.aiProviders.list().filter((p) => p.connected).map((p) => p.id)];
  const order = (settings.fallbackOrder ?? []).map((id) => (id === "claude" ? claude : id)).filter((id) => all.includes(id));
  const chain = [...new Set([...order, ...all.filter((id) => id !== "azure")])].filter((id) => id && id !== auth && authReady(id));
  return chain.slice(0, 3);
}

// What a fallback is asked: the original request, and what the AI before it already did.
export function continuePrompt(prompt, steps) {
  const done = steps.length ? `It had already done these steps (most recent last):\n${steps.slice(-25).map((x, i) => `${i + 1}. ${x}`).join("\n")}` : "It hadn't taken any steps yet.";
  return `${prompt}\n\n(Another AI started this request and stopped because of an error. ${done}\nThe browser is as it left it: take a snapshot to see where things stand, don't repeat steps that are already done, and finish the request. Anything that needed approval still needs it.)`;
}

// A background job (electron/jobs.js): its own tab and tools, a fresh conversation.
export async function runJob(job, { tabs: jobTabs, abortController: ac, askUser, requestApproval, onEvent }) {
  if (!authReady(currentAuth())) throw new Error("Ghost-Prime isn't connected to an AI yet: set it up under Memory & account (app menu).");
  if (job.kind === "research") return S.research.run(job, { tabs: jobTabs, abortController: ac, onEvent }); // no agent loop: electron/research.js
  // A mini app's task (electron/app-agent.js): approvals name the app, irreversible steps always ask, only its declared sites.
  const fromApp = job.meta?.app ? S.miniApps?.agent?.guard(job, { requestApproval, onEvent, abortController: ac }) : null;
  if (job.meta?.app && !fromApp) throw new Error("Apps can't run the agent right now.");
  if (fromApp) { ({ requestApproval, onEvent } = fromApp); jobTabs = fromApp.tabs(jobTabs); }
  await ensureBrowser();
  const session = S.browser.withTabs(jobTabs);
  await runOnce({ prompt: fromApp ? fromApp.prompt : job.plan?.length ? S.plans.withPlan(job.prompt, job.plan) : job.prompt, sid: undefined, taint: job.taint, alone: !!fromApp,
    tools: toolsFor(session, jobTabs, { askUser, requestApproval, job, stopped: () => ac.signal.aborted, gate: fromApp?.gate, plan: job.plan?.length ? S.plans.jobHost(job) : null, onInjection: (i) => onEvent({ type: "injection", ...i }) }), abortController: ac, onEvent });
}

// One-shot completions for small jobs (summaries, a skill's inputs), on the AI that's set up.
export async function llm({ system, prompt, maxTokens, signal }) {
  const auth = currentAuth();
  if (!authReady(auth)) throw new Error("Connect Ghost-Prime to an AI first (Memory & account in the app menu).");
  if (isProvider(auth)) return complete({ system, prompt, maxTokens, signal, provider: S.aiProviders.runtime(auth) });
  return complete({ system, prompt, maxTokens, signal, auth, apiKey: auth === "key" ? S.account.getKey() : null, env: envFor(auth) });
}

// The same, also given an image (Show me's screenshot) when the AI can take one (src/llm-vision.js). → { text, saw }
// Streaming, for Ghost Render (Show me's visuals, src/llm-stream.js), on the "visual model" (settings.visualModel):
// auto = Claude Opus 5.5 at low effort, normal speed (good visuals, quick; Haiku if Opus fails), the provider's
// quick model otherwise · haiku = Claude Haiku 5.5 (cheapest, fastest) ·
// fast = Opus 5.5 in Claude's fast mode (opt-in: it uses paid usage credits) · main = the agent's model.
// → { text, saw, firstTokenMs, ms }
/** The Claude model for Show me's visuals: { model, fast?, fallback? } (src/llm-stream.js streamSee). */
export const visualClaude = () => settings.visualModel === "fast" ? { model: FAST_MODE_MODEL, fast: true, fallback: HAIKU_MODEL }
  : settings.visualModel === "fable" ? { model: TOP_MODEL, fast: true, fallback: VISUAL_MODEL } // Fable 5.2, fast when it can; Opus 5.5 if Fable fails
  : settings.visualModel === "main" ? { model: currentModel() }
  : settings.visualModel === "haiku" ? { model: HAIKU_MODEL }
  : { model: VISUAL_MODEL, fallback: HAIKU_MODEL };
export async function llmStream(opts) {
  const auth = currentAuth();
  if (!authReady(auth)) throw new Error("Connect Ghost-Prime to an AI first (Memory & account in the app menu).");
  // auto on Gemini/OpenRouter: a fast Flash (or Haiku) from the provider's list (src/providers.js fastModel); GP_VISUAL_MODEL or settings.visualModelId override it.
  // Azure only knows the names of its own deployments, so there it stays the chosen one.
  if (isProvider(auth)) { const rt = S.aiProviders.runtime(auth); if (settings.visualModel !== "main" && !isAzure(rt)) rt.model = process.env.GP_VISUAL_MODEL || settings.visualModelId || fastModel(auth, S.aiProviders.models(auth), rt.model); return streamSee({ ...opts, provider: rt }); }
  return streamSee({ ...opts, auth, apiKey: auth === "key" ? S.account.getKey() : null, env: envFor(auth), ...visualClaude() });
}

export async function llmSee(opts) {
  const auth = currentAuth();
  if (!authReady(auth)) return { text: await llm(opts), saw: false };
  if (isProvider(auth)) return completeSee({ ...opts, provider: S.aiProviders.runtime(auth) });
  return completeSee({ ...opts, auth, apiKey: auth === "key" ? S.account.getKey() : null, env: envFor(auth) });
}

export async function waitForCdpPort() {
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(portFile)) {
      const port = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
      if (port) return `http://127.0.0.1:${port}`;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Remote debugging port did not open");
}

// A conversation event: saved to its tab's chat (slot; the shown one when not given) and, when that is
// the chat the sidebar shows, drawn there. The ghost buddy reacts to the shown chat's run; the CLI and
// voice get the events of the run they started (eventTarget).
export function agentEvent(e, slot = shownChat()) {
  const shown = !slot || S.tabChats.isShown(slot);
  if (e.type === "tool_start" && slot) { slot.lastStep = stepText(e.name, e.input); if (shown) S.lastStep = slot.lastStep; }
  if (shown) S.ghostBuddy?.event(e);
  if (!slot || slot === eventTarget("voice")) S.voiceInput?.agentEvent(e); // a spoken request's answer, to be read out (electron/voice-input.js)
  if (!slot || slot === eventTarget("cli")) S.cliServer?.agentEvent(e); // the ghost CLI that asked, or is attached (electron/cli-server.js)
  if (slot?.via === "discord") S.discordBot?.agentEvent(e, slot); // a task sent from Discord: its reply, approvals and questions go there (electron/discord-bot.js)
  if (slot) S.chats.record(e, slot); else S.chats.record(e);
  // Where the agent is: the chat remembers its tab's page after each step and at the end (chat history: continue there).
  if (slot && (e.type === "tool_end" || e.type === "result")) { const wc = S.tabs?.tabs.get(slot.tabId)?.wc; if (wc && !wc.isDestroyed()) S.chats.setPage({ url: wc.getURL(), title: wc.getTitle() }, slot); }
  if (shown) send("agent:event", e);
  refreshIsland();
  if (shown && e.type === "result" && e.subtype === "success") companion("done");
  if (shown && e.type === "error") companion("oops");
}

// The ghost companion on open new-tab pages (ui/nt-companion.js): working, done, oops, download.
export function companion(kind, info = {}) {
  for (const t of S.tabs?.tabs.values() ?? []) {
    if (t.asleep || t.wc.isDestroyed() || !t.wc.getURL().startsWith(NEW_TAB_URL)) continue;
    t.wc.executeJavaScript(`window.gpCompanion?.react(${JSON.stringify(kind)}, ${JSON.stringify(info)})`).catch(() => {});
  }
}

// A question or approval card in a chat (the shown one when not given: MCP calls, the ghost's offers).
// One for a tab you aren't looking at waits there: the tab gets a "needs you" dot, the island says so,
// and with the window in the background a notification goes up.
export function askUI(kind, payload, slot = shownChat()) {
  const id = `q${++S.seq}`;
  const answer = new Promise((resolve) => pending.set(id, { resolve, kind, slot }));
  slot?.pending.set(id, kind);
  agentEvent({ type: kind, id, ...payload }, slot);
  if (slot && !S.tabChats.isShown(slot)) {
    slot.attention = kind;
    if (!S.win?.isFocused()) {
      const title = S.tabs.tabs.get(slot.tabId)?.title || "another tab";
      notify(kind === "approval" ? "Ghost-Prime needs your approval" : "Ghost-Prime has a question", `${title}: ${String(kind === "approval" ? payload.action ?? "" : payload.question ?? "")}`,
        () => { if (S.tabs.tabs.has(slot.tabId)) S.tabs.activate(slot.tabId); send("fx:open-sidebar"); });
    }
  }
  status();
  return answer;
}

/**
 * The agent pausing itself ("wait 4 minutes, then carry on"): a card with a countdown in its tab's chat.
 * Continue now ends it early ("skip"), Stop ends it with the run (stopTask resolves every pending card).
 * → "done" | "skip" | "The user stopped the task."
 */
export function pauseRun({ ms, reason = "", then = "" }, slot) {
  const id = `q${++S.seq}`, until = Date.now() + ms;
  const answer = new Promise((resolve) => pending.set(id, { resolve, kind: "timer", slot }));
  agentEvent({ type: "timer", id, until, ms, reason: String(reason).slice(0, 200), then: String(then).slice(0, 200) }, slot);
  const t = setTimeout(() => resolvePending(id, "done"), ms);
  status();
  return answer.finally(() => clearTimeout(t));
}

export function resolvePending(id, value) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  const slot = p.slot ?? null;
  slot?.pending.delete(id);
  if (slot && !slot.pending.size && (slot.attention === "approval" || slot.attention === "ask")) slot.attention = null;
  p.resolve(value);
  // Never save what was typed into a question card (it may be a password or code).
  const saved = { type: "answered", id, value: typeof value === "boolean" || p.kind === "timer" ? value : "••••••" };
  if (slot) S.chats.record(saved, slot); else S.chats.record(saved);
  if (!slot || S.tabChats.isShown(slot)) send("agent:event", { type: "answered", id, value });
  status();
}

// Stop: the shown chat's run (or a given tab's chat). A queued one is taken out of the queue.
export function stopTask(slot = shownChat()) {
  if (!slot) return;
  if (slot.queued) {
    const q = slot.queued;
    slot.queued = null;
    agentEvent({ type: "queued-cancelled" }, slot);
    q.go(false);
    status();
    return;
  }
  if (!slot.abortController) return;
  slot.abortController.abort();
  slot.control.resume();
  for (const [id, p] of pending) if (p.slot === slot) resolvePending(id, p.kind === "approval" ? false : "The user stopped the task.");
}

/** Every chat's run (the window closing, a restart for an update). */
export function stopAll() {
  for (const s of [...(S.tabChats?.slots.values() ?? [])]) stopTask(s);
}

export function switchAuth(mode) {
  if (!mode || mode === currentAuth()) return;
  setAgentAuth(mode);
  send("agent:event", { type: "provider-switched", label: modelInfo().label });
}

export function setAgentAuth(mode) {
  const changed = settings.agentAuth !== mode;
  settings.agentAuth = mode;
  if (["key", "token", "login"].includes(mode)) settings.lastClaudeAuth = mode;
  saveSettings();
  // Sessions belong to the account: switching starts a new conversation (in every tab's chat that isn't running).
  if (changed) resetSessions({ newChat: true });
  send("agent:model", modelInfo());
}

// The sidebar's setup card: check and save Ghost-Prime's own key, then run the waiting prompt.
export function currentAuth() {
  // A saved choice that's no longer a provider (the removed local "ollama" one) goes back to the last Claude mode.
  const a = settings.agentAuth;
  const stale = a != null && !["key", "token", "login"].includes(a) && !isProvider(a);
  return (stale ? settings.lastClaudeAuth : a) ?? (S.account.hasKey() ? "key" : S.account.hasToken() ? "token" : null);
}

// Whether a task can run on this mode right now (its key or token is still there).
export function authReady(auth) {
  if (auth === "key") return S.account.hasKey();
  if (auth === "token") return S.account.hasToken();
  if (auth === "login") return true;
  return isProvider(auth) && S.aiProviders.connected(auth);
}
