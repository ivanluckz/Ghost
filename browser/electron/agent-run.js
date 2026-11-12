// Running the agent: tools for a task, one-off runs, jobs, background tasks and the LLM helpers.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { createBrowserServer } from "../src/tools.js";
import { typingDelay } from "../src/typing-speed.js";
import { BrowserSession } from "../src/browser.js";
import { LOCAL_ID, privateAuth, privateMode, smallFeaturesAuth } from "../src/local-models.js";
import { fastModel, isProvider } from "../src/providers.js";
import { randomUUID } from "node:crypto";
import { runGemini } from "../src/gemini-runner.js";
import { runOpenAI } from "../src/openai-runner.js";
import { runAgent } from "../src/runner.js";
import { complete } from "../src/llm.js";
import { streamSee } from "../src/llm-stream.js";
import { completeSee } from "../src/llm-vision.js";
import fs from "node:fs";
import { S } from "./state.js";
import { AGENT_IDLE_MS, NEW_TAB_URL, agentMemory, agentTabs, aiLabel, archiveApi, claudeAuth, control, currentModel, envFor, modelInfo, pending, portFile, providerConvs, saveSettings, send, settings, status, tasksApi } from "./main.js";
import { refreshIsland, stepText } from "./island.js";
import { autoLine, modeApproval, modeGate, modeNote } from "./agent-mode.js";

// The browser tools for one set of tabs: the sidebar's (agentTabs) or a background job's.
export function toolsFor(session, tabsAdapter, { askUser, requestApproval, control: ctl = null, plan = null, onInjection = null, inbox = null, job = null, gate = null, timeline = null, stopped = () => false }) { // stopped: the run was stopped (the type tool ends mid-text) // timeline: the run's steps (electron/rewind.js) // gate: a stricter permission gate (a duel run's, electron/duels.js) // inbox: a background task's chat messages (electron/jobs.js)
  return Object.assign(createBrowserServer(session, {
    tabs: tabsAdapter, control: ctl, askUser, requestApproval, onInjection, inbox, // onInjection: a page tried to instruct the AI (src/untrusted.js)
    memory: S.memory, siteNotes: S.siteNotes, skills: S.skills, plan, timeline,
    typingDelay: (url) => typingDelay(settings.typing, url), stopped,
    permissions: gate ?? S.permissions?.gate({ source: tabsAdapter === agentTabs ? "sidebar" : "background task" }),
    duels: S.duels?.toolApi ?? null, // start_duel (electron/duels.js)
    tasks: tasksApi,
    triggers: S.triggers?.agentApi ?? null, // create_trigger, list_triggers, delete_trigger
    companions: S.builds?.companionTools ?? S.companions?.toolsApi ?? null, // ask_companion, create/update/delete_companion with a preview card (electron/ghost-builds.js, companions.js)
    connectorTools: S.builds?.connectorTools ?? null, // find_connector, propose_connector, list_connectors (electron/ghost-builds.js)
    negotiation: { start: (o) => S.negotiator?.toolsApi.start({ ...o, tabId: tabsAdapter.activeId() }) ?? "The Negotiator isn't ready yet." }, // start_negotiation (electron/negotiator.js)
    research: { start: ({ question }) => S.research?.startText(question, "agent") ?? "Research isn't available yet." }, // start_research
    history: { search: (q, o) => S.historyIndex.search(q, o) },
    archive: archiveApi,
    notes: { search: (q) => S.highlights.search(q) },
    creations: { boost: (o) => S.boosts.fromAgent(o), app: (o) => S.miniApps.fromAgent(o), show: (o) => S.showme?.fromAgent(o) ?? "Show me isn't ready yet.",
      buddy: (o) => S.ghostBuddy?.fromAgent(o) ?? "The ghost buddy isn't available." }, // show_visual: electron/showme.js · buddy_animate: electron/ghost-buddy.js
    studio: S.studio ?? null, // ghost://studio's open project: studio_* tools (electron/studio.js)
    library: S.library?.toolApi(job) ?? null, // save_to_library; job: the background task these tools are for (null: the sidebar)
    room: S.rooms?.toolApi(job) ?? null, // room_read, room_add_option, room_propose_payment: a room's run only (electron/rooms-ui.js)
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
  }), { connectorApproval: requestApproval, connectorSource: tabsAdapter === agentTabs ? "sidebar" : "background task" }); // for connector calls (runOnce)
}

