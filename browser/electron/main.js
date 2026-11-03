import { app, BrowserWindow, ipcMain, Menu, dialog, session, net, clipboard, shell, screen, Notification } from "electron";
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
import { ChatStore } from "./chats.js";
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
import { Control } from "../src/control.js";
import { setPointerAccent, setPointerMotion, HIDE_POINTER } from "../src/overlay.js";
import { accentForWallpaper } from "./accent-from-wallpaper.js";
import { setupVideoWallpaper } from "./video-wallpaper.js"; // video wallpapers, their effects and colour pickup
import { setPageBackdrop } from "./internal.js";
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
let wardrobe = null;
import { setupKnowledge } from "./knowledge.js"; // the study knowledge graph: ghost://concepts, ghost://palace (off until turned on)
let knowledge = null;
import { setupTutor } from "./tutor.js"; // MYP study tutors: the exam simulator (ghost://exam) and Explain it back (ghost://explain)
let tutor = null;
import { setupGhostDrop } from "./ghost-drop.js"; // drag anything onto the ghost
import { setupGhostSuggest } from "./ghost-suggest.js"; // Shadow's offers on the ghost
let ghostBuddy = null;
import { setupGhostChat } from "./ghost-chat.js"; // talk to the ghost: a chat beside it, the sidebar's conversation (electron/ghost-chat.js)
import { setupSlash } from "./slash.js"; // "/" commands in the sidebar and the ghost chat (electron/slash.js)
let ghostChat = null, slash = null;
import { setupGhostCrew } from "./ghost-crew.js"; // companion ghosts: each companion's own little ghost beside the buddy while it works
import { setupGhostPet } from "./ghost-pet.js"; // the ghost as a desktop pet (taskbar, title bars, music, games)
let ghostCrew = null, ghostPet = null;
import { setupLock } from "./lock.js"; // "Lock Ghost-Prime": Windows Hello or a password before any tab shows (electron/lock.js)
let lock = null;
let videoWall = null; // video wallpapers (electron/video-wallpaper.js)
import { setupEveryday } from "./everyday.js"; // ghost tricks, the "together" journal & moods, the daily check-in (electron/everyday.js)
let everyday = null;
import { MiniWindows, claimInstance, mini } from "./mini-window.js";
import { setupCompanions } from "./companions.js";
import { setupGhostBuilds } from "./ghost-builds.js"; // companions and connectors the ghost designs, always as a card you confirm
import { setupNegotiator } from "./negotiator.js";
import { randomUUID } from "node:crypto";
import { Permissions, permissionsPage } from "./permissions.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const NEW_TAB_URL = pathToFileURL(path.join(ROOT, "ui/newtab.html")).href;
const PARTITION = "persist:claude";

app.setName("Ghost-Prime Browser");
// Profiles (electron/profiles.js): this process runs one of them, in its own data folder; the
// base folder holds the list and Ghost-Prime's shared account. Tests use a throwaway base.
const profiles = new Profiles(process.env.GP_USER_DATA || app.getPath("userData"));
const profile = profiles.pick();
app.setPath("userData", profile.dir);
// One window per profile: opening a profile that's already open just brings its window up.
if (!app.requestSingleInstanceLock()) app.exit(0);
if (process.env.GP_DOWNLOADS) app.setPath("downloads", process.env.GP_DOWNLOADS);
claimInstance(); // one app per profile: a second launch hands over its link (electron/mini-window.js)
// Playwright attaches to our own tabs over CDP. Port 0 = pick a free port; Chromium
// writes the chosen one to DevToolsActivePort. It only listens on localhost.
const portFile = path.join(app.getPath("userData"), "DevToolsActivePort");
fs.rmSync(portFile, { force: true });
app.commandLine.appendSwitch("remote-debugging-port", "0");
// In the ChromeOS Linux container the GPU process occasionally fails to start;
// keep retrying (falling back to software rendering) instead of quitting.
app.commandLine.appendSwitch("disable-gpu-process-crash-limit");
setupIdentity(); // present as standard Chrome, so sites like Google let you sign in
registerInternalScheme(); // ghost://history, ghost://bookmarks, ghost://downloads

let win, tabs, store, downloads, suggest, account, memory, chats, vault, link, adblock, media, browser;
let sidebarTools; // the sidebar agent's browser tools ({ server, toolNames, tools, newTask }), from createBrowserServer
let siteNotes, skills, recorder; // memory for each site, taught skills, teach by showing
let jobs, schedules, watchers; // background agents, scheduled tasks, page watchers
let triggers; // "when X happens, do Y" (electron/triggers-ui.js; triggers.triggers is the engine)
let habits = null; // Habit autopilot: routines noticed on-device, offered once (electron/habits.js)
let project = null; // Personal Project process journal: opt-in evidence log on allowed sites (electron/project.js)
let companions = null; // named specialist agents: "@Iris …" (electron/companions.js)
let builds = null; // the ghost designs companions and proposes connectors; suggests a companion after 3 alike requests (electron/ghost-builds.js)
let negotiator = null; // "Negotiate <goal>": drafted messages within a walk-away limit (electron/negotiator.js)
let ghostMode = null; // Ghost Mode: away tasks and rule-bound auto-replies, ghost://away (electron/ghost-mode.js)
let voice = null; // the app's voice: speak IPC, ghost://voice, "Change voice…" (electron/voice.js)
let voiceInput = null; // speech-to-text, push-to-talk, conversation mode, ghost://voice-input (electron/voice-input.js)
let research = null; // deep research reports on ghost://research (electron/research.js)
let duels = null; // agent duels on ghost://duels (electron/duels.js)
let plans; // plan preview & progress (electron/plans.js)
let historyIndex, tabArchive, highlights, pageTools; // history by meaning, tab cleanup, highlights & notes, the in-page tools
let boosts, miniApps; // per-site CSS/JS (electron/boosts.js) and apps the AI makes (electron/mini-apps.js)
let userscripts = null; // Tampermonkey-style userscripts on ghost://userscripts (electron/userscripts-page.js)
let market = null; // the marketplace on ghost://market (electron/market.js)
let showme = null; // "Show me" (electron/showme.js)
let watchAlong = null; // Watch-along: notes, "Wait, what?" and flashcards for a video (electron/watchalong.js)
let drop; // send to phone / receive from it (electron/drop-ui.js, drop.js)
let rooms; // shared agent rooms: plan together over the LAN (electron/rooms-ui.js, rooms.js)
let meetings; // meeting notes from a call in a tab (electron/meetings.js)
let rewind = null; // every run's timeline, ghost://runs, redo from a step (electron/rewind.js)
let library; // everything the agents made: library.add(item) / list(query) / on("change") (electron/library.js, library-ui.js)
let permissions; // what the agent may do on each site: allow / ask / block (electron/permissions.js)
let messages; // Discord, Gmail, Instagram messages in the island (messages.js)
let sidekick = null; // the game sidekick in gaming mode (electron/sidekick.js)
let twin = null; // digital twin: your writing style, drafts in your voice, auto-replies, ghost://twin (electron/twin.js)
let gaming, gamingStats = null; // gaming mode (gaming.js) and its latest readout
let tabNames, limits; // tidy tab names (tab-names.js), resource limits and hot tabs (resource-limits.js)
const timer = new IslandTimer(); // a countdown or focus session on the island (island-timer.js)
let islandPanel, lastMedia = null, lastStep = null; // the media island's expanded panel; what's playing; the agent's current step
let aiProviders; // the other AI providers (electron/ai-providers.js)
let connectors, connectorsPage; // the user's MCP servers and ghost://connectors (electron/connectors.js)
let usage; // tokens and cost per provider per month (electron/usage.js)
const reader = new Reader(); // reader mode (electron/reader.js)
let extensions; // Chrome extensions in the tabs' session (electron/extensions.js)
// Conversations on providers other than Claude live here, keyed by a "mem:…" session id, so the
// rest of the app treats them like Agent SDK sessions (they last until the app quits).
const providerConvs = new Map();
let volume; // per-tab volume and mute-all (electron/tab-volume.js)
let overlays; // command palette, tab previews, split view (overlays.js)
let panels; // web panels beside the page (panels.js)
let spaces, routing; // spaces of tabs and link routing rules (spaces.js, routing.js)
let minimap; // Ghost mode's floating step card (fx-minimap.js)
let linkPeek = null; // link peek card: open(url) (peek.js), for the page menu's "Peek at link"
let shadow = null; // the Shadow agent's offers beside the island (electron/shadow.js)
const control = new Control();
const updater = new Updater(); // an installed build that `npm run build` replaced offers a restart
const pending = new Map(); // question/approval id -> { resolve, kind }
let seq = 0;
let sessionId;
let abortController = null;
let agentTab = null; // the tab the agent works in; the user can browse others meanwhile

const send = (channel, data) => {
  if (channel === "agent:event") try { ghostChat?.seen(data); } catch {} // the ghost chat shows the sidebar's conversation (electron/ghost-chat.js)
  return win && !win.isDestroyed() && win.webContents.send(channel, data);
};

// Settings that survive restarts (just the theme for now).
const settingsFile = path.join(app.getPath("userData"), "settings.json");
const settings = (() => {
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
    chatSource: "browser", // the sidebar chat: "browser" (its own AI) | "app" (the PC app's chat)
    model: null, // the agent's model from the picker; null = BROWSER_AGENT_MODEL or Opus 5.5
    userName: "", wallpaper: "ghost", startupAnimation: true, // new-tab greeting, wallpaper (electron/wallpaper.js), startup animation
    accent: "crimson", // UI accent colour (ui/fx-accent.css): crimson | violet | cyan | mint | amber | rose | auto (match wallpaper)
    glass: "bubble", // the panels' material: "bubble" (soap film, ui/gp-bubble.js) | "liquid" (frosted glass)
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
const saveSettings = () => { try { fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2)); } catch {} };
// ?k= unlocks the page's data on ghost://newtab (electron/newtab-data.js).
// The hash carries the theme, plus the accent when it isn't the default: #night or #day.violet;
// a colour taken from the wallpaper travels as .c<hex> (#night.c3366ff, rebuilt by ui/accent-palette.js),
// .rm asks for reduced motion, and .lq for liquid glass instead of soap bubbles.
const newTabUrl = () => {
  const look = accentLook();
  const accent = look.name === "custom" ? `.c${look.hex.slice(1)}` : look.name !== "crimson" ? `.${look.name}` : "";
  return `${NEW_TAB_URL}?k=${NEWTAB_KEY}#${settings.theme}${accent}${settings.reduceMotion ? ".rm" : ""}${settings.glass === "liquid" ? ".lq" : ""}`;
};

// Theme for the views drawn above the page (palette, tab preview), like the suggestion popup's.
function overlayLook() {
  const look = accentLook();
  const accent = look.name !== "crimson" ? `accent-${look.name}` : null; // ui/fx-accent.css
  return { theme: settings.theme, accentClass: accent, vars: look.vars ?? null, reduced: !!settings.reduceMotion, glass: settings.glass === "liquid" ? "liquid" : "bubble",
    video: videoWall?.payload("lock") ?? null }; // the lock screen plays the video wallpaper (ui/lock.js)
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

const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ""; } };

// The Ghost backdrop (our gradient behind websites) applies to web pages that
// aren't excepted, and needs force-dark so text stays readable on it.
function backdropFor(url) {
  return settings.backdrop && /^https?:/.test(url) && !settings.darkExceptions.includes(hostOf(url));
}

function darkModeFor(url) {
  // Ghost-Prime's own pages already follow the theme.
  if (url.startsWith(NEW_TAB_URL) || url.startsWith("ghost://") || url.startsWith("devtools://")) return "off";
  if (settings.darkExceptions.includes(hostOf(url))) return "off";
  if (backdropFor(url)) return "force";
  if (settings.darkPages === "force") return "force";
  if (settings.darkPages === "match") return settings.theme === "night" ? "dark" : "off";
  return "off";
}

function reapplyDarkMode() {
  for (const t of [...(tabs?.tabs.values() ?? []), ...(panels?.all() ?? [])]) {
    const url = t.wc.getURL();
    applyDarkMode(t.wc, darkModeFor(url));
    applyBackdrop(t.wc, backdropFor(url));
  }
}

function setBackdrop(on) {
  settings.backdrop = !!on;
  saveSettings();
  reapplyDarkMode();
}

function setDarkPages(mode) {
  settings.darkPages = mode;
  saveSettings();
  reapplyDarkMode();
}

function toggleDarkException(url) {
  const host = hostOf(url);
  if (!host) return;
  const list = settings.darkExceptions;
  settings.darkExceptions = list.includes(host) ? list.filter((h) => h !== host) : [...list, host];
  saveSettings();
  reapplyDarkMode();
}

// Where the pointer is in the window, so the theme cross-fade can spread from
// the menu item that was clicked; null when it's outside (e.g. keyboard use).
function pointerInWindow() {
  if (!win || win.isDestroyed()) return null;
  const p = screen.getCursorScreenPoint();
  const b = win.getContentBounds();
  const x = p.x - b.x, y = p.y - b.y;
  return x >= 0 && y >= 0 && x <= b.width && y <= b.height ? { x, y } : null;
}

function setTheme(theme, origin = null) {
  settings.theme = theme;
  saveSettings();
  if (origin) send("ui:theme-origin", origin);
  send("ui:theme", theme);
  if (store) store.theme = theme;
  reapplyDarkMode(); // "match theme" follows Night/Day
  reskinPages();
}

const ACCENTS = [["crimson", "Crimson"], ["violet", "Violet"], ["cyan", "Cyan"], ["mint", "Mint"], ["amber", "Amber"], ["rose", "Rose"]];
// Hex values the in-page agent cursor uses (src/overlay.js), per accent.
const ACCENT_POINTER = {
  crimson: { a: "#ff1a3c", b: "#d0001f", e: "#ff4d2e", ink: "#ff8a9a" },
  violet: { a: "#9b5cff", b: "#6a2ae0", e: "#c86bff", ink: "#c9a8ff" },
  cyan: { a: "#18c8ff", b: "#0083c4", e: "#3df0ff", ink: "#8fe4ff" },
  mint: { a: "#2ee6a6", b: "#0a9a6a", e: "#8cf5c4", ink: "#9af5d2" },
  amber: { a: "#ffb020", b: "#d07000", e: "#ff7a1a", ink: "#ffd27a" },
  rose: { a: "#ff5fa2", b: "#c2185b", e: "#ff8fb8", ink: "#ffa8cb" },
};
function setAccent(accent) {
  if (!ACCENT_POINTER[accent] && accent !== "auto") return;
  settings.accent = accent;
  saveSettings();
  applyAccent();
  videoWall?.refresh(); // colour pickup runs only with "Match wallpaper"
}

// The accent in effect: { name } for a named one, or { name: "custom", hex, vars, pointer }
// when "Match wallpaper" derived a colour (electron/accent-from-wallpaper.js). The
// derivation is cached per wallpaper (and image version), since images are sampled.
let wallpaperAccent = null;
function accentLook() {
  if (settings.accent !== "auto") return { name: ACCENT_POINTER[settings.accent] ? settings.accent : "crimson", vars: null };
  const wp = currentWallpaper();
  if (wp.id === "video" && videoWall) return videoWall.accentLook(); // the colour picked from the playing video
  const key = `${wp.id}|${wp.id === "image" ? wallpapers.version() : JSON.stringify(wp.gradient ?? null)}`;
  if (wallpaperAccent?.key !== key) wallpaperAccent = { key, ...accentForWallpaper(wp, { imageFile: wallpapers.file }) };
  return wallpaperAccent;
}
// What the UI pages get: ui/fx-theme.js setAccent, ui/fx-intro.js.
const accentPayload = () => { const { name, vars = null } = accentLook(); return { name, vars }; };

// Pushes the effective accent everywhere it shows: the main UI, the in-page cursor,
// ghost:// pages (via the store) and new-tab pages (their URL hash).
function applyAccent({ newTabs = true } = {}) {
  const look = accentLook();
  send("ui:accent", accentPayload());
  if (store) { store.accent = look.name; store.accentVars = look.vars ?? null; }
  setPointerAccent(look.pointer ?? ACCENT_POINTER[look.name] ?? ACCENT_POINTER.crimson);
  reskinPages({ newTabs });
}
// A new colour from the playing video wallpaper: the same as applyAccent, but nothing is reloaded
// (electron/video-wallpaper.js updates open new-tab and ghost:// pages in place, and the lock screen).
function liveAccent() {
  const look = accentLook();
  send("ui:accent", accentPayload());
  if (store) { store.accent = look.name; store.accentVars = look.vars ?? null; }
  setPointerAccent(look.pointer ?? ACCENT_POINTER[look.name] ?? ACCENT_POINTER.crimson);
  if (tabs) tabs.newTabUrl = newTabUrl();
  refreshIsland(); // the ghost buddy and island panel pick up the look with their state
}

// Re-skin open new-tab and internal pages after a theme or accent change.
// newTabs: false leaves new-tab pages alone (one of them is the one asking).
function reskinPages({ newTabs = true } = {}) {
  if (tabs) {
    tabs.newTabUrl = newTabUrl();
    // Re-skin open new-tab and internal pages too.
    for (const t of tabs.tabs.values()) {
      const url = t.wc.getURL();
      if (url.startsWith(NEW_TAB_URL)) { if (newTabs) t.wc.loadURL(newTabUrl()); }
      else if (url.startsWith("ghost://")) t.wc.reload();
    }
  }
}

// ---------- Agent ----------

function status() {
  if (!abortController) lastStep = null;
  gaming?.refresh();
  refreshIsland();
  send("agent:status", { running: !!abortController, paused: control.paused, agentTab: abortController ? agentTab : null });
}

// A conversation event: saved to the current chat and shown in the sidebar.
function agentEvent(e) {
  if (e.type === "tool_start") lastStep = stepText(e.name, e.input);
  ghostBuddy?.event(e);
  voiceInput?.agentEvent(e); // a spoken request's answer, to be read out (electron/voice-input.js)
  refreshIsland();
  chats.record(e);
  send("agent:event", e);
  if (e.type === "result" && e.subtype === "success") companion("done");
  if (e.type === "error") companion("oops");
}

// The ghost companion on open new-tab pages (ui/nt-companion.js): working, done, oops, download.
function companion(kind, info = {}) {
  for (const t of tabs?.tabs.values() ?? []) {
    if (t.asleep || t.wc.isDestroyed() || !t.wc.getURL().startsWith(NEW_TAB_URL)) continue;
    t.wc.executeJavaScript(`window.gpCompanion?.react(${JSON.stringify(kind)}, ${JSON.stringify(info)})`).catch(() => {});
  }
}

function askUI(kind, payload) {
  const id = `q${++seq}`;
  agentEvent({ type: kind, id, ...payload });
  return new Promise((resolve) => pending.set(id, { resolve, kind }));
}

function resolvePending(id, value) {
  const p = pending.get(id);
  if (!p) return;
  pending.delete(id);
  p.resolve(value);
  // Never save what was typed into a question card (it may be a password or code).
  chats.record({ type: "answered", id, value: typeof value === "boolean" ? value : "••••••" });
  send("agent:event", { type: "answered", id, value });
}

// What the agent's tools see: tabs, with "active" meaning the agent's tab.
const agentTabs = {
  activeId: () => (tabs.tabs.has(agentTab) ? agentTab : (agentTab = tabs.activeId)),
  // readable: what read_tabs reads by default (web pages, not the new-tab page or ghost:// pages).
  list: () => tabs.list().map((t) => ({ ...t, active: t.id === agentTabs.activeId(),
    readable: /^(https?|file):/.test(t.url) && !t.url.startsWith(NEW_TAB_URL) })),
  create: (url) => (agentTab = tabs.create(url)),
  activate: (id) => { tabs.activate(id); agentTab = id; status(); },
  close: (id) => tabs.close(id),
};

async function waitForCdpPort() {
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(portFile)) {
      const port = fs.readFileSync(portFile, "utf8").split("\n")[0].trim();
      if (port) return `http://127.0.0.1:${port}`;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error("Remote debugging port did not open");
}

// The browser tools for one set of tabs: the sidebar's (agentTabs) or a background job's.
function toolsFor(session, tabsAdapter, { askUser, requestApproval, control: ctl = null, plan = null, onInjection = null, job = null, gate = null, timeline = null, stopped = () => false }) { // stopped: the run was stopped (the type tool ends mid-text) // timeline: the run's steps (electron/rewind.js) // gate: a stricter permission gate (a duel run's, electron/duels.js)
  return Object.assign(createBrowserServer(session, {
    tabs: tabsAdapter, control: ctl, askUser, requestApproval, onInjection, // onInjection: a page tried to instruct the AI (src/untrusted.js)
    memory, siteNotes, skills, plan, timeline,
    typingDelay: (url) => typingDelay(settings.typing, url), stopped,
    permissions: gate ?? permissions?.gate({ source: tabsAdapter === agentTabs ? "sidebar" : "background task" }),
    duels: duels?.toolApi ?? null, // start_duel (electron/duels.js)
    tasks: tasksApi,
    triggers: triggers?.agentApi ?? null, // create_trigger, list_triggers, delete_trigger
    companions: builds?.companionTools ?? companions?.toolsApi ?? null, // ask_companion, create/update/delete_companion with a preview card (electron/ghost-builds.js, companions.js)
    connectorTools: builds?.connectorTools ?? null, // find_connector, propose_connector, list_connectors (electron/ghost-builds.js)
    negotiation: { start: (o) => negotiator?.toolsApi.start({ ...o, tabId: tabsAdapter.activeId() }) ?? "The Negotiator isn't ready yet." }, // start_negotiation (electron/negotiator.js)
    research: { start: ({ question }) => research?.startText(question, "agent") ?? "Research isn't available yet." }, // start_research
    history: { search: (q, o) => historyIndex.search(q, o) },
    archive: archiveApi,
    notes: { search: (q) => highlights.search(q) },
    creations: { boost: (o) => boosts.fromAgent(o), app: (o) => miniApps.fromAgent(o), show: (o) => showme?.fromAgent(o) ?? "Show me isn't ready yet.",
      buddy: (o) => ghostBuddy?.fromAgent(o) ?? "The ghost buddy isn't available." }, // show_visual: electron/showme.js · buddy_animate: electron/ghost-buddy.js
    library: library?.toolApi(job) ?? null, // save_to_library; job: the background task these tools are for (null: the sidebar)
    room: rooms?.toolApi(job) ?? null, // room_read, room_add_option, room_propose_payment: a room's run only (electron/rooms-ui.js)
    vault: {
      logins: (url) => (vault.locked ? null : vault.forUrl(url).map(({ id, username, origin, exact }) => ({ id, username, origin, exact }))),
      // Only into this run's tab, and only while it is still on a site this login belongs to.
      fill: (id, url) => {
        const wc = tabs.tabs.get(tabsAdapter.activeId())?.wc;
        const login = wc && !vault.locked && vault.forUrl(wc.getURL()).find((l) => l.id === id);
        if (!login || wc.getURL() !== url) return false;
        wc.send("vault:fill", { username: login.username, password: login.password });
        return true;
      },
    },
  }), { connectorApproval: requestApproval, connectorSource: tabsAdapter === agentTabs ? "sidebar" : "background task" }); // for connector calls (runOnce)
}

// The agent's connection to the browser (shared by the sidebar and background jobs).
// The connection is let go after a while with nothing to do: while a debugging client is attached,
// Chromium treats every tab as visible, so background tabs would never be throttled (they'd run
// their timers and animations at full speed, and gaming mode couldn't freeze them).
const AGENT_IDLE_MS = Number(process.env.GP_AGENT_IDLE_MS) || 30_000;
let browserIdle = null, toAgent = null;
function releaseBrowserSoon() {
  clearTimeout(browserIdle);
  browserIdle = setTimeout(() => {
    if (!browser || abortController || jobs?.running.length) return releaseBrowserSoon();
    const b = browser;
    browser = null;
    sidebarTools = null;
    tabs.off("event", toAgent);
    downloads.off("event", toAgent);
    b.cdp?.close().catch(() => {});
  }, AGENT_IDLE_MS);
}

