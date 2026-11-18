import { app, BrowserWindow, ipcMain, Menu, dialog, session, net, clipboard, shell, screen, Notification } from "electron";
import "./epipe-guard.js"; // a closed stdout/stderr must not crash the main process
import * as electronApi from "electron";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TabManager } from "./tabs.js";
import { Store } from "./store.js";
import { Downloads } from "./downloads.js";
import { setupIdentity, setupSignInIdentity } from "./identity.js";
import { registerInternalScheme, serveInternalPages, internalKit } from "./internal.js";
import { SuggestPopup } from "./suggest.js";
import { setupOverlays } from "./overlays.js";
import { MiniMap } from "./fx-minimap.js";
import { Account } from "./account.js";
import { applyDarkMode, applyBackdrop } from "./darkmode.js";
import { Memory } from "../src/memory.js";
import { SiteNotes } from "../src/site-notes.js";
import { Skills, describeSteps } from "../src/skills.js";
import { Recorder } from "./recorder.js";
import { Jobs } from "./jobs.js";
import { Research } from "./research.js";
import { Duels } from "./duels.js"; // agent duels: two strategies race on one task, a judge picks (ghost://duels)
import { setupPlans } from "./plans.js";
import { Schedules } from "./schedules.js";
import { setupTriggers } from "./triggers-ui.js";
import { setupHabits } from "./habits.js"; // Habit autopilot
import { setupProject } from "./project.js"; // Personal Project process journal (ghost://project)
import { setupGhostMode } from "./ghost-mode.js";
import { setupTwin } from "./twin.js";
import { Watchers, parseNumber, describeCondition } from "./watchers.js";
import { HistoryIndex } from "./history-index.js";
import { TabArchive } from "./tab-archive.js";
import { Highlights } from "./highlights.js";
import { setupLibrary } from "./library-ui.js";
import { setupPageTools } from "./page-tools.js";
import { setupBoosts } from "./boosts.js";
import { setupUserscripts } from "./userscripts-page.js"; // Tampermonkey-style userscripts, off until turned on (ghost://userscripts)
import { setupMiniApps } from "./mini-apps.js";
import { setupMarket } from "./market.js"; // ghost://market: share, check and install (electron/market.js)
import { setupDrop } from "./drop-ui.js";
import { setupRooms } from "./rooms-ui.js"; // shared agent rooms (electron/rooms.js)
import { setupMeetings } from "./meetings.js";
import { setupRewind } from "./rewind.js";
import { complete, parseJson } from "../src/llm.js";
import { IslandPanel } from "./island-panel.js";
import { IslandTimer } from "./island-timer.js";
import { Messages } from "./messages.js";
import { logPerf } from "./perf.js";
import { GamingMode } from "./gaming.js";
import { setupSidekick } from "./sidekick.js"; // game sidekick: ask while playing, clip that, deals & patches
import { TabNames } from "./tab-names.js";
import { downloadNamer } from "./download-names.js";
import { ResourceLimits, performancePage } from "./resource-limits.js";
import { appOf } from "../src/message-filter.js";
import { ChatStore, profileChatsDir } from "./chats.js";
import { Vault } from "./vault.js";
import { GhostLink } from "./ghost-link.js";
import { AdBlocker } from "./adblock.js";
import { MediaIsland } from "./media.js";
import { WebPanels } from "./panels.js";
import { Spaces } from "./spaces.js";
import { LinkRouter, routeExternalLinks } from "./routing.js";
import { setupLyrics } from "./lyrics.js";
import { setupMediaExtras } from "./media-extras.js";
import { setupTabVolume } from "./tab-volume.js";
import { Updater } from "./updater.js";
import { NewTabData, NEWTAB_KEY } from "./newtab-data.js";
import { Wallpapers, GRADIENTS, LIVE, CUSTOM_RE, MAX_CUSTOM, resolveWallpaper, isWallpaperId, cleanGradient } from "./wallpaper.js";
import { BrowserSession } from "../src/browser.js";
import { createBrowserServer } from "../src/tools.js";
import { typingDelay, withTypingSpeed, cleanTyping, wpmLabel, TYPING_CHOICES } from "../src/typing-speed.js";
import { siteOf } from "../src/site-notes.js";
import { setPointerAccent, setPointerMotion, HIDE_POINTER } from "../src/overlay.js";
import { accentForWallpaper } from "./accent-from-wallpaper.js";
import { setupVideoWallpaper } from "./video-wallpaper.js"; // video wallpapers, their effects and colour pickup
import { setPageBackdrop } from "./internal.js";
import { setupBrowserColours, gradientHash, overlayGradient } from "./browser-colours.js"; // Browser colours: the editable gradient and "Match the current tab" (ghost://appearance)
import { runAgent, DEFAULT_MODEL, MODELS } from "../src/runner.js";
import { runGemini } from "../src/gemini-runner.js";
import { runOpenAI } from "../src/openai-runner.js";
import { PROVIDERS, isProvider, fastModel } from "../src/providers.js";
import { AiProviders } from "./ai-providers.js";
import { createConnectors } from "./connectors-page.js";
import { LOCAL_ID, privateAuth, privateMode, smallFeaturesAuth } from "../src/local-models.js";
import { setupLocalAi } from "./local-ai.js";
import { Extensions, storeId } from "./extensions.js";
import { Usage, fmtTokens } from "./usage.js";
import { Reader } from "./reader.js";
import { Profiles, PROFILE_COLORS } from "./profiles.js";
import { spawn } from "node:child_process";
import { showExtensionPopup } from "./extension-popup.js";
import { setupPeek } from "./peek.js";
import { setupShadow } from "./shadow.js"; // the Shadow agent: offers help on the island, never acts by itself
import { setupShowMe } from "./showme.js"; // "Show me": Alt+S, answers drawn over the page
import { setupVoice } from "./voice.js"; // the natural voice (Kokoro in a utility process), window.gpVoice, ghost://voice
import { setupVoiceInput } from "./voice-input.js"; // speech-to-text (local Whisper), push-to-talk anywhere, "Talk with Ghost-Prime" calls
import { setupWatchAlong } from "./watchalong.js"; // Watch-along: Alt+W, live notes beside a video
import { completeSee } from "../src/llm-vision.js";
import { streamSee, prewarm } from "../src/llm-stream.js"; // streaming completions for Ghost Render (Show me)
import { createScreenOverlay, SCREEN_PROMPT } from "./screen-overlay.js"; // Show me on the whole screen (global hotkey)
import { setupGhostBuddy } from "./ghost-buddy.js"; // the ghost as a live companion character on screen
import { setupWardrobe } from "./ghost-wardrobe.js"; // its wardrobe: ghost://wardrobe, the outfit on the live buddy
import { setupKnowledge } from "./knowledge.js"; // the study knowledge graph: ghost://concepts, ghost://palace (off until turned on)
import { setupTutor } from "./tutor.js"; // MYP study tutors: the exam simulator (ghost://exam) and Explain it back (ghost://explain)
import { setupGhostDrop } from "./ghost-drop.js"; // drag anything onto the ghost
import { setupGhostSuggest } from "./ghost-suggest.js"; // Shadow's offers on the ghost
import { setupGhostChat } from "./ghost-chat.js"; // talk to the ghost: a chat beside it, the sidebar's conversation (electron/ghost-chat.js)
import { setupSlash } from "./slash.js"; // "/" commands in the sidebar and the ghost chat (electron/slash.js)
import { setupGhostCrew } from "./ghost-crew.js"; // companion ghosts: each companion's own little ghost beside the buddy while it works
import { setupLock } from "./lock.js"; // "Lock Ghost-Prime": Windows Hello or a password before any tab shows (electron/lock.js)
import { setupEveryday } from "./everyday.js"; // ghost tricks, the "together" journal & moods, the daily check-in (electron/everyday.js)
import { MiniWindows, claimInstance, mini } from "./mini-window.js";
import { setupCompanions } from "./companions.js";
import { setupGhostBuilds } from "./ghost-builds.js"; // companions and connectors the ghost designs, always as a card you confirm
import { setupNegotiator } from "./negotiator.js";
import { randomUUID } from "node:crypto";
import { Permissions, permissionsPage } from "./permissions.js";

import { S } from "./state.js"; // shared mutable state: see state.js
import { accentLook, accentPayload, applyAccent, backdropFor, currentWallpaper, darkModeFor, deleteGradient, liveAccent, saveGradient, setAccent, setBackdrop, setDarkPages, setFx, setReduceMotion, setTheme, setWallpaper, wallpaperChoices } from "./appearance.js";
import { islandAct, islandState, refreshIsland, setupGaming, setupMessages, setupTidyAndLimits, stepText, tidyCommands } from "./island.js";
import { agentEvent, anyRunning, askUI, authReady, companion, currentAuth, llm, llmSee, llmStream, resetSessions, resolvePending, runTask, setAgentAuth, shownChat, stopAll, stopTask, syncTabChats, visualClaude } from "./agent-run.js";
import { MAX_RUNS, TabChats } from "./tab-chats.js"; // a sidebar chat per tab, running side by side
import { askAboutTabs, cleanUpTabs, notify, pickSkillFile, runSkillFlow, saveRecording, saveSkillFile, setupTasks, startRecording } from "./tasks-flow.js";
import { answerVault, offerSave, vaultChanged, vaultExport, vaultImport } from "./vault-flow.js";
import { clearData, navigate, openInternal, pictureInPicture, savePage, screenshot, toggleBookmark, toggleReader, viewSource } from "./page-actions.js";
import { modelItems, pageMenuItems, showAdblockMenu, showAppMenu, showExtensionsMenu, showGroupMenu, showProfileMenu, showTabMenu, typingSuggestions } from "./menus.js";
import { sendLinkStatus, setAppLink, startAppChat } from "./app-link.js";
import { cleanStale as cleanIncognito, closeAll as closeIncognito, isIncognito, openCount as incognitoCount, openIncognito, prepare as prepareIncognito, startUrl as incognitoStartUrl, wipe as wipeIncognito, wipeAfterExit } from "./incognito.js"; // incognito windows: a throwaway data folder
import { isChromebook, topRowAction, topRowOn } from "./chromebook-keys.js"; // the Chromebook top row does what its icons say
import { setupStudio } from "./studio.js"; // ghost://studio: a code editor, terminal and the agent on a project folder
import { setupAgentMode } from "./agent-mode.js"; // PLAN / AUTO / FULL for the sidebar agent
import { mcpCommands, setMcp, setupMcp } from "./mcp-setup.js";
import { setupNowPlaying } from "./now-playing.js";
import { setManualLive } from "../src/ghost-manual.js"; // what Ghost-Prime can do, for the agents (ghost_help, research)
import { manualRows } from "./settings-hub.js"; // the floating Spotify pill over the page (replaces the title-bar island)
import { setCli, setupCli } from "./cli-setup.js"; // the ghost CLI drives Studio and the agent over a private socket // Claude controls this browser over MCP
import { answerPermission, setupPermissions, setupUiPermissions } from "./permissions-flow.js";
import { omniClose, omniInput, preconnect } from "./omnibox.js";
export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// An incognito window's new tab says what is and isn't kept (ui/incognito.html, electron/incognito.js).
export const NEW_TAB_URL = pathToFileURL(path.join(ROOT, isIncognito() ? "ui/incognito.html" : "ui/newtab.html")).href;
export const PARTITION = "persist:claude";

app.setName("Ghost-Prime Browser");
// Profiles (electron/profiles.js): this process runs one of them, in its own data folder; the
// base folder holds the list and Ghost-Prime's shared account. Tests use a throwaway base.
// An incognito window (electron/incognito.js) runs on a throwaway data folder instead, deleted when it closes.
export const INCOGNITO = isIncognito();
const incognitoDir = INCOGNITO ? prepareIncognito(process.env.GP_USER_DATA || app.getPath("userData")) : null;
if (INCOGNITO) { wipeAfterExit(incognitoDir); app.on("will-quit", () => wipeIncognito(incognitoDir)); }
else cleanIncognito(); // folders an incognito window left behind when it crashed
export const profiles = new Profiles(incognitoDir || process.env.GP_USER_DATA || app.getPath("userData"));
export const profile = profiles.pick();
app.setPath("userData", profile.dir);
// One window per profile: opening a profile that's already open just brings its window up.
if (!app.requestSingleInstanceLock()) app.exit(0);
if (process.env.GP_DOWNLOADS) app.setPath("downloads", process.env.GP_DOWNLOADS);
claimInstance(); // one app per profile: a second launch hands over its link (electron/mini-window.js)
// Playwright attaches to our own tabs over CDP. Port 0 = pick a free port; Chromium
// writes the chosen one to DevToolsActivePort. It only listens on localhost.
export const portFile = path.join(app.getPath("userData"), "DevToolsActivePort");
fs.rmSync(portFile, { force: true });
app.commandLine.appendSwitch("remote-debugging-port", "0");
// In the ChromeOS Linux container the GPU process occasionally fails to start;
// keep retrying (falling back to software rendering) instead of quitting.
app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
// GP_SOFTWARE_GL=1 (tests on a virtual display, scripts/run-e2e.sh): WebGL through Chromium's own software
// renderer, so the 3D ghost and Show me's 3D scenes draw without a graphics card.
if (process.env.GP_SOFTWARE_GL === "1") { app.commandLine.appendSwitch("use-gl", "angle"); app.commandLine.appendSwitch("use-angle", "swiftshader"); app.commandLine.appendSwitch("enable-unsafe-swiftshader"); app.commandLine.appendSwitch("ignore-gpu-blocklist"); }
setupIdentity(); // present as standard Chrome, so sites like Google let you sign in
registerInternalScheme(); // ghost://history, ghost://bookmarks, ghost://downloads

export const timer = new IslandTimer(); // a countdown or focus session on the island (island-timer.js)
export const reader = new Reader(); // reader mode (electron/reader.js)
// Conversations on providers other than Claude live here, keyed by a "mem:…" session id, so the
// rest of the app treats them like Agent SDK sessions (they last until the app quits).
export const providerConvs = new Map();
export const updater = new Updater(); // an installed build that `npm run build` replaced offers a restart
export const pending = new Map(); // question/approval id -> { resolve, kind }

export const send = (channel, data) => {
  if (channel === "agent:event") try { S.ghostChat?.seen(data); } catch {} // the ghost chat shows the sidebar's conversation (electron/ghost-chat.js)
  return S.win && !S.win.isDestroyed() && S.win.webContents.send(channel, data);
};