export function releaseBrowserSoon() {
  clearTimeout(S.browserIdle);
  S.browserIdle = setTimeout(() => {
    if (!S.browser || S.abortController || S.mcpBusy || S.jobs?.running.length) return releaseBrowserSoon();
    const b = S.browser;
    S.browser = null;
    S.sidebarTools = null;
    S.tabs.off("event", S.toAgent);
    S.downloads.off("event", S.toAgent);
    b.cdp?.close().catch(() => {});
  }, AGENT_IDLE_MS);
}

export async function ensureBrowser() {
  clearTimeout(S.browserIdle);
  if (S.browser) return;
  S.browser = await BrowserSession.attach({ cdpUrl: await waitForCdpPort(), tabs: agentTabs });
  // Dialogs are accepted for the agent: in the sidebar's tab while it runs, and in background jobs' tabs.
  S.browser.handleDialogs = (page) => {
    if (S.abortController && !control.paused) return true;
    const jobTabs = new Set(S.jobs.running.map((j) => j.tabId));
    return [...S.browser.tabPages].some(([id, p]) => p === page && jobTabs.has(id));
  };
  S.toAgent = (e) => S.abortController && S.browser?.events.push(e);
  S.tabs.on("event", S.toAgent);
  S.downloads.on("event", S.toAgent);
  S.sidebarTools = toolsFor(S.browser, agentTabs, {
    stopped: () => S.abortController?.signal.aborted ?? true, // no run means nothing should still be typing
    control, plan: S.plans?.sidebarHost,
    askUser: (question) => askUI("ask", { question }),
    // PLAN / AUTO / FULL (electron/agent-mode.js): FULL answers routine approvals itself and says so in the sidebar.
    requestApproval: modeApproval((req) => askUI("approval", req).then(Boolean), (req) => agentEvent(autoLine(req))),
    gate: modeGate(S.permissions?.gate({ source: "sidebar" })), // PLAN refuses anything that changes things
    onInjection: (i) => agentEvent({ type: "injection", ...i }), // the sidebar's "instructions aimed at AI" warning
    timeline: S.rewind?.sidebarTimeline ?? null, // each step into the current run's timeline (electron/rewind.js)
  });
}

// The tools an outside MCP client (Claude Code, Claude Desktop: electron/mcp-server.js) gets: the web-driving
// ones only. Not the agent's own housekeeping (memory, triggers, companions, the password vault, boosts...),
// not upload_file (it reads files off this computer), not ask_user/request_approval (the client has its own).
export const MCP_TOOLS = ["navigate", "history", "snapshot", "screenshot", "get_text", "read_article", "click", "type", "press_key", "hover",
  "select_option", "scroll", "drag", "wait", "evaluate", "tabs", "read_tabs"];
let mcpSet = null;
export async function mcpTools() {
  await ensureBrowser(); // attaches to our own tabs over CDP if it isn't yet
  if (!mcpSet || mcpSet.session !== S.browser) { // a new session after the browser was released when idle
    const set = toolsFor(S.browser, agentTabs, {
      stopped: () => false, control: null, plan: null, timeline: null,
      askUser: (question) => askUI("ask", { question }),
      requestApproval: (req) => askUI("approval", req).then(Boolean), // the same card the sidebar shows
      onInjection: (i) => agentEvent({ type: "injection", ...i }),
      gate: S.permissions?.gate({ source: "Claude (MCP)" }), // the user's per-site rules (ghost://permissions)
    });
    set.newTask();
    // Count calls in flight so the idle release (releaseBrowserSoon) never drops the attachment mid-call,
    // e.g. while the user is deciding on an approval.
    const counted = (t) => ({ ...t, handler: async (a, e) => { S.mcpBusy++; try { return await t.handler(a, e); } finally { S.mcpBusy--; releaseBrowserSoon(); } } });
    mcpSet = { session: S.browser, tools: MCP_TOOLS.map((n) => set.tools.find((t) => t.name === n)).filter(Boolean).map(counted) };
  }
  releaseBrowserSoon(); // let go of the CDP attachment again once the calls stop
  return mcpSet.tools;
}