async function ensureBrowser() {
  clearTimeout(browserIdle);
  if (browser) return;
  browser = await BrowserSession.attach({ cdpUrl: await waitForCdpPort(), tabs: agentTabs });
  // Dialogs are accepted for the agent: in the sidebar's tab while it runs, and in background jobs' tabs.
  browser.handleDialogs = (page) => {
    if (abortController && !control.paused) return true;
    const jobTabs = new Set(jobs.running.map((j) => j.tabId));
    return [...browser.tabPages].some(([id, p]) => p === page && jobTabs.has(id));
  };
  toAgent = (e) => abortController && browser?.events.push(e);
  tabs.on("event", toAgent);
  downloads.on("event", toAgent);
  sidebarTools = toolsFor(browser, agentTabs, {
    stopped: () => abortController?.signal.aborted ?? true, // no run means nothing should still be typing
    control, plan: plans?.sidebarHost,
    askUser: (question) => askUI("ask", { question }),
    requestApproval: (req) => askUI("approval", req).then(Boolean),
    onInjection: (i) => agentEvent({ type: "injection", ...i }), // the sidebar's "instructions aimed at AI" warning
    timeline: rewind?.sidebarTimeline ?? null, // each step into the current run's timeline (electron/rewind.js)
  });
}

// The credentials environment for the Agent SDK, per account mode.
// "key" / "token": isolated (own credential, own config dir and HOME, clean env).
// "login": the SDK's default credentials, i.e. your Claude Code login.
const envFor = (auth) => ({ key: () => account.env(), token: () => account.tokenEnv(), login: () => account.loginEnv() })[auth]?.();

/**
 * Runs one request over a set of tools on whichever AI is set up, reporting through onEvent.
 * sid: the conversation to continue (undefined for a new one). Returns the conversation's id.
 */
async function runOnce({ prompt, sid, tools: t, abortController: ac, onEvent, auth: pinned = null, model: pinnedModel = null }) { // pinned: a duel side's own AI (electron/duels.js)
  const own = !!pinned && !privateAuth(settings) && authReady(pinned); // private mode always wins
  const auth = own ? pinned : currentAuth();
  const ownModel = own ? pinnedModel : null;
  t.newTask();
  if (isProvider(auth)) {
    // Gemini, OpenAI, OpenRouter, Ollama…: same tools and events, our own loop.
    const rt = { ...aiProviders.runtime(auth), ...(ownModel ? { model: ownModel } : {}) };
    if (!providerConvs.has(sid)) sid = `mem:${randomUUID()}`;
    const history = providerConvs.get(sid) ?? [];
    providerConvs.set(sid, history);
    const run = rt.kind === "gemini" ? runGemini : runOpenAI;
    await run({ prompt, history, tools: t.tools, abortController: ac, onEvent, memory: agentMemory(),
      key: rt.key, base: rt.base, model: rt.model, label: rt.label, headers: rt.headers, vision: rt.vision, extraBody: rt.extraBody });
    return sid;
  }
  if (sid?.startsWith("mem:")) sid = undefined; // a provider's conversation can't continue on Claude
  await connectors?.prepare().catch(() => {}); // signed-in connectors' tokens, refreshed if they're about to run out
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
    connectors: connectors?.forRun({ requestApproval: t.connectorApproval ?? (async () => false), source: t.connectorSource,
      record: (entry) => permissions?.record(entry) }) ?? null,
  });
}

async function runTask(prompt, { plan = null, hint = "" } = {}) { // plan: the steps the user approved (electron/plans.js); hint: told to the AI only (voice requests, electron/voice-input.js)
  if (abortController) return;
  const sl = slash?.fromPrompt(prompt); // "/research …", "/flash", "/@sam …" (electron/slash.js): done, or the request it stands for
  if (sl === true) return;
  if (typeof sl === "string" && sl.trim()) prompt = sl;
  if (everyday?.fromPrompt(prompt)) return; // a trick's phrase, "teach a trick: …" (electron/tricks.js); tricks need no AI
  // Runs on its own API key or login token (isolated), or your Claude Code login if you chose it.
  const auth = currentAuth();
  if (!authReady(auth)) {
    send("agent:event", { type: "setup", prompt });
    return;
  }
  if (research?.fromPrompt(prompt)) return; // "Research <question>" starts a report (electron/research.js)
  if (negotiator?.fromPrompt(prompt)) return; // "Negotiate <goal>": a setup card in the sidebar (electron/negotiator.js)
  if (duels?.fromPrompt(prompt)) return; // "Duel: <task>" races two agents (electron/duels.js)
  const asked = companions?.route(prompt); // "@Iris …": runs as that companion, a fresh conversation (electron/companions.js)
  // The run's timeline (electron/rewind.js): its steps, pages and screenshots, for ghost://runs.
  const run = rewind?.begin({ source: "sidebar", prompt, wc: () => tabs.tabs.get(agentTabs.activeId())?.wc }) ?? null;
  const onEvent = run ? run.tap(asked ? asked.watch(agentEvent) : agentEvent) : asked ? asked.watch(agentEvent) : agentEvent;
  abortController = new AbortController();
  agentTab = tabs.activeId;
  companion("working");
  chats.record({ type: "user", text: prompt });
  status();
  try {
    await ensureBrowser();
    const ask = run ? run.prompt(asked?.prompt ?? prompt) : asked?.prompt ?? prompt; // with the steps so far after "Redo from here"
    const first = (hint ? `${hint}\n\n` : "") + (plans ? plans.start(ask, plan) : ask);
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
        if (e.type === "result" && e.subtype !== "stopped") usage?.add(who, aiLabel(who), e); // the monthly usage meter
        onEvent(e);
      };
      try {
        const sid = await runOnce({ prompt: i ? continuePrompt(first, steps) : first, sid: i || asked ? undefined : sessionId,
          tools: sidebarTools, abortController, onEvent: tap, auth: chain[i] });
        if (!failure && i === 0 && !asked) { sessionId = sid; chats.setSession(sessionId, auth); }
      } catch (err) {
        if (abortController.signal.aborted) break;
        if (last) throw err;
        failure = err.message;
      }
      if (!failure || abortController.signal.aborted) break;
      onEvent({ type: "fallback", from: aiLabel(who), to: aiLabel(chain[i + 1]), reason: failure });
    }
  } catch (err) {
    onEvent({ type: "error", message: err.message });
  } finally {
    asked?.finish();
    if (run?.end()) agentEvent({ type: "timeline", runId: run.id, steps: run.data.steps.length }); // the reply's Timeline button (ui/fx-rewind.js)
    abortController = null;
    control.resume();
    status();
    releaseBrowserSoon();
    builds?.afterRun(prompt, { companion: !!asked }); // the 3rd alike request in a week: the ghost offers a companion (electron/ghost-builds.js)
  }
  return null;
}

// Which AIs a task may fall back to, in order: the user's own order if they set one, else
// Claude (if set up) and then every connected provider. At most three.
function fallbackChain(auth) {
  if (!settings.fallback) return [];
  const claude = claudeAuth();
  const all = [...(claude ? [claude] : []), ...aiProviders.list().filter((p) => p.connected).map((p) => p.id)];
  const order = (settings.fallbackOrder ?? []).map((id) => (id === "claude" ? claude : id)).filter((id) => all.includes(id));
  const chain = [...new Set([...order, ...all])].filter((id) => id && id !== auth && authReady(id));
  return chain.slice(0, 3);
}
const aiLabel = (auth) => (isProvider(auth) ? `${PROVIDERS[auth].short} (${shortModel(aiProviders.model(auth))})` : `Claude (${MODELS.find((m) => m.id === currentModel())?.label ?? currentModel()})`);

// What a fallback is asked: the original request, and what the AI before it already did.
function continuePrompt(prompt, steps) {
  const done = steps.length ? `It had already done these steps (most recent last):\n${steps.slice(-25).map((x, i) => `${i + 1}. ${x}`).join("\n")}` : "It hadn't taken any steps yet.";
  return `${prompt}\n\n(Another AI started this request and stopped because of an error. ${done}\nThe browser is as it left it: take a snapshot to see where things stand, don't repeat steps that are already done, and finish the request. Anything that needed approval still needs it.)`;
}

// A background job (electron/jobs.js): its own tab and tools, a fresh conversation.
async function runJob(job, { tabs: jobTabs, abortController: ac, askUser, requestApproval, onEvent }) {
  if (!authReady(currentAuth())) throw new Error("Ghost-Prime isn't connected to an AI yet: set it up under Memory & account (app menu).");
  if (job.kind === "research") return research.run(job, { tabs: jobTabs, abortController: ac, onEvent }); // no agent loop: electron/research.js
  job.prompt = companions?.jobPrompt(job) ?? job.prompt; // a companion's schedule: its brief, as it is now (electron/companions.js)
  // A duel run (electron/duels.js): irreversible steps blocked, approvals declined, no questions; maybe its own AI.
  const duel = job.meta?.duel ? duels?.guard(job, { askUser, requestApproval, onEvent }) : null;
  if (job.meta?.duel && !duel) throw new Error("Agent duels aren't available.");
  if (duel) ({ askUser, requestApproval, onEvent } = duel);
  // A mini app's task (electron/app-agent.js): approvals name the app, irreversible steps always ask, only its declared sites.
  const fromApp = job.meta?.app ? miniApps?.agent?.guard(job, { requestApproval, onEvent, abortController: ac }) : null;
  if (job.meta?.app && !fromApp) throw new Error("Apps can't run the agent right now.");
  if (fromApp) ({ requestApproval, onEvent } = fromApp);
  await ensureBrowser();
  const session = browser.withTabs(jobTabs);
  const run = rewind?.begin({ id: `r-${job.id}`, source: "background", prompt: job.prompt, title: job.title, jobId: job.id, wc: () => tabs.tabs.get(job.tabId)?.wc }) ?? null; // electron/rewind.js
  if (run) onEvent = run.tap(onEvent);
  try {
  await runOnce({ prompt: fromApp ? fromApp.prompt : job.plan?.length ? plans.withPlan(job.prompt, job.plan) : job.prompt, sid: undefined, auth: duel?.auth, model: duel?.model,
    tools: toolsFor(session, jobTabs, { askUser, requestApproval, job, stopped: () => ac.signal.aborted, gate: duel?.gate ?? fromApp?.gate, timeline: run?.timeline, plan: job.plan?.length ? plans.jobHost(job) : null, onInjection: (i) => onEvent({ type: "injection", ...i }) }), abortController: ac, onEvent });
  } finally { run?.end(); }
}

// One-shot completions for small jobs (translation, a skill's inputs), on the AI that's set up.
async function llm({ system, prompt, maxTokens, signal }) {
  // On the local model when "small features only" or private mode is on (ghost://local-ai, src/local-models.js).
  const auth = smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID));
  if (!authReady(auth)) throw new Error(privateMode(settings) ? "Private mode is on, but no local model is connected (ghost://local-ai)." : "Connect Ghost-Prime to an AI first (Memory & account in the app menu).");
  if (isProvider(auth)) return complete({ system, prompt, maxTokens, signal, provider: aiProviders.runtime(auth) });
  return complete({ system, prompt, maxTokens, signal, auth, apiKey: auth === "key" ? account.getKey() : null, env: envFor(auth) });
}
// The same, also given an image (Show me's screenshot) when the AI can take one (src/llm-vision.js). → { text, saw }
// Streaming, for Ghost Render (Show me's visuals, src/llm-stream.js), on the "visual model" (settings.visualModel):
// auto = the fastest (Claude Haiku with Claude, the provider's model otherwise, the local model in private mode),
// main = the agent's model, local = the local model when it's connected. → { text, saw, firstTokenMs, ms }
async function llmStream(opts) {
  let auth = smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID));
  if (settings.visualModel === "local" && aiProviders.connected(LOCAL_ID)) auth = LOCAL_ID;
  if (!authReady(auth)) throw new Error(privateMode(settings) ? "Private mode is on, but no local model is connected (ghost://local-ai)." : "Connect Ghost-Prime to an AI first (Memory & account in the app menu).");
  // auto on Gemini/OpenRouter: a fast Flash (or Haiku) from the provider's list (src/providers.js fastModel); GP_VISUAL_MODEL or settings.visualModelId override it.
  if (isProvider(auth)) { const rt = aiProviders.runtime(auth); if ((settings.visualModel ?? "auto") === "auto" && auth !== LOCAL_ID) rt.model = process.env.GP_VISUAL_MODEL || settings.visualModelId || fastModel(auth, aiProviders.models(auth), rt.model); return streamSee({ ...opts, provider: rt }); }
  return streamSee({ ...opts, auth, apiKey: auth === "key" ? account.getKey() : null, env: envFor(auth), model: settings.visualModel === "main" ? currentModel() : undefined });
}
// The Claude login's Agent SDK takes seconds to start: Show me starts it when Alt+S opens (src/llm-stream.js prewarm).
llmStream.warm = ({ system }) => {
  const auth = smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID));
  if (settings.visualModel === "local" || !authReady(auth) || isProvider(auth) || auth === "key") return null;
  try { return prewarm({ system, env: envFor(auth), model: settings.visualModel === "main" ? currentModel() : undefined }); } catch { return null; }
};
async function llmSee(opts) {
  const auth = smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID));
  if (!authReady(auth)) return { text: await llm(opts), saw: false };
  if (isProvider(auth)) return completeSee({ ...opts, provider: aiProviders.runtime(auth) });
  return completeSee({ ...opts, auth, apiKey: auth === "key" ? account.getKey() : null, env: envFor(auth) });
}

// ---------- Background tasks, schedules, watchers (jobs.js, schedules.js, watchers.js) ----------

const when = (ts) => new Date(ts).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
// What the agent's task tools do (src/tools.js); their answers go back to the model as text.
const tasksApi = {
  background: ({ prompt, title, url }) => jobs.start({ prompt, title, url, source: "agent" }),
  schedule: (spec) => {
    const s = schedules.add(spec);
    return `Scheduled "${s.title}": ${s.whenText}. Next run: ${when(s.nextRun)}. It runs as a background task; the user can pause or delete it in the Tasks drawer.`;
  },
  watch: (spec) => {
    if (spec.first && spec.kind === "number" && parseNumber(spec.first.text) == null) {
      throw new Error(`There's no number in that spot (it says "${spec.first.text.slice(0, 80)}"). Pick the element that holds the price or count.`);
    }
    const w = watchers.add(spec);
    const now = w.last ? (w.kind === "number" ? w.last.value : `"${w.last.text.slice(0, 80)}"`) : "not read yet";
    return `Watching "${w.label}" (right now: ${now}). The user gets a notification when it ${w.conditionText}; it's checked every ${w.everyMinutes} minutes.`;
  },
  list: () => {
    const s = schedules.list(), w = watchers.list(), j = jobs.running;
    return [
      s.length ? `Scheduled tasks:\n${s.map((x) => `- "${x.title}": ${x.whenText}${x.enabled ? `, next ${when(x.nextRun)}` : " (paused)"}`).join("\n")}` : "No scheduled tasks.",
      w.length ? `Page watchers:\n${w.map((x) => `- "${x.label}": tells when it ${x.conditionText} (${x.url}); last value ${x.last?.value ?? "not read yet"}`).join("\n")}` : "No page watchers.",
      j.length ? `Running in the background:\n${j.map((x) => `- "${x.title}" (${x.status})`).join("\n")}` : "Nothing running in the background.",
    ].join("\n\n");
  },
  cancel: (name) => (schedules.remove(name) ? `Deleted the scheduled task "${name}".`
    : watchers.remove(name) ? `Stopped watching "${name}".` : `There's no scheduled task or watcher called "${name}". Use list_tasks to see them.`),
};

// Tab cleanup (tab-archive.js): archived tabs close, and a bar offers to undo.
const archiveApi = {
  archive: (entries) => {
    // Never the tab someone is looking at, the agent is working in, or one playing sound.
    const keep = new Set([tabs.activeId, agentTab, ...[...tabs.tabs.values()].filter((t) => t.wc.isCurrentlyAudible()).map((t) => t.id)]);
    const items = tabArchive.add(entries.filter((e) => !keep.has(e.id)));
    for (const e of entries) if (!keep.has(e.id)) tabs.close(e.id);
    if (items.length) send("archive:done", { batch: items[0].batch, count: items.length, group: items[0].group });
    return items.length;
  },
  search: (q) => tabArchive.search(q),
  restore: (ids) => {
    const items = tabArchive.items.filter((i) => ids.includes(i.id));
    for (const i of items) tabs.create(i.url, { activate: false });
    tabArchive.remove(items.map((i) => i.id));
    return items.length;
  },
};

// Everything the Tasks drawer shows, sent whenever any of it changes (at most every 150 ms).
let tasksTimer = null;
function sendTasks() {
  tasksTimer ??= setTimeout(() => {
    tasksTimer = null;
    send("tasks:state", { jobs: jobs.list(), schedules: schedules.list(), watchers: watchers.list() });
  }, 150);
}

// A Windows notification; clicking it brings the window forward and runs onClick.
function notify(title, body, onClick) {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body: String(body ?? "").slice(0, 240), silent: false });
  n.on("click", () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } onClick?.(); });
  n.show();
}

function setupTasks() {
  jobs = new Jobs({ dir: account.dir, tabs, run: runJob });
  research = new Research({ dir: account.dir, jobs, tabs, llm, store, send, partition: PARTITION, win: () => win, spaces: () => spaces, library: () => library });
  try { // agent duels (electron/duels.js); models: the AIs a side can be pinned to
    duels = new Duels({ dir: account.dir, jobs, tabs, llm, store, send, notify, win: () => win, library: () => library, permissions: () => permissions, openTab: (url) => tabs.create(url),
      models: () => [...(account.hasKey() || account.hasToken() ? MODELS.filter((m) => m.group === "latest").map((m) => ({ id: `claude:${m.id}`, label: `Claude ${m.label}`, auth: account.hasKey() ? "key" : "token", model: m.id })) : []),
        ...aiProviders.list().filter((p) => p.connected).map((p) => ({ id: p.id, label: `${p.short ?? p.label} · ${p.model}`, auth: p.id, model: p.model }))] });
  } catch (err) { console.warn("[duels] not available:", err?.message ?? err); }
  schedules = new Schedules({ dir: account.dir, jobs });
  watchers = new Watchers({ dir: account.dir, partition: PARTITION });
  jobs.on("change", sendTasks);
  schedules.on("change", sendTasks);
  watchers.on("change", sendTasks);
  const openTasks = () => send("tasks:open");
  jobs.on("attention", (job, kind) => {
    if (kind === "ask") notify(`Ghost-Prime needs an answer · ${job.title}`, job.pending?.question, openTasks);
    else if (kind === "approval") notify(`Approve? · ${job.title}`, job.pending?.action, openTasks);
    else if (kind === "done") notify(`Done · ${job.title}`, job.text || "Finished.", openTasks);
    else if (kind === "error") notify(`Couldn't finish · ${job.title}`, job.error, openTasks);
    send("tasks:attention", { id: job.id, kind });
  });
  watchers.on("triggered", (w) => {
    notify(`${w.label} ${describeCondition(w)}`, `Now: ${w.kind === "number" ? w.last.value : w.last.text.slice(0, 120)}`, () => { tabs.create(w.url); });
    send("tasks:attention", { id: w.id, kind: "watch" });
  });
  const own = (e) => e.sender === win?.webContents;
  ipcMain.on("tasks:get", (e) => { if (own(e)) sendTasks(); });
  ipcMain.on("jobs:start", (e, { prompt, plan } = {}) => {
    if (!own(e) || !String(prompt ?? "").trim()) return;
    if (!authReady(currentAuth())) { send("agent:event", { type: "setup", prompt }); return; }
    if (companions?.startFromPrompt(String(prompt))) return; // "@Iris …" with Background on
    jobs.start({ prompt: String(prompt).trim(), source: "sidebar", plan: plan ? plans.jobPlan(plan) : null });
  });
  ipcMain.on("jobs:stop", (e, id) => { if (own(e)) jobs.stop(id); });
  ipcMain.on("jobs:remove", (e, id) => { if (own(e)) jobs.remove(id); });
  ipcMain.on("jobs:answer", (e, { id, value } = {}) => { if (own(e)) jobs.answer(id, value); });
  ipcMain.on("jobs:open", (e, id) => { const j = jobs.jobs.find((x) => x.id === id); if (own(e) && j?.tabId) tabs.activate(j.tabId); });
  ipcMain.on("schedules:toggle", (e, { id, on } = {}) => { if (own(e)) schedules.setEnabled(id, on); });
  ipcMain.on("schedules:run", (e, id) => { if (own(e)) schedules.runNow(id); });
  ipcMain.on("schedules:remove", (e, id) => { if (own(e)) schedules.remove(id); });
  ipcMain.on("watchers:remove", (e, id) => { if (own(e)) watchers.remove(id); });
  ipcMain.on("watchers:check", (e, id) => { const w = watchers.find(id); if (own(e) && w) watchers.check(w); });
  ipcMain.on("watchers:open", (e, id) => { const w = watchers.find(id); if (own(e) && w) tabs.create(w.url); });
  ipcMain.on("archive:undo", (e, batch) => { if (own(e)) archiveApi.restore(tabArchive.batch(batch).map((i) => i.id)); });
  // The "This page is in …" bar.
  ipcMain.on("translate:accept", (e, { tabId } = {}) => { if (own(e)) pageTools.translate(tabs.tabs.get(tabId)?.wc); });
  ipcMain.on("translate:never", (e, { from } = {}) => {
    if (!own(e) || !/^[a-z]{2,3}$/.test(from ?? "")) return;
    settings.translateNever = [...new Set([...(settings.translateNever ?? []), from])];
    saveSettings();
  });
}

// After a recording is saved: Ghost-Prime suggests which typed values should become inputs.
const INPUTS_SYSTEM = `You turn a recorded browser task into a reusable skill. Find the values that would change from one run to the next: things the user typed or chose that are specific to this run (a search term, a product, a date, a quantity, an address). Replace each in the steps with a {{name}} placeholder. Keep everything else exactly as written. Don't make inputs for fixed things (site addresses, button names) or for secrets. Reply with ONLY JSON: {"description": "one sentence on what the skill does", "params": [{"name": "snake_case", "question": "a short question to ask", "example": "the recorded value"}], "steps": [every step, same count and order]}`;
async function suggestInputs(skill) {
  try {
    const out = parseJson(await llm({ system: INPUTS_SYSTEM, prompt: JSON.stringify({ name: skill.name, steps: skill.steps }), maxTokens: 3000 }));
    if (!Array.isArray(out.steps) || out.steps.length !== skill.steps.length || !Array.isArray(out.params)) return;
    const updated = skills.update(skill.id, { params: out.params, steps: out.steps, description: out.description });
    if (updated?.params.length) send("recorder:inputs", { name: updated.name, params: updated.params });
  } catch (err) { console.warn("[skills] inputs:", err.message); }
}

// Running a skill: one with inputs asks for them first (a small form in the sidebar).
function runSkillFlow(skill) {
  if (skill.params?.length) { win?.webContents.focus(); send("skill:form", { name: skill.name, params: skill.params }); }
  else runSkill(skill);
}

// ---------- The media island: live activity and the expanded panel (island-panel.js) ----------