// Settings that survive restarts (just the theme for now).
const settingsFile = path.join(app.getPath("userData"), "settings.json");
export const settings = (() => {
  const defaults = { theme: "night", searchSuggestions: true, verticalTabs: false, verticalTabsCollapsed: false,
    darkPages: "match", darkExceptions: [], backdrop: false, // darkPages: "match" (the theme) | "force" | "off"
    // How the agent authenticates: "key" (own API key, isolated) | "token" (your Claude login via
    // `claude setup-token`, isolated) | "login" (your Claude Code login, shared) | null (not chosen yet)
    // | a provider id from src/providers.js ("gemini", "openai", "openrouter", "ollama"…)
    agentAuth: null,
    lastClaudeAuth: null, // the Claude mode to go back to after trying another provider
    providers: {}, // other providers' model lists, chosen models and addresses (electron/ai-providers.js)
    fallback: true, fallbackOrder: [], // when an AI fails (key, credit, limits, outage), continue on the next connected one
    restoreTabs: true, // reopen last session's tabs on startup
    sidebarAtStart: "closed", // the Ghost-Prime sidebar when the window opens: "closed" | "open"
    // The browser is its own app: its sidebar chat runs its own AI ("browser"), and the
    // Ghost-Prime PC app can't drive its tabs, unless the user turns these on.
    appLink: false, // let the Ghost-Prime PC app work in our tabs (ghost-link.js)
    appLinkChosen: false, // the user set appLink themselves (before this, it was on by default)
    mcpServer: false, // let Claude (Claude Code, Claude Desktop) see and control this browser over MCP (mcp-setup.js)
    chatSource: "browser", // the sidebar chat: "browser" (its own AI) | "app" (the PC app's chat)
    model: null, // the agent's model from the picker; null = BROWSER_AGENT_MODEL or Opus 5.5
    userName: "", wallpaper: "ghost", startupAnimation: true, // new-tab greeting, wallpaper (electron/wallpaper.js), startup animation
    accent: "crimson", // UI accent colour (ui/fx-accent.css): crimson | violet | cyan | mint | amber | rose | auto (match wallpaper)
    reduceMotion: false, // force the calm, reduced-motion variants (ui/fx-motion.*) whatever the system says
    sounds: false, voiceAutoSend: false, // quiet UI sounds (ui/fx-sound.js); send dictated prompts without Enter
    adblock: true, adblockAllow: [], // block ads & trackers; hosts where the user allowed them
    customGradients: [], // the user's own gradient wallpapers (wallpaper.js cleanGradient)
    webPanels: [], webPanelLast: null, webPanelOpen: false, webPanelsStrip: true, // web panels (panels.js): [{ id, url, title, mobile, width }]
    extensions: [], // Chrome extensions to load on start (extensions.js): [{ id, path, enabled, source }]
    userscripts: false, // run userscripts and offer to install .user.js links (electron/userscripts-page.js); off until the user turns it on
    typing: { ms: 15, sites: {} }, // how fast the agent types, ms per keystroke: the default and per-site overrides (src/typing-speed.js)
    sleepAfter: 30 }; // minutes before a tab you're not looking at lets go of its page (0 = never)
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(settingsFile, "utf8")); } catch {}
  // appLink used to default to on; an old saved "true" the user never picked goes back to off.
  if (!saved.appLinkChosen) saved.appLink = false;
  return { ...defaults, ...saved };
})();
export const saveSettings = () => { try { fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch {} };
// ?k= unlocks the page's data on ghost://newtab (electron/newtab-data.js).
// The hash carries the theme, plus the accent when it isn't the default: #night or #day.violet;
// a colour taken from the wallpaper travels as .c<hex> (#night.c3366ff, rebuilt by ui/accent-palette.js),
// and .rm asks for reduced motion.
export const newTabUrl = () => {
  const look = accentLook();
  const accent = look.name === "custom" ? `.c${look.hex.slice(1)}` : look.name !== "crimson" ? `.${look.name}` : "";
  return `${NEW_TAB_URL}?k=${NEWTAB_KEY}#${settings.theme}${accent}${settings.reduceMotion ? ".rm" : ""}${gradientHash(settings)}`; // .g…: the browser gradient (ui/gradient-theme.js)
};

// Theme for the views drawn above the page (palette, tab preview), like the suggestion popup's.
export function overlayLook() {
  const look = accentLook();
  const accent = look.name !== "crimson" ? `accent-${look.name}` : null; // ui/fx-accent.css
  return { theme: settings.theme, accentClass: accent, vars: look.vars ?? null, reduced: !!settings.reduceMotion, grad: overlayGradient(), // grad: the browser gradient (ui/overlay-look.js)
    video: S.videoWall?.payload("lock") ?? null }; // the lock screen plays the video wallpaper (ui/lock.js)
}

function sendTabLayout() {
  send("ui:tab-layout", { vertical: settings.verticalTabs, collapsed: settings.verticalTabsCollapsed });
}
function setTabLayout(changes) {
  Object.assign(settings, changes);
  saveSettings();
  sendTabLayout();
}

// ---------- Dark mode for websites ----------

export const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ""; } };









export const ACCENTS = [["sage", "Sage Slate"], ["crimson", "Crimson"], ["violet", "Violet"], ["cyan", "Cyan"], ["mint", "Mint"], ["amber", "Amber"], ["rose", "Rose"]];
// Hex values the in-page agent cursor uses (src/overlay.js), per accent.
export const ACCENT_POINTER = {
  sage: { a: "#86c5a4", b: "#4f8f70", e: "#a9d8bf", ink: "#9fd3b7" },
  crimson: { a: "#ff1a3c", b: "#d0001f", e: "#ff4d2e", ink: "#ff8a9a" },
  violet: { a: "#9b5cff", b: "#6a2ae0", e: "#c86bff", ink: "#c9a8ff" },
  cyan: { a: "#18c8ff", b: "#0083c4", e: "#3df0ff", ink: "#8fe4ff" },
  mint: { a: "#2ee6a6", b: "#0a9a6a", e: "#8cf5c4", ink: "#9af5d2" },
  amber: { a: "#ffb020", b: "#d07000", e: "#ff7a1a", ink: "#ffd27a" },
  rose: { a: "#ff5fa2", b: "#c2185b", e: "#ff8fb8", ink: "#ffa8cb" },
};




// ---------- Agent ----------

// The sidebar's state: the shown chat's (the active tab's), and every tab's chat for the tab strip
// (chats: [{ tab, state: running | waiting | paused | queued, attention: approval | ask | done }]).
export function status() {
  const slot = S.tabChats?.shown() ?? null;
  S.lastStep = slot?.abortController ? slot.lastStep : null;
  S.gaming?.refresh();
  refreshIsland();
  send("agent:status", { tab: slot?.tabId ?? null, running: !!(slot?.abortController || slot?.queued), queued: !!slot?.queued, paused: !!slot?.control.paused,
    agentTab: slot?.abortController ? slot.tabId : null, chats: S.tabChats?.summary() ?? [], max: MAX_RUNS });
}
/** A tab a sidebar chat or a background job is working in. */
const agentWorksIn = (id) => !!S.tabChats?.running().some((s) => s.tabId === id) || S.jobs.running.some((j) => j.tabId === id);





// What the agent's tools see of the tabs: each sidebar chat's own adapter (agent-run.js tabsFor), MCP's (mcpTabs).



// The agent's connection to the browser (shared by the sidebar and background jobs).
// The connection is let go after a while with nothing to do: while a debugging client is attached,
// Chromium treats every tab as visible, so background tabs would never be throttled (they'd run
// their timers and animations at full speed, and gaming mode couldn't freeze them).
export const AGENT_IDLE_MS = Number(process.env.GP_AGENT_IDLE_MS) || 30_000;


// The credentials environment for the Agent SDK, per account mode.
// "key" / "token": isolated (own credential, own config dir and HOME, clean env).
// "login": the SDK's default credentials, i.e. your Claude Code login.
export const envFor = (auth) => ({ key: () => S.account.env(), token: () => S.account.tokenEnv(), login: () => S.account.loginEnv() })[auth]?.();

/**
 * Runs one request over a set of tools on whichever AI is set up, reporting through onEvent.
 * sid: the conversation to continue (undefined for a new one). Returns the conversation's id.
 */


export const aiLabel = (auth) => (isProvider(auth) ? `${PROVIDERS[auth].short} (${shortModel(S.aiProviders.model(auth))})` : `Claude (${MODELS.find((m) => m.id === currentModel())?.label ?? currentModel()})`);



// The Claude login's Agent SDK takes seconds to start: Show me starts it when Alt+S opens (src/llm-stream.js prewarm).
llmStream.warm = ({ system }) => {
  const auth = smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID));
  if (settings.visualModel === "local" || !authReady(auth) || isProvider(auth) || auth === "key") return null;
  try { return prewarm({ system, env: envFor(auth), ...visualClaude() }); } catch { return null; }
};

// ---------- Background tasks, schedules, watchers (jobs.js, schedules.js, watchers.js) ----------

const when = (ts) => new Date(ts).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// What the agent's task tools do (src/tools.js); their answers go back to the model as text.
export const tasksApi = {
  background: ({ prompt, title, url }) => S.jobs.start({ prompt, title, url, source: "agent" }),
  schedule: (spec) => {
    const s = S.schedules.add(spec);
    return `Scheduled "${s.title}": ${s.whenText}. Next run: ${when(s.nextRun)}. It runs as a background task; the user can pause or delete it in the Tasks drawer.`;
  },
  watch: (spec) => {
    if (spec.first && spec.kind === "number" && parseNumber(spec.first.text) == null) {
      throw new Error(`There's no number in that spot (it says "${spec.first.text.slice(0, 80)}"). Pick the element that holds the price or count.`);
    }
    const w = S.watchers.add(spec);
    const now = w.last ? (w.kind === "number" ? w.last.value : `"${w.last.text.slice(0, 80)}"`) : "not read yet";
    return `Watching "${w.label}" (right now: ${now}). The user gets a notification when it ${w.conditionText}; it's checked every ${w.everyMinutes} minutes.`;
  },
  list: () => {
    const s = S.schedules.list(), w = S.watchers.list(), j = S.jobs.running;
    return [
      s.length ? `Scheduled tasks:\n${s.map((x) => `- "${x.title}": ${x.whenText}${x.enabled ? `, next ${when(x.nextRun)}` : " (paused)"}`).join("\n")}` : "No scheduled tasks.",
      w.length ? `Page watchers:\n${w.map((x) => `- "${x.label}": tells when it ${x.conditionText} (${x.url}); last value ${x.last?.value ?? "not read yet"}`).join("\n")}` : "No page watchers.",
      j.length ? `Running in the background:\n${j.map((x) => `- "${x.title}" (${x.status})`).join("\n")}` : "Nothing running in the background.",
    ].join("\n\n");
  },
  cancel: (name) => (S.schedules.remove(name) ? `Deleted the scheduled task "${name}".`
    : S.watchers.remove(name) ? `Stopped watching "${name}".` : `There's no scheduled task or watcher called "${name}". Use list_tasks to see them.`),
};

// Tab cleanup (tab-archive.js): archived tabs close, and a bar offers to undo.
export const archiveApi = {
  archive: (entries) => {
    // Never the tab someone is looking at, the agent is working in, or one playing sound.
    const keep = new Set([S.tabs.activeId, ...(S.tabChats?.running().map((c) => c.tabId) ?? []), ...[...S.tabs.tabs.values()].filter((t) => t.wc.isCurrentlyAudible()).map((t) => t.id)]);
    const items = S.tabArchive.add(entries.filter((e) => !keep.has(e.id)));
    for (const e of entries) if (!keep.has(e.id)) S.tabs.close(e.id);
    if (items.length) send("archive:done", { batch: items[0].batch, count: items.length, group: items[0].group });
    return items.length;
  },
  search: (q) => S.tabArchive.search(q),
  restore: (ids) => {
    const items = S.tabArchive.items.filter((i) => ids.includes(i.id));
    for (const i of items) S.tabs.create(i.url, { activate: false });
    S.tabArchive.remove(items.map((i) => i.id));
    return items.length;
  },
};




// After a recording is saved: Ghost-Prime suggests which typed values should become inputs.
export const INPUTS_SYSTEM = `You turn a recorded browser task into a reusable skill. Find the values that would change from one run to the next: things the user typed or chose that are specific to this run (a search term, a product, a date, a quantity, an address). Replace each in the steps with a {{name}} placeholder. Keep everything else exactly as written. Don't make inputs for fixed things (site addresses, button names) or for secrets. Reply with ONLY JSON: {"description": "one sentence on what the skill does", "params": [{"name": "snake_case", "question": "a short question to ask", "example": "the recorded value"}], "steps": [every step, same count and order]}`;


// ---------- The media island: live activity and the expanded panel (island-panel.js) ----------




timer.on("change", refreshIsland);
timer.on("done", ({ kind, label }) => {
  const [title, body] = kind === "focus" ? ["Focus session done", "Take a 5-minute break."] : kind === "break" ? ["Break's over", "Ready for the next one?"] : [`${label} is up`, "Time's up."];
  send("island:timer-done", { kind, title, body });
  if (!S.win?.isFocused()) notify(title, body);
});




// "#general · Gamers Hub", "Weekend plans", "Re: invoice"
export const messageWhere = (m) => (m.server ? `${m.channel} · ${m.server}` : m.channel || m.subject || m.label);


// What a task's system prompt gets: GHOST.md, which sites have notes, and the saved skills.
export const agentMemory = () => ({ ghost: S.memory.read(), sites: S.siteNotes.sites(),
  skills: S.skills.list().map(({ name, description }) => ({ name, description })) });

// ---------- Skills: teach by showing (electron/recorder.js), run, ask across tabs ----------







// The model the next task runs on. A model from the environment that isn't in the picker
// still shows (by its id) so the chip never lies about what runs. On another provider it's
// that provider's chosen model, labelled with the provider.
export const currentModel = () => settings.model || DEFAULT_MODEL;
export function modelInfo() {
  const auth = currentAuth();
  if (isProvider(auth)) {
    const id = S.aiProviders.model(auth);
    return { id, label: `${PROVIDERS[auth].short} · ${shortModel(id)}`, provider: auth, privateMode: privateMode(settings) };
  }
  const id = currentModel();
  const m = MODELS.find((x) => x.id === id);
  return { id, label: m?.label ?? id, provider: "claude" };
}
// "anthropic/claude-sonnet-5" → "claude-sonnet-5"; long local names are trimmed for the chip.
const shortModel = (id) => { const s = String(id ?? "").split("/").pop(); return s.length > 28 ? `${s.slice(0, 27)}…` : s; };
export function setModel(id) {
  if (!MODELS.some((m) => m.id === id)) return;
  settings.model = id;
  saveSettings();
  send("agent:model", modelInfo());
}
export function setProviderModel(provider, id) {
  if (S.aiProviders.setModel(provider, id)) send("agent:model", modelInfo());
}
// The Claude mode a "Claude" pick goes back to: the last one used, else whichever is set up.
export const claudeAuth = () => settings.lastClaudeAuth ?? (S.account.hasKey() ? "key" : S.account.hasToken() ? "token" : null);


// ---------- Browsing ----------


// ---------- Address bar suggestions ----------

export const omni = { seq: 0, items: [], rect: null, hideTimer: null };
export const remoteCache = new Map();



// Warming up a connection (DNS, TCP, TLS) to a site you're about to open: the link under the
// pointer, the top address-bar suggestion. At most once a minute per site.
export const warmed = new Map();




export const zoom = (d) => { const wc = S.tabs.active?.wc; if (wc) { wc.setZoomLevel(d === 0 ? 0 : wc.getZoomLevel() + d); S.tabs.notify(); } };
export const newTab = () => { S.tabs.create(); send("ui:focus-address"); };




// Screenshot of the visible page: saved to Downloads and copied to the clipboard.
export const screenshots = new Set(); // files we created, the only ones the UI may open



// ---------- Site permissions ----------

