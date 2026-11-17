// The island: what it shows, what its buttons do, tidy tabs, gaming mode and messages.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { TabNames } from "./tab-names.js";
import { app, ipcMain } from "electron";
import { downloadNamer } from "./download-names.js";
import { ResourceLimits } from "./resource-limits.js";
import { appOf } from "../src/message-filter.js";
import { GamingMode } from "./gaming.js";
import { Messages } from "./messages.js";
import { S } from "./state.js";
import { ROOT, hostOf, messageWhere, overlayLook, saveSettings, send, settings, timer } from "./main.js";
import { openInternal } from "./page-actions.js";
import { authReady, currentAuth, llm, releaseBrowserSoon } from "./agent-run.js";
import { notify } from "./tasks-flow.js";

// A step as a few words, for the island ("Opening github.com", "Typing “usb hub”").
export function stepText(name, i = {}) {
  const host = (u) => { try { return new URL(/^[a-z]+:/i.test(u) ? u : `https://${u}`).host.replace(/^www\./, ""); } catch { return u; } };
  const clip = (t, n = 28) => (String(t ?? "").length > n ? `${String(t).slice(0, n)}…` : String(t ?? ""));
  return ({
    navigate: () => `Opening ${host(i.url)}`, click: () => "Clicking", type: () => `Typing “${clip(i.text)}”`, press_key: () => `Pressing ${i.key}`,
    snapshot: () => "Reading the page", screenshot: () => "Looking at the page", get_text: () => "Reading", read_tabs: () => "Reading your tabs",
    tabs: () => "Working with tabs", scroll: () => "Scrolling", wait: () => "Waiting", select_option: () => "Choosing an option",
    request_approval: () => "Waiting for your approval", ask_user: () => "Asking you something", use_saved_login: () => "Signing in",
    get_skill: () => `Following “${clip(i.name)}”`, search_history: () => "Searching your history", archive_tabs: () => "Tidying tabs",
    watch_page: () => "Setting up a watcher", schedule_task: () => "Scheduling", run_in_background: () => "Starting a background task",
  }[name] ?? (() => String(name).replace(/_/g, " ")))();
}

// Everything the island knows: the media, the agent, background tasks, a recording, downloads.
export function islandState() {
  const m = S.lastMedia;
  const mt = m?.tabId ? S.tabs.tabs.get(m.tabId) : null;
  return {
    look: overlayLook(),
    media: m,
    volume: m?.tabId ? S.volume.get(m.tabId) : 1,
    muted: !!mt?.wc.audioMuted,
    others: [...S.tabs.tabs.values()].filter((t) => t.id !== m?.tabId && !t.wc.isDestroyed() && t.wc.isCurrentlyAudible())
      .map((t) => ({ tabId: t.id, title: t.title, host: hostOf(t.wc.getURL()), favicon: t.favicon })),
    agent: agentIsland(),
    jobs: S.jobs.running.map((j) => { const last = j.steps.filter((x) => x.kind === "tool").at(-1); return { id: j.id, title: j.title, status: j.status, step: last ? stepText(last.name, last.input) : null }; }),
    recording: S.recorder.recording ? { count: S.recorder.steps.filter((x) => x.kind !== "page").length } : null,
    downloads: S.downloads.summary(),
    messages: S.messages ? S.messages.list().slice(0, 20) : [],
    unread: S.messages?.unread ?? 0,
    gaming: S.gaming?.isOn ? { options: S.gaming.options, stats: S.gamingStats, frozen: S.gaming.frozenCount } : null,
    timer: timer.state,
    drop: S.drop?.islandState() ?? null,
    meetings: S.meetings?.islandState() ?? null, // meeting notes (electron/meetings.js)
    sidekick: S.sidekick?.islandState() ?? null, // the game sidekick in gaming mode (electron/sidekick.js, ui/sidekick-island.js)
    negotiations: S.negotiator?.islandState() ?? null, // running negotiations (electron/negotiator.js, ui/negotiator-island.js)
    habits: S.habits?.islandState() ?? null, // Habit autopilot's one-time offer (ui/habits-island.js)
    ghost: S.ghostMode?.islandState() ?? null, // Ghost Mode: away card, recap, held replies (electron/ghost-mode.js)
    twin: S.twin?.islandState() ?? null, // digital twin: auto-reply undo, voice drafts (electron/twin.js, ui/twin-island.js)
    everyday: S.everyday?.islandState() ?? null, // the daily check-in card (electron/checkin.js, ui/checkin-island.js)
  };
}