export async function runOnce({ prompt, sid, tools: t, abortController: ac, onEvent, auth: pinned = null, model: pinnedModel = null }) { // pinned: a duel side's own AI (electron/duels.js)
  const own = !!pinned && !privateAuth(settings) && authReady(pinned); // private mode always wins
  const auth = own ? pinned : currentAuth();
  const ownModel = own ? pinnedModel : null;
  t.newTask();
  if (isProvider(auth)) {
    // Gemini, OpenAI, OpenRouter, Ollama…: same tools and events, our own loop.
    const rt = { ...S.aiProviders.runtime(auth), ...(ownModel ? { model: ownModel } : {}) };
    if (!providerConvs.has(sid)) sid = `mem:${randomUUID()}`;
    const history = providerConvs.get(sid) ?? [];
    providerConvs.set(sid, history);
    const run = rt.kind === "gemini" ? runGemini : runOpenAI;
    await run({ prompt, history, tools: t.tools, abortController: ac, onEvent, memory: agentMemory(),
      key: rt.key, base: rt.base, model: rt.model, label: rt.label, headers: rt.headers, vision: rt.vision, extraBody: rt.extraBody });
    return sid;
  }
  if (sid?.startsWith("mem:")) sid = undefined; // a provider's conversation can't continue on Claude
  await S.connectors?.prepare().catch(() => {}); // signed-in connectors' tokens, refreshed if they're about to run out
  return runAgent({
    prompt, sessionId: sid, server: t.server, toolNames: t.toolNames, abortController: ac,
    model: ownModel || currentModel(),
    onEvent: (e) => {
      // Turn API failures into something actionable instead of a chat message.
      if (e.type === "api_error") {
        const rejected = { key: "Ghost-Prime's API key was rejected. Update it under Memory & account (app menu).",
          token: "Ghost-Prime's Claude login token was rejected or expired. Run `claude setup-token` again and paste the new token under Memory & account (app menu).",
          login: "Your Claude Code login was rejected. Run `claude` in a terminal to sign in again." }[auth];
        const fix = { authentication_failed: rejected,
          billing_error: "The Anthropic account for Ghost-Prime's key has a billing problem (check credits at console.anthropic.com).",
          rate_limit: "Ghost-Prime's key hit a rate limit. Try again in a moment.", overloaded: "Anthropic is overloaded right now. Try again shortly." }[e.code];
        if (fix) onEvent({ type: "error", message: fix });
        return;
      }
      onEvent(e);
    },
    env: envFor(auth),
    requireAuth: auth === "login" ? null : auth,
    memory: agentMemory(),
    // The user's MCP servers (ghost://connectors); their calls wait for this run's approval card.
    connectors: S.connectors?.forRun({ requestApproval: t.connectorApproval ?? (async () => false), source: t.connectorSource,
      record: (entry) => S.permissions?.record(entry) }) ?? null,
  });
}