// Electron grants every permission by default; ask the user instead, like Chrome.
export const AUTO_ALLOW = new Set(["fullscreen", "pointerLock", "keyboardLock", "clipboard-sanitized-write", "mediaKeySystem", "speaker-selection"]);
export const ASKABLE = {
  geolocation: "know your location",
  notifications: "show notifications",
  midi: "use your MIDI devices",
  midiSysex: "use your MIDI devices",
  "clipboard-read": "see text and images you copy",
  "display-capture": "share your screen",
  "idle-detection": "know when you're using this device",
  "storage-access": "use cookies and site data",
  "top-level-storage-access": "use cookies and site data",
  "window-management": "manage windows on your displays",
  openExternal: "open a link in another app",
};
export const permRequests = new Map(); // id -> { callback, keys, wc }

export const originOf = (url) => { try { const o = new URL(url).origin; return o === "null" ? "file://" : o; } catch { return url; } };





// ---------- Vault: saved passwords ----------

// Each tab's Vault script (electron/vault-preload.cjs) asks for logins and reports
// sign-ins. Only tabs may ask, and the site is always the sending frame's own
// origin, so a page can only ever get the logins saved for its own site.
export const vaultOffers = new Map(); // offer id -> { tabId, url, username, password }
// Web panels get the Vault too; their offers are keyed by the panel id.
const tabFor = (wc) => [...S.tabs.tabs.values()].find((t) => t.wc === wc) ?? S.panels?.forWc(wc) ?? undefined;
const frameUrl = (e) => e.senderFrame?.url || e.sender.getURL();
export const pageUrl = (url) => { const u = new URL(url); return u.origin + u.pathname; }; // no query or hash in the Vault







ipcMain.handle("vault:logins", (e) => {
  if (!tabFor(e.sender) || S.vault.locked) return null;
  return { theme: settings.theme,
    logins: S.vault.forUrl(frameUrl(e)).map((l) => ({ id: l.id, username: l.username, site: hostOf(l.origin), exact: l.exact })) };
});
ipcMain.handle("vault:fill", (e, id) => {
  if (!tabFor(e.sender)) return null;
  const login = S.vault.forUrl(frameUrl(e)).find((l) => l.id === id);
  return login ? { username: login.username, password: login.password } : null;
});
ipcMain.on("vault:submitted", (e, data) => {
  const tab = tabFor(e.sender);
  const url = frameUrl(e);
  const password = typeof data?.password === "string" ? data.password : "";
  if (!tab || !/^https?:/.test(url) || !password || password.length > 512) return;
  offerSave(tab, url, typeof data.username === "string" ? data.username.slice(0, 256) : "", password);
});
ipcMain.on("vault:username", (e, value) => {
  const tab = tabFor(e.sender);
  if (tab && typeof value === "string" && value && value.length <= 256) tab.vaultUser = { origin: originOf(frameUrl(e)), value, at: Date.now() };
});
ipcMain.on("vault:open", (e) => { if (tabFor(e.sender)) openInternal("vault"); });
ipcMain.on("vault:answer", (e, { id, action } = {}) => { if (e.sender === S.win?.webContents) answerVault(id, action); });

// ---------- Keyboard shortcuts ----------

// The window is frameless, so there is no menu bar to carry accelerators: main
// catches real keypresses in the UI and every tab with before-input-event, and the
// UI also forwards them (ui/app.js) for input that bypasses it, such as keys
// injected by tests. Both use the table below. Mostly Chrome's shortcuts.
export const ACTIONS = {
  newTab,
  closeTab: () => S.tabs.close(S.tabs.activeId),
  reopenTab: () => S.tabs.reopenClosed(),
  closeWindow: () => S.win.close(),
  focusAddress: () => send("ui:focus-address"),
  incognito: () => openIncognito(), // a new incognito window (electron/incognito.js)
  closeIncognito: () => closeIncognito(), // every incognito window this one opened
  toggleSidebar: () => send("ui:toggle-sidebar"),
  reload: () => navigate("reload"),
  hardReload: () => navigate("hardReload"),
  back: () => navigate("back"),
  forward: () => navigate("forward"),
  home: () => navigate("home"),
  nextTab: () => S.tabs.cycle(1),
  prevTab: () => S.tabs.cycle(-1),
  lastTab: () => S.tabs.activateIndex(-1),
  zoomIn: () => zoom(0.5),
  zoomOut: () => zoom(-0.5),
  zoomReset: () => zoom(0),
  reader: () => toggleReader(),
  find: () => send("ui:find", "open"),
  findNext: () => send("ui:find", "next"),
  findPrev: () => send("ui:find", "prev"),
  print: () => S.tabs.active?.wc.print({}, () => {}),
  savePage: () => savePage(),
  viewSource: () => viewSource(),
  screenshot: () => screenshot(),
  history: () => openInternal("history"),
  downloads: () => openInternal("downloads"),
  bookmarks: () => openInternal("bookmarks"),
  bookmark: toggleBookmark,
  vault: () => openInternal("vault"),
  extensions: () => openInternal("extensions"),
  clearData: () => openInternal("history", "?confirm=cookies"),
  fullscreen: () => S.win.setFullScreen(!S.win.isFullScreen()),
  pip: () => pictureInPicture(S.tabs.active?.wc),
  gaming: () => S.gaming?.toggle(),
  island: () => send("island:toggle-request"),
  verticalTabs: () => setTabLayout({ verticalTabs: !settings.verticalTabs }),
  appMenu: () => showAppMenu({ x: 8, y: 44 }),
  palette: () => S.overlays?.togglePalette(),
  splitView: () => S.tabs.toggleSplit(),
  pageDevTools: () => S.tabs.active?.wc.toggleDevTools(),
  appDevTools: () => S.win.webContents.toggleDevTools(),
  focusMode: () => setFocusMode(!S.focusMode),
  autoHide: () => setAutoHide(!(settings.autoHideChrome ?? !!settings.verticalTabs)), // Ctrl+Shift+F: show all the bars / auto-hide them
  togglePanel: () => S.panels?.toggle(),
  quit: () => app.quit(),
  lock: () => S.lock?.lockNow("manual"), // Ctrl+Alt+L (electron/lock.js)
};
for (let i = 1; i <= 8; i++) ACTIONS[`tab${i}`] = () => S.tabs.activateIndex(i - 1);
for (let i = 1; i <= 9; i++) ACTIONS[`space${i}`] = () => S.spaces?.switchIndex(i - 1); // Ctrl+Alt+1…9 (electron/spaces.js)

const SHORTCUTS = [
  [{ ctrl: true, key: "t" }, "newTab"],
  [{ ctrl: true, key: "n" }, "newTab"],
  [{ ctrl: true, shift: true, key: "n" }, "incognito"],
  [{ ctrl: true, key: "w" }, "closeTab"],
  [{ ctrl: true, key: "F4" }, "closeTab"],
  [{ ctrl: true, shift: true, key: "t" }, "reopenTab"],
  [{ ctrl: true, shift: true, key: "w" }, "closeWindow"],
  [{ ctrl: true, key: "l" }, "focusAddress"],
  [{ alt: true, key: "d" }, "focusAddress"],
  [{ key: "F6" }, "focusAddress"],
  [{ ctrl: true, key: "e" }, "toggleSidebar"],
  [{ ctrl: true, key: "r" }, "reload"],
  [{ key: "F5" }, "reload"],
  [{ ctrl: true, shift: true, key: "r" }, "hardReload"],
  [{ shift: true, key: "F5" }, "hardReload"],
  [{ ctrl: true, key: "F5" }, "hardReload"],
  [{ alt: true, key: "ArrowLeft" }, "back"],
  [{ alt: true, key: "ArrowRight" }, "forward"],
  [{ alt: true, key: "Home" }, "home"],
  [{ ctrl: true, key: "Tab" }, "nextTab"],
  [{ ctrl: true, shift: true, key: "Tab" }, "prevTab"],
  [{ ctrl: true, key: "PageDown" }, "nextTab"],
  [{ ctrl: true, key: "PageUp" }, "prevTab"],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => [{ ctrl: true, key: String(i) }, `tab${i}`]),
  [{ ctrl: true, key: "9" }, "lastTab"],
  [{ ctrl: true, key: "=" }, "zoomIn"],
  [{ ctrl: true, shift: true, key: "+" }, "zoomIn"],
  [{ ctrl: true, key: "-" }, "zoomOut"],
  [{ ctrl: true, key: "0" }, "zoomReset"],
  [{ ctrl: true, alt: true, key: "r" }, "reader"],
  [{ ctrl: true, key: "f" }, "find"],
  [{ key: "F3" }, "findNext"],
  [{ shift: true, key: "F3" }, "findPrev"],
  [{ ctrl: true, key: "g" }, "findNext"],
  [{ ctrl: true, shift: true, key: "g" }, "findPrev"],
  [{ ctrl: true, key: "p" }, "print"],
  [{ ctrl: true, key: "s" }, "savePage"],
  [{ ctrl: true, key: "u" }, "viewSource"],
  [{ ctrl: true, shift: true, key: "s" }, "screenshot"],
  [{ ctrl: true, key: "h" }, "history"],
  [{ ctrl: true, key: "j" }, "downloads"],
  [{ ctrl: true, shift: true, key: "o" }, "bookmarks"],
  [{ ctrl: true, key: "d" }, "bookmark"],
  [{ ctrl: true, shift: true, key: "Delete" }, "clearData"],
  [{ key: "F11" }, "fullscreen"],
  [{ alt: true, key: "p" }, "pip"],
  [{ ctrl: true, alt: true, key: "g" }, "gaming"],
  [{ ctrl: true, alt: true, key: "l" }, "lock"], // Lock Ghost-Prime now (electron/lock.js)
  ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => [{ ctrl: true, alt: true, key: String(i) }, `space${i}`]), // spaces
  [{ alt: true, key: "i" }, "island"],
  [{ ctrl: true, shift: true, key: "," }, "verticalTabs"], // Edge's shortcut
  [{ ctrl: true, shift: true, key: "<" }, "verticalTabs"], // same key with Shift on US layouts
  [{ ctrl: true, key: "k" }, "palette"],
  [{ ctrl: true, shift: true, key: "\\" }, "splitView"],
  [{ ctrl: true, shift: true, key: "|" }, "splitView"], // Shift+\ on US layouts
  [{ alt: true, key: "f" }, "appMenu"],
  [{ key: "F12" }, "pageDevTools"],
  [{ key: "F9" }, "focusMode"],
  [{ ctrl: true, shift: true, key: "f" }, "autoHide"],
  [{ ctrl: true, shift: true, key: "p" }, "togglePanel"], // web panels: the last one
  [{ ctrl: true, shift: true, key: "i" }, "appDevTools"],
  [{ ctrl: true, shift: true, key: "j" }, "pageDevTools"],
  [{ ctrl: true, shift: true, key: "q" }, "quit"],
  [{ ctrl: true, key: "q" }, "quit"],
];

const CHROMEBOOK = isChromebook();
function matchShortcut({ key, control, meta, shift, alt }) {
  // Chromebook top-row keys first (electron/chromebook-keys.js): null leaves a brightness/volume key to ChromeOS.
  const top = topRowAction({ key, control, meta, shift, alt }, { on: topRowOn(settings, CHROMEBOOK), layout: settings.chromebookLayout });
  if (top !== undefined) return top;
  const k = key.length === 1 ? key.toLowerCase() : key;
  return SHORTCUTS.find(([s]) => s.key.toLowerCase() === k.toLowerCase()
    && !!s.ctrl === !!(control || meta) && !!s.shift === !!shift && !!s.alt === !!alt)?.[1];
}

// Focus mode (F9): only the page and a floating address pill. Session only.
function setFocusMode(on) {
  S.focusMode = !!on;
  send("ui:focus-mode", S.focusMode);
}

function handleShortcuts(wc) {
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    // Esc leaves window fullscreen (F11), like Chrome; HTML5 fullscreen exits by itself.
    if (input.key === "Escape" && S.win.isFullScreen() && !S.tabs.fullscreenId) S.win.setFullScreen(false);
    // Esc typed into a page leaves focus mode (the UI handles its own Esc, see ui/fx-theme.js).
    if (input.key === "Escape" && S.focusMode && wc !== S.win.webContents && !S.tabs.fullscreenId) setFocusMode(false);
    let action = matchShortcut(input);
    // ghost://studio keeps the editor's own keys: Ctrl+S saves the file, Ctrl+F finds in it (electron/studio.js).
    if ((action === "savePage" || action === "find") && wc !== S.win.webContents && wc.getURL().startsWith("ghost://studio")) action = null;
    if (!action) { if (!S.lock?.locked && S.everyday?.hotkey(input)) event.preventDefault(); return; } // a trick's own hotkey; built-in shortcuts win (electron/tricks.js)
    event.preventDefault();
    if (S.lock?.locked && !["quit", "closeWindow"].includes(action)) return; // nothing behind the lock screen
    ACTIONS[action]();
  });
}

// ---------- Menus ----------


// ---------- Extensions ----------

// The toolbar's puzzle button shows while any extension is on.
function sendExtensions() {
  const list = S.extensions?.list() ?? [];
  send("ext:state", { count: list.filter((e) => e.enabled && e.loaded).length });
}