// The sidebar's runs on the island: the active tab's (or one that needs you), how many tabs are working,
// and whether any of them waits for an answer (electron/tab-chats.js).
function agentIsland() {
  const runs = S.tabChats?.running() ?? [];
  if (!runs.length) return null;
  const shown = S.tabChats.shown();
  const main = runs.find((s) => s.pending.size) ?? (runs.includes(shown) ? shown : runs[0]);
  const step = main.lastStep;
  return { running: true, waiting: runs.some((s) => s.pending.size > 0), step: runs.length > 1 ? `${step || "Thinking…"} · ${runs.length} tabs` : step, tabs: runs.length };
}
/** The island's agent button: a tab that needs you first, else the active tab's run, else any. */
function agentToShow() {
  const runs = S.tabChats?.running() ?? [];
  const shown = S.tabChats?.shown();
  return runs.find((s) => s.pending.size) ?? (runs.includes(shown) ? shown : runs[0]) ?? null;
}

export function refreshIsland() {
  S.islandTimer ??= setTimeout(() => {
    S.islandTimer = null;
    if (!S.tabs || !S.jobs) return;
    const st = islandState();
    S.islandPanel?.update(st);
    S.ghostBuddy?.update(st); // electron/ghost-buddy.js
    S.wardrobe?.update(st); // auto outfits (electron/ghost-wardrobe.js)
    send("island:activity", { agent: st.agent, jobs: { running: st.jobs.length, waiting: st.jobs.filter((j) => j.status === "waiting").length },
      recording: st.recording, downloads: st.downloads.active ? st.downloads : null,
      messages: st.unread ? { unread: st.unread, latest: st.messages.find((m) => !m.read) ?? null } : null,
      gaming: st.gaming ? { ...(st.gaming.stats ?? {}), frozen: st.gaming.frozen, played: S.sidekick?.played() ?? null } : null, timer: st.timer,
      notes: S.meetings?.pill() ?? null }); // the red "Notes on" light (ui/fx-meetings.js)
  }, 120);
}