// A step as a few words, for the island ("Opening github.com", "Typing “usb hub”").
function stepText(name, i = {}) {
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
function islandState() {
  const m = lastMedia;
  const mt = m?.tabId ? tabs.tabs.get(m.tabId) : null;
  return {
    look: overlayLook(),
    media: m,
    volume: m?.tabId ? volume.get(m.tabId) : 1,
    muted: !!mt?.wc.audioMuted,
    others: [...tabs.tabs.values()].filter((t) => t.id !== m?.tabId && !t.wc.isDestroyed() && t.wc.isCurrentlyAudible())
      .map((t) => ({ tabId: t.id, title: t.title, host: hostOf(t.wc.getURL()), favicon: t.favicon })),
    agent: abortController ? { running: true, waiting: pending.size > 0, step: lastStep } : null,
    jobs: jobs.running.map((j) => { const last = j.steps.filter((x) => x.kind === "tool").at(-1); return { id: j.id, title: j.title, status: j.status, step: last ? stepText(last.name, last.input) : null }; }),
    recording: recorder.recording ? { count: recorder.steps.filter((x) => x.kind !== "page").length } : null,
    downloads: downloads.summary(),
    messages: messages ? messages.list().slice(0, 20) : [],
    unread: messages?.unread ?? 0,
    gaming: gaming?.isOn ? { options: gaming.options, stats: gamingStats, frozen: gaming.frozenCount } : null,
    timer: timer.state,
    drop: drop?.islandState() ?? null,
    meetings: meetings?.islandState() ?? null, // meeting notes (electron/meetings.js)
    sidekick: sidekick?.islandState() ?? null, // the game sidekick in gaming mode (electron/sidekick.js, ui/sidekick-island.js)
    negotiations: negotiator?.islandState() ?? null, // running negotiations (electron/negotiator.js, ui/negotiator-island.js)
    habits: habits?.islandState() ?? null, // Habit autopilot's one-time offer (ui/habits-island.js)
    ghost: ghostMode?.islandState() ?? null, // Ghost Mode: away card, recap, held replies (electron/ghost-mode.js)
    twin: twin?.islandState() ?? null, // digital twin: auto-reply undo, voice drafts (electron/twin.js, ui/twin-island.js)
    everyday: everyday?.islandState() ?? null, // the daily check-in card (electron/checkin.js, ui/checkin-island.js)
  };
}
let islandTimer = null;
function refreshIsland() {
  islandTimer ??= setTimeout(() => {
    islandTimer = null;
    if (!tabs || !jobs) return;
    const st = islandState();
    islandPanel?.update(st);
    ghostBuddy?.update(st); // electron/ghost-buddy.js
    wardrobe?.update(st); // auto outfits (electron/ghost-wardrobe.js)
    send("island:activity", { agent: st.agent, jobs: { running: st.jobs.length, waiting: st.jobs.filter((j) => j.status === "waiting").length },
      recording: st.recording, downloads: st.downloads.active ? st.downloads : null,
      messages: st.unread ? { unread: st.unread, latest: st.messages.find((m) => !m.read) ?? null } : null,
      gaming: st.gaming ? { ...(st.gaming.stats ?? {}), frozen: st.gaming.frozen, played: sidekick?.played() ?? null } : null, timer: st.timer,
      notes: meetings?.pill() ?? null }); // the red "Notes on" light (ui/fx-meetings.js)
  }, 120);
}

// The panel's buttons.
function islandAct({ action, arg }) {
  const id = lastMedia?.tabId;
  if (String(action).startsWith("drop-")) return drop?.act(action, arg); // electron/drop-ui.js
  if (String(action).startsWith("meet-")) return meetings?.act(action, arg); // electron/meetings.js
  if (String(action).startsWith("sk-")) return sidekick?.act(action, arg); // electron/sidekick.js
  if (String(action).startsWith("neg-")) { islandPanel?.hide(); return negotiator?.islandAct(action, arg); } // electron/negotiator.js
  if (String(action).startsWith("habit-")) return habits?.act(action, arg); // electron/habits.js
  if (String(action).startsWith("ghost-")) return ghostMode?.act(action, arg); // electron/ghost-mode.js
  if (String(action).startsWith("twin-")) return twin?.act(action, arg); // electron/twin.js
  if (String(action).startsWith("ev-")) return everyday?.act(action, arg); // the daily check-in (electron/checkin.js)
  if (String(action).startsWith("tutor-")) { islandPanel?.hide(); return tutor?.islandAct(action); } // Explain it back / practice exam (ui/tutor-island.js, electron/tutor.js)
  switch (action) {
    case "toggle": case "previoustrack": case "nexttrack": case "seekto": case "pip": return media.act(action, Number(arg));
    case "dismiss": islandPanel.hide(); return media.act("dismiss");
    case "showme": islandPanel.hide(); return showme?.start(); // ui/showme-island.js
    case "watch-along": case "watch-wait": islandPanel.hide(); return watchAlong?.islandAct(action); // ui/watchalong-island.js
    case "talk": islandPanel.hide(); return voiceInput?.islandAct("talk"); // "Talk with Ghost-Prime" (ui/voice-island.js, electron/voice-input.js)
    case "focus": islandPanel.hide(); if (id && tabs.tabs.has(id)) tabs.activate(id); else if (id && panels?.has(id)) panels.open(id); return;
    case "volume": if (id) volume.set(id, Number(arg)); return refreshIsland();
    case "mute": { const t = id && tabs.tabs.get(id); if (t) { t.wc.setAudioMuted(!t.wc.audioMuted); tabs.notify(); } return refreshIsland(); }
    case "follow": return media.follow(String(arg));
    case "agent": islandPanel.hide(); if (agentTab && tabs.tabs.has(agentTab)) tabs.activate(agentTab); send("fx:open-sidebar"); return;
    case "tasks": islandPanel.hide(); win?.webContents.focus(); return send("tasks:open");
    case "recording": islandPanel.hide(); return win?.webContents.focus();
    case "downloads": islandPanel.hide(); return openInternal("downloads");
    // Messages (messages.js).
    case "msg-open": islandPanel.hide(); return messages.open(String(arg));
    case "msg-read": return messages.markRead(arg ? String(arg) : null);
    case "msg-dismiss": return messages.dismiss(String(arg));
    case "msg-settings": islandPanel.hide(); return openInternal("messages");
    case "msg-reply": {
      const { id, text } = arg ?? {};
      return messages.reply(String(id), String(text ?? "")).then((r) => islandPanel.send("island:reply-result", { id, ...r }));
    }
    case "msg-suggest":
      return messages.suggest(String(arg)).then((text) => islandPanel.send("island:draft", { id: arg, text }))
        .catch((err) => islandPanel.send("island:draft", { id: arg, error: err.message }));
    case "msg-agent": islandPanel.hide(); return messages.replyWithAgent(String(arg?.id), String(arg?.intent ?? ""));
    // Gaming mode (gaming.js).
    case "gaming-toggle": return gaming.toggle();
    // Timer and focus sessions (island-timer.js).
    case "timer-start": return timer.start(Number(arg?.minutes), { kind: arg?.kind === "focus" ? "focus" : "timer" });
    case "timer-pause": return timer.state?.paused ? timer.resume() : timer.pause();
    case "timer-add": return timer.add(Number(arg) * 60000);
    case "timer-stop": return timer.stop();
    case "gaming-option": if (arg && arg.key in gaming.options && arg.key !== "autoSites") gaming.setOptions({ [arg.key]: !!arg.value }); return refreshIsland();
  }
}

timer.on("change", refreshIsland);
timer.on("done", ({ kind, label }) => {
  const [title, body] = kind === "focus" ? ["Focus session done", "Take a 5-minute break."] : kind === "break" ? ["Break's over", "Ready for the next one?"] : [`${label} is up`, "Time's up."];
  send("island:timer-done", { kind, title, body });
  if (!win?.isFocused()) notify(title, body);
});

// Tidy tab names and download names (tab-names.js, download-names.js); resource limits and hot tabs
// (resource-limits.js). Titles only go to the AI with "Tidy tab names" on; otherwise a heuristic names them.
function setupTidyAndLimits() {
  const aiReady = () => authReady(currentAuth());
  tabNames = new TabNames({ win, tabs, settings, saveSettings, send, llm, aiReady, dir: app.getPath("userData") });
  downloads.namer = downloadNamer({ enabled: () => settings.downloadNames !== false, ai: () => !!settings.tidyTabs && aiReady(), llm });
  limits = new ResourceLimits({ tabs, settings, saveSettings, gaming,
    spare: (t) => t.id === agentTab || appOf(t.wc.getURL()) === "discord" || jobs.running.some((j) => j.tabId === t.id) });
  // A limit kicking in pops a line in the island (a click there opens its panel).
  limits.on("limit", ({ kind, text }) => send("island:message", { id: null, label: kind === "ram" ? "Memory limit" : "CPU limit", sender: "Ghost-Prime", where: "Performance", preview: text }));
}

function tidyCommands() {
  const turn = (on) => (on ? "Turn on" : "Turn off"); // palette titles: verb-first (electron/overlays.js)
  const group = "Performance";
  return [
    { id: "hot-tabs", title: "Show hot tabs", sub: "CPU and memory per tab", group, icon: "tabs", run: () => openInternal("performance"), keywords: "hot tabs performance task manager ram cpu memory kill sleep" },
    { id: "kill-hot", title: "Put the hungriest background tabs to sleep", group, icon: "tabs", run: () => limits?.killHot(), keywords: "kill hot tabs performance ram cpu memory sleep discard" },
    { id: "limits", title: `${turn(!limits?.options.on)} resource limits`, sub: "RAM and CPU", group, icon: "full", run: () => limits?.setOptions({ on: !limits.options.on }), keywords: "resource limits performance ram cpu memory limiter gx" },
    { id: "tidy-tabs", title: `${turn(!settings.tidyTabs)} tidy tab names`, group: "Tabs & spaces", icon: "tabs", run: () => tabNames?.set(!settings.tidyTabs), keywords: "tidy tab names short ai titles rename arc" },
    ...(tabNames?.menuItems(tabs.activeId) ?? []).map((m, i) => ({ id: `tab-name-${i}`, title: i ? "Restore this tab's original name" : "Rename this tab…", group: "Tabs & spaces", icon: "tabs", run: m.click, when: m.enabled !== false, keywords: "tab title name", keepFocus: true }))
      .filter((c) => c.when).map(({ when, ...c }) => c),
    { id: "download-names", title: `${turn(settings.downloadNames === false)} descriptive download names`, group: "Settings & help", icon: "download",
      run: () => { settings.downloadNames = settings.downloadNames === false; saveSettings(); }, keywords: "descriptive download names rename files filename" },
  ];
}

// Gaming mode: freezes background tabs, holds background work, quiets the island but for Discord.
function setupGaming() {
  gaming = new GamingMode({ tabs, settings, saveSettings, downloads,
    busy: () => !!abortController || jobs.running.length > 0,
    keep: (t) => appOf(t.wc.getURL()) === "discord" }); // Discord keeps talking to you
  jobs.isPaused = schedules.isPaused = watchers.isPaused = () => gaming.isOn && gaming.options.pauseTasks;
  let running = 0;
  jobs.on("change", () => {
    if (jobs.running.length === running) return;
    running = jobs.running.length;
    gaming.refresh();
    if (!running) releaseBrowserSoon();
  });
  gaming.on("change", () => {
    send("gaming:state", { on: gaming.isOn, options: gaming.options });
    if (!gaming.isOn) { gamingStats = null; jobs.pump(); }
    refreshIsland();
  });
  gaming.on("stats", (st) => { gamingStats = st; refreshIsland(); });
  // A game site: offer gaming mode once per site per session; sites you said "always" turn it on.
  const offered = new Set();
  tabs.on("change", () => {
    const url = tabs.active?.wc.getURL() ?? "";
    gaming.checkAuto(url);
    if (gaming.isOn || !GamingMode.isGameSite(url)) return;
    const host = new URL(url).hostname.replace(/^www\./, "");
    if (offered.has(host) || gaming.options.autoSites.includes(host)) return;
    offered.add(host);
    send("gaming:offer", { host });
  });
  ipcMain.on("gaming:set", (e, { on, always } = {}) => {
    if (e.sender !== win?.webContents) return;
    if (always) {
      try { const host = new URL(tabs.active?.wc.getURL() ?? "").hostname.replace(/^www\./, ""); if (host) gaming.setOptions({ autoSites: [...new Set([...gaming.options.autoSites, host])] }); } catch {}
    }
    gaming.set(!!on);
  });
}

// "#general · Gamers Hub", "Weekend plans", "Re: invoice"
const messageWhere = (m) => (m.server ? `${m.channel} · ${m.server}` : m.channel || m.subject || m.label);

function setupMessages(ses) {
  messages = new Messages({ tabs, panels, ipcMain, session: ses, root: ROOT, settings, saveSettings, store, llm,
    // "Ask Ghost-Prime" replies run in the sidebar, where its approval card shows the exact text.
    runAgent: (text) => { win?.webContents.focus(); send("ui:ask", { text, run: true }); },
    testHosts: process.env.GP_TEST_APP_HOSTS ? JSON.parse(process.env.GP_TEST_APP_HOSTS) : {} });
  messages.on("change", refreshIsland);
  messages.on("new", (m, verdict) => {
    if (gaming?.isOn && gaming.options.onlyDiscord && m.app !== "discord" && !verdict.why.startsWith("keyword")) verdict = { ...verdict, pop: false, quiet: true };
    const preview = m.subject ? `${m.subject}${m.body ? ` — ${m.body}` : ""}` : m.body;
    if (verdict.pop) send("island:message", { id: m.id, label: m.label, sender: m.sender, where: messageWhere(m), preview: String(preview).slice(0, 160), icon: m.icon });
    const p = messages.prefs;
    if (p.windows && !verdict.quiet && (!p.dnd || verdict.why.startsWith("keyword"))) notify(`${m.sender} · ${m.label}`, preview, () => messages.open(m.id));
  });
}

// What a task's system prompt gets: GHOST.md, which sites have notes, and the saved skills.
const agentMemory = () => ({ ghost: memory.read(), sites: siteNotes.sites(),
  skills: skills.list().map(({ name, description }) => ({ name, description })) });

// ---------- Skills: teach by showing (electron/recorder.js), run, ask across tabs ----------

function runSkill(skill) {
  win?.webContents.focus();
  send("ui:ask", { text: `Run my skill "${skill.name}".`, run: true });
}

function startRecording() {
  if (recorder.recording) return;
  recorder.start();
}

// Saves the recording as a skill. Tells the UI what happened either way.
function saveRecording(name) {
  const steps = recorder.stop();
  const lines = describeSteps(steps ?? []);
  // Only where it started isn't a skill.
  if (lines.length < 2) { send("recorder:saved", { error: "Nothing was recorded, so there was nothing to save. Start again and do the task while it records." }); return; }
  try {
    const skill = skills.save({ name: String(name ?? "").trim() || `Skill from ${new Date().toLocaleDateString()}`, steps: lines, source: "shown" });
    send("recorder:saved", { id: skill.id, name: skill.name, steps: lines.filter((l) => !/^\s/.test(l)).length });
    if (authReady(currentAuth())) suggestInputs(skill);
  } catch (err) {
    send("recorder:saved", { error: err.message });
  }
}

// Smart tab cleanup: Ghost-Prime groups the tabs and archives the finished ones (archive_tabs).
function cleanUpTabs() {
  win?.webContents.focus();
  send("ui:ask", { text: "Clean up my tabs: group them by task, archive the ones I'm done with (each with a one-line summary), and keep the ones I'm still using. Then tell me what you archived.", run: true });
}

// Share a skill as a file, or open one (ghost://skills).
async function saveSkillFile(name, text) {
  const r = await dialog.showSaveDialog(win, { title: "Save skill", defaultPath: `${String(name).replace(/[\\/:*?"<>|]+/g, " ").trim() || "skill"}.ghostskill`,
    filters: [{ name: "Ghost-Prime skill", extensions: ["ghostskill"] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, text);
  return true;
}
async function pickSkillFile() {
  const r = await dialog.showOpenDialog(win, { title: "Import a skill", properties: ["openFile"], filters: [{ name: "Ghost-Prime skill", extensions: ["ghostskill", "txt"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return fs.statSync(r.filePaths[0]).size > 2_000_000 ? null : fs.readFileSync(r.filePaths[0], "utf8");
}

// "Ask about all open tabs": the composer gets a start the user finishes.
function askAboutTabs() {
  win?.webContents.focus();
  send("ui:ask", { text: "Using all my open tabs, ", prefill: true });
}

// The model the next task runs on. A model from the environment that isn't in the picker
// still shows (by its id) so the chip never lies about what runs. On another provider it's
// that provider's chosen model, labelled with the provider.
const currentModel = () => settings.model || DEFAULT_MODEL;
function modelInfo() {
  const auth = currentAuth();
  if (isProvider(auth)) {
    const id = aiProviders.model(auth);
    return { id, label: `${PROVIDERS[auth].short} · ${shortModel(id)}`, provider: auth, privateMode: privateMode(settings) };
  }
  const id = currentModel();
  const m = MODELS.find((x) => x.id === id);
  return { id, label: m?.label ?? id, provider: "claude" };
}
// "anthropic/claude-sonnet-5" → "claude-sonnet-5"; long local names are trimmed for the chip.
const shortModel = (id) => { const s = String(id ?? "").split("/").pop(); return s.length > 28 ? `${s.slice(0, 27)}…` : s; };
function setModel(id) {
  if (!MODELS.some((m) => m.id === id)) return;
  settings.model = id;
  saveSettings();
  send("agent:model", modelInfo());
}
function setProviderModel(provider, id) {
  if (aiProviders.setModel(provider, id)) send("agent:model", modelInfo());
}
// The Claude mode a "Claude" pick goes back to: the last one used, else whichever is set up.
const claudeAuth = () => settings.lastClaudeAuth ?? (account.hasKey() ? "key" : account.hasToken() ? "token" : null);
// Which AI runs the agent: Claude (if set up) and every connected provider, then a way to add more.
const providerItems = () => {
  const auth = currentAuth();
  const items = [{ label: "AI provider", enabled: false }];
  // Private mode (ghost://local-ai): nothing to switch to until it's turned off there.
  if (privateMode(settings)) return [...items, { label: "Private mode: local model only", type: "radio", checked: true, enabled: false },
    { label: "Local AI settings…", click: () => openInternal("local-ai") }];
  if (claudeAuth()) items.push({ label: "Claude (Anthropic)", type: "radio", checked: !isProvider(auth), click: () => switchAuth(claudeAuth()) });
  for (const p of aiProviders.list()) {
    if (p.connected) items.push({ label: p.label, type: "radio", checked: auth === p.id, click: () => switchAuth(p.id) });
  }
  items.push({ label: "Connect another provider…", click: () => openInternal("memory") });
  items.push({ label: "If it fails, continue on another AI", type: "checkbox", checked: !!settings.fallback,
    click: () => { settings.fallback = !settings.fallback; saveSettings(); } });
  const u = usage.summary().total;
  items.push({ label: `This month: ${u.tasks} tasks · ${fmtTokens(u.tokens)} tokens${u.cost ? ` · $${u.cost.toFixed(2)}` : ""}`, click: () => openInternal("memory") });
  return items;
};
// Grouped: the provider, then a disabled heading over the latest models, then the older ones.
const modelItems = () => {
  const auth = currentAuth();
  if (isProvider(auth)) {
    const current = aiProviders.model(auth);
    const ids = [...new Set([current, ...aiProviders.models(auth)])].slice(0, 40);
    return [...providerItems(), { type: "separator" }, { label: `${PROVIDERS[auth].label} models`, enabled: false },
      ...ids.map((id) => ({ label: id, type: "radio", checked: id === current, click: () => setProviderModel(auth, id) })),
      ...(aiProviders.models(auth).length > 40 ? [{ label: "More models on Memory & account…", click: () => openInternal("memory") }] : [])];
  }
  return [...providerItems(), { type: "separator" }, ...["latest", "older"].flatMap((group, i) => [
    ...(i ? [{ type: "separator" }] : []),
    { label: group === "latest" ? "Latest" : "Older models", enabled: false },
    ...MODELS.filter((m) => m.group === group).map((m) => ({ label: m.note ? `${m.label}  ·  ${m.note}` : m.label,
      type: "radio", checked: m.id === currentModel(), click: () => setModel(m.id) })),
  ])];
};
function switchAuth(mode) {
  if (!mode || mode === currentAuth()) return;
  setAgentAuth(mode);
  send("agent:event", { type: "provider-switched", label: modelInfo().label });
}

function stopTask() {
  if (!abortController) return;
  abortController.abort();
  control.resume();
  for (const [id, p] of pending) resolvePending(id, p.kind === "approval" ? false : "The user stopped the task.");
}

// ---------- Browsing ----------

// What typing into the address bar means: a URL to open, or a Google search.
function resolveInput(value) {
  const v = value.trim();
  const hasScheme = /^([a-z][\w+.-]*:\/\/|view-source:|about:|data:)/i.test(v);
  const looksLikeHost = /^(localhost|[\w-]+(\.[\w-]+)+|\d{1,3}(\.\d{1,3}){3})(:\d+)?(\/\S*)?$/i.test(v);
  if (hasScheme) return { isUrl: true, url: v };
  if (looksLikeHost) return { isUrl: true, url: `https://${v}` };
  return { isUrl: false, url: `https://www.google.com/search?q=${encodeURIComponent(v)}` };
}

// ---------- Address bar suggestions ----------

const omni = { seq: 0, items: [], rect: null, hideTimer: null };
const remoteCache = new Map();

// Google's suggestion endpoint, without cookies (default session, not the tabs').
async function remoteSuggestions(q) {
  if (!settings.searchSuggestions || process.env.GP_OFFLINE || q.length < 2) return [];
  if (remoteCache.has(q)) return remoteCache.get(q);
  try {
    const res = await net.fetch(`https://suggestqueries.google.com/complete/search?client=chrome&q=${encodeURIComponent(q)}`,
      { signal: AbortSignal.timeout(1500) });
    const list = JSON.parse(await res.text())[1]?.filter((s) => typeof s === "string") ?? [];
    remoteCache.set(q, list);
    if (remoteCache.size > 200) remoteCache.delete(remoteCache.keys().next().value);
    return list;
  } catch { return []; }
}

function buildItems(text, remote = []) {
  const typed = resolveInput(text);
  const items = [typed.isUrl
    ? { kind: "url", title: text.trim(), text: text.trim() }
    : { kind: "search", title: text.trim(), sub: "Google Search", text: text.trim() }];
  const seen = new Set([text.trim().toLowerCase()]);
  // Open tabs that match: "Switch to tab", like Chrome.
  const needle = text.trim().toLowerCase();
  for (const t of tabs.list()) {
    if (items.length >= 3) break;
    if (t.active || t.url.startsWith(NEW_TAB_URL) || !(t.title.toLowerCase().includes(needle) || t.url.toLowerCase().includes(needle))) continue;
    seen.add(t.url.toLowerCase());
    items.push({ kind: "tab", title: t.title, sub: "Switch to tab", text: t.url, tabId: t.id });
  }
  for (const m of store.matches(text, 4)) {
    const bare = m.url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
    if (seen.has(m.url.toLowerCase()) || seen.has(bare.toLowerCase())) continue;
    seen.add(m.url.toLowerCase());
    items.push({ kind: m.kind, title: m.title, sub: bare, text: m.url });
  }
  for (const s of remote) {
    if (items.length >= 8) break;
    if (seen.has(s.toLowerCase())) continue;
    seen.add(s.toLowerCase());
    items.push({ kind: "search", title: s, text: s });
  }
  return items;
}

// Warming up a connection (DNS, TCP, TLS) to a site you're about to open: the link under the
// pointer, the top address-bar suggestion. At most once a minute per site.
const warmed = new Map();
function preconnect(url) {
  let origin;
  try { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) return; origin = u.origin; } catch { return; }
  if (Date.now() - (warmed.get(origin) ?? 0) < 60_000) return;
  warmed.set(origin, Date.now());
  if (warmed.size > 300) warmed.delete(warmed.keys().next().value);
  session.fromPartition(PARTITION).preconnect({ url: origin, numSockets: 1 });
}

async function omniInput({ text, rect }) {
  clearTimeout(omni.hideTimer);
  const my = ++omni.seq;
  omni.rect = rect;
  if (!text.trim()) return omniClose();
  const show = (items) => {
    omni.items = items;
    const top = items[0];
    if (top) preconnect(top.kind === "search" ? "https://www.google.com" : /^[a-z]+:/i.test(top.text) ? top.text : `https://${top.text}`);
    const look = accentPayload();
    suggest.show({ rect, items, theme: settings.theme, accent: look.name, accentVars: look.vars, reduced: !!settings.reduceMotion, glass: settings.glass, typed: text.trim() });
    send("omni:items", items.map((i) => ({ text: i.text, kind: i.kind })));
  };
  show(buildItems(text));
  const remote = await remoteSuggestions(text.trim());
  if (my === omni.seq && remote.length) show(buildItems(text, remote));
}

function omniClose() {
  omni.seq++;
  omni.items = [];
  suggest?.hide();
}

function navigate(action, value) {
  const wc = tabs.active?.wc;
  if (!wc) return;
  if (action === "go") {
    wc.loadURL(resolveInput(value).url);
    wc.focus();
  }
  if (action === "back") wc.navigationHistory.goBack();
  if (action === "forward") wc.navigationHistory.goForward();
  if (action === "reload") wc.reload();
  if (action === "hardReload") wc.reloadIgnoringCache();
  if (action === "stop") wc.stop();
  if (action === "home") wc.loadURL(newTabUrl());
}

const zoom = (d) => { const wc = tabs.active?.wc; if (wc) { wc.setZoomLevel(d === 0 ? 0 : wc.getZoomLevel() + d); tabs.notify(); } };
const newTab = () => { tabs.create(); send("ui:focus-address"); };

function openInternal(name, query = "") {
  const url = `ghost://${name}${query}`;
  const existing = [...tabs.tabs.values()].find((t) => t.wc.getURL().startsWith(`ghost://${name}`));
  if (existing) { tabs.activate(existing.id); existing.wc.loadURL(url); } else tabs.create(url);
}

function toggleBookmark() {
  const t = tabs.active;
  if (!t) return;
  store.toggleBookmark(t.wc.getURL(), t.title);
  tabs.notify();
}

async function savePage(wc = tabs.active?.wc) {
  if (!wc) return;
  const name = (wc.getTitle() || "page").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 80) || "page";
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath("downloads"), `${name}.html`),
    filters: [{ name: "Webpage, complete", extensions: ["html", "htm"] }],
  });
  if (!canceled && filePath) wc.savePage(filePath, "HTMLComplete").catch(() => {});
}

// Screenshot of the visible page: saved to Downloads and copied to the clipboard.
const screenshots = new Set(); // files we created, the only ones the UI may open
async function screenshot(wc = tabs.active?.wc) {
  if (!wc) return;
  const img = await wc.capturePage();
  const dir = app.getPath("downloads");
  fs.mkdirSync(dir, { recursive: true });
  const title = (wc.getTitle() || "page").replace(/[\\/:*?"<>|]+/g, " ").trim().slice(0, 60) || "page";
  const stamp = new Date().toISOString().slice(0, 19).replace("T", " ").replace(/:/g, ".");
  const file = path.join(dir, `Screenshot ${stamp} ${title}.png`);
  fs.writeFileSync(file, img.toPNG());
  screenshots.add(file);
  let copied = true;
  // This Electron build (castLabs 44) has no clipboard.writeImage: the async clipboard instead (as electron/showme.js copyImage).
  try {
    if (typeof clipboard.writeImage === "function") clipboard.writeImage(img);
    else await clipboard.write([new electronApi.ClipboardItem({ "image/png": new Blob([img.toPNG()], { type: "image/png" }) })]);
  } catch (err) { copied = false; console.warn("screenshot: clipboard copy failed:", err.message); }
  send("screenshot:done", { file, name: path.basename(file), copied });
}

function viewSource(wc = tabs.active?.wc) {
  const url = wc?.getURL() ?? "";
  if (/^(https?|file):/i.test(url)) tabs.create(`view-source:${url}`);
}

async function clearData(what) {
  const ses = session.fromPartition(PARTITION);
  if (what === "history") { store.clearHistory(); historyIndex.clear(); }
  if (what === "cookies") await ses.clearStorageData();
  if (what === "cache") await ses.clearCache();
  if (what === "permissions") store.clearPermissions();
}

// ---------- Site permissions ----------

// Electron grants every permission by default; ask the user instead, like Chrome.
const AUTO_ALLOW = new Set(["fullscreen", "pointerLock", "keyboardLock", "clipboard-sanitized-write", "mediaKeySystem", "speaker-selection"]);
const ASKABLE = {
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
const permRequests = new Map(); // id -> { callback, keys, wc }
let permSeq = 0;

const originOf = (url) => { try { const o = new URL(url).origin; return o === "null" ? "file://" : o; } catch { return url; } };

function permissionKeys(permission, details) {
  if (permission === "media") {
    const types = details.mediaTypes?.length ? details.mediaTypes : ["video", "audio"];
    return types.map((t) => `media:${t}`);
  }
  return [permission];
}

function permissionLabel(permission, details) {
  if (permission === "media") {
    const t = details.mediaTypes ?? [];
    return t.includes("video") && t.includes("audio") ? "use your camera and microphone" : t.includes("video") ? "use your camera" : "use your microphone";
  }
  return ASKABLE[permission];
}

function setupPermissions(ses) {
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (AUTO_ALLOW.has(permission)) return callback(true);
    const label = permissionLabel(permission, details);
    if (!label) return callback(false); // device APIs and unknown requests
    const origin = originOf(details.requestingUrl || wc.getURL());
    const keys = permissionKeys(permission, details);
    const decisions = keys.map((k) => store.permission(origin, k));
    if (decisions.every((d) => d === "allow")) return callback(true);
    if (decisions.some((d) => d === "block")) return callback(false);
    const id = `p${++permSeq}`;
    permRequests.set(id, { callback, keys, origin, wc });
    const site = origin.replace(/^https?:\/\//, "");
    send("permission:ask", { id, site, label: permission === "openExternal" && details.externalURL ? `open ${details.externalURL.split(":")[0]}: links in another app` : label });
    wc.once("destroyed", () => answerPermission(id, null));
    wc.once("did-navigate", () => answerPermission(id, null));
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (AUTO_ALLOW.has(permission)) return true;
    const key = permission === "media" ? `media:${details.mediaType}` : permission;
    return store.permission(originOf(origin), key) === "allow";
  });
}

function answerPermission(id, allow) {
  const req = permRequests.get(id);
  if (!req) return;
  permRequests.delete(id);
  if (allow !== null) for (const k of req.keys) store.setPermission(req.origin, k, allow ? "allow" : "block");
  req.callback(!!allow);
  send("permission:done", id);
}

// ---------- Vault: saved passwords ----------

// Each tab's Vault script (electron/vault-preload.cjs) asks for logins and reports
// sign-ins. Only tabs may ask, and the site is always the sending frame's own
// origin, so a page can only ever get the logins saved for its own site.
const vaultOffers = new Map(); // offer id -> { tabId, url, username, password }
let vaultSeq = 0;
// Web panels get the Vault too; their offers are keyed by the panel id.
const tabFor = (wc) => [...tabs.tabs.values()].find((t) => t.wc === wc) ?? panels?.forWc(wc) ?? undefined;
const frameUrl = (e) => e.senderFrame?.url || e.sender.getURL();
const pageUrl = (url) => { const u = new URL(url); return u.origin + u.pathname; }; // no query or hash in the Vault

function vaultChanged() {
  for (const t of [...(tabs?.tabs.values() ?? []), ...(panels?.all() ?? [])]) t.wc.send("vault:changed");
}

function offerSave(tab, url, username, password) {
  const origin = originOf(url);
  if (vault.locked || vault.isNever(origin)) return;
  // A password-only form (the username was on an earlier page): use the username
  // typed there, or update the site's only saved login.
  if (!username && tab.vaultUser?.origin === origin && Date.now() - tab.vaultUser.at < 10 * 60_000) username = tab.vaultUser.value;
  const exact = vault.forUrl(url).filter((e) => e.exact);
  if (!username && exact.length === 1) username = exact[0].username;
  const saved = vault.find(origin, username);
  if (saved?.password === password) return; // already in the Vault
  // One offer per tab: a newer sign-in replaces an unanswered one.
  for (const [id, o] of vaultOffers) {
    if (o.tabId !== tab.id) continue;
    if (o.username === username && o.password === password) return;
    answerVault(id, "dismiss");
  }
  const id = `v${++vaultSeq}`;
  vaultOffers.set(id, { tabId: tab.id, url: pageUrl(url), username, password });
  send("vault:offer", { id, site: hostOf(url), username, update: !!saved });
}

function answerVault(id, action) {
  const o = vaultOffers.get(id);
  if (!o) return;
  vaultOffers.delete(id);
  try {
    if (action === "save") { vault.save({ url: o.url, username: o.username, password: o.password }); vaultChanged(); }
    if (action === "never") vault.addNever(originOf(o.url));
  } catch (err) { console.warn("[vault]", err.message); }
  send("vault:offer-done", id);
}

// Import and export pick a file with the system dialog (GP_TEST_VAULT_FILE stands in for it in tests).
async function pickVaultFile(save) {
  if (process.env.GP_TEST_VAULT_FILE) return process.env.GP_TEST_VAULT_FILE;
  const filters = [{ name: "Passwords (CSV)", extensions: ["csv"] }];
  if (save) {
    const r = await dialog.showSaveDialog(win, { title: "Export passwords", defaultPath: path.join(app.getPath("downloads"), "Ghost-Prime Passwords.csv"), filters });
    return r.canceled ? null : r.filePath;
  }
  const r = await dialog.showOpenDialog(win, { title: "Import passwords", properties: ["openFile"], filters });
  return r.canceled ? null : r.filePaths[0];
}

async function vaultImport() {
  const file = await pickVaultFile(false);
  if (!file) return null;
  if (fs.statSync(file).size > 20 * 1024 * 1024) throw new Error("That file is too big to be a passwords export.");
  const result = vault.importCsv(fs.readFileSync(file, "utf8"));
  vaultChanged();
  return result;
}

async function vaultExport() {
  const file = await pickVaultFile(true);
  if (!file) return null;
  fs.writeFileSync(file, vault.exportCsv(), { mode: 0o600 });
  return file;
}

ipcMain.handle("vault:logins", (e) => {
  if (!tabFor(e.sender) || vault.locked) return null;
  return { theme: settings.theme,
    logins: vault.forUrl(frameUrl(e)).map((l) => ({ id: l.id, username: l.username, site: hostOf(l.origin), exact: l.exact })) };
});
ipcMain.handle("vault:fill", (e, id) => {
  if (!tabFor(e.sender)) return null;
  const login = vault.forUrl(frameUrl(e)).find((l) => l.id === id);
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
ipcMain.on("vault:answer", (e, { id, action } = {}) => { if (e.sender === win?.webContents) answerVault(id, action); });

// ---------- Keyboard shortcuts ----------

// The window is frameless, so there is no menu bar to carry accelerators: main
// catches real keypresses in the UI and every tab with before-input-event, and the
// UI also forwards them (ui/app.js) for input that bypasses it, such as keys
// injected by tests. Both use the table below. Mostly Chrome's shortcuts.
const ACTIONS = {
  newTab,
  closeTab: () => tabs.close(tabs.activeId),
  reopenTab: () => tabs.reopenClosed(),
  closeWindow: () => win.close(),
  focusAddress: () => send("ui:focus-address"),
  toggleSidebar: () => send("ui:toggle-sidebar"),
  reload: () => navigate("reload"),
  hardReload: () => navigate("hardReload"),
  back: () => navigate("back"),
  forward: () => navigate("forward"),
  home: () => navigate("home"),
  nextTab: () => tabs.cycle(1),
  prevTab: () => tabs.cycle(-1),
  lastTab: () => tabs.activateIndex(-1),
  zoomIn: () => zoom(0.5),
  zoomOut: () => zoom(-0.5),
  zoomReset: () => zoom(0),
  reader: () => toggleReader(),
  find: () => send("ui:find", "open"),
  findNext: () => send("ui:find", "next"),
  findPrev: () => send("ui:find", "prev"),
  print: () => tabs.active?.wc.print({}, () => {}),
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
  fullscreen: () => win.setFullScreen(!win.isFullScreen()),
  pip: () => pictureInPicture(tabs.active?.wc),
  gaming: () => gaming?.toggle(),
  island: () => send("island:toggle-request"),
  verticalTabs: () => setTabLayout({ verticalTabs: !settings.verticalTabs }),
  appMenu: () => showAppMenu({ x: 8, y: 44 }),
  palette: () => overlays?.togglePalette(),
  splitView: () => tabs.toggleSplit(),
  pageDevTools: () => tabs.active?.wc.toggleDevTools(),
  appDevTools: () => win.webContents.toggleDevTools(),
  focusMode: () => setFocusMode(!focusMode),
  togglePanel: () => panels?.toggle(),
  quit: () => app.quit(),
  lock: () => lock?.lockNow("manual"), // Ctrl+Alt+L (electron/lock.js)
};
for (let i = 1; i <= 8; i++) ACTIONS[`tab${i}`] = () => tabs.activateIndex(i - 1);
for (let i = 1; i <= 9; i++) ACTIONS[`space${i}`] = () => spaces?.switchIndex(i - 1); // Ctrl+Alt+1…9 (electron/spaces.js)

const SHORTCUTS = [
  [{ ctrl: true, key: "t" }, "newTab"],
  [{ ctrl: true, key: "n" }, "newTab"],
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
  [{ ctrl: true, shift: true, key: "p" }, "togglePanel"], // web panels: the last one
  [{ ctrl: true, shift: true, key: "i" }, "appDevTools"],
  [{ ctrl: true, shift: true, key: "j" }, "pageDevTools"],
  [{ ctrl: true, shift: true, key: "q" }, "quit"],
  [{ ctrl: true, key: "q" }, "quit"],
];

function matchShortcut({ key, control, meta, shift, alt }) {
  const k = key.length === 1 ? key.toLowerCase() : key;
  return SHORTCUTS.find(([s]) => s.key.toLowerCase() === k.toLowerCase()
    && !!s.ctrl === !!(control || meta) && !!s.shift === !!shift && !!s.alt === !!alt)?.[1];
}

// Focus mode (F9): only the page and a floating address pill. Session only.
let focusMode = false;
function setFocusMode(on) {
  focusMode = !!on;
  send("ui:focus-mode", focusMode);
}

function handleShortcuts(wc) {
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    // Esc leaves window fullscreen (F11), like Chrome; HTML5 fullscreen exits by itself.
    if (input.key === "Escape" && win.isFullScreen() && !tabs.fullscreenId) win.setFullScreen(false);
    // Esc typed into a page leaves focus mode (the UI handles its own Esc, see ui/fx-theme.js).
    if (input.key === "Escape" && focusMode && wc !== win.webContents && !tabs.fullscreenId) setFocusMode(false);
    const action = matchShortcut(input);
    if (!action) { if (!lock?.locked && everyday?.hotkey(input)) event.preventDefault(); return; } // a trick's own hotkey; built-in shortcuts win (electron/tricks.js)
    event.preventDefault();
    if (lock?.locked && !["quit", "closeWindow"].includes(action)) return; // nothing behind the lock screen
    ACTIONS[action]();
  });
}

// ---------- Menus ----------

function showAppMenu({ x, y }) {
  const t = tabs.active;
  const url = t?.wc.getURL() ?? "";
  const web = /^https?:/.test(url);
  const sep = { type: "separator" };
  // Feature modules list their actions as palette commands; menus reuse them (title → label).
  const items = (list) => (list ?? []).map((c) => ({ label: c.title, click: c.run }));
  const orNone = (list) => (list.length ? list : [{ label: "Not available", enabled: false }]); // an empty submenu can't open
  const pick = (list, id) => items((list ?? []).filter((c) => c.id === id));
  const safe = (f) => { try { return f() ?? []; } catch { return []; } }; // one module's hiccup never loses the menu
  const check = (label, checked, click, extra = {}) => ({ label, type: "checkbox", checked: !!checked, click, ...extra });
  const planMode = ["always", "auto", "never"].includes(settings.planMode) ? settings.planMode : "auto";
  const setPlanMode = (id) => { settings.planMode = id; saveSettings(); send("plan:mode", id); };
  const openTasks = () => { win?.webContents.focus(); send("tasks:open"); };
  const prefill = (text) => { win?.webContents.focus(); send("ui:ask", { text, prefill: true }); };
  const apps = safe(() => miniApps.commands()).filter((c) => c.id.startsWith("app:"));
  const spaceList = spaces?.list ?? [];
  Menu.buildFromTemplate([
    ...(updater.ready ? [{ label: "Restart to update Ghost-Prime Browser", click: restartToUpdate }, sep] : []),
    { label: "New tab", accelerator: "Ctrl+T", click: newTab },
    ...(mini ? [{ label: "New mini window", click: () => mini.open() }] : []),
    { label: "Reopen closed tab", accelerator: "Ctrl+Shift+T", enabled: tabs.closed.length > 0, click: () => tabs.reopenClosed() },
    { label: "Command palette…", accelerator: "Ctrl+K", click: ACTIONS.palette },
    ...(lock ? [{ label: "Lock Ghost-Prime now", accelerator: "Ctrl+Alt+L", click: () => lock.lockNow("manual") }] : []), // electron/lock.js
    sep,
    { label: "History", accelerator: "Ctrl+H", click: ACTIONS.history },
    { label: "Downloads", accelerator: "Ctrl+J", click: ACTIONS.downloads },
    { label: "Bookmarks", accelerator: "Ctrl+Shift+O", click: ACTIONS.bookmarks },
    { label: store.isBookmarked(url) ? "Remove bookmark" : "Bookmark this page", accelerator: "Ctrl+D", enabled: /^(https?|file):/.test(url), click: toggleBookmark },
    sep,
    { label: `Profile: ${profile.name}`, submenu: [...profiles.list.filter((p) => p.id !== profile.id).map((p) => ({ label: `Open ${p.name}`, click: () => openProfile(p.id) })),
      { label: "Add a profile…", click: () => openInternal("profiles", "?add=1") }, { label: "Manage profiles…", click: () => openInternal("profiles") }] },
    { label: "Tabs & spaces", submenu: [
      check("Split view", tabs.splitVisible, ACTIONS.splitView, { accelerator: "Ctrl+Shift+\\" }),
      check("Vertical tabs", settings.verticalTabs, ACTIONS.verticalTabs, { accelerator: "Ctrl+Shift+," }),
      { label: "Web panels", submenu: panels.menuItems() },
      sep,
      { label: "Clean up tabs", click: cleanUpTabs },
      { label: "Archived tabs", click: () => openInternal("archive") },
      { label: "Sleeping tabs", submenu: [{ label: "Tabs you haven't looked at let go of their pages, to save memory", enabled: false }, sep, ...sleepItems()] },
      sep,
      ...spaceList.map((s, i) => ({ label: `${s.emoji}  ${s.name}`, type: "radio", checked: s.id === spaces.current, accelerator: i < 9 ? `Ctrl+Alt+${i + 1}` : undefined, click: () => spaces.switchTo(s.id) })),
      { label: "New space", click: () => spaces?.newSpace() },
      { label: "Manage spaces…", click: () => openInternal("spaces") },
      { label: "Link routing rules…", click: () => openInternal("routing") },
      sep,
      check("Tidy tab names (sends tab titles to your AI)", settings.tidyTabs, () => tabNames.set(!settings.tidyTabs)),
      check("Restore tabs on startup", settings.restoreTabs, () => { settings.restoreTabs = !settings.restoreTabs; saveSettings(); }),
    ] },
    { label: "Tools", submenu: [
      { label: "Find…", accelerator: "Ctrl+F", click: ACTIONS.find },
      { label: "Print…", accelerator: "Ctrl+P", click: ACTIONS.print },
      { label: "Save page as…", accelerator: "Ctrl+S", click: ACTIONS.savePage },
      { label: "Take screenshot", accelerator: "Ctrl+Shift+S", click: ACTIONS.screenshot },
      { label: url.startsWith("ghost://reader") ? "Leave reader mode" : "Reader mode", accelerator: "Ctrl+Alt+R", enabled: !!t?.readerable || url.startsWith("ghost://reader"), click: ACTIONS.reader },
      { label: `Translate page to ${pageTools?.target ?? "your language"}`, enabled: web, click: () => pageTools.translate(t?.wc) },
      ...pick(safe(() => showme?.commands()), "showme").map((m) => ({ ...m, label: "Show me…", accelerator: "Alt+S" })),
      sep,
      { label: "Boost this site…", enabled: web, click: () => boosts.prompt(t?.wc) },
      { label: "Boosts…", click: () => openInternal("boosts") },
      { label: "Make an app…", click: () => openInternal("apps") },
      ...(apps.length ? [{ label: "Your apps", submenu: apps.map((c) => ({ label: c.title.replace(/^Open app: /, ""), click: c.run })) }] : []),
      sep,
      ...pick(safe(() => research?.commands()), "research").map((m) => ({ ...m, label: "Deep research…" })),
      { label: "Research reports", click: () => openInternal("research") },
      { label: "Notes & highlights", click: () => openInternal("notes") },
      sep,
      { label: "Extensions…", click: ACTIONS.extensions },
      ...(storeId(url) ? [{ label: "Add this extension to Ghost-Prime", click: () => addStoreExtension(url) }] : []),
      { label: "Developer", submenu: [
        { label: "View page source", accelerator: "Ctrl+U", click: ACTIONS.viewSource },
        { label: "Page DevTools", accelerator: "F12", click: ACTIONS.pageDevTools },
        { label: "App DevTools", accelerator: "Ctrl+Shift+I", click: ACTIONS.appDevTools },
      ] },
    ] },
    { label: "Agent", submenu: [
      { label: "Ghost-Prime sidebar", accelerator: "Ctrl+E", click: ACTIONS.toggleSidebar },
      { label: "Ask Ghost-Prime about all open tabs", click: askAboutTabs },
      { label: `Model: ${modelInfo().label}`, submenu: modelItems() },
      sep,
      { label: "Tasks", click: openTasks },
      { label: "Run a task in the background…", click: () => prefill("In the background, ") },
      { label: "Schedule a task…", click: () => prefill("Every ") },
      { label: "Watch this page for changes…", enabled: web, click: () => prefill("Watch this page and tell me when ") },
      { label: "Show the plan before a task", submenu: [["always", "Always"], ["auto", "Only for long tasks"], ["never", "Never"]]
        .map(([id, label]) => ({ label, type: "radio", checked: planMode === id, click: () => setPlanMode(id) })) },
      { label: "Agent typing speed", submenu: typingItems(url) },
      sep,
      { label: "Companions", submenu: orNone(items(safe(() => companions?.commands()))) },
      { label: "Triggers", submenu: orNone(items(safe(() => triggers?.commands()))) },
      { label: recorder.recording ? "Recording a skill… (save it in the bar above the page)" : "Teach Ghost-Prime a skill (record what you do)", enabled: !recorder.recording, click: startRecording },
      { label: "Skills & site notes…", click: () => openInternal("skills") },
      { label: "Library", click: () => openInternal("library") },
      sep,
      { label: "Agent permissions…", click: () => openInternal("permissions") },
      { label: "Connectors (MCP servers)…", click: () => openInternal("connectors") },
      { label: "AI providers, memory & account…", click: () => openInternal("memory") },
      { label: "Local AI…", click: () => openInternal("local-ai") },
      sep,
      { label: "Sidebar chat", submenu: [
        { label: "Ghost-Prime Browser (its own AI)", type: "radio", checked: settings.chatSource !== "app", click: () => setChatSource("browser") },
        { label: "Ghost-Prime PC app", type: "radio", checked: settings.chatSource === "app", click: () => setChatSource("app") },
      ] },
      check(`Let the Ghost-Prime PC app use this browser${linkState()}`, settings.appLink, () => setAppLink(!settings.appLink)),
      check("Send voice prompts automatically", settings.voiceAutoSend, () => setFx({ voiceAutoSend: !settings.voiceAutoSend })),
    ] },
    { label: "Media", submenu: [
      { label: "Play / pause", enabled: !!lastMedia, click: () => media.act("toggle") },
      { label: "Previous track", enabled: !!lastMedia, click: () => media.act("previoustrack") },
      { label: "Next track", enabled: !!lastMedia, click: () => media.act("nexttrack") },
      sep,
      { label: "Picture in picture", accelerator: "Alt+P", enabled: web, click: ACTIONS.pip },
      { label: "Open the island", accelerator: "Alt+I", click: ACTIONS.island },
      { label: "Start a 25-minute focus session", click: () => timer.start(25, { kind: "focus" }) },
      ...items(safe(() => meetings?.commands())),
      sep,
      { label: "Mute all other tabs", enabled: tabs.tabs.size > 1, click: () => volume.muteOthers(tabs.activeId) },
      { label: "Unmute all tabs", enabled: !!volume?.anyMuted(), click: () => volume.unmuteAll() },
    ] },
    { label: "Phone & messages", submenu: [
      ...items(safe(() => drop?.commands())),
      sep,
      { label: "Island messages (Discord, Gmail, Instagram)…", click: () => openInternal("messages") },
    ] },
    { label: "Performance", submenu: [ // gaming.js, resource-limits.js, download-names.js
      check("Gaming mode", gaming?.isOn, ACTIONS.gaming, { accelerator: "Ctrl+Alt+G" }),
      { label: "Hot tabs (CPU and memory per tab)…", click: () => openInternal("performance") },
      { label: "Put the hungriest background tabs to sleep", enabled: !!limits, click: () => limits?.killHot() },
      check("Resource limits (RAM and CPU)", limits?.options.on, () => limits.setOptions({ on: !limits.options.on })),
      check("Descriptive download names", settings.downloadNames !== false, () => { settings.downloadNames = settings.downloadNames === false; saveSettings(); }),
    ] },
    { label: "View", submenu: [
      check("Full screen", win.isFullScreen(), ACTIONS.fullscreen, { accelerator: "F11" }),
      check("Focus mode", focusMode, ACTIONS.focusMode, { accelerator: "F9" }),
      { label: "Zoom in", accelerator: "Ctrl+=", click: () => zoom(0.5) },
      { label: "Zoom out", accelerator: "Ctrl+-", click: () => zoom(-0.5) },
      { label: "Actual size", accelerator: "Ctrl+0", click: () => zoom(0) },
      sep,
      { label: "Night theme", type: "radio", checked: settings.theme === "night", click: () => setTheme("night", pointerInWindow() ?? { x, y }) },
      { label: "Day theme", type: "radio", checked: settings.theme === "day", click: () => setTheme("day", pointerInWindow() ?? { x, y }) },
      { label: "Accent colour", submenu: [...ACCENTS.map(([id, label]) => ({ label, type: "radio", checked: settings.accent === id, click: () => setAccent(id) })),
        { label: "Match wallpaper", type: "radio", checked: settings.accent === "auto", click: () => setAccent("auto") }] },
      { label: "Wallpaper", submenu: wallpaperItems() },
      { label: "Dark mode for websites", submenu: [
        { label: "Match theme (sites with a dark mode use it on Night)", type: "radio", checked: settings.darkPages === "match", click: () => setDarkPages("match") },
        { label: "Force dark on all sites", type: "radio", checked: settings.darkPages === "force", click: () => setDarkPages("force") },
        { label: "Off", type: "radio", checked: settings.darkPages === "off", click: () => setDarkPages("off") },
        sep,
        check("Ghost backdrop: our gradient behind websites", settings.backdrop, () => setBackdrop(!settings.backdrop)),
        sep,
        { label: settings.darkExceptions.includes(hostOf(url)) ? `Use dark mode on ${hostOf(url)}` : `Don't use dark mode on ${hostOf(url) || "this site"}`,
          enabled: web, click: () => toggleDarkException(url) },
      ] },
      sep,
      check("Startup animation", settings.startupAnimation, () => { settings.startupAnimation = !settings.startupAnimation; saveSettings(); }),
      check("Reduce motion", settings.reduceMotion, () => setReduceMotion(!settings.reduceMotion)),
      check("Sounds", settings.sounds, () => setFx({ sounds: !settings.sounds })),
    ] },
    { label: "Privacy & safety", submenu: [
      { label: "Vault (passwords)…", click: ACTIONS.vault },
      check("Block ads & trackers", settings.adblock, () => setAdblock(!settings.adblock)),
      check("Search suggestions (sends what you type to Google)", settings.searchSuggestions, () => { settings.searchSuggestions = !settings.searchSuggestions; saveSettings(); }),
      { label: "Agent permissions…", click: () => openInternal("permissions") },
      sep,
      { label: "Clear browsing data…", accelerator: "Ctrl+Shift+Delete", click: ACTIONS.clearData },
    ] },
    sep,
    { label: "Settings", click: () => openInternal("settings") }, // the settings hub (ghost://settings)
    { label: "Help", submenu: [
      { label: "Ghost-Prime on GitHub", click: () => tabs.create("https://github.com/ivanluckz/Ghost-Prime-browser") },
      { label: "Report a problem", click: () => tabs.create("https://github.com/ivanluckz/Ghost-Prime-browser/issues") },
      sep,
      { label: "About Ghost-Prime Browser", click: () => dialog.showMessageBox(win, { type: "info", title: "About Ghost-Prime Browser",
        message: "Ghost-Prime Browser", detail: `Version ${app.getVersion()}\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}` }) },
    ] },
    sep,
    { label: "Quit", accelerator: "Ctrl+Q", click: ACTIONS.quit },
  ]).popup({ window: win, x, y });
}

// ---------- Extensions ----------

// The toolbar's puzzle button shows while any extension is on.
function sendExtensions() {
  const list = extensions?.list() ?? [];
  send("ext:state", { count: list.filter((e) => e.enabled && e.loaded).length });
}

// "Load unpacked…" and "Install .crx or .zip…" on ghost://extensions.
async function pickExtension(kind) {
  const r = await dialog.showOpenDialog(win, kind === "folder"
    ? { title: "Load an unpacked extension (the folder with manifest.json)", properties: ["openDirectory"] }
    : { title: "Install an extension", properties: ["openFile"], filters: [{ name: "Extensions", extensions: ["crx", "zip"] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  return kind === "folder" ? extensions.addUnpacked(r.filePaths[0]) : extensions.addFile(r.filePaths[0]);
}

// From a Chrome Web Store page: install it, then show it on ghost://extensions.
async function addStoreExtension(url) {
  try {
    const r = await extensions.addFromStore(url);
    send("ext:added", r);
    openInternal("extensions", `?n=${encodeURIComponent(`added:${r.id}`)}`);
  } catch (err) {
    openInternal("extensions", `?n=${encodeURIComponent(`error:${err.message}`)}`);
  }
}

// An extension's popup under the toolbar button, or its options page in a tab.
let extAnchor = null; // the puzzle button's rect, from the last click
function openExtensionPage(id, which) {
  const e = extensions.list().find((x) => x.id === id && x.loaded);
  if (!e) return;
  if (which === "popup" && e.popup) {
    const b = extAnchor ?? { right: win.getContentBounds().width - 60, bottom: 84 };
    showExtensionPopup({ win, partition: PARTITION, url: extensions.url(id, e.popup), anchor: b, theme: settings.theme, openTab: (u) => tabs.create(u) });
  } else if (e.options) {
    tabs.create(extensions.url(id, e.options));
  }
}

function showExtensionsMenu(rect) {
  extAnchor = rect;
  const list = extensions.list().filter((e) => e.enabled && e.loaded);
  Menu.buildFromTemplate([
    ...list.map((e) => (e.popup || e.options
      ? { label: e.name, click: () => openExtensionPage(e.id, e.popup ? "popup" : "options") }
      : { label: `${e.name}  ·  runs on pages`, enabled: false })),
    ...(list.length ? [{ type: "separator" }] : []),
    { label: "Manage extensions…", click: ACTIONS.extensions },
    { label: "Chrome Web Store", click: () => tabs.create("https://chromewebstore.google.com/") },
  ]).popup({ window: win, x: Math.round(rect.left), y: Math.round(rect.bottom + 4) });
}
ipcMain.on("ext:menu", (_e, rect = {}) => {
  const n = (v) => Math.max(0, Math.min(10000, Number(v) || 0));
  showExtensionsMenu({ left: n(rect.left), right: n(rect.right), bottom: n(rect.bottom) });
});

// ---------- Tab groups and sleeping tabs ----------

const GROUP_COLOR_NAMES = { crimson: "Red", amber: "Amber", mint: "Green", cyan: "Blue", violet: "Violet", rose: "Pink", grey: "Grey" };
const groupLabel = (g) => g.name || `${GROUP_COLOR_NAMES[g.color] ?? "Unnamed"} group`;
function groupMenuItems(t) {
  const others = tabs.groupList().filter((g) => g.id !== t.group);
  return [
    { label: "Add tab to new group", click: () => { const gid = tabs.groupNew([t.id]); if (gid) send("group:rename", gid); } },
    ...(others.length ? [{ label: "Add tab to group", submenu: others.map((g) => ({ label: `${groupLabel(g)} (${g.count})`, click: () => tabs.groupAdd(t.id, g.id) })) }] : []),
    ...(t.group ? [{ label: "Remove from group", click: () => tabs.groupAdd(t.id, null) }] : []),
  ];
}
function showGroupMenu(gid) {
  const g = tabs.groups.get(gid);
  if (!g) return;
  Menu.buildFromTemplate([
    { label: "Rename group…", click: () => send("group:rename", gid) },
    { label: "Colour", submenu: Object.entries(GROUP_COLOR_NAMES).map(([c, label]) => ({ label, type: "radio", checked: g.color === c, click: () => tabs.groupSet(gid, { color: c }) })) },
    { label: g.collapsed ? "Expand group" : "Collapse group", click: () => tabs.groupSet(gid, { collapsed: !g.collapsed }) },
    { label: "New tab in group", click: () => { const id = tabs.create(); tabs.groupAdd(id, gid); } },
    { type: "separator" },
    { label: "Ungroup", click: () => tabs.ungroup(gid) },
    { label: "Close group", click: () => tabs.closeGroup(gid) },
  ]).popup({ window: win });
}
ipcMain.on("group:menu", (_e, gid) => showGroupMenu(String(gid)));
ipcMain.on("group:toggle", (_e, gid) => { const g = tabs.groups.get(String(gid)); if (g) tabs.groupSet(g.id, { collapsed: !g.collapsed }); });
ipcMain.on("group:set", (_e, { id, name } = {}) => tabs.groupSet(String(id), { name: String(name ?? "") }));
ipcMain.on("tab:pin", (_e, id) => { const t = tabs.tabs.get(id); if (t) tabs.pin(id, !t.pinned); });

// Every minute, tabs you haven't looked at for settings.sleepAfter minutes let go of their pages.
// Never the agent's tab while it works, a tab playing media, or one in a web panel.
const SLEEP_CHOICES = [[0, "Never"], [15, "After 15 minutes"], [30, "After 30 minutes"], [60, "After 1 hour"], [120, "After 2 hours"]];
setInterval(() => {
  if (!tabs || !(settings.sleepAfter > 0)) return;
  tabs.sleepIdle(settings.sleepAfter, (t) => (abortController && t.id === agentTab) || t.id === media?.current || t.id === linkActive);
}, Number(process.env.GP_SLEEP_CHECK_MS) || 60_000);
// "Agent typing speed" (the Agent menu): the default for every site, and on a web page a submenu
// for that site's own speed. A value only settings.json can hold shows as "Custom".
const setTyping = (site, ms) => { settings.typing = withTypingSpeed(settings.typing, site, ms); saveSettings(); };
const typingItems = (url) => {
  const t = cleanTyping(settings.typing), site = siteOf(url);
  const custom = (ms) => !TYPING_CHOICES.some(([c]) => c === ms);
  const items = TYPING_CHOICES.map(([ms, label]) => ({ label, type: "radio", checked: t.ms === ms, click: () => setTyping(null, ms) }));
  if (custom(t.ms)) items.unshift({ label: `Custom (${wpmLabel(t.ms)})`, type: "radio", checked: true, enabled: false });
  if (site) items.push({ type: "separator" }, { label: `On ${site}${site in t.sites ? ` (${wpmLabel(t.sites[site])})` : ""}`, submenu: [
    { label: "Same as everywhere else", type: "radio", checked: !(site in t.sites), click: () => setTyping(site, null) },
    ...TYPING_CHOICES.map(([ms, label]) => ({ label, type: "radio", checked: t.sites[site] === ms, click: () => setTyping(site, ms) }))] });
  return items;
};
// Sites Settings offers for "Give a site its own speed": open tabs first, then the most visited,
// leaving out the ones that already have a speed.
function typingSuggestions() {
  const seen = new Set(Object.keys(cleanTyping(settings.typing).sites)), out = [];
  const add = (site) => { if (site && !seen.has(site)) { seen.add(site); out.push(site); } };
  for (const t of tabs?.list() ?? []) add(siteOf(t.url));
  const visits = new Map();
  for (const h of store?.history ?? []) { const site = siteOf(h.url); if (site) visits.set(site, (visits.get(site) ?? 0) + 1); }
  [...visits].sort((a, b) => b[1] - a[1]).forEach(([site]) => add(site));
  return out.slice(0, 15);
}
const sleepItems = () => SLEEP_CHOICES.map(([m, label]) => ({ label, type: "radio", checked: (settings.sleepAfter || 0) === m,
  click: () => { settings.sleepAfter = m; saveSettings(); } }));

// Reader mode on the active tab: open the article view, or go back to the page from it.
async function toggleReader() {
  const t = tabs.active;
  if (!t) return;
  const url = t.wc.getURL();
  if (url.startsWith("ghost://reader")) {
    if (t.wc.navigationHistory.canGoBack()) t.wc.navigationHistory.goBack();
    else t.wc.loadURL(reader.sourceOf(url) ?? newTabUrl());
    return;
  }
  const to = await reader.open(t.wc);
  if (to) t.wc.loadURL(to);
  else send("ui:toast", "This page doesn't have an article to show in reader mode.");
}
ipcMain.on("reader:toggle", () => toggleReader());

// ---------- Profiles ----------

// Opens a profile in its own window (its own process); if it's already open, that window comes up.
function openProfile(id) {
  if (!profiles.get(id)) return;
  if (id === profile.id) { win?.show(); win?.focus(); return; }
  const args = [...process.argv.slice(1).filter((a) => !a.startsWith("--profile=")), `--profile=${id}`];
  // CHROME_DESKTOP is set by Chromium in this process; inherited, it stops the new one's GPU process starting.
  const { GP_PROFILE: _p, CHROME_DESKTOP: _c, ...env } = process.env;
  const child = spawn(process.execPath, args, { detached: true, stdio: "ignore", env });
  child.on("error", (e) => console.warn("[profiles] couldn't open:", e.message));
  child.unref();
}
const profileInfo = () => ({ id: profile.id, name: profile.name, color: profile.color, count: profiles.list.length });
function showProfileMenu({ x, y } = {}) {
  Menu.buildFromTemplate([
    { label: "Profiles", enabled: false },
    ...profiles.list.map((p) => (p.id === profile.id
      ? { label: `${p.name}  ·  this window`, type: "radio", checked: true }
      : { label: `${p.name}  ·  open in its own window`, type: "radio", checked: false, click: () => openProfile(p.id) })),
    { type: "separator" },
    { label: "Add a profile…", click: () => openInternal("profiles", "?add=1") },
    { label: "Manage profiles…", click: () => openInternal("profiles") },
  ]).popup({ window: win, x, y });
}
ipcMain.on("profile:menu", (_e, pos = {}) => showProfileMenu({ x: Math.round(Number(pos.x) || 0), y: Math.round(Number(pos.y) || 0) }));

function showTabMenu(id) {
  const t = tabs.tabs.get(id);
  if (!t) return;
  const ids = [...tabs.tabs.keys()];
  const url = tabs.urlOf(id); // a sleeping tab's own page is empty
  const web = /^https?:/i.test(url);
  const sep = { type: "separator" };
  // Twelve items at the top (separators aside); the rest under More.
  const [rename, restoreName] = tabNames?.menuItems(id) ?? []; // Rename tab… / Restore original name (tab-names.js)
  const [pin, moveTo] = spaces?.tabMenuItems(id) ?? []; // Pin tab, Move to space ▸ (spaces.js)
  Menu.buildFromTemplate([
    { label: "New tab", click: newTab },
    sep,
    { label: "Reload", click: () => t.wc.reload() },
    ...[pin, rename, moveTo].filter(Boolean),
    ...groupMenuItems(t), // tab groups (electron/tabs.js)
    sep,
    tabs.splitVisible && (tabs.split.left === id || tabs.split.right === id)
      ? { label: "Close split view", accelerator: "Ctrl+Shift+\\", click: () => tabs.unsplit() }
      : { label: "Open in split view", click: () => tabs.splitWith(id) },
    ...(drop?.tabMenuItems(t) ?? []), // Send tab to your phone (electron/drop-ui.js)
    sep,
    { label: t.wc.audioMuted ? "Unmute site" : "Mute site", click: () => { t.wc.setAudioMuted(!t.wc.audioMuted); tabs.notify(); } },
    t.asleep ? { label: "Wake tab", click: () => tabs.wake(id) }
      : { label: "Put tab to sleep", enabled: !!limits && id !== tabs.activeId, click: () => limits.sleep(id, { force: true }) },
    { label: "More", submenu: [
      { label: "Duplicate", click: () => tabs.create(url) },
      { label: store.isBookmarked(url) ? "Remove bookmark" : "Bookmark tab", click: () => { store.toggleBookmark(url, t.title); tabs.notify(); } },
      ...(restoreName ? [restoreName] : []),
      sep,
      { label: "Boost this site…", enabled: web, click: () => { tabs.activate(id); boosts.prompt(t.wc); } },
      { label: "Add this site to web panels", enabled: web, click: () => panels.addFromTab(t) },
      sep,
      { label: "Mute all other tabs", enabled: ids.length > 1, click: () => volume.muteOthers(id) },
      { label: "Unmute all tabs", enabled: volume.anyMuted(), click: () => volume.unmuteAll() },
      sep,
      { label: "Close tabs to the right", enabled: ids.indexOf(id) < ids.length - 1, click: () => tabs.closeToRight(id) },
      { label: "Reopen closed tab", accelerator: "Ctrl+Shift+T", enabled: tabs.closed.length > 0, click: () => tabs.reopenClosed() },
      sep,
      { label: settings.verticalTabs ? "Turn off vertical tabs" : "Turn on vertical tabs", accelerator: "Ctrl+Shift+,", click: ACTIONS.verticalTabs },
    ] },
    sep,
    { label: "Close tab", accelerator: "Ctrl+W", click: () => tabs.close(id) },
    { label: "Close other tabs", enabled: ids.length > 1, click: () => tabs.closeOthers(id) },
  ]).popup({ window: win });
}

// Extra items for the page's right-click menu.
function pageMenuItems(tab, p) {
  const wc = tab.wc;
  const items = [];
  // Sign-in fields in the page itself (the Vault script runs in the main frame only).
  if (p.isEditable && /^input-(password|text|email|tel)$/.test(p.formControlType ?? "") && (!p.frameURL || p.frameURL === wc.getURL())) {
    const logins = vault.locked ? [] : vault.forUrl(wc.getURL());
    if (logins.length) {
      items.push({ label: "Fill from Vault", submenu: logins.map((l) => ({
        label: `${l.username || "(no username)"}${l.exact ? "" : ` · ${hostOf(l.origin)}`}`,
        click: () => wc.send("vault:fill", { username: l.username, password: l.password }) })) });
    }
    if (logins.length || p.formControlType === "input-password") items.push({ label: "Manage passwords…", click: ACTIONS.vault }, { type: "separator" });
  }
  if (p.selectionText && !p.isEditable) {
    const text = p.selectionText.trim().replace(/\s+/g, " ");
    items.push({ label: "Ask Ghost-Prime about this", click: () => send("ui:ask", { text: text.slice(0, 2000), url: wc.getURL() }) });
    if (link?.connected) items.push({ label: "Send to the Ghost-Prime app", click: () => sendToApp(`On the page ${wc.getURL()}, the user selected this text:\n\n"${text.slice(0, 2000)}"\n\nHelp them with it.`) });
    items.push({ type: "separator" });
  }
  // A link: peek at it in a floating card (electron/peek.js; Shift+click does the same).
  if (p.linkURL && /^https?:/i.test(p.linkURL) && linkPeek) items.push({ label: "Peek at link", click: () => linkPeek.open(p.linkURL) }, { type: "separator" });
  const plainPage = !p.isEditable && !p.linkURL && !p.selectionText && p.mediaType !== "image";
  if (plainPage) {
    // The page itself: the common actions first, the site's switches and the rest in submenus.
    // (tabs.js adds Back, Forward, Reload and Inspect after these.)
    const url = wc.getURL();
    const web = /^https?:/.test(url);
    const site = [
      ...(web && (settings.darkPages !== "off" || settings.backdrop) ? [{ label: settings.backdrop ? "Dark mode & backdrop on this site" : "Dark mode on this site", type: "checkbox",
        checked: !settings.darkExceptions.includes(hostOf(url)), click: () => toggleDarkException(url) }] : []),
      ...(web && settings.adblock ? [{ label: `Block ads & trackers on ${hostOf(url)}`, type: "checkbox",
        checked: !settings.adblockAllow.includes(hostOf(url)), click: () => toggleAdAllow(url) }] : []),
      ...(web ? [{ label: "Add this site to web panels", click: () => panels.addFromTab(tab) }] : []),
    ];
    const more = [
      { label: "Save page as…", click: () => savePage(wc) },
      { label: "Print…", click: () => wc.print({}, () => {}) },
      ...(web ? [{ label: "Show the original (untranslated)", click: () => pageTools.showOriginal(wc) }] : []),
      ...(storeId(url) ? [{ label: "Add this extension to Ghost-Prime", click: () => addStoreExtension(url) }] : []),
      ...(link?.connected && web ? [{ label: "Send this page to the Ghost-Prime app",
        click: () => sendToApp(`The user wants help with the page they're on (${url}): "${tab.title}".`) }] : []),
      { type: "separator" },
      { label: "View page source", click: () => viewSource(wc) },
    ];
    items.push(
      ...(web ? [{ label: `Translate page to ${pageTools.target}`, click: () => pageTools.translate(wc) }] : []),
      { label: store.isBookmarked(url) ? "Remove bookmark" : "Bookmark this page", enabled: /^(https?|file):/.test(url), click: () => { store.toggleBookmark(url, tab.title); tabs.notify(); } },
      { label: "Take screenshot", click: () => screenshot(wc) },
      ...(drop?.menuItems(tab, p) ?? []).filter((m) => m.type !== "separator"), // Send page to your phone
      { type: "separator" },
      ...(web ? [{ label: "Boost this site…", click: () => boosts.prompt(wc) },
        { label: "Watch this page for changes…", click: () => send("ui:ask", { text: "Watch this page and tell me when ", prefill: true }) }] : []),
      ...(site.length ? [{ label: "This site", submenu: site }] : []),
      { label: "More tools", submenu: more },
      { type: "separator" },
    );
  }
  if (p.mediaType === "video") items.unshift({ label: "Picture in picture", click: () => pictureInPicture(wc, p.x, p.y) }, { type: "separator" });
  if (p.mediaType === "image" && /^(https?|data):/.test(p.srcURL ?? "")) {
    const url = wc.getURL(), src = p.srcURL.startsWith("data:") ? "(an embedded image)" : p.srcURL;
    items.push(
      { label: "Find this product cheaper", click: () => send("ui:ask", { run: true,
        text: `Find this product cheaper. It's the image ${src} on ${url} ("${tab.title}"). Work out exactly what it is from the page, check a few other well-known stores, and tell me the best price you find, with links. Don't buy anything.` }) },
      { label: "Ask Ghost-Prime about this image", click: () => send("ui:ask", { text: `About the image ${src} on ${url}: `, prefill: true }) },
      { type: "separator" });
  }
  if (!plainPage) items.push(...(drop?.menuItems(tab, p) ?? [])); // Send link / text / image to your phone (the page's is above)
  return items;
}

// Picture in picture for any video: the one under the pointer, else the page's biggest one.
// (The browser needs a user gesture for it; executeJavaScript can grant one.)
function pictureInPicture(wc, x = -1, y = -1) {
  if (!wc || wc.isDestroyed()) return;
  wc.executeJavaScript(`(() => {
    const under = ${x} >= 0 ? document.elementsFromPoint(${x}, ${y}).find((e) => e.tagName === "VIDEO") : null;
    const v = under || [...document.querySelectorAll("video")].filter((v) => v.readyState > 0).sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0];
    if (!v) return false;
    if (document.pictureInPictureElement === v) { document.exitPictureInPicture(); return true; }
    v.disablePictureInPicture = false;
    v.requestPictureInPicture().catch(() => {});
    return true;
  })()`, true).catch(() => {});
}

// ---------- Updates ----------

// Tabs come back after the restart (session restore); a running task is stopped first.
function restartToUpdate() {
  stopTask();
  saveSession(true);
  closing = true;
  updater.restart();
}
updater.on("ready", (info) => send("update:ready", info));

// ---------- Ad & tracker blocker ----------

function adblockCount(id) {
  const wc = tabs.tabs.get(id)?.wc;
  return wc && !wc.isDestroyed() ? adblock.count(wc) : 0;
}

// Changes apply on reload: the page's requests and hiding CSS were decided when it loaded.
function setAdblock(on) {
  settings.adblock = on;
  saveSettings();
  tabs.active?.wc.reload();
}

function toggleAdAllow(url) {
  const host = hostOf(url);
  if (!host) return;
  settings.adblockAllow = settings.adblockAllow.includes(host) ? settings.adblockAllow.filter((h) => h !== host) : [...settings.adblockAllow, host];
  saveSettings();
  tabs.active?.wc.reload();
}

// The shield chip in the address bar: what was blocked here, and the switches.
function showAdblockMenu({ x, y }) {
  const url = tabs.active?.wc.getURL() ?? "";
  const n = adblockCount(tabs.activeId);
  Menu.buildFromTemplate([
    { label: `${n} ad${n === 1 ? "" : "s"} and tracker${n === 1 ? "" : "s"} blocked on this page`, enabled: false },
    { type: "separator" },
    { label: `Block on ${hostOf(url) || "this site"}`, type: "checkbox", enabled: /^https?:/.test(url),
      checked: !settings.adblockAllow.includes(hostOf(url)), click: () => toggleAdAllow(url) },
    { label: "Block ads & trackers everywhere", type: "checkbox", checked: settings.adblock, click: () => setAdblock(!settings.adblock) },
  ]).popup({ window: win, x, y });
}

// ---------- Ghost-Prime app link ----------

let linkActive = null; // the tab the app is working in right now, for the tab ring
let linkIdle = null;
// The PC app opens us with --ghost-link when its agent needs a browser (pc-app tools/browser.js):
// that turns the link on for this run only, without changing the saved appLink choice.
let linkFromApp = process.argv.includes("--ghost-link");
const linkWanted = () => settings.appLink || linkFromApp;

function linkState() {
  if (!linkWanted() || !link) return "";
  if (link.connected) return " (connected)";
  return link.error === "token" ? " (token doesn't match the app)" : " (waiting for the app)";
}

function sendLinkStatus() {
  send("link:status", { connected: !!link?.connected, tab: linkActive });
}

function setAppLink(on) {
  settings.appLink = on;
  settings.appLinkChosen = true;
  if (!on) linkFromApp = false; // switching it off also ends a link the app asked for
  saveSettings();
  on ? link.start() : link.stop();
}

// ---------- Sidebar chat source ----------
// "browser": the sidebar is the browser's own agent (runTask). "app": it shows the Ghost-Prime
// PC app's conversation (the app's /chat mirror over the link) and sends what you type to the
// app as a task, like the extension's PC-app mode. Needs nothing else on: it talks to the app's
// bridge directly, whether or not the app may drive our tabs.
let appChat = null; // { abort, seq }

function setChatSource(source) {
  settings.chatSource = source === "app" ? "app" : "browser";
  saveSettings();
  startAppChat();
}

function startAppChat() {
  appChat?.abort.abort();
  appChat = null;
  send("appchat:mode", { on: settings.chatSource === "app" });
  if (settings.chatSource !== "app") return;
  const me = (appChat = { abort: new AbortController(), seq: -1 });
  (async () => {
    while (appChat === me) {
      try {
        const state = await link.chat(me.seq, AbortSignal.any([me.abort.signal, AbortSignal.timeout(35000)]));
        if (appChat !== me) return;
        if (typeof state.seq === "number") me.seq = state.seq;
        send("appchat:state", { connected: true, mirroring: state.mirroring !== false, messages: (state.messages ?? []).slice(-200) });
      } catch (err) {
        if (appChat !== me) return;
        send("appchat:state", { connected: false, error: err.status === 403 ? "token" : "offline" });
        await new Promise((r) => setTimeout(r, 3000));
      }
    }
  })();
}

async function sendToApp(prompt) {
  try { await link.sendTask(prompt); }
  catch (err) { agentEvent({ type: "error", message: `Couldn't reach the Ghost-Prime app: ${err.message}` }); }
}

// ---------- Ghost mode, voice, sounds ----------

const fxSettings = () => ({ sounds: settings.sounds, voiceAutoSend: settings.voiceAutoSend, reduceMotion: !!settings.reduceMotion, glass: settings.glass === "liquid" ? "liquid" : "bubble" });
function setFx(changes) {
  Object.assign(settings, changes);
  saveSettings();
  send("fx:settings", fxSettings());
}
// "Reduce motion": the main UI (ui/fx-motion.js), the in-page cursor, overlays (overlayLook),
// and new-tab/ghost:// pages, which pick it up from their URL or the store when re-skinned.
function setReduceMotion(on) {
  setFx({ reduceMotion: !!on });
  setPointerMotion({ reduced: !!on });
  if (store) store.reduceMotion = !!on;
  reskinPages();
  videoWall?.refresh(); // a still frame instead of the playing video
}
// "Glass style": soap bubbles or liquid glass, for the main UI (fx:settings), new tabs (their hash)
// and ghost:// pages (the store).
function setGlass(v) {
  setFx({ glass: v === "liquid" ? "liquid" : "bubble" });
  if (store) store.glass = settings.glass;
  reskinPages();
}

// The app's own pages (UI, suggestions, mini-map) run in the default session; tabs
// have their own (setupPermissions). Only the main UI may use the microphone (voice
// prompts), audio only; other requests keep working for our own pages alone.
function setupUiPermissions(ses) {
  const uiDir = pathToFileURL(path.join(ROOT, "ui")).href;
  const ours = (url) => typeof url === "string" && url.startsWith(`${uiDir}/`);
  const isMainUi = (wc) => !!win && !win.isDestroyed() && wc === win.webContents;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === "media") return callback(isMainUi(wc) && (details.mediaTypes ?? []).every((t) => t === "audio"));
    callback(ours(details.requestingUrl || wc?.getURL()));
  });
  ses.setPermissionCheckHandler((wc, permission, origin, details) => {
    if (permission === "media") return isMainUi(wc) && details.mediaType !== "video";
    return ours(details.requestingUrl || wc?.getURL() || origin);
  });
}

ipcMain.on("fx:minimap", (e, data) => { if (e.sender === win?.webContents) minimap?.update(data); });
ipcMain.on("fx:minimap-click", (e) => {
  if (!minimap?.owns(e.sender) || !win || win.isDestroyed()) return;
  win.webContents.focus();
  send("fx:open-sidebar");
});

// ---------- New tab, wallpaper and startup animation ----------

const wallpapers = new Wallpapers(app.getPath("userData"));
let newtabStore = null; // NewTabData: most-visited tiles and ghost://newtab
const newtabData = () => newtabStore;
// While the startup animation plays, the page view stays at zero size: it's a native
// layer that would otherwise draw over the animation (ui/fx-intro.js).
let introHold = false, introTimer = null, lastLayout = null;

const customGradient = (id) => (CUSTOM_RE.test(id ?? "") ? settings.customGradients.find((g) => g.id === id) ?? null : null);

function currentWallpaper() {
  let id = resolveWallpaper(settings.wallpaper);
  if (id === "image" && !wallpapers.hasImage()) id = "ghost";
  if (CUSTOM_RE.test(id) && !customGradient(id)) id = "ghost"; // deleted
  const video = id === "video" ? videoWall?.payload("chrome") ?? null : null; // electron/video-wallpaper.js
  if (id === "video" && !video) id = "ghost"; // none chosen, or its file is gone
  return { id, thumb: id === "image" ? wallpapers.thumbDataUrl() : null, gradient: customGradient(id), video };
}

/** Every wallpaper, for the new-tab page's switcher. */
function wallpaperChoices() {
  return [{ id: "ghost", label: "Ghost" }, ...GRADIENTS, { id: "daily", label: "Daily (a new one each day)", preview: resolveWallpaper("daily") },
    ...(wallpapers.hasImage() ? [{ id: "image", label: "My image" }] : []),
    ...LIVE, ...settings.customGradients.map((g) => ({ id: g.id, label: g.name, gradient: g })),
    ...(videoWall?.choices() ?? [])]; // saved video wallpapers, "video:<id>" (electron/video-wallpaper.js)
}

// Saves a new or edited gradient and shows it. Returns its id.
function saveGradient(spec) {
  const g = cleanGradient(spec);
  if (!g) return null;
  const i = g.id ? settings.customGradients.findIndex((x) => x.id === g.id) : -1;
  if (i >= 0) settings.customGradients[i] = g;
  else {
    g.id = `custom-${Math.random().toString(36).slice(2, 10).padEnd(8, "0")}`;
    settings.customGradients = [...settings.customGradients, g].slice(-MAX_CUSTOM);
  }
  setWallpaper(g.id, { fromNewTab: true });
  return g.id;
}

function deleteGradient(id) {
  settings.customGradients = settings.customGradients.filter((g) => g.id !== id);
  if (settings.wallpaper === id) setWallpaper("ghost", { fromNewTab: true });
  else saveSettings();
}

// From the new-tab page itself, that page updates in place and other new-tab pages
// catch up when they're next shown, so the editor isn't reloaded away.
function setWallpaper(id, { fromNewTab = false } = {}) {
  if (!isWallpaperId(id) || (CUSTOM_RE.test(id) && !customGradient(id))) return;
  settings.wallpaper = id;
  saveSettings();
  send("ui:wallpaper", currentWallpaper());
  // "Match wallpaper": a new accent too; re-skinning loads new-tab pages with the new hash,
  // so they don't need the plain reload below.
  if (settings.accent === "auto") applyAccent({ newTabs: !fromNewTab });
  else if (!fromNewTab) for (const t of tabs?.tabs.values() ?? []) if (t.wc.getURL().startsWith(NEW_TAB_URL)) t.wc.reload();
  videoWall?.refresh(); // ghost:// pages and the lock screen start or stop the video
}

// "Create gradient…" in the menu: a new tab with the editor open.
function openGradientEditor() {
  tabs.create(`${newTabUrl()}.gradient`);
}

// GP_TEST_WALLPAPER_FILE stands in for the file dialog in tests.
async function chooseWallpaperImage() {
  let file = process.env.GP_TEST_WALLPAPER_FILE;
  if (!file) {
    const r = await dialog.showOpenDialog(win, { title: "Choose a wallpaper", properties: ["openFile"],
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg"] }] });
    if (r.canceled || !r.filePaths[0]) return;
    file = r.filePaths[0];
  }
  try { wallpapers.importImage(file); } catch (e) { dialog.showErrorBox("Couldn't use that image", e.message); return; }
  setWallpaper("image");
}

function wallpaperItems() {
  const radio = (id, label) => ({ label, type: "radio", checked: settings.wallpaper === id, click: () => setWallpaper(id) });
  return [radio("ghost", "Ghost"), ...GRADIENTS.map((g) => radio(g.id, g.label)), radio("daily", "Daily (a new one each day)"),
    ...(wallpapers.hasImage() ? [radio("image", "My image")] : []),
    { type: "separator" },
    ...LIVE.map((g) => radio(g.id, g.label)),
    { type: "separator" },
    ...settings.customGradients.map((g) => radio(g.id, g.name)),
    { label: "Create gradient…", click: openGradientEditor },
    { type: "separator" },
    { label: "Choose image…", click: chooseWallpaperImage },
    { label: "Video wallpaper", submenu: videoWall?.menuItems() ?? [] }]; // saved videos, Choose video…, effect (electron/video-wallpaper.js)
}

function releaseIntro() {
  clearTimeout(introTimer);
  if (!introHold) return;
  introHold = false;
  if (lastLayout) tabs?.setBounds(lastLayout);
  panels?.setHold(false);
}

ipcMain.handle("intro:config", (_e, { reduced } = {}) => {
  const play = !!settings.startupAnimation && process.env.GP_NO_INTRO !== "1" && !reduced && !settings.reduceMotion;
  if (play) {
    introHold = true;
    tabs?.setBounds({ x: 0, y: 0, width: 0, height: 0 });
    panels?.setHold(true);
    clearTimeout(introTimer);
    introTimer = setTimeout(releaseIntro, 1600); // never hold the page back if the UI doesn't report in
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
  if (!win || win.isDestroyed()) return;
  // Already running when the PC app asks for us: join its bridge now (after the unlock, like startup).
  if (argv.includes("--ghost-link") && !linkFromApp) {
    linkFromApp = true;
    const go = () => link?.start();
    lock ? lock.whenUnlocked(go) : go();
  }
  if (win.isMinimized()) win.restore(); win.show(); win.focus();
});

function createWindow() {
  win = new BrowserWindow({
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
  win.on("page-title-updated", (e) => { e.preventDefault(); win.setTitle(windowTitle()); }); // the taskbar names the profile
  win.loadFile(path.join(ROOT, "ui/index.html"));
  handleShortcuts(win.webContents);
  const winState = () => send("win:state", { maximized: win.isMaximized(), fullscreen: win.isFullScreen() });
  for (const ev of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) win.on(ev, winState);
  win.on("blur", () => { if (tabs?.peeking) { endPeek(); send("vt:peek-end"); } });
  // In the background or minimised, the UI's ambient animations (and new-tab pages') hold still.
  let asleepTimer = null;
  const setAsleep = (on) => {
    clearTimeout(asleepTimer);
    asleepTimer = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      send("ui:asleep", on);
      for (const t of tabs?.tabs.values() ?? []) {
        if (!t.wc.isDestroyed() && t.wc.getURL().startsWith(NEW_TAB_URL)) {
          t.wc.executeJavaScript(`document.body?.classList.toggle("is-asleep", ${on}); window.__gpAsleep = ${on};`).catch(() => {});
        }
      }
    }, on ? 1200 : 0); // a quick alt-tab doesn't freeze anything
  };
  win.on("blur", () => setAsleep(true));
  win.on("minimize", () => setAsleep(true));
  win.on("focus", () => setAsleep(false));
  win.on("restore", () => setAsleep(false));

  const ses = session.fromPartition(PARTITION);
  store = new Store(app.getPath("userData"));
  store.theme = settings.theme;
  store.reduceMotion = !!settings.reduceMotion;
  store.glass = settings.glass;
  setPointerMotion({ reduced: !!settings.reduceMotion });
  // Video wallpapers (electron/video-wallpaper.js): gp-wall:// on both sessions, before the first accent.
  try {
    videoWall = setupVideoWallpaper({ win, root: ROOT, userData: app.getPath("userData"), settings, saveSettings, send, sessions: [ses],
      tabs: () => tabs, gaming: () => gaming, lock: () => lock, isNewTab: (url) => url.startsWith(NEW_TAB_URL), currentWallpaper,
      setWallpaper: (id) => setWallpaper(id), liveAccent, openInternal: (name) => openInternal(name) });
    setPageBackdrop((host) => videoWall?.pageBackdrop(host));
  } catch (err) { console.warn("[video-wall] not available:", err?.message ?? err); }
  applyAccent(); // store.accent, the cursor's colours (no tabs yet, so nothing to re-skin)
  // The lock screen goes up now, before any tab exists, when "Lock Ghost-Prime at startup" is on (electron/lock.js).
  try { lock = setupLock({ win, root: ROOT, userData: app.getPath("userData"), look: overlayLook, theme: () => settings.theme, openInternal: (name) => openInternal(name) }); }
  catch (err) { console.warn("[lock] not available:", err?.message ?? err); }
  downloads = new Downloads(ses, app.getPath("downloads"));
  account = new Account(profiles.base); // shared by every profile: one Ghost-Prime
  aiProviders = new AiProviders({ account, settings, saveSettings });
  ({ store: connectors, page: connectorsPage } = createConnectors({ dir: account.dir, theme: () => store.theme, auth: () => currentAuth(),
    providerLabel: (id) => PROVIDERS[id]?.label ?? null,
    // One-click sign-in (electron/mcp-oauth.js): the service's sign-in page opens in a tab, where
    // the user is likely signed in already; it closes when done, and ghost://connectors reloads.
    openTab: (url) => { const id = tabs.create(url); return () => { if (tabs.tabs.has(id)) tabs.close(id); }; },
    refresh: () => { for (const t of tabs.list()) if (t.url.startsWith("ghost://connectors")) tabs.tabs.get(t.id)?.wc.reload(); } }));
  usage = new Usage(account.dir);
  memory = new Memory(account.dir);
  siteNotes = new SiteNotes(account.dir);
  skills = new Skills(account.dir);
  historyIndex = new HistoryIndex(account.dir);
  tabArchive = new TabArchive(account.dir);
  highlights = new Highlights(account.dir);
  chats = new ChatStore(account.dir);
  vault = new Vault(app.getPath("userData"));
  permissions = new Permissions({ dir: app.getPath("userData") }); // the agent's permission rules
  // Before the ghost:// pages, which manage them; they load into the tabs' session in the background.
  extensions = new Extensions({ ses, dir: app.getPath("userData"), settings, saveSettings });
  extensions.on("change", sendExtensions);
  extensions.loadAll().catch((err) => console.warn("[extensions]", err.message));
  // A new key starts a new conversation: sessions belong to the account.
  const onKeyChange = () => { if (!abortController) sessionId = undefined; send("agent:account", { hasKey: account.hasKey() }); };
  // ghost://local-ai: Ollama / LM Studio and the privacy options (electron/local-ai.js).
  const localAi = setupLocalAi({ kit: internalKit, store, settings, saveSettings, providers: () => aiProviders, getAuth: currentAuth, setAuth: setAgentAuth,
    onRouteChange: (agentChanged) => { if (agentChanged && !abortController) { sessionId = undefined; chats.startNew(); } send("agent:model", modelInfo()); } });
  serveInternalPages(ses, { store, downloads, uiDir: path.join(ROOT, "ui"), clearData, memory, account, onKeyChange,
    siteNotes, skills, runSkill: (s) => runSkillFlow(s), startRecording, historyIndex, tabArchive, highlights,
    spaces: () => spaces, routing: () => routing, // ghost://spaces, ghost://routing
    restoreArchived: (ids) => archiveApi.restore(ids), openUrl: (url) => tabs.create(url), ask: (payload) => { win?.webContents.focus(); send("ui:ask", payload); },
    importSkillFile: pickSkillFile, exportSkillFile: saveSkillFile, highlightsChanged: () => pageTools?.highlightsChanged(),
    messages: () => messages,
    // ghost://settings: the hub's switches call the same functions as the palette and app menu (electron/settings-hub.js).
    hub: () => ({ settings, saveSettings, send, typingSuggestions, setTheme, setAccent, setReduceMotion, setGlass, setTabLayout, setAdblock, setDarkPages, setBackdrop, setFx, setAppLink,
      tabNames, gaming, messages: () => messages, limits, showme, localAi, habits, modelLabel: () => modelInfo().label, ghostMode: () => ghostMode, twin: () => twin, voice: () => voice, voiceInput: () => voiceInput, lock: () => lock, everyday: () => everyday, videoWall: () => videoWall,
      counts: () => ({ boosts: boosts?.boosts?.list().length, userscripts: userscripts?.store.list().length, apps: miniApps?.apps?.list().length,spaces: spaces?.list?.length, routing: routing?.rules?.length,
        triggers: triggers?.triggers.list().length, companions: companions?.companions.list().length, library: library?.items?.length,
        connectors: connectors?.all().length, permissions: permissions?.rules().length, research: research?.list().length }) }),
    performance: () => limits &&((req, h) => performancePage(limits, { ...req, tabs }, h)), // ghost://performance
    // Each module's own ghost:// pages, tried in turn. A handler answers its hosts and returns null
    // (or a Promise of null) for the rest, so sync and async handlers mix in any order.
    extraPage: async (url, o) => {
      const pages = [
        () => twin?.page(url, o), // ghost://twin (electron/twin.js)
        () => rewind?.page(url, o), // ghost://runs (electron/rewind.js)
        () => market?.page(url, o), // ghost://market (electron/market.js)
        () => library?.page(url, o), () => companions?.page(url, o), () => research?.page(url, o), () => duels?.page(url, o),
        () => boosts?.page(url, o), () => miniApps?.page(url, o), () => drop?.page(url, o), () => rooms?.page(url, o),
        () => triggers?.page(url, o), () => habits?.page(url, o), () => project?.page(url, o), () => localAi.page(url, o),
        () => meetings?.page(url, o), // ghost://meetings (electron/meetings.js)
        () => sidekick?.page(url, o), // ghost://clips (electron/sidekick.js)
        () => negotiator?.page(url, o), // ghost://negotiations (electron/negotiator.js)
        () => shadow?.page(url, o), // ghost://shadow (electron/shadow.js)
        () => ghostMode?.page(url, o), // ghost://away (electron/ghost-mode.js)
        () => voice?.page(url, o), // ghost://voice (electron/voice.js)
        () => voiceInput?.page(url, o), // ghost://voice-input (electron/voice-input.js)
        () => lock?.page(url, o), // ghost://lock (electron/lock.js)
        () => videoWall?.page(url, o), // ghost://video-wallpaper (electron/video-wallpaper.js)
        () => everyday?.page(url, o), // ghost://tricks, ghost://together (electron/everyday.js)
        () => permissionsPage(permissions, url, o, { theme: store.theme }), // ghost://permissions (electron/permissions.js)
        () => connectorsPage?.(url, o), // ghost://connectors (electron/connectors-page.js)
        () => userscripts?.page(url, o), // ghost://userscripts (electron/userscripts-page.js)
        () => wardrobe?.page(url, o), // ghost://wardrobe (electron/ghost-wardrobe.js)
        () => knowledge?.page(url, o), // ghost://concepts, ghost://palace (electron/knowledge.js)
        () => tutor?.page(url, o), // ghost://exam, ghost://explain (electron/tutor.js)
      ];
      for (const page of pages) {
        const out = await page();
        if (out != null) return out;
      }
      return null;
    },
    getAuth: currentAuth, setAuth: setAgentAuth, providers: aiProviders,
    usage, reader,
    profiles: { list: () => profiles.list, current: () => profile.id, open: openProfile, colors: PROFILE_COLORS,
      add: (name, color) => profiles.add(name, color),
      update: (id, ch) => { profiles.update(id, ch); if (id === profile.id) { Object.assign(profile, profiles.get(id)); send("ui:profile", profileInfo()); win?.setTitle(windowTitle()); } },
      remove: (id) => profiles.remove(id) },
    fallback: { get: () => settings.fallback, set: (on) => { settings.fallback = !!on; saveSettings(); } },
    extensions, pickExtension, openExtensionPage, onExtensionAdded: (r) => send("ext:added", r),
    vault, vaultImport, vaultExport, onVaultChange: vaultChanged, copy: (text) => clipboard.writeText(text),
    newtab: (newtabStore = new NewTabData({ dir: app.getPath("userData"), store, wallpapers, settings, saveSettings,
      closed: () => tabs?.closed ?? [],
      wallpaperApi: { current: currentWallpaper, choices: wallpaperChoices,
        set: (id) => (/^video:/.test(id) ? videoWall?.use(id.slice(6)) : setWallpaper(id, { fromNewTab: true })),
        chooseVideo: () => videoWall?.choose(),
        accent: () => { const { name, hex = null } = accentLook(); return { name, hex }; }, // the page re-skins itself in place
        save: saveGradient, remove: deleteGradient },
      // "Ask Ghost-Prime" from the new-tab page: the sidebar takes it as a task in that tab.
      ask: (text) => send("ui:ask", { text, run: true }),
      // The greeting's words from the lock screen settings, and the glance row (a timer, the next thing due, what's playing).
      greeting: () => lock?.greetingWords?.() ?? null,
      extras: () => {
        const cal = everyday?.together?.journal?.meta?.calendar;
        const today = new Date().toISOString().slice(0, 10);
        const due = (cal?.items ?? []).filter((i) => i?.title && String(i.due ?? "") >= today).sort((a, b) => String(a.due).localeCompare(String(b.due)))[0] ?? null;
        const m = lastMedia;
        return { timer: timer.state, due, media: m && m.title ? { title: m.title, artist: m.artist, playing: m.playing, host: m.tabId ? hostOf(tabs?.tabs.get(m.tabId)?.wc.getURL() ?? "") : null } : null };
      } })) });
  setupPermissions(ses);
  adblock = new AdBlocker({ dir: app.getPath("userData"), enabled: () => settings.adblock, allowed: (host) => settings.adblockAllow.includes(host) });
  adblock.attach(ses);
  adblock.load();
  // Counts change many times a second while a page loads: redraw the tab strip at most every 300ms.
  let countTimer = null;
  adblock.on("count", () => { countTimer ??= setTimeout(() => { countTimer = null; tabs?.notify(); }, 300); });
  setupSignInIdentity(ses);

  tabs = new TabManager(win, { partition: PARTITION, newTabUrl: newTabUrl(), preload: path.join(ROOT, "electron/vault-preload.cjs"),
    hooks: {
      menu: pageMenuItems,
      dark: (wc, url) => applyDarkMode(wc, darkModeFor(url)),
      // A new document: its injected CSS is gone, so reinsert rather than reuse the old key.
      ready: (wc, url) => {
        wc.__gpBackdropCss = null;
        if (backdropFor(url)) applyBackdrop(wc, true);
        const css = adblock.cssFor(url); // hide the boxes ads would have filled
        if (css) wc.insertCSS(css).catch(() => {});
      },
    } });
  // The media island: what's playing, shown in the title bar (electron/media.js). Before any
  // tab exists, so restored tabs get its preload too.
  media = new MediaIsland({ tabs, session: ses, root: ROOT });
  media.on("state", (s) => { lastMedia = s; send("media:state", s); refreshIsland(); });
  islandPanel = new IslandPanel(win, { preload: path.join(ROOT, "electron/overlay-preload.cjs"), file: path.join(ROOT, "ui/island-panel.html"),
    onAct: islandAct, onToggle: (open) => send("island:open", { open }) });
  // The pill itself: a click on the countdown pauses or resumes it.
  ipcMain.on("island:timer", (e, a) => { if (e.sender === win.webContents && ["pause", "stop"].includes(a)) islandAct({ action: `timer-${a}` }); });
  ipcMain.on("island:toggle", (e, rect) => {
    if (e.sender !== win?.webContents || !rect) return;
    islandPanel.update(islandState());
    // From a message popping in the pill: open the panel on its reply box.
    if (rect.messageId) { if (!islandPanel.visible) islandPanel.show(rect); islandPanel.send("island:focus-message", rect.messageId); return; }
    islandPanel.toggle(rect);
  });
  // Teach by showing: records the user's clicks and typing in every tab while it's on. Not
  // while Ghost-Prime works, since its clicks are real input too.
  recorder = new Recorder({ tabs, session: ses, root: ROOT, ipcMain, paused: () => !!abortController,
    isInternal: (url) => url.startsWith(NEW_TAB_URL) });
  recorder.on("change", (s) => send("recorder:ui", { ...s, last: s.last ? describeSteps([s.last])[0] ?? null : null }));
  // Selection toolbar, highlights, translation, history text (electron/page-tools.js).
  pageTools = setupPageTools({ session: ses, root: ROOT, ipcMain, tabs, highlights, historyIndex, llm, settings, locale: app.getLocale() || "en-US",
    ask: (payload) => { win?.webContents.focus(); send("ui:ask", payload); },
    offerTranslate: (offer) => { if (offer.tabId === tabs.activeId) send("translate:offer", offer); } });
  // Boosts (per-site CSS/JS) and mini-apps, both made with the AI (electron/boosts.js, mini-apps.js).
  boosts = setupBoosts({ session: ses, root: ROOT, ipcMain, tabs, dir: account.dir, llm, store, openInternal });
  // Userscripts: off by default, and the agent has no tool for them; installing always shows the
  // user a confirmation card first. Never on the browser's own file:// pages (the new tab).
  userscripts = setupUserscripts({ session: ses, root: ROOT, ipcMain, tabs, dir: account.dir, settings, saveSettings, theme: () => store.theme, openInternal,
    isAppPage: (url) => url.startsWith(pathToFileURL(ROOT).href) });
  miniApps = setupMiniApps({ session: ses, root: ROOT, ipcMain, tabs, dir: account.dir, llm, store, openInternal,
    // Agentic apps (electron/app-agent.js): ghostApp.ai on the small-features AI, ghostApp.agent as background jobs, notify on the island.
    aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))), agentReady: () => authReady(currentAuth()),
    permissions: () => permissions, aiLabel: () => modelInfo().label,
    island: ({ label, text }) => { send("island:message", { id: null, label, sender: label, where: "App", preview: text }); if (!win?.isFocused()) notify(label, text); } });
  // Send to phone / receive from it, over the Wi-Fi; off until turned on (electron/drop-ui.js).
  drop = setupDrop({ app, tabs, store, send, openInternal, clipboard, shell, dialog, root: ROOT, win: () => win,
    hidePanel: () => islandPanel?.hide(), refreshIsland, notify });
  // Meeting notes: "Take notes" on the island for a tab in a call, only ever on a click (electron/meetings.js).
  meetings = setupMeetings({ app, tabs, store, settings, saveSettings, send, providers: aiProviders, llm, aiReady: () => authReady(currentAuth()),
    dir: account.dir, root: ROOT, openInternal, refreshIsland, hidePanel: () => islandPanel?.hide(), dialog, clipboard, win: () => win,
    micAllowed: (url) => store.permission(originOf(url), "media:audio") === "allow",
    startTask: ({ prompt, title }) => jobs.start({ prompt, title, source: "meeting" }),
    ask: (text) => { win?.webContents.focus(); send("ui:ask", { text, prefill: true }); } });
  setupTasks();
  // The Library: what the agents made, on ghost://library (electron/library-ui.js). After the tasks: it keeps their results.
  library = setupLibrary({ dir: account.dir, ipcMain, session: ses, tabs, downloads, jobs, chats, store, send, win: () => win, openInternal,
    agentTabId: () => (abortController ? agentTab : null),
    openChat: (id) => { if (abortController) return false; ipcMain.emit("chats:open", { sender: win?.webContents }, id); win?.webContents.focus(); send("fx:open-sidebar"); return true; } });
  miniApps.agent.attach({ jobs, schedules, library }); // agentic apps' background tasks, schedules and Library saves (electron/app-agent.js)
  plans = setupPlans({ win: () => win, settings, saveSettings, send, llm, aiReady: () => authReady(currentAuth()), runTask });
  // Run timelines and "Redo from here" / "Copy as skill" on ghost://runs (electron/rewind.js).
  rewind = setupRewind({ dir: account.dir, tabs, settings, skills, chats, send, stepText, openInternal, theme: () => store.theme, busy: () => !!abortController,
    newChat: () => ipcMain.emit("agent:new", { sender: win?.webContents }), focusUI: () => win?.webContents.focus() });
  // Shared agent rooms: off until a room is created or joined (electron/rooms-ui.js).
  rooms = setupRooms({ app, tabs, jobs, store, openInternal, root: ROOT, notify, win: () => win, stepText, rewind: () => rewind,
    permissionRules: () => permissions?.rules() ?? [] });
  setupMessages(ses);
  setupGaming();
  // While locked, jobs, schedules and watchers hold (triggers follow jobs.isPaused); they pick up again on unlock.
  lock?.attach({ tabs, jobs, schedules, watchers, pump: () => { jobs.pump(); triggers?.pump?.(); } });
  setupTidyAndLimits();
  // Event triggers: messages, watchers, downloads and tabs start tasks, skills, notifications (electron/triggers-ui.js).
  triggers = setupTriggers({ dir: account.dir, jobs, schedules, messages, watchers, downloads, tabs, skills, store, notify, send, openInternal,
    isPaused: () => !!jobs.isPaused?.() });
  gaming.on("change", () => { if (!gaming.isOn) triggers.pump(); });
  // Companions: named specialists with their own instructions, sites, notes and schedule (electron/companions.js).
  companions = setupCompanions({ dir: account.dir, jobs, schedules, skills, send, openInternal, copy: (text) => clipboard.writeText(text),
    theme: () => store.theme, win: () => win, ask: (payload) => { win?.webContents.focus(); send("ui:ask", payload); },
    drafts: () => builds?.pageDrafts }); // ghost://companions?draft=…: "Edit" on the ghost's preview card (electron/ghost-builds.js)
  companions.hookTriggers(triggers?.triggers); // a "companion" trigger action, when triggers are there
  // The ghost designs companions and proposes connectors, always as a card you confirm (electron/ghost-builds.js).
  try {
    builds = setupGhostBuilds({ dir: account.dir, companions: () => companions, triggers: () => triggers, connectors: () => connectors, skills, schedules, llm, openInternal,
      aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))), running: () => !!abortController,
      ask: (payload) => { win?.webContents.focus(); send("ui:ask", payload); }, offer: (payload) => askUI("approval", payload), // the offer is a card in the sidebar and the ghost chat
      quiet: () => shadow?.prefs?.()?.on === false || !!gaming?.isOn || !!lock?.locked, // Shadow's off switch, gaming mode, the lock
      senders: () => [win?.webContents, ghostChat?.window?.webContents].filter(Boolean) });
  } catch (err) { console.warn("[builds] not available:", err?.message ?? err); }
  market = setupMarket({ dir: account.dir, root: ROOT, skills, companions: () => companions, boosts: () => boosts, miniApps: () => miniApps, tabs, store,
    copy: (text) => clipboard.writeText(text), openInternal }); // ghost://market (electron/market.js)
  // The Negotiator: "Negotiate <goal>", start_negotiation, cards in the sidebar and island, ghost://negotiations (electron/negotiator.js).
  try {
    negotiator = setupNegotiator({ dir: account.dir, tabs, messages: () => messages, llm, send, notify, openInternal, win: () => win, permissions,
      theme: () => store.theme, refreshIsland, copy: (text) => clipboard.writeText(text), testHosts: (() => { try { return JSON.parse(process.env.GP_TEST_APP_HOSTS || "{}"); } catch { return {}; } })() });
  } catch (err) { console.warn("[negotiator] not available:", err?.message ?? err); }
  // Habit autopilot: off by default; logs sites (and allowed sites' actions) on-device, offers routines once (electron/habits.js).
  try {
    habits = setupHabits({ dir: account.dir, settings, saveSettings, tabs, ipcMain, skills, schedules, triggers: () => triggers?.triggers, send, openInternal,
      refreshIsland, hidePanel: () => islandPanel?.hide(), store, paused: () => !!abortController, agentTab: (id) => (!!abortController && id === agentTab) || jobs.running.some((j) => j.tabId === id) });
  } catch (err) { console.warn("[habits]", err.message); }
  // Personal Project process journal: off until a project exists and logging is on; allowed sites only (electron/project.js).
  try {
    project = setupProject({ dir: account.dir, root: ROOT, tabs, highlights, library, downloads, downloadsDir: () => app.getPath("downloads"), llm,
      aiReady: () => authReady(currentAuth()), send, notify, openInternal, refreshIsland, win: () => win, store, copy: (text) => clipboard.writeText(text),
      agentTab: (id) => (!!abortController && id === agentTab) || jobs.running.some((j) => j.tabId === id) });
  } catch (err) { console.warn("[project]", err.message); }
  // Ghost Mode: while you're away, away tasks and replies only within your rules; a recap on return (electron/ghost-mode.js).
  ghostMode = setupGhostMode({ dir: account.dir, settings, saveSettings, messages, jobs, permissions, llm, aiReady: () => authReady(currentAuth()), send, notify, openInternal,
    refreshIsland, theme: () => store.theme, showIsland: () => { if (!win || win.isDestroyed()) return; islandPanel.update(islandState()); if (!islandPanel.visible) islandPanel.show(islandPanel.rect); } });
  // Digital twin: learns how you write (opt-in, on this computer), drafts in your voice, routine auto-replies with undo (electron/twin.js).
  // Drafts prefer the local model whenever one is connected, for privacy.
  twin = setupTwin({ dir: account.dir, settings, saveSettings, messages, tabs, panels: { all: () => panels?.all?.() ?? [] }, store, send, refreshIsland, openInternal,
    hidePanel: () => islandPanel?.hide(), away: () => !!ghostMode?.isAway?.(), local: () => aiProviders.connected(LOCAL_ID), permissions, // "block send" rules stop auto-replies
    llm: (o) => (aiProviders.connected(LOCAL_ID) ? complete({ ...o, provider: aiProviders.runtime(LOCAL_ID) }) : llm(o)) });
  if (process.env.GP_PERF === "1") logPerf(); // per-process CPU and memory, every 5 s
  for (const em of [jobs, recorder, downloads]) em.on("change", refreshIsland);
  tabs.on("change", refreshIsland);
  // Web panels share the tabs' session, Vault preload, dark mode, shortcuts and the media island.
  panels = new WebPanels({ win, tabs, settings, saveSettings, send, root: ROOT, look: overlayLook,
    preload: path.join(ROOT, "electron/vault-preload.cjs"),
    hooks: { shortcuts: handleShortcuts, media, dark: (wc, url) => applyDarkMode(wc, darkModeFor(url)), ready: (wc, url) => tabs.hooks.ready?.(wc, url),
      created: (wc) => messages?.watchPanel(wc) } });
  // Lyrics, media keys, artwork colours and per-tab volume (electron/lyrics.js, media-extras.js, tab-volume.js).
  setupLyrics({ media, send });
  setupMediaExtras({ app, media, tabs, ipcMain });
  volume = setupTabVolume({ tabs, ipcMain, send });
  link = new GhostLink({ tabs, downloads });
  link.on("status", () => sendLinkStatus());
  link.on("activity", (id) => {
    // Ring the tab while the app works in it, until it has been quiet for a few seconds.
    linkActive = id;
    sendLinkStatus();
    clearTimeout(linkIdle);
    linkIdle = setTimeout(() => { linkActive = null; sendLinkStatus(); }, 4000);
  });
  // Link peek (Shift+click / long-press a link) and mini windows for links from other apps (electron/peek.js, mini-window.js).
  linkPeek = setupPeek({ win, tabs, root: ROOT, partition: PARTITION, llm, aiReady: () => authReady(currentAuth()), look: overlayLook });
  // Shadow agent: spots where Ghost-Prime could help and offers it in a chip; a tap is a normal task (electron/shadow.js).
  shadow = setupShadow({ session: ses, root: ROOT, ipcMain, tabs, send, settings, saveSettings, dir: account.dir, memory, llm, jobs, openInternal,
    isLocal: () => { const a = smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID)); return a === LOCAL_ID && authReady(a); },
    gaming: () => !!gaming?.isOn, translate: (wc) => pageTools.translate(wc), locale: app.getLocale() || "en-US", kit: internalKit, theme: () => store.theme,
    langName: (c) => { try { return new Intl.DisplayNames([app.getLocale() || "en"], { type: "language" }).of(c) ?? c; } catch { return c; } } });
  gaming?.on("change", () => shadow?.refresh());
  // The voice every spoken feature uses: Kokoro, started on the first speak, unloaded when idle (electron/voice.js).
  try { voice = setupVoice({ userData: app.getPath("userData"), settings, saveSettings, gaming, openInternal, theme: () => store.theme }); }
  catch (err) { console.warn("[voice] the natural voice isn't available:", err?.message ?? err); }
  // Voice input: speech-to-text (local Whisper, else OpenAI/Gemini), push-to-talk in any app, calls (electron/voice-input.js).
  try {
    voiceInput = setupVoiceInput({ root: ROOT, userData: app.getPath("userData"), settings, saveSettings, providers: aiProviders, gaming, lock, send, openInternal,
      theme: () => store.theme, look: overlayLook, win: () => win, tabs, agentReady: () => authReady(currentAuth()), agentBusy: () => !!abortController,
      openSidebar: () => send("fx:open-sidebar"),
      ghostChat: () => ghostChat, // spoken requests go to the ghost chat when it's there (electron/ghost-chat.js ask)
      runAgent: (text, { hint } = {}) => { send("agent:event", { type: "user", text }); return runTask(text, { hint }); } }); // the bubble in the sidebar (ui/app.js)
  } catch (err) { console.warn("[voice-input] not available:", err?.message ?? err); }
  // The sidebar's mic button (ui/fx-voice.js): 16 kHz mono PCM in, text out, through the same speech-to-text.
  ipcMain.handle("stt:dictate", async (e, pcm) => {
    if (e.sender !== win?.webContents || !voiceInput?.stt) return { error: "Speech-to-text isn't available." };
    if (!voiceInput.stt.available()) return { error: "no-engine" };
    try {
      const samples = pcm instanceof Float32Array ? pcm : new Float32Array(pcm?.buffer ?? pcm ?? []);
      if (samples.length < 1600 || samples.length > 16000 * 120) return { text: "" }; // under 0.1 s or over 2 minutes
      return { text: (await voiceInput.stt.transcribe({ pcm: samples, sampleRate: 16000 }, { purpose: "question" })).text ?? "" };
    } catch (err) { return { error: err?.code === "no-model" ? "no-model" : String(err?.message ?? err) }; }
  });
  // "Show me": hold Alt+S over a page and ask; the answer is spoken and drawn over it (electron/showme.js).
  showme = setupShowMe({ win, tabs, root: ROOT, llmSee, aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))),
    providers: aiProviders, settings, saveSettings, look: overlayLook, stt: voiceInput?.stt ?? null, // stt: the shared speech-to-text (electron/stt.js)
    llmStream, // Ghost Render: visuals streamed from a compact scene description (electron/ghost-render-ai.js)
    dir: account.dir, library: () => library }); // kept scenes (showme-history.json) and "Save to Library" scenes
  // …and on the whole screen, in any app, with a global hotkey (settings.screenMode, on by default).
  try {
    showme.attachScreen(createScreenOverlay({ root: ROOT, settings, saveSettings, look: overlayLook, locked: () => !!lock?.locked, // the global hotkey does nothing while locked
      transcribe: voiceInput || showme.voice() ? (wav) => showme.transcribe(wav) : null, // with voice input, the shared speech-to-text (it says how to set it up when it can't)
      onAsk: (p) => showme.screenAsk({ ...p, screenPrompt: SCREEN_PROMPT }) }));
  } catch (err) { console.warn("[screen] Show me on the screen isn't available:", err?.message ?? err); }
  // The game sidekick: Ctrl+Alt+H asks about the game frame, Ctrl+Alt+C clips the last 30 s, deals & patches in the island (electron/sidekick.js).
  try {
    sidekick = setupSidekick({ win, tabs, gaming, root: ROOT, settings, saveSettings, llmSee, store, look: overlayLook, refreshIsland, openInternal,
      aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))), companions: () => companions, hidePanel: () => islandPanel?.hide(),
      locked: () => !!lock?.locked, // Ctrl+Alt+H / Ctrl+Alt+C do nothing while locked
      showme }); // a visual with the answer, drawn by Ghost Render over the game tab (electron/showme.js renderGrs)
  } catch (err) { console.warn("[sidekick] not available:", err?.message ?? err); }
  // The ghost buddy: reacts to the agent, timers, gaming and messages; flies to what Show me points at (electron/ghost-buddy.js).
  try {
    ghostBuddy = setupGhostBuddy({ win, tabs, root: ROOT, settings, saveSettings, look: overlayLook, timer, gaming, showme,
      actions: { openSidebar: () => send("fx:open-sidebar"), openTasks: () => send("tasks:open"), openSettings: () => openInternal("settings"), openWardrobe: () => openInternal("wardrobe"), paused: () => !!control.paused,
        chat: () => ghostChat?.toggle(), // a click on the ghost: the ghost chat (electron/ghost-chat.js)
        lock: () => lock?.lockNow("manual"), locked: () => !!lock?.locked, canLock: () => !!lock?.store.hasPassword, // "Lock Ghost-Prime" in its menu; hidden while locked (electron/lock.js)
        togglePause: () => { if (!abortController) return; if (control.paused) control.resume(); else { control.pause(); tabs?.tabs.get(agentTab)?.wc.executeJavaScript(HIDE_POINTER).catch(() => {}); } status(); } } });
  } catch (err) { console.warn("[ghost] The ghost buddy isn't available:", err?.message ?? err); }
  try { wardrobe = setupWardrobe({ settings, saveSettings, root: ROOT, theme: () => store.theme, openInternal }); } // ghost://wardrobe (electron/ghost-wardrobe.js)
  catch (err) { console.warn("[ghost] The wardrobe isn't available:", err?.message ?? err); }
  // The study knowledge graph (electron/knowledge.js): off until turned on; other modules use knowledgeApi().
  try {
    knowledge = setupKnowledge({ dir: account.dir, llm, kit: internalKit, root: ROOT, theme: () => store.theme, openInternal, openUrl: (u) => tabs.create(u), showme,
      ask: (p) => { win?.webContents.focus(); send("ui:ask", p); }, outfit: () => wardrobe?.effective() ?? null, quality: () => settings.ghostBuddy?.quality ?? "balanced" });
    knowledge.attach({ tabs, historyIndex, highlights, library });
  } catch (err) { console.warn("[knowledge] not available:", err?.message ?? err); }
  // MYP study tutors: the exam simulator and Explain it back (electron/tutor.js; practice and feedback only).
  try {
    tutor = setupTutor({ dir: account.dir, root: ROOT, settings, saveSettings, llm, library: () => library, tabs, timer, gaming: () => gaming, messages: () => messages,
      shadow: () => shadow, voiceInput: () => voiceInput, buddy: () => ghostBuddy, wardrobe: () => wardrobe, knowledge: () => knowledge, openInternal, theme: () => store.theme,
      focusMode: (on) => setFocusMode(on), win: () => win, aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))) });
  } catch (err) { console.warn("[tutor] not available:", err?.message ?? err); }
  // Companion ghosts beside the buddy while a companion works (electron/ghost-crew.js); the ghost as a desktop pet (electron/ghost-pet.js).
  try {
    ghostCrew = setupGhostCrew({ win, root: ROOT, settings, saveSettings, look: overlayLook, jobs, companions: () => companions, buddy: () => ghostBuddy,
      actions: { openSidebar: () => send("fx:open-sidebar"), openTasks: () => send("tasks:open"), openInternal } });
  } catch (err) { console.warn("[crew] Companion ghosts aren't available:", err?.message ?? err); }
  try { ghostPet = setupGhostPet({ win, root: ROOT, settings, saveSettings, media, gaming, buddy: () => ghostBuddy }); }
  catch (err) { console.warn("[pet] The desktop pet isn't available:", err?.message ?? err); }
  // Talk to the ghost: a chat beside it with the sidebar's conversation; "show me" questions presented by the ghost (electron/ghost-chat.js).
  try {
    ghostChat = setupGhostChat({ win, root: ROOT, settings, saveSettings, look: overlayLook, tabs, showme, buddy: () => ghostBuddy,
      runAgent: (text, { hint } = {}) => { send("agent:event", { type: "user", text }); return runTask(text, { hint }); },
      post: (e) => agentEvent(e), answer: (id, value) => resolvePending(id, value), running: () => !!abortController,
      openSidebar: () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); send("fx:open-sidebar"); },
      voiceInput: () => voiceInput, slash: () => slash });
  } catch (err) { console.warn("[ghost-chat] not available:", err?.message ?? err); }
  // "/" commands for the sidebar's composer and the ghost chat: shortcuts into existing features (electron/slash.js).
  try {
    slash = setupSlash({ tabs, skills: () => skills.list(), runSkill: (s) => runSkillFlow(s), companions: () => companions?.companions.list() ?? [],
      tricks: () => everyday?.tricks ?? null, palette: () => overlays?.palette?.sources?.commands?.() ?? [], highlights,
      translate: (wc, lang) => pageTools.translate(wc, lang ?? pageTools.target), showMe: ghostChat ? (q) => { ghostChat.present(q, { quiet: true }); return true; } : null,
      say: (text) => agentEvent({ type: "text", text }), openSidebar: () => send("fx:open-sidebar") });
  } catch (err) { console.warn("[slash] not available:", err?.message ?? err); }
  lock?.on("change", () => { ghostBuddy?.sync?.(); if (lock.locked) islandPanel?.hide(); }); // the buddy and the island panel stay out of sight while locked
  // Locked: every tab and web panel goes silent; unlocking puts back exactly the mute states from before.
  const lockMuted = new Map(); // webContents → was it muted before the lock
  const audible = () => [...(tabs?.tabs.values() ?? [])].map((t) => t.wc).concat(panels?.all?.()?.map((p) => p.wc ?? p.view?.webContents).filter(Boolean) ?? []).filter((wc) => wc && !wc.isDestroyed());
  lock?.on("lock", () => { for (const wc of audible()) if (!lockMuted.has(wc)) { lockMuted.set(wc, wc.audioMuted); wc.setAudioMuted(true); } tabs?.notify(); });
  lock?.on("unlock", () => { for (const [wc, was] of lockMuted) if (!wc.isDestroyed()) wc.setAudioMuted(was); lockMuted.clear(); tabs?.notify(); });
  // A tab opened while locked starts muted too.
  tabs.on("created", (wc) => { if (lock?.locked && !lockMuted.has(wc)) { lockMuted.set(wc, false); wc.setAudioMuted(true); } });
  // Watch-along: notes beside a playing video, "Wait, what?" through Show me, flashcards to the Library (electron/watchalong.js).
  watchAlong = setupWatchAlong({ win, tabs, root: ROOT, media, llmSee, showme, library: () => library, settings, saveSettings, look: overlayLook, openInternal, dialog,
    aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))),
    // The shared speech-to-text (local Whisper first, electron/stt.js), else meeting notes' OpenAI / Gemini path.
    transcribe: (wav, previous) => (voiceInput?.canTranscribe() ? voiceInput.transcribeWav(wav, { previous, purpose: "lecture" }) : meetings.transcribe(wav, previous)),
    canTranscribe: () => !!voiceInput?.canTranscribe() || !!meetings?.canTranscribe?.() });
  // Drag anything onto the ghost buddy → a ring of actions; Shadow's offers in the ghost's bubble (electron/ghost-drop.js, ghost-suggest.js).
  try {
    setupGhostDrop({ session: ses, root: ROOT, ipcMain, tabs, win, buddy: () => ghostBuddy, llm, llmSee, jobs, library: () => library, drop: () => drop, peek: () => linkPeek,
      watchAlong: () => watchAlong, showme: () => showme, pageTools: () => pageTools, send, clipboard, shell, openInternal });
    shadow?.attach({ ghost: setupGhostSuggest({ ipcMain, buddy: () => ghostBuddy, shadow }).sink, watchAlong: (tabId) => watchAlong?.start(tabId) });
  } catch (err) { console.warn("[ghost-drop] not available:", err?.message ?? err); }
  new MiniWindows({ win: () => win, tabs, root: ROOT, partition: PARTITION, settings, saveSettings, look: overlayLook,
    locked: () => !!lock?.locked, whenUnlocked: (fn) => (lock ? lock.whenUnlocked(fn) : fn()) }); // links from other apps wait while locked (electron/lock.js)
  // Spaces (sets of tabs) and link routing rules (electron/spaces.js, routing.js).
  spaces = new Spaces({ win, tabs, settings, saveSettings, send, openInternal });
  routing = new LinkRouter({ tabs, settings, saveSettings, spaces, panels: () => panels });
  routeExternalLinks(routing);
  // Everyday AI: ghost tricks, the "together" journal and moods, the daily check-in after the greeting (electron/everyday.js).
  try {
    everyday = setupEveryday({ dir: account.dir, userData: app.getPath("userData"), settings, saveSettings, tabs, spaces: () => spaces, panels: () => panels, timer,
      gaming: () => gaming, messages: () => messages, skills, companions: () => companions, rewind: () => rewind, library: () => library, jobs, schedules, watchers,
      research: () => research, ghostMode: () => ghostMode, sidekick: () => sidekick, lock, llm, send, win: () => win, openInternal, theme: () => store.theme,
      aiReady: () => authReady(smallFeaturesAuth(settings, currentAuth(), aiProviders.connected(LOCAL_ID))), runSkill: (s) => runSkillFlow(s),
      ask: (text) => { win?.webContents.focus(); send("ui:ask", { text, run: true }); }, openTasks: () => { win?.webContents.focus(); send("tasks:open"); },
      showIsland: () => { if (!win || win.isDestroyed() || lock?.locked) return; islandPanel.update(islandState()); if (!islandPanel.visible) islandPanel.show(islandPanel.rect, { focus: false }); }, // no focus: typing isn't interrupted
      hideIsland: () => islandPanel?.hide(), refreshIsland, islandFocused: () => !!islandPanel?.visible && !!islandPanel.lazy?.exists && islandPanel.view.webContents.isFocused() });
  } catch (err) { console.warn("[everyday] not available:", err?.message ?? err); }
  suggest = new SuggestPopup(win, { preload: path.join(ROOT, "electron/preload.cjs"), file: path.join(ROOT, "ui/suggest.html") });
  overlays = setupOverlays({ win, tabs, store, settings, saveSettings, send, root: ROOT, dataDir: app.getPath("userData"), newTabBase: NEW_TAB_URL,
    actions: ACTIONS, matchShortcut, look: overlayLook, isBookmarked: (url) => store.isBookmarked(url), openInternal,
    setTheme, setAdblock, setDarkPages, setBackdrop,
    skills: () => skills.list(), runSkill: (s) => runSkillFlow(s), startRecording, recording: () => recorder.recording, askAboutTabs,
    creations: { commands: (web) => [...boosts.commands(web), ...miniApps.commands(), ...(market?.commands() ?? []),...(habits?.commands() ?? []), ...(project?.commands() ?? []), ...(companions?.commands() ?? []), ...(negotiator?.commands() ?? []), ...(library?.commands() ?? []), ...(showme?.commands() ?? []), ...(voice?.commands() ?? []), ...(voiceInput?.commands() ?? []), ...(sidekick?.commands() ?? []),...(ghostBuddy?.commands() ?? []), ...(ghostPet?.commands() ?? []), ...(ghostCrew?.commands() ?? []), ...(wardrobe?.commands() ?? []), ...(knowledge?.commands(web) ?? []), ...(tutor?.commands() ?? []),...(ghostChat?.commands() ?? []), ...(lock?.commands() ?? []), ...(videoWall?.commands() ?? []), ...(everyday?.commands() ?? []), ...(watchAlong?.commands() ?? []), ...(rewind?.commands() ?? []), ...(duels?.commands() ?? []), ...(shadow?.commands() ?? []),
      ...(builds?.commands() ?? []), // Ask the ghost to connect an app… / to make a companion… (electron/ghost-builds.js)
      { id: "connectors", title: "Manage connectors", sub: "MCP servers Ghost-Prime can use", group: "Agent & tasks", icon: "code", run: () => openInternal("connectors"), keywords: "connectors mcp server tools github notion slack integrations plugins" },
      ...(userscripts?.commands() ?? [])] }, // Manage userscripts (electron/userscripts-page.js) + Companions, Ask <name>…
    cleanUpTabs, translatePage: () => pageTools.translate(tabs.active?.wc), messagesSettings: () => openInternal("messages"), startTimer: (m, kind) => timer.start(m, { kind }),
    gaming: () => !!gaming?.isOn, openTasks: () => { win?.webContents.focus(); send("tasks:open"); },
    tidyCommands: () => tidyCommands(), // tidy tab names, download names, resource limits, hot tabs
    spaceCommands: () => spaces?.paletteCommands() ?? [], // electron/spaces.js
    dropCommands: () => [...(drop?.commands() ?? []), ...(meetings?.commands() ?? []), ...(rooms?.commands() ?? [])], // send to phone (electron/drop-ui.js), meeting notes (meetings.js), shared rooms (rooms-ui.js, group "Agent & tasks")
    triggerCommands: () => [...(triggers?.commands() ?? []), ...(ghostMode?.commands() ?? []), ...(twin?.commands() ?? [])], // electron/triggers-ui.js, ghost-mode.js
    researchCommands: () => research?.commands() ?? [], // Deep research… (electron/research.js)
    prefill: (text) => { win?.webContents.focus(); send("ui:ask", { text, prefill: true }); } });
  minimap = new MiniMap(win, { preload: path.join(ROOT, "electron/preload.cjs"), file: path.join(ROOT, "ui/fx-minimap.html") });
  tabs.on("created", () => setImmediate(() => minimap.raise())); // "created" fires before the view is added
  setupUiPermissions(session.defaultSession);
  win.on("resize", omniClose);
  tabs.on("created", handleShortcuts);
  tabs.on("created", (wc) => wc.on("update-target-url", (_e, url) => { if (url) preconnect(url); })); // a link under the pointer
  // Reader mode: after each load, whether the page looks like an article (the address bar's book button).
  tabs.on("created", (wc) => wc.on("did-stop-loading", async () => {
    const tab = [...tabs.tabs.values()].find((t) => t.wc === wc);
    if (!tab || tab.asleep) return;
    const ok = await reader.check(wc);
    if (tab.wc === wc && tab.readerable !== ok) { tab.readerable = ok; tabs.notify(); }
  }));
  tabs.on("change", (list) => {
    send("tabs", { list: spaces.strip(list).map((t) => ({ ...t, ...tabNames?.decorate(t), ...limits?.decorate(t), ...meetings?.decorate(t), bookmarked: store.isBookmarked(t.url), blocked: adblockCount(t.id) })), groups: tabs.groupList(), newTabUrl: NEW_TAB_URL });
    const active = list.find((t) => t.active);
    // Tabs keep closing after the window is gone (win is null then).
    if (active && win && !win.isDestroyed()) win.setTitle(active.url.startsWith(NEW_TAB_URL) ? "Ghost-Prime Browser" : `${active.title} · Ghost-Prime Browser`);
  });
  tabs.on("navigated", (url, title) => store.addVisit(url, title));
  tabs.on("change", (list) => newtabData()?.noteFavicons(list)); // favicons for the new-tab tiles
  tabs.on("change", () => saveSession());
  // A save-password offer goes with its tab.
  tabs.on("change", () => { for (const [id, o] of vaultOffers) if (!tabs.tabs.has(o.tabId) && !panels?.views.has(o.tabId)) answerVault(id, "dismiss"); });
  tabs.on("title", (url, title) => store.updateTitle(url, title));
  tabs.on("found", (id, r) => { if (id === tabs.activeId) send("find:result", { active: r.activeMatchOrdinal, matches: r.matches }); });
  // When the agent's click opens a popup in the foreground, the agent follows it.
  tabs.on("popup", (newId, openerId) => {
    if (abortController && openerId === agentTab && tabs.activeId === newId) agentTab = newId;
  });
  downloads.on("change", (summary) => send("downloads", summary));
  downloads.on("done", (d) => { send("download:done", d); if (d.state === "completed") companion("download", { name: d.name }); });

  // On dom-ready (the UI's scripts have run), not did-finish-load: that also waits for web fonts,
  // which on a slow or offline connection would leave the window without tabs for a long time.
  win.webContents.once("dom-ready", () => {
    if (settings.sidebarAtStart === "open") send("ui:sidebar", true); // the UI starts with it closed
    send("ui:theme", settings.theme);
    send("ui:accent", accentPayload());
    send("fx:settings", fxSettings());
    send("agent:model", modelInfo());
    send("ui:profile", profileInfo());
    sendExtensions();
    startAppChat(); // the sidebar's chat source (its own AI, or the PC app's chat)
    if (updater.ready) send("update:ready", {});
    sendTabLayout();
    winState();
    // Locked at startup: no tab (and no restored page) is created until it's unlocked (electron/lock.js).
    const openTabs = () => {
      if (!restoreSession()) {
        tabs.create();
        send("ui:focus-address");
      }
      panels.restore();
      // Only after restore: a tab the app opened earlier would be saved over the last session.
      if (linkWanted()) link.start();
    };
    if (lock) lock.whenUnlocked(openTabs); else openTabs();
  });
  // Freeze the session as the window closes, before its tabs shut down one by one.
  win.on("close", () => { saveSession(true); closing = true; });
  win.on("closed", () => { stopTask(); link?.stop(); win = null; });
}