// "Load unpacked…" and "Install .crx or .zip…" on ghost://extensions.
async function pickExtension(kind) {
  const r = await dialog.showOpenDialog(S.win, kind === "folder"
    ? { title: "Load an unpacked extension (the folder with manifest.json)", properties: ["openDirectory"] }
    : { title: "Install an extension", properties: ["openFile"], filters: [{ name: "Extensions", extensions: ["crx", "zip"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return kind === "folder" ? S.extensions.addUnpacked(r.filePaths[0]) : S.extensions.addFile(r.filePaths[0]);
}

// From a Chrome Web Store page: install it, then show it on ghost://extensions.
export async function addStoreExtension(url) {
  try {
    const r = await S.extensions.addFromStore(url);
    send("ext:added", r);
    openInternal("extensions", `?n=${encodeURIComponent(`added:${r.id}`)}`);
  } catch (err) {
    openInternal("extensions", `?n=${encodeURIComponent(`error:${err.message}`)}`);
  }
}

// An extension's popup under the toolbar button, or its options page in a tab.
export function openExtensionPage(id, which) {
  const e = S.extensions.list().find((x) => x.id === id && x.loaded);
  if (!e) return;
  if (which === "popup" && e.popup) {
    const b = S.extAnchor ?? { right: S.win.getContentBounds().width - 60, bottom: 84 };
    showExtensionPopup({ win: S.win, partition: PARTITION, url: S.extensions.url(id, e.popup), anchor: b, theme: settings.theme, openTab: (u) => S.tabs.create(u) });
  } else if (e.options) {
    S.tabs.create(S.extensions.url(id, e.options));
  }
}

ipcMain.on("ext:menu", (_e, rect = {}) => {
  const n = (v) => Math.max(0, Math.min(10000, Number(v) || 0));
  showExtensionsMenu({ left: n(rect.left), right: n(rect.right), bottom: n(rect.bottom) });
});

// ---------- Tab groups and sleeping tabs ----------

ipcMain.on("group:menu", (_e, gid) => showGroupMenu(String(gid)));
ipcMain.on("group:toggle", (_e, gid) => { const g = S.tabs.groups.get(String(gid)); if (g) S.tabs.groupSet(g.id, { collapsed: !g.collapsed }); });
ipcMain.on("group:set", (_e, { id, name } = {}) => S.tabs.groupSet(String(id), { name: String(name ?? "") }));
ipcMain.on("tab:pin", (_e, id) => { const t = S.tabs.tabs.get(id); if (t) S.tabs.pin(id, !t.pinned); });

setInterval(() => {
  if (!S.tabs || !(settings.sleepAfter > 0)) return;
  S.tabs.sleepIdle(settings.sleepAfter, (t) => !!S.tabChats?.busy(t.id) || t.id === S.media?.current || t.id === S.linkActive);
}, Number(process.env.GP_SLEEP_CHECK_MS) || 60_000);

ipcMain.on("reader:toggle", () => toggleReader());

// ---------- Profiles ----------

// Opens a profile in its own window (its own process); if it's already open, that window comes up.
export { incognitoCount, openIncognito };
export function openProfile(id) {
  if (!profiles.get(id)) return;
  if (id === profile.id) { S.win?.show(); S.win?.focus(); return; }
  const args = [...process.argv.slice(1).filter((a) => !a.startsWith("--profile=")), `--profile=${id}`];
  // CHROME_DESKTOP is set by Chromium in this process; inherited, it stops the new one's GPU process starting.
  const { GP_PROFILE: _p, CHROME_DESKTOP: _c, ...env } = process.env;
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env });
  child.on("error", (e) => console.warn("[profiles] couldn't open:", e.message));
  child.unref();
}
const profileInfo = () => (INCOGNITO ? { id: "incognito", name: "Incognito", color: "incognito", count: 1, incognito: true }
  : { id: profile.id, name: profile.name, color: profile.color, count: profiles.list.length });
ipcMain.on("profile:menu", (_e, pos = {}) => showProfileMenu({ x: Math.round(Number(pos.x) || 0), y: Math.round(Number(pos.y) || 0) }));




// ---------- Updates ----------

// Tabs come back after the restart (session restore); a running task is stopped first.
export function restartToUpdate() {
  stopAll();
  saveSession(true);
  S.closing = true;
  updater.restart();
}
updater.on("ready", (info) => send("update:ready", info));

// ---------- Ad & tracker blocker ----------

export function adblockCount(id) {
  const wc = S.tabs.tabs.get(id)?.wc;
  return wc && !wc.isDestroyed() ? S.adblock.count(wc) : 0;
}

// Changes apply on reload: the page's requests and hiding CSS were decided when it loaded.
export function setAdblock(on) {
  settings.adblock = on;
  saveSettings();
  S.tabs.active?.wc.reload();
}

export function toggleAdAllow(url) {
  const host = hostOf(url);
  if (!host) return;
  settings.adblockAllow = settings.adblockAllow.includes(host) ? settings.adblockAllow.filter((h) => h !== host) : [...settings.adblockAllow, host];
  saveSettings();
  S.tabs.active?.wc.reload();
}


// ---------- Ghost-Prime app link ----------

// The PC app opens us with --ghost-link when its agent needs a browser (pc-app tools/browser.js):
// that turns the link on for this run only, without changing the saved appLink choice.
export const linkWanted = () => settings.appLink || S.linkFromApp;




// ---------- Sidebar chat source ----------
// "browser": the sidebar is the browser's own agent (runTask). "app": it shows the Ghost-Prime
// PC app's conversation (the app's /chat mirror over the link) and sends what you type to the
// app as a task, like the extension's PC-app mode. Needs nothing else on: it talks to the app's
// bridge directly, whether or not the app may drive our tabs.




// ---------- Ghost mode, voice, sounds ----------

export const fxSettings = () => ({ sounds: settings.sounds, voiceAutoSend: settings.voiceAutoSend, reduceMotion: !!settings.reduceMotion });


ipcMain.on("fx:minimap", (e, data) => { if (e.sender === S.win?.webContents) S.minimap?.update(data); });
ipcMain.on("fx:minimap-click", (e) => {
  if (!S.minimap?.owns(e.sender) || !S.win || S.win.isDestroyed()) return;
  S.win.webContents.focus();
  send("fx:open-sidebar");
});

// ---------- New tab, wallpaper and startup animation ----------

export const wallpapers = new Wallpapers(app.getPath("userData"));
const newtabData = () => S.newtabStore;
// While the startup animation plays, the page view stays at zero size: it's a native
// layer that would otherwise draw over the animation (ui/fx-intro.js).

export const customGradient = (id) => (CUSTOM_RE.test(id ?? "") ? settings.customGradients.find((g) => g.id === id) ?? null : null);


/** Every wallpaper, for the new-tab page's switcher. */







function releaseIntro() {
  clearTimeout(S.introTimer);
  if (!S.introHold) return;
  S.introHold = false;
  if (S.lastLayout) S.tabs?.setBounds(S.lastLayout);
  S.panels?.setHold(false);
}

ipcMain.handle("intro:config", (_e, { reduced } = {}) => {
  const play = !!settings.startupAnimation && process.env.GP_NO_INTRO !== "1" && !reduced && !settings.reduceMotion;
  if (play) {
    S.introHold = true;
    S.tabs?.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    S.panels?.setHold(true);
    clearTimeout(S.introTimer);
    S.introTimer = setTimeout(releaseIntro, 1600); // never hold the page back if the UI doesn't report in
  }
  const look = accentPayload();
  return { play, theme: settings.theme, accent: look.name, accentVars: look.vars };
});
ipcMain.on("intro:done", releaseIntro);
ipcMain.handle("wallpaper:get", () => currentWallpaper());

// ---------- Window ----------

const windowTitle = () => (profiles.list.length > 1 ? `Ghost-Prime Browser · ${profile.name}` : "Ghost-Prime Browser");
// Opening this profile again (from another window, or the launcher) brings this window up.
app.on("second-instance", (_e, argv) => {
  if (!S.win || S.win.isDestroyed()) return;
  // Already running when the PC app asks for us: join its bridge now (after the unlock, like startup).
  if (argv.includes("--ghost-link") && !S.linkFromApp) {
    S.linkFromApp = true;
    const go = () => S.link?.start();
    S.lock ? S.lock.whenUnlocked(go) : go();
  }
  if (S.win.isMinimized()) S.win.restore(); S.win.show(); S.win.focus();
});

function createWindow() {
  S.win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 800,
    minHeight: 500,
    title: windowTitle(),
    frame: false, // the UI draws its own tab strip and window controls
    backgroundColor: settings.theme === "day" ? "#f3eef0" : "#050505",
    webPreferences: { preload: path.join(ROOT, "electron/preload.cjs"), contextIsolation: true, sandbox: true },
  });
  Menu.setApplicationMenu(null);
  S.win.on("page-title-updated", (e) => { e.preventDefault(); S.win.setTitle(windowTitle()); }); // the taskbar names the profile
  S.win.loadFile(path.join(ROOT, "ui/index.html"));
  handleShortcuts(S.win.webContents);
  const winState = () => send("win:state", { maximized: S.win.isMaximized(), fullscreen: S.win.isFullScreen() });
  for (const ev of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) S.win.on(ev, winState);
  S.win.on("blur", () => { if (S.ahCover) { endAhCover(); send("ah:end"); } if (S.tabs?.peeking) { endPeek(); send("vt:peek-end"); } });
  // In the background or minimised, the UI's ambient animations (and new-tab pages') hold still.
  let asleepTimer = null;
  const setAsleep = (on) => {
    clearTimeout(asleepTimer);
    asleepTimer = setTimeout(() => {
      if (!S.win || S.win.isDestroyed()) return;
      send("ui:asleep", on);
      for (const t of S.tabs?.tabs.values() ?? []) {
        if (!t.wc.isDestroyed() && t.wc.getURL().startsWith(NEW_TAB_URL)) {
          t.wc.executeJavaScript(`document.body?.classList.toggle("is-asleep", ${on}); window.__gpAsleep = ${on};`).catch(() => {});
        }
      }
    }, on ? 1200 : 0); // a quick alt-tab doesn't freeze anything
  };
  S.win.on("blur", () => setAsleep(true));
  S.win.on("minimize", () => setAsleep(true));
  S.win.on("focus", () => setAsleep(false));
  S.win.on("restore", () => setAsleep(false));

  const ses = session.fromPartition(PARTITION);
  S.store = new Store(app.getPath("userData"));
  S.store.theme = settings.theme;
  S.store.reduceMotion = !!settings.reduceMotion;
  setPointerMotion({ reduced: !!settings.reduceMotion });
  // Video wallpapers (electron/video-wallpaper.js): gp-wall:// on both sessions, before the first accent.
  try {
    S.videoWall = setupVideoWallpaper({ win: S.win, root: ROOT, userData: app.getPath("userData"), settings, saveSettings, send, sessions: [ses],
      tabs: () => S.tabs, gaming: () => S.gaming, lock: () => S.lock, isNewTab: (url) => url.startsWith(NEW_TAB_URL), currentWallpaper,
      setWallpaper: (id) => setWallpaper(id), liveAccent, openInternal: (name) => openInternal(name) });
    setPageBackdrop((host) => S.videoWall?.pageBackdrop(host));
  } catch (err) { console.warn("[video-wall] not available:", err?.message ?? err); }
  // Browser colours (electron/browser-colours.js): the gradient, before the first accent (a custom one suggests it).
  S.colours = setupBrowserColours({ settings, saveSettings, send, store: S.store, kit: internalKit, liveAccent, accentNow: accentPayload, reduced: () => !!settings.reduceMotion,
    isNewTab: (url) => url.startsWith(NEW_TAB_URL), setTheme: (t) => setTheme(t), openInternal: (name) => openInternal(name) });
  applyAccent(); // store.accent, the cursor's colours (no tabs yet, so nothing to re-skin)
  // The lock screen goes up now, before any tab exists, when "Lock Ghost-Prime at startup" is on (electron/lock.js).
  try { S.lock = setupLock({ win: S.win, root: ROOT, userData: app.getPath("userData"), look: overlayLook, theme: () => settings.theme, openInternal: (name) => openInternal(name) }); }
  catch (err) { console.warn("[lock] not available:", err?.message ?? err); }
  S.downloads = new Downloads(ses, app.getPath("downloads"));
  S.account = new Account(profiles.base); // shared by every profile: one Ghost-Prime
  S.aiProviders = new AiProviders({ account: S.account, settings, saveSettings });
  ({ store: S.connectors, page: S.connectorsPage } = createConnectors({ dir: S.account.dir, theme: () => S.store.theme, auth: () => currentAuth(),
    providerLabel: (id) => PROVIDERS[id]?.label ?? null,
    // One-click sign-in (electron/mcp-oauth.js): the service's sign-in page opens in a tab, where
    // the user is likely signed in already; it closes when done, and ghost://connectors reloads.
    openTab: (url) => { const id = S.tabs.create(url); return () => { if (S.tabs.tabs.has(id)) S.tabs.close(id); }; },
    refresh: () => { for (const t of S.tabs.list()) if (t.url.startsWith("ghost://connectors")) S.tabs.tabs.get(t.id)?.wc.reload(); } }));
  S.usage = new Usage(S.account.dir);
  S.memory = new Memory(S.account.dir);
  S.siteNotes = new SiteNotes(S.account.dir);
  S.skills = new Skills(S.account.dir);
  S.historyIndex = new HistoryIndex(S.account.dir);
  S.tabArchive = new TabArchive(S.account.dir);
  S.highlights = new Highlights(S.account.dir);
  // Each profile's chats are its own (electron/chats.js); the default profile keeps the chats from before.
  S.chats = new ChatStore(profileChatsDir(profile.dir, { isDefault: profile.id === "default" && !INCOGNITO, sharedDir: S.account.dir }));
  S.vault = new Vault(app.getPath("userData"));
  S.permissions = new Permissions({ dir: app.getPath("userData") }); // the agent's permission rules
  // Before the ghost:// pages, which manage them; they load into the tabs' session in the background.
  S.extensions = new Extensions({ ses, dir: app.getPath("userData"), settings, saveSettings });
  S.extensions.on("change", sendExtensions);
  S.extensions.loadAll().catch((err) => console.warn("[extensions]", err.message));
  // A new key starts a new conversation: sessions belong to the account.
  const onKeyChange = () => { resetSessions(); send("agent:account", { hasKey: S.account.hasKey() }); };
  // ghost://local-ai: Ollama / LM Studio and the privacy options (electron/local-ai.js).
  const localAi = setupLocalAi({ kit: internalKit, store: S.store, settings, saveSettings, providers: () => S.aiProviders, getAuth: currentAuth, setAuth: setAgentAuth,
    onRouteChange: (agentChanged) => { if (agentChanged) resetSessions({ newChat: true }); send("agent:model", modelInfo()); } });
  S.studio = setupStudio({ settings, saveSettings, kit: internalKit, uiDir: path.join(ROOT, "ui"), nodeModules: path.join(ROOT, "node_modules"),
    win: () => S.win, theme: () => S.store.theme, ask: (text) => { S.win?.webContents.focus(); send("ui:ask", { text, run: true }); } });
  app.on("will-quit", () => S.studio?.stop()); // its terminals end with the browser
  serveInternalPages(ses, { store: S.store, downloads: S.downloads, uiDir: path.join(ROOT, "ui"), clearData, memory: S.memory, account: S.account, onKeyChange,
    siteNotes: S.siteNotes, skills: S.skills, runSkill: (s) => runSkillFlow(s), startRecording, historyIndex: S.historyIndex, tabArchive: S.tabArchive, highlights: S.highlights,
    spaces: () => S.spaces, routing: () => S.routing, // ghost://spaces, ghost://routing
    restoreArchived: (ids) => archiveApi.restore(ids), openUrl: (url) => S.tabs.create(url), ask: (payload) => { S.win?.webContents.focus(); send("ui:ask", payload); },
    importSkillFile: pickSkillFile, exportSkillFile: saveSkillFile, highlightsChanged: () => S.pageTools?.highlightsChanged(),
    messages: () => S.messages,
    // ghost://settings: the hub's switches call the same functions as the palette and app menu (electron/settings-hub.js).
    hub: () => ({ settings, saveSettings, send, nowPlaying: S.nowPlaying, typingSuggestions, setTheme, setAccent, setReduceMotion, setTabLayout, setAdblock, setDarkPages, setBackdrop, setFx, setAppLink, setMcp, setCli,
      tabNames: S.tabNames, gaming: S.gaming, messages: () => S.messages, limits: S.limits, showme: S.showme, localAi, habits: S.habits, modelLabel: () => modelInfo().label, ghostMode: () => S.ghostMode, twin: () => S.twin, voice: () => S.voice, voiceInput: () => S.voiceInput, lock: () => S.lock, everyday: () => S.everyday, videoWall: () => S.videoWall, colours: () => S.colours,
      counts: () => ({ boosts: S.boosts?.boosts?.list().length, userscripts: S.userscripts?.store.list().length, apps: S.miniApps?.apps?.list().length,spaces: S.spaces?.list?.length, routing: S.routing?.rules?.length,
        triggers: S.triggers?.triggers.list().length, companions: S.companions?.companions.list().length, library: S.library?.items?.length,
        connectors: S.connectors?.all().length, permissions: S.permissions?.rules().length, research: S.research?.list().length }) }),
    performance: () => S.limits &&((req, h) => performancePage(S.limits, { ...req, tabs: S.tabs }, h)), // ghost://performance
    // Each module's own ghost:// pages, tried in turn. A handler answers its hosts and returns null
    // (or a Promise of null) for the rest, so sync and async handlers mix in any order.
    extraPage: async (url, o) => {
      const pages = [
        () => S.twin?.page(url, o), // ghost://twin (electron/twin.js)
        () => S.rewind?.page(url, o), // ghost://runs (electron/rewind.js)
        () => S.market?.page(url, o), // ghost://market (electron/market.js)
        () => S.library?.page(url, o), () => S.companions?.page(url, o), () => S.research?.page(url, o), () => S.duels?.page(url, o),
        () => S.boosts?.page(url, o), () => S.miniApps?.page(url, o), () => S.drop?.page(url, o), () => S.rooms?.page(url, o),
        () => S.triggers?.page(url, o), () => S.habits?.page(url, o), () => S.project?.page(url, o), () => localAi.page(url, o),
        () => S.meetings?.page(url, o), // ghost://meetings (electron/meetings.js)
        () => S.sidekick?.page(url, o), // ghost://clips (electron/sidekick.js)
        () => S.negotiator?.page(url, o), // ghost://negotiations (electron/negotiator.js)
        () => S.shadow?.page(url, o), // ghost://shadow (electron/shadow.js)
        () => S.ghostMode?.page(url, o), // ghost://away (electron/ghost-mode.js)
        () => S.voice?.page(url, o), // ghost://voice (electron/voice.js)
        () => S.voiceInput?.page(url, o), // ghost://voice-input (electron/voice-input.js)
        () => S.lock?.page(url, o), // ghost://lock (electron/lock.js)
        () => S.videoWall?.page(url, o), // ghost://video-wallpaper (electron/video-wallpaper.js)
        () => S.everyday?.page(url, o), // ghost://tricks, ghost://together (electron/everyday.js)
        () => permissionsPage(S.permissions, url, o, { theme: S.store.theme }), // ghost://permissions (electron/permissions.js)
        () => S.connectorsPage?.(url, o), // ghost://connectors (electron/connectors-page.js)
        () => S.userscripts?.page(url, o), // ghost://userscripts (electron/userscripts-page.js)
        () => S.wardrobe?.page(url, o), // ghost://wardrobe (electron/ghost-wardrobe.js)
        () => S.knowledge?.page(url, o), // ghost://concepts, ghost://palace (electron/knowledge.js)
        () => S.tutor?.page(url, o), // ghost://exam, ghost://explain (electron/tutor.js)
        () => S.studio?.page(url, o), // ghost://studio (electron/studio.js)
        () => S.colours?.page(url, o), // ghost://appearance (electron/browser-colours.js)
      ];
      for (const page of pages) {
        const out = await page();
        if (out != null) return out;
      }
      return null;
    },
    getAuth: currentAuth, setAuth: setAgentAuth, providers: S.aiProviders,
    usage: S.usage, reader,
    profiles: { list: () => profiles.list, current: () => profile.id, open: openProfile, colors: PROFILE_COLORS,
      add: (name, color) => profiles.add(name, color),
      update: (id, ch) => { profiles.update(id, ch); if (id === profile.id) { Object.assign(profile, profiles.get(id)); send("ui:profile", profileInfo()); S.win?.setTitle(windowTitle()); } },
      remove: (id) => profiles.remove(id) },
    fallback: { get: () => settings.fallback, set: (on) => { settings.fallback = !!on; saveSettings(); } },
    extensions: S.extensions, pickExtension, openExtensionPage, onExtensionAdded: (r) => send("ext:added", r),
    vault: S.vault, vaultImport, vaultExport, onVaultChange: vaultChanged, copy: (text) => clipboard.writeText(text),
    newtab: (S.newtabStore = new NewTabData({ dir: app.getPath("userData"), store: S.store, wallpapers, settings, saveSettings,
      closed: () => S.tabs?.closed ?? [],
      wallpaperApi: { current: currentWallpaper, choices: wallpaperChoices,
        set: (id) => (/^video:/.test(id) ? S.videoWall?.use(id.slice(6)) : setWallpaper(id, { fromNewTab: true })),
        chooseVideo: () => S.videoWall?.choose(),
        accent: () => { const { name, hex = null } = accentLook(); return { name, hex }; }, // the page re-skins itself in place
        save: saveGradient, remove: deleteGradient },
      // "Ask Ghost-Prime" from the new-tab page: the sidebar takes it as a task in that tab.
      ask: (text) => send("ui:ask", { text, run: true }),
      // The greeting's words from the lock screen settings, and the glance row (a timer, the next thing due, what's playing).
      greeting: () => S.lock?.greetingWords?.() ?? null,
      extras: () => {
        const cal = S.everyday?.together?.journal?.meta?.calendar;
        const today = new Date().toISOString().slice(0, 10);
        const due = (cal?.items ?? []).filter((i) => i?.title && String(i.due ?? "") >= today).sort((a, b) => String(a.due).localeCompare(String(b.due)))[0] ?? null;
        const m = S.lastMedia;
        return { timer: timer.state, due, media: m && m.title ? { title: m.title, artist: m.artist, playing: m.playing, host: m.tabId ? hostOf(S.tabs?.tabs.get(m.tabId)?.wc.getURL() ?? "") : null } : null };
      } })) });
  setupPermissions(ses);
  S.adblock = new AdBlocker({ dir: app.getPath("userData"), enabled: () => settings.adblock, allowed: (host) => settings.adblockAllow.includes(host) });
  S.adblock.attach(ses);
  S.adblock.load();
  // Counts change many times a second while a page loads: redraw the tab strip at most every 300ms.
  let countTimer = null;
  S.adblock.on("count", () => { countTimer ??= setTimeout(() => { countTimer = null; S.tabs?.notify(); }, 300); });
  setupSignInIdentity(ses);

  S.tabs = new TabManager(S.win, { partition: PARTITION, newTabUrl: newTabUrl(), preload: path.join(ROOT, "electron/vault-preload.cjs"),
    hooks: {
      menu: pageMenuItems,
      dark: (wc, url) => applyDarkMode(wc, darkModeFor(url)),
      // A new document: its injected CSS is gone, so reinsert rather than reuse the old key.
      ready: (wc, url) => {
        wc.__gpBackdropCss = null;
        if (backdropFor(url)) applyBackdrop(wc, true);
        const css = S.adblock.cssFor(url); // hide the boxes ads would have filled
        if (css) wc.insertCSS(css).catch(() => {});
      },
    } });
  S.colours.attachTabs(S.tabs); // "Match the current tab" listens to tab switches and pages' theme colours
  // The media island: what's playing, shown in the title bar (electron/media.js). Before any
  // tab exists, so restored tabs get its preload too.
  S.media = new MediaIsland({ tabs: S.tabs, session: ses, root: ROOT });
  S.media.on("state", (s) => { S.lastMedia = s; send("media:state", s); refreshIsland(); });
  S.nowPlaying = setupNowPlaying({ win: S.win, root: ROOT, media: S.media, settings, look: overlayLook, openTab: (id) => S.tabs.activate(id) });
  S.islandPanel = new IslandPanel(S.win, { preload: path.join(ROOT, "electron/overlay-preload.cjs"), file: path.join(ROOT, "ui/island-panel.html"),
    onAct: islandAct, onToggle: (open) => send("island:open", { open }) });
  // The pill itself: a click on the countdown pauses or resumes it.
  ipcMain.on("island:timer", (e, a) => { if (e.sender === S.win.webContents && ["pause", "stop"].includes(a)) islandAct({ action: `timer-${a}` }); });
  ipcMain.on("island:toggle", (e, rect) => {
    if (e.sender !== S.win?.webContents || !rect) return;
    S.islandPanel.update(islandState());
    // From a message popping in the pill: open the panel on its reply box.
    if (rect.messageId) { if (!S.islandPanel.visible) S.islandPanel.show(rect); S.islandPanel.send("island:focus-message", rect.messageId); return; }
    S.islandPanel.toggle(rect);
  });
  // Teach by showing: records the user's clicks and typing in every tab while it's on. Not
  // while Ghost-Prime works, since its clicks are real input too.
  S.recorder = new Recorder({ tabs: S.tabs, session: ses, root: ROOT, ipcMain, paused: () => anyRunning(),
    isInternal: (url) => url.startsWith(NEW_TAB_URL) });
  S.recorder.on("change", (s) => send("recorder:ui", { ...s, last: s.last ? describeSteps([s.last])[0] ?? null : null }));
  // Selection toolbar, highlights, translation, history text (electron/page-tools.js).
  S.pageTools = setupPageTools({ session: ses, root: ROOT, ipcMain, tabs: S.tabs, highlights: S.highlights, historyIndex: S.historyIndex, llm, settings, locale: app.getLocale() || "en-US",
    ask: (payload) => { S.win?.webContents.focus(); send("ui:ask", payload); },
    offerTranslate: (offer) => { if (offer.tabId === S.tabs.activeId) send("translate:offer", offer); } });
  // Boosts (per-site CSS/JS) and mini-apps, both made with the AI (electron/boosts.js, mini-apps.js).
  S.boosts = setupBoosts({ session: ses, root: ROOT, ipcMain, tabs: S.tabs, dir: S.account.dir, llm, store: S.store, openInternal });
  // Userscripts: off by default, and the agent has no tool for them; installing always shows the
  // user a confirmation card first. Never on the browser's own file:// pages (the new tab).
  S.userscripts = setupUserscripts({ session: ses, root: ROOT, ipcMain, tabs: S.tabs, dir: S.account.dir, settings, saveSettings, theme: () => S.store.theme, openInternal,
    isAppPage: (url) => url.startsWith(pathToFileURL(ROOT).href) });
  S.miniApps = setupMiniApps({ session: ses, root: ROOT, ipcMain, tabs: S.tabs, dir: S.account.dir, llm, store: S.store, openInternal,
    // Agentic apps (electron/app-agent.js): ghostApp.ai on the small-features AI, ghostApp.agent as background jobs, notify on the island.
    aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))), agentReady: () => authReady(currentAuth()),
    permissions: () => S.permissions, aiLabel: () => modelInfo().label,
    island: ({ label, text }) => { send("island:message", { id: null, label, sender: label, where: "App", preview: text }); if (!S.win?.isFocused()) notify(label, text); } });
  // Send to phone / receive from it, over the Wi-Fi; off until turned on (electron/drop-ui.js).
  S.drop = setupDrop({ app, tabs: S.tabs, store: S.store, send, openInternal, clipboard, shell, dialog, root: ROOT, win: () => S.win,
    hidePanel: () => S.islandPanel?.hide(), refreshIsland, notify });
  // Meeting notes: "Take notes" on the island for a tab in a call, only ever on a click (electron/meetings.js).
  S.meetings = setupMeetings({ app, tabs: S.tabs, store: S.store, settings, saveSettings, send, providers: S.aiProviders, llm, aiReady: () => authReady(currentAuth()),
    dir: S.account.dir, root: ROOT, openInternal, refreshIsland, hidePanel: () => S.islandPanel?.hide(), dialog, clipboard, win: () => S.win,
    micAllowed: (url) => S.store.permission(originOf(url), "media:audio") === "allow",
    startTask: ({ prompt, title }) => S.jobs.start({ prompt, title, source: "meeting" }),
    ask: (text) => { S.win?.webContents.focus(); send("ui:ask", { text, prefill: true }); } });
  setupTasks();
  // The Library: what the agents made, on ghost://library (electron/library-ui.js). After the tasks: it keeps their results.
  S.library = setupLibrary({ dir: S.account.dir, ipcMain, session: ses, tabs: S.tabs, downloads: S.downloads, jobs: S.jobs, chats: S.chats, store: S.store, send, win: () => S.win, openInternal,
    agentChats: () => S.tabChats?.running() ?? [],
    openChat: (id) => { if (S.tabChats?.busy(S.tabs.activeId)) return false; ipcMain.emit("chats:open", { sender: S.win?.webContents }, id); S.win?.webContents.focus(); send("fx:open-sidebar"); return true; } });
  S.miniApps.agent.attach({ jobs: S.jobs, schedules: S.schedules, library: S.library }); // agentic apps' background tasks, schedules and Library saves (electron/app-agent.js)
  S.plans = setupPlans({ win: () => S.win, settings, saveSettings, send, llm, aiReady: () => authReady(currentAuth()), runTask, isShown: (h) => !S.tabChats || S.tabChats.isShown(h) });
  // Run timelines and "Redo from here" / "Copy as skill" on ghost://runs (electron/rewind.js).
  S.rewind = setupRewind({ dir: S.account.dir, tabs: S.tabs, settings, skills: S.skills, chats: S.chats, send, stepText, openInternal, theme: () => S.store.theme, busy: () => !!S.tabChats?.busy(S.tabs.activeId),
    newChat: () => ipcMain.emit("agent:new", { sender: S.win?.webContents }), focusUI: () => S.win?.webContents.focus() });
  // Shared agent rooms: off until a room is created or joined (electron/rooms-ui.js).
  S.rooms = setupRooms({ app, tabs: S.tabs, jobs: S.jobs, store: S.store, openInternal, root: ROOT, notify, win: () => S.win, stepText, rewind: () => S.rewind,
    permissionRules: () => S.permissions?.rules() ?? [] });
  setupMessages(ses);
  setupGaming();
  // While locked, jobs, schedules and watchers hold (triggers follow jobs.isPaused); they pick up again on unlock.
  S.lock?.attach({ tabs: S.tabs, jobs: S.jobs, schedules: S.schedules, watchers: S.watchers, pump: () => { S.jobs.pump(); S.triggers?.pump?.(); } });
  setupTidyAndLimits();
  // Event triggers: messages, watchers, downloads and tabs start tasks, skills, notifications (electron/triggers-ui.js).
  S.triggers = setupTriggers({ dir: S.account.dir, jobs: S.jobs, schedules: S.schedules, messages: S.messages, watchers: S.watchers, downloads: S.downloads, tabs: S.tabs, skills: S.skills, store: S.store, notify, send, openInternal,
    isPaused: () => !!S.jobs.isPaused?.() });
  S.gaming.on("change", () => { if (!S.gaming.isOn) S.triggers.pump(); });
  // Companions: named specialists with their own instructions, sites, notes and schedule (electron/companions.js).
  S.companions = setupCompanions({ dir: S.account.dir, jobs: S.jobs, schedules: S.schedules, skills: S.skills, send, openInternal, copy: (text) => clipboard.writeText(text),
    theme: () => S.store.theme, win: () => S.win, ask: (payload) => { S.win?.webContents.focus(); send("ui:ask", payload); },
    drafts: () => S.builds?.pageDrafts }); // ghost://companions?draft=…: "Edit" on the ghost's preview card (electron/ghost-builds.js)
  S.companions.hookTriggers(S.triggers?.triggers); // a "companion" trigger action, when triggers are there
  // The ghost designs companions and proposes connectors, always as a card you confirm (electron/ghost-builds.js).
  try {
    S.builds = setupGhostBuilds({ dir: S.account.dir, companions: () => S.companions, triggers: () => S.triggers, connectors: () => S.connectors, skills: S.skills, schedules: S.schedules, llm, openInternal,
      aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))), running: () => !!S.tabChats?.busy(S.tabs.activeId),
      ask: (payload) => { S.win?.webContents.focus(); send("ui:ask", payload); }, offer: (payload) => askUI("approval", payload), // the offer is a card in the sidebar and the ghost chat
      quiet: () => S.shadow?.prefs?.()?.on === false || !!S.gaming?.isOn || !!S.lock?.locked, // Shadow's off switch, gaming mode, the lock
      senders: () => [S.win?.webContents, S.ghostChat?.window?.webContents].filter(Boolean) });
  } catch (err) { console.warn("[builds] not available:", err?.message ?? err); }
  S.market = setupMarket({ dir: S.account.dir, root: ROOT, skills: S.skills, companions: () => S.companions, boosts: () => S.boosts, miniApps: () => S.miniApps, tabs: S.tabs, store: S.store,
    copy: (text) => clipboard.writeText(text), openInternal }); // ghost://market (electron/market.js)
  // The Negotiator: "Negotiate <goal>", start_negotiation, cards in the sidebar and island, ghost://negotiations (electron/negotiator.js).
  try {
    S.negotiator = setupNegotiator({ dir: S.account.dir, tabs: S.tabs, messages: () => S.messages, llm, send, notify, openInternal, win: () => S.win, permissions: S.permissions,
      theme: () => S.store.theme, refreshIsland, copy: (text) => clipboard.writeText(text), testHosts: (() => { try { return JSON.parse(process.env.GP_TEST_APP_HOSTS || "{}"); } catch { return {}; } })() });
  } catch (err) { console.warn("[negotiator] not available:", err?.message ?? err); }
  // Habit autopilot: off by default; logs sites (and allowed sites' actions) on-device, offers routines once (electron/habits.js).
  try {
    S.habits = setupHabits({ dir: S.account.dir, settings, saveSettings, tabs: S.tabs, ipcMain, skills: S.skills, schedules: S.schedules, triggers: () => S.triggers?.triggers, send, openInternal,
      refreshIsland, hidePanel: () => S.islandPanel?.hide(), store: S.store, paused: () => anyRunning(), agentTab: agentWorksIn });
  } catch (err) { console.warn("[habits]", err.message); }
  // Personal Project process journal: off until a project exists and logging is on; allowed sites only (electron/project.js).
  try {
    S.project = setupProject({ dir: S.account.dir, root: ROOT, tabs: S.tabs, highlights: S.highlights, library: S.library, downloads: S.downloads, downloadsDir: () => app.getPath("downloads"), llm,
      aiReady: () => authReady(currentAuth()), send, notify, openInternal, refreshIsland, win: () => S.win, store: S.store, copy: (text) => clipboard.writeText(text),
      agentTab: agentWorksIn });
  } catch (err) { console.warn("[project]", err.message); }
  // Ghost Mode: while you're away, away tasks and replies only within your rules; a recap on return (electron/ghost-mode.js).
  S.ghostMode = setupGhostMode({ dir: S.account.dir, settings, saveSettings, messages: S.messages, jobs: S.jobs, permissions: S.permissions, llm, aiReady: () => authReady(currentAuth()), send, notify, openInternal,
    refreshIsland, theme: () => S.store.theme, showIsland: () => { if (!S.win || S.win.isDestroyed()) return; S.islandPanel.update(islandState()); if (!S.islandPanel.visible) S.islandPanel.show(S.islandPanel.rect); } });
  // Digital twin: learns how you write (opt-in, on this computer), drafts in your voice, routine auto-replies with undo (electron/twin.js).
  // Drafts prefer the local model whenever one is connected, for privacy.
  S.twin = setupTwin({ dir: S.account.dir, settings, saveSettings, messages: S.messages, tabs: S.tabs, panels: { all: () => S.panels?.all?.() ?? [] }, store: S.store, send, refreshIsland, openInternal,
    hidePanel: () => S.islandPanel?.hide(), away: () => !!S.ghostMode?.isAway?.(), local: () => S.aiProviders.connected(LOCAL_ID), permissions: S.permissions, // "block send" rules stop auto-replies
    llm: (o) => (S.aiProviders.connected(LOCAL_ID) ? complete({ ...o, provider: S.aiProviders.runtime(LOCAL_ID) }) : llm(o)) });
  if (process.env.GP_PERF === "1") logPerf(); // per-process CPU and memory, every 5 s
  for (const em of [S.jobs, S.recorder, S.downloads]) em.on("change", refreshIsland);
  S.tabs.on("change", refreshIsland);
  // Web panels share the tabs' session, Vault preload, dark mode, shortcuts and the media island.
  S.panels = new WebPanels({ win: S.win, tabs: S.tabs, settings, saveSettings, send, root: ROOT, look: overlayLook,
    preload: path.join(ROOT, "electron/vault-preload.cjs"),
    hooks: { shortcuts: handleShortcuts, media: S.media, dark: (wc, url) => applyDarkMode(wc, darkModeFor(url)), ready: (wc, url) => S.tabs.hooks.ready?.(wc, url),
      created: (wc) => S.messages?.watchPanel(wc) } });
  // Lyrics, media keys, artwork colours and per-tab volume (electron/lyrics.js, media-extras.js, tab-volume.js).
  setupLyrics({ media: S.media, send });
  setupMediaExtras({ app, media: S.media, tabs: S.tabs, ipcMain });
  S.volume = setupTabVolume({ tabs: S.tabs, ipcMain, send });
  S.link = new GhostLink({ tabs: S.tabs, downloads: S.downloads });
  S.agentMode = setupAgentMode({ win: () => S.win });
  setupMcp(); // starts the MCP server only if the user turned it on
  setupCli(); // the ghost CLI's socket (electron/cli-server.js), on unless turned off
  S.link.on("status", () => sendLinkStatus());
  S.link.on("activity", (id) => {
    // Ring the tab while the app works in it, until it has been quiet for a few seconds.
    S.linkActive = id;
    sendLinkStatus();
    clearTimeout(S.linkIdle);
    S.linkIdle = setTimeout(() => { S.linkActive = null; sendLinkStatus(); }, 4000);
  });
  // Link peek (Shift+click / long-press a link) and mini windows for links from other apps (electron/peek.js, mini-window.js).
  S.linkPeek = setupPeek({ win: S.win, tabs: S.tabs, root: ROOT, partition: PARTITION, llm, aiReady: () => authReady(currentAuth()), look: overlayLook });
  // Shadow agent: spots where Ghost-Prime could help and offers it in a chip; a tap is a normal task (electron/shadow.js).
  S.shadow = setupShadow({ session: ses, root: ROOT, ipcMain, tabs: S.tabs, send, settings, saveSettings, dir: S.account.dir, memory: S.memory, llm, jobs: S.jobs, openInternal,
    isLocal: () => { const a = smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID)); return a === LOCAL_ID && authReady(a); },
    gaming: () => !!S.gaming?.isOn, translate: (wc) => S.pageTools.translate(wc), locale: app.getLocale() || "en-US", kit: internalKit, theme: () => S.store.theme,
    langName: (c) => { try { return new Intl.DisplayNames([app.getLocale() || "en"], { type: "language" }).of(c) ?? c; } catch { return c; } } });
  S.gaming?.on("change", () => S.shadow?.refresh());
  // The voice every spoken feature uses: Kokoro, started on the first speak, unloaded when idle (electron/voice.js).
  try { S.voice = setupVoice({ userData: app.getPath("userData"), settings, saveSettings, gaming: S.gaming, openInternal, theme: () => S.store.theme }); }
  catch (err) { console.warn("[voice] the natural voice isn't available:", err?.message ?? err); }
  // Voice input: speech-to-text (local Whisper, else OpenAI/Gemini), push-to-talk in any app, calls (electron/voice-input.js).
  try {
    S.voiceInput = setupVoiceInput({ root: ROOT, userData: app.getPath("userData"), settings, saveSettings, providers: S.aiProviders, gaming: S.gaming, lock: S.lock, send, openInternal,
      theme: () => S.store.theme, look: overlayLook, win: () => S.win, tabs: S.tabs, agentReady: () => authReady(currentAuth()), agentBusy: () => !!S.tabChats?.busy(S.tabs.activeId), // a spoken request goes to the active tab's chat
      openSidebar: () => send("fx:open-sidebar"),
      ghostChat: () => S.ghostChat, // spoken requests go to the ghost chat when it's there (electron/ghost-chat.js ask)
      runAgent: (text, { hint } = {}) => { send("agent:event", { type: "user", text }); return runTask(text, { hint, via: "voice" }); } }); // the bubble in the sidebar (ui/app.js)
  } catch (err) { console.warn("[voice-input] not available:", err?.message ?? err); }
  // The sidebar's mic button (ui/fx-voice.js): 16 kHz mono PCM in, text out, through the same speech-to-text.
  ipcMain.handle("stt:dictate", async (e, pcm) => {
    if (e.sender !== S.win?.webContents || !S.voiceInput?.stt) return { error: "Speech-to-text isn't available." };
    if (!S.voiceInput.stt.available()) return { error: "no-engine" };
    try {
      const samples = pcm instanceof Float32Array ? pcm : new Float32Array(pcm?.buffer ?? pcm ?? []);
      if (samples.length < 1600 || samples.length > 16000 * 120) return { text: "" }; // under 0.1 s or over 2 minutes
      return { text: (await S.voiceInput.stt.transcribe({ pcm: samples, sampleRate: 16000 }, { purpose: "question" })).text ?? "" };
    } catch (err) { return { error: err?.code === "no-model" ? "no-model" : String(err?.message ?? err) }; }
  });
  // "Show me": hold Alt+S over a page and ask; the answer is spoken and drawn over it (electron/showme.js).
  S.showme = setupShowMe({ win: S.win, tabs: S.tabs, root: ROOT, llmSee, aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))),
    providers: S.aiProviders, settings, saveSettings, look: overlayLook, stt: S.voiceInput?.stt ?? null, // stt: the shared speech-to-text (electron/stt.js)
    llmStream, // Ghost Render: visuals streamed from a compact scene description (electron/ghost-render-ai.js)
    dir: S.account.dir, library: () => S.library }); // kept scenes (showme-history.json) and "Save to Library" scenes
  // …and on the whole screen, in any app, with a global hotkey (settings.screenMode, on by default).
  try {
    S.showme.attachScreen(createScreenOverlay({ root: ROOT, settings, saveSettings, look: overlayLook, locked: () => !!S.lock?.locked, // the global hotkey does nothing while locked
      transcribe: S.voiceInput || S.showme.voice() ? (wav) => S.showme.transcribe(wav) : null, // with voice input, the shared speech-to-text (it says how to set it up when it can't)
      onAsk: (p) => S.showme.screenAsk({ ...p, screenPrompt: SCREEN_PROMPT }) }));
  } catch (err) { console.warn("[screen] Show me on the screen isn't available:", err?.message ?? err); }
  // The game sidekick: Ctrl+Alt+H asks about the game frame, Ctrl+Alt+C clips the last 30 s, deals & patches in the island (electron/sidekick.js).
  try {
    S.sidekick = setupSidekick({ win: S.win, tabs: S.tabs, gaming: S.gaming, root: ROOT, settings, saveSettings, llmSee, store: S.store, look: overlayLook, refreshIsland, openInternal,
      aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))), companions: () => S.companions, hidePanel: () => S.islandPanel?.hide(),
      locked: () => !!S.lock?.locked, // Ctrl+Alt+H / Ctrl+Alt+C do nothing while locked
      showme: S.showme }); // a visual with the answer, drawn by Ghost Render over the game tab (electron/showme.js renderGrs)
  } catch (err) { console.warn("[sidekick] not available:", err?.message ?? err); }
  // The ghost buddy: reacts to the agent, timers, gaming and messages; flies to what Show me points at (electron/ghost-buddy.js).
  try {
    S.ghostBuddy = setupGhostBuddy({ win: S.win, tabs: S.tabs, root: ROOT, settings, saveSettings, look: overlayLook, timer, gaming: S.gaming, showme: S.showme, downloads: S.downloads,
      actions: { openSidebar: () => send("fx:open-sidebar"), openTasks: () => send("tasks:open"), openSettings: () => openInternal("settings"), openWardrobe: () => openInternal("wardrobe"), paused: () => !!shownChat()?.control.paused,
        chat: () => S.ghostChat?.toggle(), // a click on the ghost: the ghost chat (electron/ghost-chat.js)
        lock: () => S.lock?.lockNow("manual"), locked: () => !!S.lock?.locked, canLock: () => !!S.lock?.store.hasPassword, // "Lock Ghost-Prime" in its menu; hidden while locked (electron/lock.js)
        togglePause: () => { const c = shownChat(); if (!c?.abortController) return; if (c.control.paused) c.control.resume(); else { c.control.pause(); S.tabs?.tabs.get(c.tabId)?.wc.executeJavaScript(HIDE_POINTER).catch(() => {}); } status(); } } }); // the active tab's run
  } catch (err) { console.warn("[ghost] The ghost buddy isn't available:", err?.message ?? err); }
  try { S.wardrobe = setupWardrobe({ settings, saveSettings, root: ROOT, theme: () => S.store.theme, openInternal }); } // ghost://wardrobe (electron/ghost-wardrobe.js)
  catch (err) { console.warn("[ghost] The wardrobe isn't available:", err?.message ?? err); }
  // The study knowledge graph (electron/knowledge.js): off until turned on; other modules use knowledgeApi().
  try {
    S.knowledge = setupKnowledge({ dir: S.account.dir, llm, kit: internalKit, root: ROOT, theme: () => S.store.theme, openInternal, openUrl: (u) => S.tabs.create(u), showme: S.showme,
      ask: (p) => { S.win?.webContents.focus(); send("ui:ask", p); }, outfit: () => S.wardrobe?.effective() ?? null, quality: () => settings.ghostBuddy?.quality ?? "balanced" });
    S.knowledge.attach({ tabs: S.tabs, historyIndex: S.historyIndex, highlights: S.highlights, library: S.library });
  } catch (err) { console.warn("[knowledge] not available:", err?.message ?? err); }
  // MYP study tutors: the exam simulator and Explain it back (electron/tutor.js; practice and feedback only).
  try {
    S.tutor = setupTutor({ dir: S.account.dir, root: ROOT, settings, saveSettings, llm, library: () => S.library, tabs: S.tabs, timer, gaming: () => S.gaming, messages: () => S.messages,
      shadow: () => S.shadow, voiceInput: () => S.voiceInput, buddy: () => S.ghostBuddy, wardrobe: () => S.wardrobe, knowledge: () => S.knowledge, openInternal, theme: () => S.store.theme,
      focusMode: (on) => setFocusMode(on), win: () => S.win, aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))) });
  } catch (err) { console.warn("[tutor] not available:", err?.message ?? err); }
  // Companion ghosts beside the buddy while a companion works (electron/ghost-crew.js).
  try {
    S.ghostCrew = setupGhostCrew({ win: S.win, root: ROOT, settings, saveSettings, look: overlayLook, jobs: S.jobs, companions: () => S.companions, buddy: () => S.ghostBuddy,
      actions: { openSidebar: () => send("fx:open-sidebar"), openTasks: () => send("tasks:open"), openInternal } });
  } catch (err) { console.warn("[crew] Companion ghosts aren't available:", err?.message ?? err); }
  // Talk to the ghost: a chat beside it with the sidebar's conversation; "show me" questions presented by the ghost (electron/ghost-chat.js).
  try {
    S.ghostChat = setupGhostChat({ win: S.win, root: ROOT, settings, saveSettings, look: overlayLook, tabs: S.tabs, showme: S.showme, buddy: () => S.ghostBuddy,
      runAgent: (text, { hint } = {}) => { send("agent:event", { type: "user", text }); return runTask(text, { hint }); },
      post: (e) => agentEvent(e), answer: (id, value) => resolvePending(id, value), running: () => !!S.tabChats?.busy(S.tabs.activeId),
      openSidebar: () => { if (S.win.isMinimized()) S.win.restore(); S.win.show(); S.win.focus(); send("fx:open-sidebar"); },
      voiceInput: () => S.voiceInput, slash: () => S.slash });
  } catch (err) { console.warn("[ghost-chat] not available:", err?.message ?? err); }
  // "/" commands for the sidebar's composer and the ghost chat: shortcuts into existing features (electron/slash.js).
  try {
    S.slash = setupSlash({ tabs: S.tabs, skills: () => S.skills.list(), runSkill: (s) => runSkillFlow(s), companions: () => S.companions?.companions.list() ?? [],
      tricks: () => S.everyday?.tricks ?? null, palette: () => S.overlays?.palette?.sources?.commands?.() ?? [], highlights: S.highlights,
      translate: (wc, lang) => S.pageTools.translate(wc, lang ?? S.pageTools.target), showMe: S.ghostChat ? (q) => { S.ghostChat.present(q, { quiet: true }); return true; } : null,
      say: (text) => agentEvent({ type: "text", text }), openSidebar: () => send("fx:open-sidebar") });
  } catch (err) { console.warn("[slash] not available:", err?.message ?? err); }
  S.lock?.on("change", () => { S.ghostBuddy?.sync?.(); if (S.lock.locked) S.islandPanel?.hide(); }); // the buddy and the island panel stay out of sight while locked
  // Locked: every tab and web panel goes silent; unlocking puts back exactly the mute states from before.
  const lockMuted = new Map(); // webContents → was it muted before the lock
  const audible = () => [...(S.tabs?.tabs.values() ?? [])].map((t) => t.wc).concat(S.panels?.all?.()?.map((p) => p.wc ?? p.view?.webContents).filter(Boolean) ?? []).filter((wc) => wc && !wc.isDestroyed());
  S.lock?.on("lock", () => { for (const wc of audible()) if (!lockMuted.has(wc)) { lockMuted.set(wc, wc.audioMuted); wc.setAudioMuted(true); } S.tabs?.notify(); });
  S.lock?.on("unlock", () => { for (const [wc, was] of lockMuted) if (!wc.isDestroyed()) wc.setAudioMuted(was); lockMuted.clear(); S.tabs?.notify(); });
  // A tab opened while locked starts muted too.
  S.tabs.on("created", (wc) => { if (S.lock?.locked && !lockMuted.has(wc)) { lockMuted.set(wc, false); wc.setAudioMuted(true); } });
  // Watch-along: notes beside a playing video, "Wait, what?" through Show me, flashcards to the Library (electron/watchalong.js).
  S.watchAlong = setupWatchAlong({ win: S.win, tabs: S.tabs, root: ROOT, media: S.media, llmSee, showme: S.showme, library: () => S.library, settings, saveSettings, look: overlayLook, openInternal, dialog,
    aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))),
    // The shared speech-to-text (local Whisper first, electron/stt.js), else meeting notes' OpenAI / Gemini path.
    transcribe: (wav, previous) => (S.voiceInput?.canTranscribe() ? S.voiceInput.transcribeWav(wav, { previous, purpose: "lecture" }) : S.meetings.transcribe(wav, previous)),
    canTranscribe: () => !!S.voiceInput?.canTranscribe() || !!S.meetings?.canTranscribe?.() });
  // Drag anything onto the ghost buddy → a ring of actions; Shadow's offers in the ghost's bubble (electron/ghost-drop.js, ghost-suggest.js).
  try {
    setupGhostDrop({ session: ses, root: ROOT, ipcMain, tabs: S.tabs, win: S.win, buddy: () => S.ghostBuddy, llm, llmSee, jobs: S.jobs, library: () => S.library, drop: () => S.drop, peek: () => S.linkPeek,
      watchAlong: () => S.watchAlong, showme: () => S.showme, pageTools: () => S.pageTools, send, clipboard, shell, openInternal });
    S.shadow?.attach({ ghost: setupGhostSuggest({ ipcMain, buddy: () => S.ghostBuddy, shadow: S.shadow }).sink, watchAlong: (tabId) => S.watchAlong?.start(tabId) });
  } catch (err) { console.warn("[ghost-drop] not available:", err?.message ?? err); }
  new MiniWindows({ win: () => S.win, tabs: S.tabs, root: ROOT, partition: PARTITION, settings, saveSettings, look: overlayLook,
    locked: () => !!S.lock?.locked, whenUnlocked: (fn) => (S.lock ? S.lock.whenUnlocked(fn) : fn()) }); // links from other apps wait while locked (electron/lock.js)
  // Spaces (sets of tabs) and link routing rules (electron/spaces.js, routing.js).
  S.spaces = new Spaces({ win: S.win, tabs: S.tabs, settings, saveSettings, send, openInternal });
  S.routing = new LinkRouter({ tabs: S.tabs, settings, saveSettings, spaces: S.spaces, panels: () => S.panels });
  routeExternalLinks(S.routing);
  // Everyday AI: ghost tricks, the "together" journal and moods, the daily check-in after the greeting (electron/everyday.js).
  try {
    S.everyday = setupEveryday({ dir: S.account.dir, userData: app.getPath("userData"), settings, saveSettings, tabs: S.tabs, spaces: () => S.spaces, panels: () => S.panels, timer,
      gaming: () => S.gaming, messages: () => S.messages, skills: S.skills, companions: () => S.companions, rewind: () => S.rewind, library: () => S.library, jobs: S.jobs, schedules: S.schedules, watchers: S.watchers,
      research: () => S.research, ghostMode: () => S.ghostMode, sidekick: () => S.sidekick, lock: S.lock, llm, send, win: () => S.win, openInternal, theme: () => S.store.theme,
      aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), S.aiProviders.connected(LOCAL_ID))), runSkill: (s) => runSkillFlow(s),
      ask: (text) => { S.win?.webContents.focus(); send("ui:ask", { text, run: true }); }, openTasks: () => { S.win?.webContents.focus(); send("tasks:open"); },
      showIsland: () => { if (!S.win || S.win.isDestroyed() || S.lock?.locked) return; S.islandPanel.update(islandState()); if (!S.islandPanel.visible) S.islandPanel.show(S.islandPanel.rect, { focus: false }); }, // no focus: typing isn't interrupted
      hideIsland: () => S.islandPanel?.hide(), refreshIsland, islandFocused: () => !!S.islandPanel?.visible && !!S.islandPanel.lazy?.exists && S.islandPanel.view.webContents.isFocused() });
  } catch (err) { console.warn("[everyday] not available:", err?.message ?? err); }
  S.suggest = new SuggestPopup(S.win, { preload: path.join(ROOT, "electron/preload.cjs"), file: path.join(ROOT, "ui/suggest.html") });
  S.overlays = setupOverlays({ win: S.win, tabs: S.tabs, store: S.store, settings, saveSettings, send, root: ROOT, dataDir: app.getPath("userData"), newTabBase: NEW_TAB_URL,
    actions: ACTIONS, incognitoCount, matchShortcut, look: overlayLook, isBookmarked: (url) => S.store.isBookmarked(url), openInternal,
    setTheme, setAdblock, setDarkPages, setBackdrop,
    skills: () => S.skills.list(), runSkill: (s) => runSkillFlow(s), startRecording, recording: () => S.recorder.recording, askAboutTabs,
    creations: { commands: (web) => [...mcpCommands(), ...S.boosts.commands(web), ...S.miniApps.commands(), ...(S.market?.commands() ?? []),...(S.habits?.commands() ?? []), ...(S.project?.commands() ?? []), ...(S.companions?.commands() ?? []), ...(S.negotiator?.commands() ?? []), ...(S.library?.commands() ?? []), ...(S.showme?.commands() ?? []), ...(S.voice?.commands() ?? []), ...(S.voiceInput?.commands() ?? []), ...(S.sidekick?.commands() ?? []),...(S.ghostBuddy?.commands() ?? []), ...(S.ghostPet?.commands() ?? []), ...(S.ghostCrew?.commands() ?? []), ...(S.wardrobe?.commands() ?? []), ...(S.knowledge?.commands(web) ?? []), ...(S.tutor?.commands() ?? []),...(S.ghostChat?.commands() ?? []), ...(S.lock?.commands() ?? []), ...(S.videoWall?.commands() ?? []), ...(S.colours?.commands() ?? []), ...(S.everyday?.commands() ?? []), ...(S.watchAlong?.commands() ?? []), ...(S.rewind?.commands() ?? []), ...(S.duels?.commands() ?? []), ...(S.shadow?.commands() ?? []),
      ...(S.builds?.commands() ?? []), // Ask the ghost to connect an app… / to make a companion… (electron/ghost-builds.js)
      { id: "connectors", title: "Manage connectors", sub: "MCP servers Ghost-Prime can use", group: "Agent & tasks", icon: "code", run: () => openInternal("connectors"), keywords: "connectors mcp server tools github notion slack integrations plugins" },
      ...(S.userscripts?.commands() ?? [])] }, // Manage userscripts (electron/userscripts-page.js) + Companions, Ask <name>…
    cleanUpTabs, translatePage: () => S.pageTools.translate(S.tabs.active?.wc), messagesSettings: () => openInternal("messages"), startTimer: (m, kind) => timer.start(m, { kind }),
    gaming: () => !!S.gaming?.isOn, openTasks: () => { S.win?.webContents.focus(); send("tasks:open"); },
    tidyCommands: () => tidyCommands(), // tidy tab names, download names, resource limits, hot tabs
    spaceCommands: () => S.spaces?.paletteCommands() ?? [], // electron/spaces.js
    dropCommands: () => [...(S.drop?.commands() ?? []), ...(S.meetings?.commands() ?? []), ...(S.rooms?.commands() ?? [])], // send to phone (electron/drop-ui.js), meeting notes (meetings.js), shared rooms (rooms-ui.js, group "Agent & tasks")
    triggerCommands: () => [...(S.triggers?.commands() ?? []), ...(S.ghostMode?.commands() ?? []), ...(S.twin?.commands() ?? [])], // electron/triggers-ui.js, ghost-mode.js
    researchCommands: () => S.research?.commands() ?? [], // Deep research… (electron/research.js)
    prefill: (text) => { S.win?.webContents.focus(); send("ui:ask", { text, prefill: true }); } });
  // Ghost-Prime's manual for the agents (src/ghost-manual.js): the README plus what the app reports live.
  setManualLive(() => ({
    settings: manualRows({ settings, saveSettings, send }),
    commands: (S.overlays?.palette?.sources?.commands?.() ?? []).map((c) => ({ title: c.title, sub: c.sub, keys: c.keys, keywords: c.keywords })),
    shortcuts: SHORTCUTS.map(([k, action]) => ({ keys: [k.ctrl && "Ctrl", k.alt && "Alt", k.shift && "Shift", k.key].filter(Boolean).join("+"), action })),
  }));
  S.minimap = new MiniMap(S.win, { preload: path.join(ROOT, "electron/preload.cjs"), file: path.join(ROOT, "ui/fx-minimap.html") });
  S.tabs.on("created", () => setImmediate(() => S.minimap.raise())); // "created" fires before the view is added
  setupUiPermissions(session.defaultSession);
  S.win.on("resize", omniClose);
  S.tabs.on("created", handleShortcuts);
  S.tabs.on("created", (wc) => wc.on("update-target-url", (_e, url) => { if (url) preconnect(url); })); // a link under the pointer
  // Reader mode: after each load, whether the page looks like an article (the address bar's book button).
  S.tabs.on("created", (wc) => wc.on("did-stop-loading", async () => {
    const tab = [...S.tabs.tabs.values()].find((t) => t.wc === wc);
    if (!tab || tab.asleep) return;
    const ok = await reader.check(wc);
    if (tab.wc === wc && tab.readerable !== ok) { tab.readerable = ok; S.tabs.notify(); }
  }));
  // Each tab's sidebar chat (electron/tab-chats.js): the sidebar follows the active tab; a closed tab's run stops.
  S.tabChats = new TabChats({ tabs: S.tabs });
  S.tabs.on("change", syncTabChats);
  S.tabs.on("change", (list) => {
    send("tabs", { list: S.spaces.strip(list).map((t) => ({ ...t, ...S.tabNames?.decorate(t), ...S.limits?.decorate(t), ...S.meetings?.decorate(t), bookmarked: S.store.isBookmarked(t.url), blocked: adblockCount(t.id) })), groups: S.tabs.groupList(), newTabUrl: NEW_TAB_URL });
    const active = list.find((t) => t.active);
    // Tabs keep closing after the window is gone (win is null then).
    if (active && S.win && !S.win.isDestroyed()) S.win.setTitle(active.url.startsWith(NEW_TAB_URL) ? "Ghost-Prime Browser" : `${active.title} · Ghost-Prime Browser`);
  });
  S.tabs.on("navigated", (url, title) => S.store.addVisit(url, title));
  S.tabs.on("change", (list) => newtabData()?.noteFavicons(list)); // favicons for the new-tab tiles
  S.tabs.on("change", () => saveSession());
  // A save-password offer goes with its tab.
  S.tabs.on("change", () => { for (const [id, o] of vaultOffers) if (!S.tabs.tabs.has(o.tabId) && !S.panels?.views.has(o.tabId)) answerVault(id, "dismiss"); });
  S.tabs.on("title", (url, title) => S.store.updateTitle(url, title));
  S.tabs.on("found", (id, r) => { if (id === S.tabs.activeId) send("find:result", { active: r.activeMatchOrdinal, matches: r.matches }); });
  // When a run's click opens a popup in the foreground, the run (and its chat) follows it.
  S.tabs.on("popup", (newId, openerId) => {
    const c = S.tabChats?.of(openerId);
    if (c?.abortController && S.tabs.activeId === newId && S.tabChats.move(c, newId)) { syncTabChats(); status(); }
  });
  S.downloads.on("change", (summary) => send("downloads", summary));
  S.downloads.on("done", (d) => { send("download:done", d); if (d.state === "completed") companion("download", { name: d.name }); });

  // On dom-ready (the UI's scripts have run), not did-finish-load: that also waits for web fonts,
  // which on a slow or offline connection would leave the window without tabs for a long time.
  S.win.webContents.once("dom-ready", () => {
    if (settings.sidebarAtStart === "open") send("ui:sidebar", true); // the UI starts with it closed
    send("ui:theme", settings.theme);
    send("ui:accent", accentPayload());
    send("fx:settings", fxSettings());
    send("agent:model", modelInfo());
    send("ui:profile", profileInfo());
    // Auto-hide the bars and sidebar (ui/fx-compact.js): on by default with vertical tabs; the island floats (electron/now-playing.js).
    send("ui:autohide", settings.autoHideChrome ?? !!settings.verticalTabs);
    send("ui:np-float", settings.nowPlaying !== "island");
    sendExtensions();
    startAppChat(); // the sidebar's chat source (its own AI, or the PC app's chat)
    if (updater.ready) send("update:ready", {});
    sendTabLayout();
    winState();
    // Locked at startup: no tab (and no restored page) is created until it's unlocked (electron/lock.js).
    const openTabs = () => {
      if (INCOGNITO && incognitoStartUrl()) S.tabs.create(incognitoStartUrl()); // "Open link in incognito window"
      else if (!restoreSession()) {
        S.tabs.create();
        send("ui:focus-address");
      }
      S.panels.restore();
      // Only after restore: a tab the app opened earlier would be saved over the last session.
      if (linkWanted()) S.link.start();
    };
    if (S.lock) S.lock.whenUnlocked(openTabs); else openTabs();
  });
  // Freeze the session as the window closes, before its tabs shut down one by one.
  S.win.on("close", () => { saveSession(true); S.closing = true; });
  S.win.on("closed", () => { stopAll(); S.link?.stop(); S.win = null; });
}