// The panel's buttons.
export function islandAct({ action, arg }) {
  const id = S.lastMedia?.tabId;
  if (String(action).startsWith("drop-")) return S.drop?.act(action, arg); // electron/drop-ui.js
  if (String(action).startsWith("meet-")) return S.meetings?.act(action, arg); // electron/meetings.js
  if (String(action).startsWith("sk-")) return S.sidekick?.act(action, arg); // electron/sidekick.js
  if (String(action).startsWith("neg-")) { S.islandPanel?.hide(); return S.negotiator?.islandAct(action, arg); } // electron/negotiator.js
  if (String(action).startsWith("habit-")) return S.habits?.act(action, arg); // electron/habits.js
  if (String(action).startsWith("ghost-")) return S.ghostMode?.act(action, arg); // electron/ghost-mode.js
  if (String(action).startsWith("twin-")) return S.twin?.act(action, arg); // electron/twin.js
  if (String(action).startsWith("ev-")) return S.everyday?.act(action, arg); // the daily check-in (electron/checkin.js)
  if (String(action).startsWith("tutor-")) { S.islandPanel?.hide(); return S.tutor?.islandAct(action); } // Explain it back / practice exam (ui/tutor-island.js, electron/tutor.js)
  switch (action) {
    case "toggle": case "previoustrack": case "nexttrack": case "seekto": case "pip": return S.media.act(action, Number(arg));
    case "dismiss": S.islandPanel.hide(); return S.media.act("dismiss");
    case "showme": S.islandPanel.hide(); return S.showme?.start(); // ui/showme-island.js
    case "watch-along": case "watch-wait": S.islandPanel.hide(); return S.watchAlong?.islandAct(action); // ui/watchalong-island.js
    case "talk": S.islandPanel.hide(); return S.voiceInput?.islandAct("talk"); // "Talk with Ghost-Prime" (ui/voice-island.js, electron/voice-input.js)
    case "focus": S.islandPanel.hide(); if (id && S.tabs.tabs.has(id)) S.tabs.activate(id); else if (id && S.panels?.has(id)) S.panels.open(id); return;
    case "volume": if (id) S.volume.set(id, Number(arg)); return refreshIsland();
    case "mute": { const t = id && S.tabs.tabs.get(id); if (t) { t.wc.setAudioMuted(!t.wc.audioMuted); S.tabs.notify(); } return refreshIsland(); }
    case "follow": return S.media.follow(String(arg));
    case "agent": { S.islandPanel.hide(); const c = agentToShow(); if (c && S.tabs.tabs.has(c.tabId)) S.tabs.activate(c.tabId); send("fx:open-sidebar"); return; }
    case "tasks": S.islandPanel.hide(); S.win?.webContents.focus(); return send("tasks:open");
    case "recording": S.islandPanel.hide(); return S.win?.webContents.focus();
    case "downloads": S.islandPanel.hide(); return openInternal("downloads");
    // Messages (messages.js).
    case "msg-open": S.islandPanel.hide(); return S.messages.open(String(arg));
    case "msg-read": return S.messages.markRead(arg ? String(arg) : null);
    case "msg-dismiss": return S.messages.dismiss(String(arg));
    case "msg-settings": S.islandPanel.hide(); return openInternal("messages");
    case "msg-reply": {
      const { id, text } = arg ?? {};
      return S.messages.reply(String(id), String(text ?? "")).then((r) => S.islandPanel.send("island:reply-result", { id, ...r }));
    }
    case "msg-suggest":
      return S.messages.suggest(String(arg)).then((text) => S.islandPanel.send("island:draft", { id: arg, text }))
        .catch((err) => S.islandPanel.send("island:draft", { id: arg, error: err.message }));
    case "msg-agent": S.islandPanel.hide(); return S.messages.replyWithAgent(String(arg?.id), String(arg?.intent ?? ""));
    // Gaming mode (gaming.js).
    case "gaming-toggle": return S.gaming.toggle();
    // Timer and focus sessions (island-timer.js).
    case "timer-start": return timer.start(Number(arg?.minutes), { kind: arg?.kind === "focus" ? "focus" : "timer" });
    case "timer-pause": return timer.state?.paused ? timer.resume() : timer.pause();
    case "timer-add": return timer.add(Number(arg) * 60000);
    case "timer-stop": return timer.stop();
    case "gaming-option": if (arg && arg.key in S.gaming.options && arg.key !== "autoSites") S.gaming.setOptions({ [arg.key]: !!arg.value }); return refreshIsland();
  }
}

// Tidy tab names and download names (tab-names.js, download-names.js); resource limits and hot tabs
// (resource-limits.js). Titles only go to the AI with "Tidy tab names" on; otherwise a heuristic names them.
export function setupTidyAndLimits() {
  const aiReady = () => authReady(currentAuth());
  S.tabNames = new TabNames({ win: S.win, tabs: S.tabs, settings, saveSettings, send, llm, aiReady, dir: app.getPath("userData") });
  S.downloads.namer = downloadNamer({ enabled: () => settings.downloadNames !== false, ai: () => !!settings.tidyTabs && aiReady(), llm });
  S.limits = new ResourceLimits({ tabs: S.tabs, settings, saveSettings, gaming: S.gaming,
    spare: (t) => !!S.tabChats?.busy(t.id) || appOf(t.wc.getURL()) === "discord" || S.jobs.running.some((j) => j.tabId === t.id) });
  // A limit kicking in pops a line in the island (a click there opens its panel).
  S.limits.on("limit", ({ kind, text }) => send("island:message", { id: null, label: kind === "ram" ? "Memory limit" : "CPU limit", sender: "Ghost-Prime", where: "Performance", preview: text }));
}