export async function runTask(prompt, { plan = null, hint = "" } = {}) { // plan: the steps the user approved (electron/plans.js); hint: told to the AI only (voice requests, electron/voice-input.js)
  if (S.abortController) return;
  const sl = S.slash?.fromPrompt(prompt); // "/research …", "/flash", "/@sam …" (electron/slash.js): done, or the request it stands for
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
  if (S.negotiator?.fromPrompt(prompt)) return; // "Negotiate <goal>": a setup card in the sidebar (electron/negotiator.js)
  if (S.duels?.fromPrompt(prompt)) return; // "Duel: <task>" races two agents (electron/duels.js)
  const asked = S.companions?.route(prompt); // "@Iris …": runs as that companion, a fresh conversation (electron/companions.js)
  // The run's timeline (electron/rewind.js): its steps, pages and screenshots, for ghost://runs.
  const run = S.rewind?.begin({ source: "sidebar", prompt, wc: () => S.tabs.tabs.get(agentTabs.activeId())?.wc }) ?? null;
  const onEvent = run ? run.tap(asked ? asked.watch(agentEvent) : agentEvent) : asked ? asked.watch(agentEvent) : agentEvent;
  S.abortController = new AbortController();
  S.agentTab = S.tabs.activeId;
  companion("working");
  S.chats.record({ type: "user", text: prompt });
  status();
  try {
    await ensureBrowser();
    const ask = run ? run.prompt(asked?.prompt ?? prompt) : asked?.prompt ?? prompt; // with the steps so far after "Redo from here"
    const note = modeNote(); // PLAN or FULL, told to the AI (electron/agent-mode.js)
    const first = (note ? `${note}\n\n` : "") + (hint ? `${hint}\n\n` : "") + (S.plans ? S.plans.start(ask, plan) : ask);
    // The chosen AI first; if it fails and fallback is on (settings.fallback), the next connected
    // one picks the task up from where the browser is, told what was already done. A companion's
    // run (@name) keeps to its own AI. null = the AI picked as usual (runOnce).
    const chain = [null, ...(asked ? [] : fallbackChain(auth))];
    const steps = [];
    for (let i = 0; i < chain.length; i++) {
      const who = chain[i] ?? auth;
      let failure = null;
      const last = i === chain.length - 1;
      const tap = (e) => {
        if (e.type === "tool_start") steps.push(`${e.name} ${JSON.stringify(e.input ?? {}).slice(0, 160)}`);
        if (e.type === "error" && !last) { failure ??= e.message; return; } // held: the next AI may take over
        if (e.type === "result" && failure) return; // not a finish
        if (e.type === "result" && e.subtype !== "stopped") S.usage?.add(who, aiLabel(who), e); // the monthly usage meter
        onEvent(e);
      };
      try {
        const sid = await runOnce({ prompt: i ? continuePrompt(first, steps) : first, sid: i || asked ? undefined : S.sessionId,
          tools: S.sidebarTools, abortController: S.abortController, onEvent: tap, auth: chain[i] });
        if (!failure && i === 0 && !asked) { S.sessionId = sid; S.chats.setSession(S.sessionId, auth); }
      } catch (err) {
        if (S.abortController.signal.aborted) break;
        if (last) throw err;
        failure = err.message;
      }
      if (!failure || S.abortController.signal.aborted) break;
      onEvent({ type: "fallback", from: aiLabel(who), to: aiLabel(chain[i + 1]), reason: failure });
    }
  } catch (err) {
    onEvent({ type: "error", message: err.message });
  } finally {
    asked?.finish();
    if (run?.end()) agentEvent({ type: "timeline", runId: run.id, steps: run.data.steps.length }); // the reply's Timeline button (ui/fx-rewind.js)
    S.abortController = null;
    control.resume();
    status();
    releaseBrowserSoon();
    S.builds?.afterRun(prompt, { companion: !!asked }); // the 3rd alike request in a week: the ghost offers a companion (electron/ghost-builds.js)
  }
  return null;
}

// Which AIs a task may fall back to, in order: the user's own order if they set one, else
// Claude (if set up) and then every connected provider. At most three.
export function fallbackChain(auth) {
  if (!settings.fallback) return [];
  const claude = claudeAuth();
  const all = [...(claude ? [claude] : []), ...S.aiProviders.list().filter((p) => p.connected).map((p) => p.id)];
  const order = (settings.fallbackOrder ?? []).map((id) => (id === "claude" ? claude : id)).filter((id) => all.includes(id));
  const chain = [...new Set([...order, ...all])].filter((id) => id && id !== auth && authReady(id));
  return chain.slice(0, 3);
}

// What a fallback is asked: the original request, and what the AI before it already did.
export function continuePrompt(prompt, steps) {
  const done = steps.length ? `It had already done these steps (most recent last):\n${steps.slice(-25).map((x, i) => `${i + 1}. ${x}`).join("\n")}` : "It hadn't taken any steps yet.";
  return `${prompt}\n\n(Another AI started this request and stopped because of an error. ${done}\nThe browser is as it left it: take a snapshot to see where things stand, don't repeat steps that are already done, and finish the request. Anything that needed approval still needs it.)`;
}