ipcMain.on("layout", (_e, rect) => {
  S.lastLayout = rect;
  if (!S.introHold) S.tabs?.setBounds(rect);
  if (process.env.GP_TEST_LAYOUT) console.log(`[layout] ${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`);
});
ipcMain.on("tab:new", () => { S.tabs.create(); send("ui:focus-address"); });
ipcMain.on("tab:close", (_e, id) => S.tabs.close(id));
ipcMain.on("tab:activate", (_e, id) => S.tabs.activate(id));
ipcMain.on("tab:menu", (_e, id) => showTabMenu(id));
ipcMain.on("nav", (_e, { action, value }) => navigate(action, value));
ipcMain.on("bookmark:toggle", toggleBookmark);
ipcMain.on("zoom:reset", () => zoom(0));
ipcMain.on("find", (_e, { text, forward = true, findNext = true }) => {
  const wc = S.tabs.active?.wc;
  if (!wc) return;
  if (!text) { wc.stopFindInPage("clearSelection"); send("find:result", { active: 0, matches: 0 }); return; }
  wc.findInPage(text, { forward, findNext });
});
ipcMain.on("find:stop", () => S.tabs.active?.wc.stopFindInPage("clearSelection"));
ipcMain.on("permission:answer", (_e, { id, allow }) => answerPermission(id, allow));
ipcMain.on("download:open", (_e, id) => S.downloads.open(id));
ipcMain.on("tab:mute", (_e, id) => { const t = S.tabs.tabs.get(id); if (t) { t.wc.setAudioMuted(!t.wc.audioMuted); S.tabs.notify(); } });
ipcMain.on("file:open", (_e, file) => { if (screenshots.has(file)) shell.openPath(file); });
ipcMain.on("file:show", (_e, file) => { if (screenshots.has(file)) shell.showItemInFolder(file); });
ipcMain.on("download:show", (_e, id) => S.downloads.show(id));
ipcMain.on("internal:open", (_e, name) => openInternal(name));
// The recording bar (ui/app.js).
ipcMain.on("recorder:start", (e) => { if (e.sender === S.win?.webContents) startRecording(); });
ipcMain.on("recorder:save", (e, name) => { if (e.sender === S.win?.webContents && S.recorder.recording) saveRecording(name); });
ipcMain.on("recorder:discard", (e) => { if (e.sender === S.win?.webContents) S.recorder.stop(); });
ipcMain.handle("history:suggest", (_e, typed) => S.store.suggest(String(typed ?? "")));
ipcMain.on("omni:input", (_e, data) => omniInput(data));
ipcMain.on("omni:select", (_e, i) => S.suggest.select(i));
ipcMain.on("omni:close", omniClose);
// The address bar lost focus: maybe to a click in the dropdown, so wait a moment.
ipcMain.on("omni:blur", () => { clearTimeout(omni.hideTimer); omni.hideTimer = setTimeout(omniClose, 250); });
ipcMain.on("suggest:pick", (_e, i) => {
  const item = omni.items[i];
  clearTimeout(omni.hideTimer);
  omniClose();
  if (!item) return;
  if (item.kind === "tab" && S.tabs.tabs.has(item.tabId)) S.tabs.activate(item.tabId);
  else navigate("go", item.text);
  send("ui:omni-done");
});
// In "PC app" chat mode the sidebar's messages go to the app instead of our own agent.
ipcMain.on("agent:send", (_e, text) => {
  if (settings.chatSource !== "app") return runTask(text);
  S.link.sendTask(text).catch((err) => send("appchat:note", { error: `Couldn't reach the Ghost-Prime PC app: ${err.message} Is it running?` }));
});
// Stop, pause, take over, new chat and the history act on the active tab's chat; other tabs' runs go on.
ipcMain.on("agent:stop", () => stopTask());
ipcMain.on("agent:pause", () => {
  const c = shownChat();
  if (!c?.abortController) return;
  c.control.pause();
  status();
  // The in-page cursor fades out with the energy frame (Motion spec: paused transition).
  S.tabs?.tabs.get(c.tabId)?.wc.executeJavaScript(HIDE_POINTER).catch(() => {});
});
ipcMain.on("agent:resume", () => { shownChat()?.control.resume(); status(); });
ipcMain.on("agent:new", () => {
  const c = shownChat();
  if (!c || c.abortController || c.queued) return;
  c.sessionId = undefined;
  c.attention = null;
  S.chats.startNew(c);
  status();
});
// Chat history: list, reopen (continuing the SDK session when it ran on the same account), delete.
// A chat opens in the active tab; one that is already open in another tab is shown there instead.
ipcMain.handle("chats:list", () => S.chats.list());
ipcMain.on("chats:open", (_e, id) => {
  const c = shownChat();
  if (!c || c.abortController || c.queued) return;
  const other = [...S.tabChats.slots.values()].find((s) => s !== c && s.chat?.id === id);
  if (other) { S.tabs.activate(other.tabId); return; }
  const chat = S.chats.open(id, c);
  if (!chat) return;
  const resumable = !!chat.sessionId && chat.auth === currentAuth() && (!chat.sessionId.startsWith("mem:") || providerConvs.has(chat.sessionId));
  c.sessionId = resumable ? chat.sessionId : undefined;
  send("chat:load", { id: chat.id, title: chat.title, events: chat.events, resumable });
});
ipcMain.on("chats:delete", (_e, id) => {
  const open = [...(S.tabChats?.slots.values() ?? [])].filter((s) => s.chat?.id === id);
  if (open.some((s) => s.abortController || s.queued)) return; // its run is still going in a tab
  for (const s of open) { s.chat = null; s.sessionId = undefined; }
  S.chats.delete(id);
});
ipcMain.on("agent:answer", (_e, { id, value }) => resolvePending(id, value));
// "Always allow on this site" / "Always ask" on an approval card that a permission rule raised.
ipcMain.on("permissions:always", (e, { site, category, policy } = {}) => {
  if (e.sender === S.win?.webContents && site && (policy === "allow" || policy === "ask")) S.permissions?.set(site, category, policy);
});