export function tidyCommands() {
  const turn = (on) => (on ? "Turn on" : "Turn off"); // palette titles: verb-first (electron/overlays.js)
  const group = "Performance";
  return [
    { id: "hot-tabs", title: "Show hot tabs", sub: "CPU and memory per tab", group, icon: "tabs", run: () => openInternal("performance"), keywords: "hot tabs performance task manager ram cpu memory kill sleep" },
    { id: "kill-hot", title: "Put the hungriest background tabs to sleep", group, icon: "tabs", run: () => S.limits?.killHot(), keywords: "kill hot tabs performance ram cpu memory sleep discard" },
    { id: "limits", title: `${turn(!S.limits?.options.on)} resource limits`, sub: "RAM and CPU", group, icon: "full", run: () => S.limits?.setOptions({ on: !S.limits.options.on }), keywords: "resource limits performance ram cpu memory limiter gx" },
    { id: "tidy-tabs", title: `${turn(!settings.tidyTabs)} tidy tab names`, group: "Tabs & spaces", icon: "tabs", run: () => S.tabNames?.set(!settings.tidyTabs), keywords: "tidy tab names short ai titles rename arc" },
    ...(S.tabNames?.menuItems(S.tabs.activeId) ?? []).map((m, i) => ({ id: `tab-name-${i}`, title: i ? "Restore this tab's original name" : "Rename this tab…", group: "Tabs & spaces", icon: "tabs", run: m.click, when: m.enabled !== false, keywords: "tab title name", keepFocus: true }))
      .filter((c) => c.when).map(({ when, ...c }) => c),
    { id: "download-names", title: `${turn(settings.downloadNames === false)} descriptive download names`, group: "Settings & help", icon: "download",
      run: () => { settings.downloadNames = settings.downloadNames === false; saveSettings(); }, keywords: "descriptive download names rename files filename" },
  ];
}

// Gaming mode: freezes background tabs, holds background work, quiets the island but for Discord.
export function setupGaming() {
  S.gaming = new GamingMode({ tabs: S.tabs, settings, saveSettings, downloads: S.downloads,
    busy: () => !!S.tabChats?.running().length || S.jobs.running.length > 0,
    keep: (t) => appOf(t.wc.getURL()) === "discord" }); // Discord keeps talking to you
  S.jobs.isPaused = S.schedules.isPaused = S.watchers.isPaused = () => S.gaming.isOn && S.gaming.options.pauseTasks;
  let running = 0;
  S.jobs.on("change", () => {
    if (S.jobs.running.length === running) return;
    running = S.jobs.running.length;
    S.gaming.refresh();
    if (!running) releaseBrowserSoon();
  });
  S.gaming.on("change", () => {
    send("gaming:state", { on: S.gaming.isOn, options: S.gaming.options });
    if (!S.gaming.isOn) { S.gamingStats = null; S.jobs.pump(); }
    refreshIsland();
  });
  S.gaming.on("stats", (st) => { S.gamingStats = st; refreshIsland(); });
  // A game site: offer gaming mode once per site per session; sites you said "always" turn it on.
  const offered = new Set();
  S.tabs.on("change", () => {
    const url = S.tabs.active?.wc.getURL() ?? "";
    S.gaming.checkAuto(url);
    if (S.gaming.isOn || !GamingMode.isGameSite(url)) return;
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (offered.has(host) || S.gaming.options.autoSites.includes(host)) return;
    offered.add(host);
    send("gaming:offer", { host });
  });
  ipcMain.on("gaming:set", (e, { on, always } = {}) => {
    if (e.sender !== S.win?.webContents) return;
    if (always) {
      try { const host = new URL(S.tabs.active?.wc.getURL() ?? "").hostname.replace(/^www\./, ""); if (host) S.gaming.setOptions({ autoSites: [...new Set([...S.gaming.options.autoSites, host])] }); } catch {}
    }
    S.gaming.set(!!on);
  });
}

export function setupMessages(ses) {
  S.messages = new Messages({ tabs: S.tabs, panels: S.panels, ipcMain, session: ses, root: ROOT, settings, saveSettings, store: S.store, llm,
    // "Ask Ghost-Prime" replies run in the sidebar, where its approval card shows the exact text.
    runAgent: (text) => { S.win?.webContents.focus(); send("ui:ask", { text, run: true }); },
    testHosts: process.env.GP_TEST_APP_HOSTS ? JSON.parse(process.env.GP_TEST_APP_HOSTS) : {} });
  S.messages.on("change", refreshIsland);
  S.messages.on("new", (m, verdict) => {
    if (S.gaming?.isOn && S.gaming.options.onlyDiscord && m.app !== "discord" && !verdict.why.startsWith("keyword")) verdict = { ...verdict, pop: false, quiet: true };
    const preview = m.subject ? `${m.subject}${m.body ? ` — ${m.body}` : ""}` : m.body;
    if (verdict.pop) send("island:message", { id: m.id, label: m.label, sender: m.sender, where: messageWhere(m), preview: String(preview).slice(0, 160), icon: m.icon });
    const p = S.messages.prefs;
    if (p.windows && !verdict.quiet && (!p.dnd || verdict.why.startsWith("keyword"))) notify(`${m.sender} · ${m.label}`, preview, () => S.messages.open(m.id));
  });
}