// A background job (electron/jobs.js): its own tab and tools, a fresh conversation. A follow-up from the
// job's chat (job.followUp) continues that conversation when it still can, else starts one that's told
// what the task was and what it last said. inbox: the user's notes from the chat, handed over with the
// next tool result. → the conversation's session id.
export async function runJob(job, { tabs: jobTabs, abortController: ac, askUser, requestApproval, onEvent, inbox = null }) {
  if (!authReady(currentAuth())) throw new Error("Ghost-Prime isn't connected to an AI yet: set it up under Memory & account (app menu).");
  if (job.kind === "research") return S.research.run(job, { tabs: jobTabs, abortController: ac, onEvent }); // no agent loop: electron/research.js
  const follow = job.followUp ? String(job.followUp) : null;
  if (!follow) job.prompt = S.companions?.jobPrompt(job) ?? job.prompt; // a companion's schedule: its brief, as it is now (electron/companions.js)
  // A duel run (electron/duels.js): irreversible steps blocked, approvals declined, no questions; maybe its own AI.
  const duel = job.meta?.duel ? S.duels?.guard(job, { askUser, requestApproval, onEvent }) : null;
  if (job.meta?.duel && !duel) throw new Error("Agent duels aren't available.");
  if (duel) ({ askUser, requestApproval, onEvent } = duel);
  // A mini app's task (electron/app-agent.js): approvals name the app, irreversible steps always ask, only its declared sites.
  const fromApp = job.meta?.app ? S.miniApps?.agent?.guard(job, { requestApproval, onEvent, abortController: ac }) : null;
  if (job.meta?.app && !fromApp) throw new Error("Apps can't run the agent right now.");
  if (fromApp) ({ requestApproval, onEvent } = fromApp);
  await ensureBrowser();
  const session = S.browser.withTabs(jobTabs);
  // Each turn of the job's chat has its own timeline; the card's Timeline button opens the latest (job.runId).
  job.runId = (job.turns ?? 1) > 1 ? `r-${job.id}-${job.turns}` : `r-${job.id}`;
  const run = S.rewind?.begin({ id: job.runId, source: "background", prompt: follow ?? job.prompt, title: job.title, jobId: job.id, wc: () => S.tabs.tabs.get(job.tabId)?.wc }) ?? null; // electron/rewind.js
  if (run) onEvent = run.tap(onEvent);
  const sid = follow && canContinue(job.sid) ? job.sid : undefined;
  const prompt = follow ? (sid ? follow : followUpPrompt(job, follow))
    : fromApp ? fromApp.prompt : job.plan?.length ? S.plans.withPlan(job.prompt, job.plan) : job.prompt;
  try {
    return await runOnce({ prompt, sid, auth: duel?.auth, model: duel?.model,
      tools: toolsFor(session, jobTabs, { askUser, requestApproval, inbox, job, stopped: () => ac.signal.aborted, gate: duel?.gate ?? fromApp?.gate, timeline: run?.timeline, plan: job.plan?.length ? S.plans.jobHost(job) : null, onInjection: (i) => onEvent({ type: "injection", ...i }) }), abortController: ac, onEvent });
  } finally { run?.end(); }
}

// Whether a job's earlier conversation can go on with the AI that's set up now: a provider's lives in
// memory until the app closes; Claude's is resumed by its session id.
function canContinue(sid) {
  if (!sid) return false;
  return isProvider(currentAuth()) ? providerConvs.has(sid) : !sid.startsWith("mem:");
}

// A follow-up that can't continue the conversation (the app was restarted, or the AI changed).
export function followUpPrompt(job, message) {
  const said = String(job.text ?? "").trim();
  return `This continues a background task you worked on earlier. The task was:\n${job.prompt.slice(0, 3000)}\n\n${said ? `Your last reply was:\n${said.slice(0, 3000)}\n\n` : ""}The user now says:\n${message}\n\n(The task's tab is as you left it: take a snapshot to see where things stand. Anything that needed approval still needs it.)`;
}

// One-shot completions for small jobs (translation, a skill's inputs), on the AI that's set up.
export async function llm({ system, prompt, maxTokens, signal }) {
  // On the local model when "small features only" or private mode is on (ghost://local-ai, src/local-models.js).
  const auth = smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID));
  if (!authReady(auth)) throw new Error(privateMode(settings) ? "Private mode is on, but no local model is connected (ghost://local-ai)." : "Connect Ghost-Prime to an AI first (Memory & account in the app menu).");
  if (isProvider(auth)) return complete({ system, prompt, maxTokens, signal, provider: S.aiProviders.runtime(auth) });
  return complete({ system, prompt, maxTokens, signal, auth, apiKey: auth === "key" ? S.account.getKey() : null, env: envFor(auth) });
}