// ---------- Restoring tabs on startup ----------

const sessionFile = path.join(app.getPath("userData"), "session.json");

function saveSession(now = false) {
  if (S.closing && !now) return;
  if (S.lock?.holdingTabs) return; // locked at startup: last session's tabs aren't open yet, so keep the saved ones
  clearTimeout(S.sessionTimer);
  const write = () => { try { fs.writeFileSync(sessionFile, JSON.stringify(S.tabs.snapshot())); } catch {} };
  if (now) write(); else S.sessionTimer = setTimeout(write, 1000);
}

function restoreSession() {
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(sessionFile, "utf8")); } catch {}
  if (!settings.restoreTabs || !saved?.tabs?.length) return false;
  // The new-tab page lives inside the app's folder, and each installed build has its own folder
  // (scripts/install-launcher.js): point a previous build's new-tab page at this build's.
  for (const t of saved.tabs) for (const e of t.entries ?? []) {
    // Also refreshes the per-launch key in its ?k= (electron/newtab-data.js).
    if (/^file:.*\/ui\/newtab\.html/.test(e.url ?? "")) {
      e.url = newTabUrl();
      delete e.pageState;
    }
  }
  S.tabs.restoreGroups(saved.groups);
  const ids = saved.tabs.slice(0, 40).map((t) => S.tabs.create(null, { restore: t, activate: false }));
  S.tabs.activate(ids[Math.min(saved.active, ids.length - 1)] ?? ids[0]);
  return true;
}