ipcMain.on("layout", (_e, rect) => {
  lastLayout = rect;
  if (!introHold) tabs?.setBounds(rect);
  if (process.env.GP_TEST_LAYOUT) console.log(`[layout] ${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`);
});
ipcMain.on("tab:new", () => { tabs.create(); send("ui:focus-address"); });
ipcMain.on("tab:close", (_e, id) => tabs.close(id));
ipcMain.on("tab:activate", (_e, id) => tabs.activate(id));
ipcMain.on("tab:menu", (_e, id) => showTabMenu(id));
ipcMain.on("nav", (_e, { action, value }) => navigate(action, value));
ipcMain.on("bookmark:toggle", toggleBookmark);
ipcMain.on("zoom:reset", () => zoom(0));
ipcMain.on("find", (_e, { text, forward = true, findNext = true }) => {
  const wc = tabs.active?.wc;
  if (!wc) return;
  if (!text) { wc.stopFindInPage("clearSelection"); send("find:result", { active: 0, matches: 0 }); return; }
  wc.findInPage(text, { forward, findNext });
});
ipcMain.on("find:stop", () => tabs.active?.wc.stopFindInPage("clearSelection"));
ipcMain.on("permission:answer", (_e, { id, allow }) => answerPermission(id, allow));
ipcMain.on("download:open", (_e, id) => downloads.open(id));
ipcMain.on("tab:mute", (_e, id) => { const t = tabs.tabs.get(id); if (t) { t.wc.setAudioMuted(!t.wc.audioMuted); tabs.notify(); } });
ipcMain.on("file:open", (_e, file) => { if (screenshots.has(file)) shell.openPath(file); });
ipcMain.on("file:show", (_e, file) => { if (screenshots.has(file)) shell.showItemInFolder(file); });
ipcMain.on("download:show", (_e, id) => downloads.show(id));
ipcMain.on("internal:open", (_e, name) => openInternal(name));
// The recording bar (ui/app.js).
ipcMain.on("recorder:start", (e) => { if (e.sender === win?.webContents) startRecording(); });
ipcMain.on("recorder:save", (e, name) => { if (e.sender === win?.webContents && recorder.recording) saveRecording(name); });
ipcMain.on("recorder:discard", (e) => { if (e.sender === win?.webContents) recorder.stop(); });
ipcMain.handle("history:suggest", (_e, typed) => store.suggest(String(typed ?? "")));
ipcMain.on("omni:input", (_e, data) => omniInput(data));
ipcMain.on("omni:select", (_e, i) => suggest.select(i));
ipcMain.on("omni:close", omniClose);
// The address bar lost focus: maybe to a click in the dropdown, so wait a moment.
ipcMain.on("omni:blur", () => { clearTimeout(omni.hideTimer); omni.hideTimer = setTimeout(omniClose, 250); });
ipcMain.on("suggest:pick", (_e, i) => {
  const item = omni.items[i];
  clearTimeout(omni.hideTimer);
  omniClose();
  if (!item) return;
  if (item.kind === "tab" && tabs.tabs.has(item.tabId)) tabs.activate(item.tabId);
  else navigate("go", item.text);
  send("ui:omni-done");
});
// In "PC app" chat mode the sidebar's messages go to the app instead of our own agent.
ipcMain.on("agent:send", (_e, text) => {
  if (settings.chatSource !== "app") return runTask(text);
  link.sendTask(text).catch((err) => send("appchat:note", { error: `Couldn't reach the Ghost-Prime PC app: ${err.message} Is it running?` }));
});
ipcMain.on("agent:stop", stopTask);
ipcMain.on("agent:pause", () => {
  control.pause();
  status();
  // The in-page cursor fades out with the energy frame (Motion spec: paused transition).
  tabs?.tabs.get(agentTab)?.wc.executeJavaScript(HIDE_POINTER).catch(() => {});
});
ipcMain.on("agent:resume", () => { control.resume(); status(); });
ipcMain.on("agent:new", () => { if (!abortController) { sessionId = undefined; chats.startNew(); } });
// Chat history: list, reopen (continuing the SDK session when it ran on the same account), delete.
ipcMain.handle("chats:list", () => chats.list());
ipcMain.on("chats:open", (_e, id) => {
  if (abortController) return;
  const chat = chats.open(id);
  if (!chat) return;
  const resumable = !!chat.sessionId && chat.auth === currentAuth() && (!chat.sessionId.startsWith("mem:") || providerConvs.has(chat.sessionId));
  sessionId = resumable ? chat.sessionId : undefined;
  send("chat:load", { id: chat.id, title: chat.title, events: chat.events, resumable });
});
ipcMain.on("chats:delete", (_e, id) => {
  if (chats.current?.id === id && !abortController) sessionId = undefined;
  chats.delete(id);
});
ipcMain.on("agent:answer", (_e, { id, value }) => resolvePending(id, value));
// "Always allow on this site" / "Always ask" on an approval card that a permission rule raised.
ipcMain.on("permissions:always", (e, { site, category, policy } = {}) => {
  if (e.sender === win?.webContents && site && (policy === "allow" || policy === "ask")) permissions?.set(site, category, policy);
});
// The sidebar's setup card: check and save Ghost-Prime's own key, then run the waiting prompt.
function currentAuth() {
  // Private mode (ghost://local-ai): the local model, never a cloud one.
  return privateAuth(settings) ?? settings.agentAuth ?? (account.hasKey() ? "key" : account.hasToken() ? "token" : null);
}
// Whether a task can run on this mode right now (its key or token is still there).
function authReady(auth) {
  if (auth === "key") return account.hasKey();
  if (auth === "token") return account.hasToken();
  if (auth === "login") return true;
  return isProvider(auth) && aiProviders.connected(auth);
}