// The same, also given an image (Show me's screenshot) when the AI can take one (src/llm-vision.js). → { text, saw }
// Streaming, for Ghost Render (Show me's visuals, src/llm-stream.js), on the "visual model" (settings.visualModel):
// auto = the fastest (Claude Haiku with Claude, the provider's model otherwise, the local model in private mode),
// main = the agent's model, local = the local model when it's connected. → { text, saw, firstTokenMs, ms }
export async function llmStream(opts) {
  let auth = smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID));
  if (settings.visualModel === "local" && S.aiProviders.connected(LOCAL_ID)) auth = LOCAL_ID;
  if (!authReady(auth)) throw new Error(privateMode(settings) ? "Private mode is on, but no local model is connected (ghost://local-ai)." : "Connect Ghost-Prime to an AI first (Memory & account in the app menu).");
  // auto on Gemini/OpenRouter: a fast Flash (or Haiku) from the provider's list (src/providers.js fastModel); GP_VISUAL_MODEL or settings.visualModelId override it.
  if (isProvider(auth)) { const rt = S.aiProviders.runtime(auth); if ((settings.visualModel ?? "auto") === "auto" && auth !== LOCAL_ID) rt.model = process.env.GP_VISUAL_MODEL || settings.visualModelId || fastModel(auth, S.aiProviders.models(auth), rt.model); return streamSee({ ...opts, provider: rt }); }
  return streamSee({ ...opts, auth, apiKey: auth === "key" ? S.account.getKey() : null, env: envFor(auth), model: settings.visualModel === "main" ? currentModel() : undefined });
}

export async function llmSee(opts) {
  const auth = smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID));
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

// A conversation event: saved to the current chat and shown in the sidebar.
export function agentEvent(e) {
  if (e.type === "tool_start") S.lastStep = stepText(e.name, e.input);
  S.ghostBuddy?.event(e);
  S.voiceInput?.agentEvent(e); // a spoken request's answer, to be read out (electron/voice-input.js)
  S.cliServer?.agentEvent(e); // the ghost CLI that asked, or is attached (electron/cli-server.js)
  refreshIsland();
  S.chats.record(e);
  send("agent:event", e);
  if (e.type === "result" && e.subtype === "success") companion("done");
  if (e.type === "error") companion("oops");
}

// The ghost companion on open new-tab pages (ui/nt-companion.js): working, done, oops, download.
export function companion(kind, info = {}) {
  for (const t of S.tabs?.tabs.values() ?? []) {
    if (t.asleep || t.wc.isDestroyed() || !t.wc.getURL().startsWith(NEW_TAB_URL)) continue;
    t.wc.executeJavaScript(`window.gpCompanion?.react(${JSON.stringify(kind)}, ${JSON.stringify(info)})`).catch(() => {});
  }
}

export function askUI(kind, payload) {
  const id = `q${++S.seq}`;
  agentEvent({ type: kind, id, ...payload });
  return new Promise((resolve) => pending.set(id, { resolve, kind }));
}

export function resolvePending(id, value) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  p.resolve(value);
  // Never save what was typed into a question card (it may be a password or code).
  S.chats.record({ type: "answered", id, value: typeof value === "boolean" ? value : "••••••" });
  send("agent:event", { type: "answered", id, value });
}

export function stopTask() {
  if (!S.abortController) return;
  S.abortController.abort();
  control.resume();
  for (const [id, p] of pending) resolvePending(id, p.kind === "approval" ? false : "The user stopped the task.");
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
  // Sessions belong to the account: switching starts a new conversation.
  if (changed && !S.abortController) { S.sessionId = undefined; S.chats.startNew(); }
  send("agent:model", modelInfo());
}

// The sidebar's setup card: check and save Ghost-Prime's own key, then run the waiting prompt.
export function currentAuth() {
  // Private mode (ghost://local-ai): the local model, never a cloud one.
  return privateAuth(settings) ?? settings.agentAuth ?? (S.account.hasKey() ? "key" : S.account.hasToken() ? "token" : null);
}

// Whether a task can run on this mode right now (its key or token is still there).
export function authReady(auth) {
  if (auth === "key") return S.account.hasKey();
  if (auth === "token") return S.account.hasToken();
  if (auth === "login") return true;
  return isProvider(auth) && S.aiProviders.connected(auth);
}