// The setup card's other providers: Gemini, OpenAI, OpenRouter, Groq, Ollama…
ipcMain.on("agent:provider", async (_e, { id, key, base, model, prompt } = {}) => {
  try {
    if (!isProvider(id)) throw new Error("Unknown provider.");
    const r = await S.aiProviders.connect(id, { key, base, model });
    setAgentAuth(id);
    send("agent:event", { type: "setup-done", mode: "provider", label: PROVIDERS[id].label, model: r.model });
    if (prompt) runTask(prompt);
  } catch (err) {
    send("agent:event", { type: "setup-error", message: err.message });
  }
});
// The setup card's "use my Claude Code login" choice.
ipcMain.on("agent:use-login", (_e, { prompt }) => {
  setAgentAuth("login");
  send("agent:event", { type: "setup-done", mode: "login" });
  if (prompt) runTask(prompt);
});
// The setup card's login-token choice: isolated, but on your Claude plan.
ipcMain.on("agent:token", (_e, { token, prompt }) => {
  try {
    S.account.setToken(token);
    setAgentAuth("token");
    send("agent:event", { type: "setup-done", mode: "token" });
    if (prompt) runTask(prompt);
  } catch (err) {
    send("agent:event", { type: "setup-error", message: err.message });
  }
});
ipcMain.on("agent:key", async (_e, { key, prompt }) => {
  try {
    await S.account.setKey(key);
    setAgentAuth("key");
    send("agent:event", { type: "setup-done" });
    if (prompt) runTask(prompt);
  } catch (err) {
    send("agent:event", { type: "setup-error", message: err.message });
  }
});
ipcMain.on("win:min", () => S.win?.minimize());
ipcMain.on("win:max", () => S.win && (S.win.isMaximized() ? S.win.unmaximize() : S.win.maximize()));
ipcMain.on("win:close", () => S.win?.close());
ipcMain.on("app:menu", (_e, pos) => showAppMenu(pos));
ipcMain.on("adblock:menu", (_e, pos) => showAdblockMenu(pos));
ipcMain.on("update:restart", restartToUpdate);
ipcMain.on("media:act", (_e, { action, arg } = {}) => S.media?.act(String(action), Number(arg)));
ipcMain.on("media:focus", () => {
  if (S.media?.current && S.tabs.tabs.has(S.media.current)) S.tabs.activate(S.media.current);
  else if (S.media?.current && S.panels?.has(S.media.current)) S.panels.open(S.media.current); // music in a web panel
});
ipcMain.on("model:menu", (_e, { x, y } = {}) => Menu.buildFromTemplate(modelItems()).popup({ window: S.win, x, y }));
ipcMain.on("backdrop:set", (_e, on) => setBackdrop(on));
ipcMain.on("darkpages:set", (_e, mode) => { if (["match", "force", "off"].includes(mode)) setDarkPages(mode); });
ipcMain.on("focus-mode:set", (_e, on) => setFocusMode(on));
ipcMain.on("tabs:collapse", (_e, collapsed) => { endPeek(); setTabLayout({ verticalTabsCollapsed: !!collapsed }); });
// Tab peek (ui/fx-peek.js): the UI asks for stills of the pages, shows them, says it's ready, and
// only then are the views hidden, so nothing flickers. Each request has its own number, so a
// late answer for a hover that already ended is dropped.
function endPeek() {
  S.peekSeq++;
  S.tabs?.setPeek(!!S.ahCover);
}
// Auto-hide (ui/fx-compact.js): the same stills, while a bar or panel slides in over the page.
function endAhCover() { S.ahSeq = (S.ahSeq ?? 0) + 1; S.ahCover = false; S.tabs?.setPeek(false); }
function setAutoHide(on) { settings.autoHideChrome = !!on; saveSettings(); send("ui:autohide", !!on); if (!on) endAhCover(); }
ipcMain.on("autohide:set", (_e, on) => setAutoHide(on));
ipcMain.on("ah:cover", async (_e, on) => {
  if (!on) return endAhCover();
  const seq = S.ahSeq = (S.ahSeq ?? 0) + 1;
  if (S.win.isFullScreen() || S.tabs.fullscreenId || S.focusMode) return send("ah:cover-shots", { seq, shots: null });
  const shots = await S.tabs.peekShots();
  if (seq === S.ahSeq) send("ah:cover-shots", { seq, shots });
});
ipcMain.on("ah:cover-ready", (_e, seq) => { if (seq === S.ahSeq) { S.ahCover = true; S.tabs.setPeek(true); } });
// The pointer left the bars: the page has the keyboard again. A click on the still: the live page gets it.
ipcMain.on("ah:focus-page", () => { if (!S.ahCover) S.tabs?.active?.wc?.focus(); });
ipcMain.on("ah:click", (_e, { x, y, button = "left" } = {}) => {
  endAhCover();
  const t = [...(S.tabs?.tabs.values() ?? [])].find((t) => t.visible && !t.wc.isDestroyed() && (() => { const b = t.view.getBounds(); return x >= b.x && x < b.x + b.width && y >= b.y && y < b.y + b.height; })());
  if (!t || !["left", "middle", "right"].includes(button)) return;
  const b = t.view.getBounds(), at = { x: Math.round(x - b.x), y: Math.round(y - b.y), button, clickCount: 1 };
  t.wc.focus();
  setTimeout(() => { if (t.wc.isDestroyed()) return; t.wc.sendInputEvent({ type: "mouseMove", ...at }); t.wc.sendInputEvent({ type: "mouseDown", ...at }); t.wc.sendInputEvent({ type: "mouseUp", ...at }); }, 30);
});
ipcMain.on("vt:peek", async (_e, on) => {
  if (!on) return endPeek();
  const seq = ++S.peekSeq;
  if (!settings.verticalTabs || !settings.verticalTabsCollapsed || S.focusMode || S.win.isFullScreen() || S.tabs.fullscreenId) return send("vt:peek-shots", { seq, shots: null });
  const shots = await S.tabs.peekShots();
  if (seq === S.peekSeq) send("vt:peek-shots", { seq, shots });
});
ipcMain.on("vt:peek-ready", (_e, seq) => { if (seq === S.peekSeq) S.tabs.setPeek(true); });
ipcMain.on("shortcut", (_e, keys) => {
  const action = matchShortcut(keys);
  if (action) ACTIONS[action]();
});