// ---------- Restoring tabs on startup ----------

const sessionFile = path.join(app.getPath("userData"), "session.json");
let sessionTimer = null;
let closing = false; // once the window starts closing, tabs shutting down must not overwrite the session

function saveSession(now = false) {
  if (closing && !now) return;
  if (lock?.holdingTabs) return; // locked at startup: last session's tabs aren't open yet, so keep the saved ones
  clearTimeout(sessionTimer);
  const write = () => { try { fs.writeFileSync(sessionFile, JSON.stringify(tabs.snapshot())); } catch {} };
  if (now) write(); else sessionTimer = setTimeout(write, 1000);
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
  tabs.restoreGroups(saved.groups);
  const ids = saved.tabs.slice(0, 40).map((t) => tabs.create(null, { restore: t, activate: false }));
  tabs.activate(ids[Math.min(saved.active, ids.length - 1)] ?? ids[0]);
  return true;
}

function setAgentAuth(mode) {
  const changed = settings.agentAuth !== mode;
  settings.agentAuth = mode;
  if (["key", "token", "login"].includes(mode)) settings.lastClaudeAuth = mode;
  saveSettings();
  // Sessions belong to the account: switching starts a new conversation.
  if (changed && !abortController) { sessionId = undefined; chats.startNew(); }
  send("agent:model", modelInfo());
}
// The setup card's other providers: Gemini, OpenAI, OpenRouter, Groq, Ollama…
ipcMain.on("agent:provider", async (_e, { id, key, base, model, prompt } = {}) => {
  try {
    if (!isProvider(id)) throw new Error("Unknown provider.");
    const r = await aiProviders.connect(id, { key, base, model });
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
    account.setToken(token);
    setAgentAuth("token");
    send("agent:event", { type: "setup-done", mode: "token" });
    if (prompt) runTask(prompt);
  } catch (err) {
    send("agent:event", { type: "setup-error", message: err.message });
  }
});
ipcMain.on("agent:key", async (_e, { key, prompt }) => {
  try {
    await account.setKey(key);
    setAgentAuth("key");
    send("agent:event", { type: "setup-done" });
    if (prompt) runTask(prompt);
  } catch (err) {
    send("agent:event", { type: "setup-error", message: err.message });
  }
});
ipcMain.on("win:min", () => win?.minimize());
ipcMain.on("win:max", () => win && (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.on("win:close", () => win?.close());
ipcMain.on("app:menu", (_e, pos) => showAppMenu(pos));
ipcMain.on("adblock:menu", (_e, pos) => showAdblockMenu(pos));
ipcMain.on("update:restart", restartToUpdate);
ipcMain.on("media:act", (_e, { action, arg } = {}) => media?.act(String(action), Number(arg)));
ipcMain.on("media:focus", () => {
  if (media?.current && tabs.tabs.has(media.current)) tabs.activate(media.current);
  else if (media?.current && panels?.has(media.current)) panels.open(media.current); // music in a web panel
});
ipcMain.on("model:menu", (_e, { x, y } = {}) => Menu.buildFromTemplate(modelItems()).popup({ window: win, x, y }));
ipcMain.on("backdrop:set", (_e, on) => setBackdrop(on));
ipcMain.on("darkpages:set", (_e, mode) => { if (["match", "force", "off"].includes(mode)) setDarkPages(mode); });
ipcMain.on("focus-mode:set", (_e, on) => setFocusMode(on));
ipcMain.on("tabs:collapse", (_e, collapsed) => { endPeek(); setTabLayout({ verticalTabsCollapsed: !!collapsed }); });
// Tab peek (ui/fx-peek.js): the UI asks for stills of the pages, shows them, says it's ready, and
// only then are the views hidden, so nothing flickers. Each request has its own number, so a
// late answer for a hover that already ended is dropped.
let peekSeq = 0;
function endPeek() {
  peekSeq++;
  tabs?.setPeek(false);
}
ipcMain.on("vt:peek", async (_e, on) => {
  if (!on) return endPeek();
  const seq = ++peekSeq;
  if (!settings.verticalTabs || !settings.verticalTabsCollapsed || focusMode || win.isFullScreen() || tabs.fullscreenId) return send("vt:peek-shots", { seq, shots: null });
  const shots = await tabs.peekShots();
  if (seq === peekSeq) send("vt:peek-shots", { seq, shots });
});
ipcMain.on("vt:peek-ready", (_e, seq) => { if (seq === peekSeq) tabs.setPeek(true); });
ipcMain.on("shortcut", (_e, keys) => {
  const action = matchShortcut(keys);
  if (action) ACTIONS[action]();
});

// Spotify, Netflix and other protected media need Google's Widevine module. castLabs'
// Electron build (castlabs/electron-releases, "+wvcus") has a `components` API that
// downloads it on first run and keeps it updated; stock Electron has none, and these
// sites then say playback of protected content isn't enabled. Wait a moment for it, then
// open the window either way: waiting longer (it was 8 s) held up every start whenever the
// download or update check was slow. If it's ready only later, tabs on those sites reload.
const DRM_SITES = /(^|\.)(spotify|netflix|primevideo|amazon|disneyplus|hulu|max|hbomax|tidal|deezer|apple|crunchyroll|paramountplus|peacocktv)\.(com|tv)$/;
let widevineLate = null;
async function widevineReady() {
  const components = electronApi.components;
  if (!components?.whenReady) return;
  const ready = components.whenReady().then(() => true, (err) => { console.warn("[widevine] not available:", err?.message ?? err); return false; });
  const inTime = await Promise.race([ready, new Promise((r) => setTimeout(() => r(null), 1500))]);
  if (inTime === null) widevineLate = ready; // finishes in the background (createWindow follows up)
  else console.log("[widevine]", JSON.stringify(components.status?.() ?? {}));
}

app.whenReady().then(widevineReady).then(createWindow).then(() => {
  widevineLate?.then((ok) => {
    if (!ok || !tabs) return;
    console.log("[widevine] ready after the window opened; reloading protected-media tabs");
    for (const t of tabs.tabs.values()) { try { if (DRM_SITES.test(new URL(t.wc.getURL()).hostname)) t.wc.reload(); } catch {} }
  });
});
app.on("window-all-closed", () => app.quit());