// Spotify, Netflix and other protected media need Google's Widevine module. castLabs'
// Electron build (castlabs/electron-releases, "+wvcus") has a `components` API that
// downloads it on first run and keeps it updated; stock Electron has none, and these
// sites then say playback of protected content isn't enabled. The window doesn't wait for it (waiting held up
// every start, profiles and incognito windows by up to 1.5 s): when it's ready, tabs on those sites reload.
const DRM_SITES = /(^|\.)(spotify|netflix|primevideo|amazon|disneyplus|hulu|max|hbomax|tidal|deezer|apple|crunchyroll|paramountplus|peacocktv)\.(com|tv)$/;
async function widevineReady() {
  const components = electronApi.components;
  if (!components?.whenReady) return;
  S.widevineLate = components.whenReady().then(() => true, (err) => { console.warn("[widevine] not available:", err?.message ?? err); return false; }); // createWindow follows up
}

app.whenReady().then(widevineReady).then(createWindow).then(() => {
  S.widevineLate?.then((ok) => {
    if (!ok || !S.tabs) return;
    console.log("[widevine]", JSON.stringify(electronApi.components?.status?.() ?? {}));
    for (const t of S.tabs.tabs.values()) { try { if (DRM_SITES.test(new URL(t.wc.getURL()).hostname)) t.wc.reload(); } catch {} }
  });
});
app.on("window-all-closed", () => app.quit());
