// ghost://settings (alias ghost://hub): one organised place for every internal page and setting.
//
// Two parts:
//  - chrome(host): the sidebar (grouped sections + search) and breadcrumb that internal.js's page()
//    draws around EVERY ghost:// page, so module pages get the same header and navigation for free.
//  - handleHub(): the hub itself: each group lists its pages (with a count or state where cheap) and
//    real switches for settings that used to live only in the palette / app menu. Switches call the
//    same functions the palette and menu call (deps from main.js, ctx.hub()).
// Sub-pages are plain navigations inside the same chrome (no iframes), so their own token-protected
// links and forms work exactly as before.

import { cleanSiteModes } from "../src/agent-mode.js";
import { GLASS, cleanGlass } from "../src/glass.js";
import { ghostHubControls } from "./ghost-buddy-settings.js"; // the ghost buddy's rows (electron/ghost-buddy.js)
import { cleanTyping, withTypingSpeed, wpmLabel, TYPING_CHOICES } from "../src/typing-speed.js";

const esc =(s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const svg = (d) => `<svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

export const HUB_ICON = {
  general: svg('<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>'),
  ai: svg('<path d="M11 3.5l1.9 5.1 5.1 1.9-5.1 1.9L11 17.5l-1.9-5.1L4 10.5l5.1-1.9z"/><path d="M18.5 15.5v5M16 18h5"/>'),
  privacy: svg('<path d="M12 3.5l7 2.6v5.4c0 4.3-2.9 7.7-7 9-4.1-1.3-7-4.7-7-9V6.1z"/><path d="M9 12l2.2 2.2L15.5 10"/>'),
  browsing: svg('<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.6 3.6 5.4 3.6 8.5s-1.2 5.9-3.6 8.5c-2.4-2.6-3.6-5.4-3.6-8.5S9.6 6.1 12 3.5z"/>'),
  media: svg('<path d="M9 17.5V6l10-2v11.5"/><circle cx="6.5" cy="17.5" r="2.5"/><circle cx="16.5" cy="15.5" r="2.5"/>'),
  performance: svg('<path d="M4.5 16.5a7.5 7.5 0 1115 0"/><path d="M12 16.5l3.6-4.6"/><circle cx="12" cy="16.5" r="1.1"/>'),
  chev: svg('<path d="M9.5 6.5l5.5 5.5-5.5 5.5"/>'),
  back: svg('<path d="M14.5 6.5L9 12l5.5 5.5"/>'),
  search: svg('<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.3-4.3"/>'),
};

const MARK = '<svg class="gp-mark" viewBox="0 0 32 32" aria-hidden="true"><defs><linearGradient id="gpSideBody" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"/><stop class="s2" offset=".38"/><stop class="s3" offset=".78"/><stop class="s4" offset="1"/></linearGradient></defs><path d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z" fill="url(#gpSideBody)"/><path class="gp-mark-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/><path class="gp-mark-eyes" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"/></svg>';

// Every internal page: its group (where it sits in the sidebar), title and one line.
export const PAGES = {
  profiles: { group: "general", title: "Profiles", desc: "Separate logins, history and settings per person or project.", k: "profile switch separate people work personal account" },
  spaces: { group: "general", title: "Spaces", desc: "Sets of tabs you switch between, each with its own look.", k: "workspace profiles tab groups" },
  downloads: { group: "general", title: "Downloads", desc: "Files you downloaded, and where they're saved.", k: "files folder" },
  memory: { group: "ai", title: "AI provider & account", desc: "Claude login, API key, other providers and GHOST.md memory.", k: "model claude api key token gemini openai openrouter azure foundry account login memory ghost.md" },
  skills: { group: "ai", title: "Skills", desc: "Tasks Ghost-Prime knows how to do, and notes on how sites work.", k: "teach record macro site notes" },
  library: { group: "ai", title: "Library", desc: "Everything the agents made: lists, notes, files and reports.", k: "outputs saved results" },
  // The MYP exam simulator (electron/tutor.js): practice and feedback only, never graded coursework.
  exam: { group: "ai", title: "Exam simulator", desc: "Timed MYP-style practice exams from your notes, marked against criteria A–D with an indicative practice band.", k: "exam simulator practice test mock myp ib criteria band invigilator revision" },
  research: { group: "ai", title: "Research", desc: "Deep research reports across many sources.", k: "report sources deep" },
  connectors: { group: "ai", title: "Connectors", desc: "MCP servers Ghost-Prime can use as tools.", k: "mcp server tools github notion slack integrations plugins" },
  permissions: { group: "privacy", title: "Permissions", desc: "What the agent may do on each site: allow, ask or block.", k: "rules allow block ask approvals safety agent" },
  vault: { group: "privacy", title: "Vault", desc: "Saved passwords, filled in when you sign in.", k: "passwords logins autofill import export" },
  discord: { group: "ai", title: "Control from Discord", desc: "Message a Discord bot and Ghost-Prime does it here; approvals come to Discord. Off until you turn it on.", k: "discord bot remote control phone message approve" },
  lock: { group: "privacy", title: "Lock Ghost-Prime", desc: "Windows Hello or a password before any tab shows: password, when to lock, the greeting, Lock now.", k: "lock screen password pin windows hello face startup idle greeting welcome" },
  history: { group: "browsing", title: "History", desc: "Pages you visited, searchable by what they said. Clear browsing data.", k: "visited clear cookies cache browsing data" },
  bookmarks: { group: "browsing", title: "Bookmarks", desc: "Pages you starred.", k: "favourites favorites star" },
  boosts: { group: "browsing", title: "Boosts", desc: "Your own CSS and scripts for any site.", k: "css js userscript customise site style" },
  userscripts: { group: "browsing", title: "Userscripts", desc: "Tampermonkey-style scripts for sites: install from a link or write your own, see what each may do first.", k: "userscripts user scripts tampermonkey greasemonkey violentmonkey greasy fork user.js gm" }, // electron/userscripts-page.js
  apps: { group: "browsing", title: "Apps", desc: "Small apps the AI made for you, opened as tabs; what each may do (AI, agent, schedules), its limits and log.", k: "mini apps tools make agentic ai agent permissions consent revoke limits" },
  extensions: { group: "browsing", title: "Extensions", desc: "Chrome extensions running in your tabs.", k: "chrome web store crx addons plugins" },
  meetings: { group: "media", title: "Meeting notes", desc: "Notes and action items from calls in a tab.", k: "meet zoom teams transcript call" },
  voice: { group: "media", title: "Voice", desc: "How Ghost-Prime sounds: the natural voice, who speaks, speed, volume and the model.", k: "voice speech tts read aloud natural kokoro windows speaker narrator preview download" },
  "voice-input": { group: "media", title: "Voice input", desc: "Talking to Ghost-Prime: speech-to-text (offline Whisper), push-to-talk anywhere and calls.", k: "speech to text stt whisper azure transcribe dictation microphone push to talk ptt call conversation talk model download language" },
  performance: { group: "performance", title: "Performance", desc: "Hot tabs, and RAM and CPU limits.", k: "ram cpu memory hot tabs task manager limits sleep" },
  clips: { group: "media", title: "Game clips", desc: "Clips the game sidekick saved (Ctrl+Alt+C), with a quick trim.", k: "sidekick game clip video record highlight gaming" },
  // Everyday AI (electron/everyday.js): Ghost tricks.
  tricks: { group: "ai", title: "Ghost tricks", desc: "Say a phrase, run a routine: grind mode, game time, wind down, code mode, and your own.", k: "tricks trick macro routine phrase hotkey grind mode game time wind down code mode" },
  appearance: { group: "general", title: "Browser colours", desc: "Edit the gradient behind the whole browser, Night and Day, or let it match the tab you're on.", k: "gradient colours colors theme background red black white match tab page tint appearance" }, // electron/browser-colours.js
  "video-wallpaper": { group: "general", title: "Video wallpaper", desc: "A video or GIF from your PC behind the browser: effects, colour pickup, pausing.", k: "video wallpaper live background mp4 webm gif effect shader neon aurora duotone colour accent" }, // electron/video-wallpaper.js
};

export const GROUPS = [
  { id: "general", title: "General", desc: "How Ghost-Prime looks and starts, and how it handles tabs and files." },
  { id: "ai", title: "AI & agent", desc: "Which AI runs Ghost-Prime, and what it knows and can do." },
  { id: "privacy", title: "Privacy & safety", desc: "What leaves this computer and what the agent may do." },
  { id: "browsing", title: "Browsing", desc: "Sites, tools for them, and what you saved." },
  { id: "media", title: "Media & island", desc: "The island in the title bar: timers, gaming mode and meetings." },
  { id: "performance", title: "Performance", desc: "Keep Ghost-Prime light on RAM and CPU." },
];

// The hub's rows, per group: a page ("p"), a switch or choice ("c"), or a note ("i").
const ROWS = {
  general: [
    { h: "Appearance" }, { c: "theme" }, { p: "appearance" }, { c: "followTab" }, { c: "accent" }, { c: "glass" }, { c: "startupAnimation" }, { c: "sounds" }, { c: "showMeStyle" },
    { p: "video-wallpaper" }, { c: "videoEffect" }, { c: "videoPickup" }, // electron/video-wallpaper.js
    { h: "Ghost buddy" }, { c: "buddyOn" }, { c: "buddySize" }, { c: "buddyPersonality" }, { c: "buddyNudges" },
    { h: "Tabs & windows" }, { c: "restoreTabs" }, { c: "verticalTabs" }, { c: "autoHideChrome" }, { c: "nowPlaying" }, { c: "nowPlayingDesktop" }, { c: "nowPlayingLyrics" }, { c: "miniWindows" }, { p: "spaces" },
    { h: "Address bar & files" }, { c: "searchSuggestions" }, { p: "downloads" },
    { h: "Chromebook" }, { c: "chromebookKeys" }, { c: "chromebookLayout" },
  ],
  ai: [
    { h: "Which AI" }, { p: "memory" },
    { h: "How it works" }, { c: "agentMode" }, { c: "hardTasksFable" }, { c: "siteModeAdd" }, { cs: "siteMode:" }, { c: "planMode" }, { c: "tabLock" }, { c: "typingSpeed" }, { c: "typingAddSite" }, { cs: "typingSite:" }, { c: "screenMode" }, { c: "showMeInput" }, { c: "ghostRender" }, { c: "visualModel" }, { c: "ghostRenderDebug" }, { c: "appLink" }, { c: "cliServer" }, { c: "mcpServer" }, { p: "permissions" }, { p: "connectors" }, { p: "discord" },
    { h: "Ghost tricks" }, { p: "tricks" }, // electron/everyday.js
    { h: "What it knows and makes" }, { p: "skills" }, { p: "library" }, { p: "research" },
  ],
  privacy: [
    { p: "permissions" }, { c: "incognitoAgent" },
    { i: "Prompt-injection warnings", d: "Pages can't give Ghost-Prime orders. Once a page tries, risky steps and forms always ask you first, and the approval card says why.", s: "Always on", k: "injection untrusted taint attack hidden instructions" },
    { p: "vault" }, { p: "history", title: "Clear browsing data", desc: "History, cookies and site data, cache and site permissions." },
    // Lock Ghost-Prime (electron/lock.js): rows from its hubControls(), the password and greeting on ghost://lock.
    { h: "Lock Ghost-Prime" }, { p: "lock" }, { c: "lockStartup" }, { c: "lockIdle" }, { c: "lockOnPcLock" }, { c: "lockKeepTasks" }, { c: "lockGreetSpeak" },
  ],
  browsing: [
    { p: "boosts" }, { c: "userscripts" }, { p: "userscripts" }, { p: "apps" }, { p: "extensions" }, { c: "darkPages" }, { c: "backdrop" },
    { i: "Peek", d: "Shift+click or long-press a link to preview it in a floating card, with a summary.", s: "Shift+click", k: "preview link card" },
    { p: "history" }, { p: "bookmarks" },
  ],
  media: [
    { h: "The island" },
    { i: "The island",d: "What's playing, the agent's progress and timers, in the title bar. Alt+I opens it.", s: "Alt+I", k: "island media now playing title bar" },
    { i: "Timers & focus sessions", d: "Quick timers and 25-minute focus sessions, from the island or Ctrl+K.", s: "Alt+I", k: "timer pomodoro focus countdown" },
    { i: "Lyrics", d: "Synced lyrics for what's playing, in the island's panel.", s: "In the island", k: "lyrics song music" },
    { h: "Gaming mode" }, { c: "gamingFreeze" }, { c: "gamingPauseTasks" }, { c: "gamingPauseDownloads" }, { c: "gamingMute" }, { c: "gamingHud" }, { c: "gamingAuto" },
    { h: "Game clips" }, { p: "clips" },
    { h: "Calls" }, { p: "meetings" },
    { h: "Voice" }, { c: "voiceEngine" }, { c: "voiceName" }, { c: "voiceSpeed" }, { p: "voice" }, // electron/voice.js
    { c: "sttEngine" }, { c: "sttSize" }, { c: "sttLanguage" }, { c: "pttOn" }, { c: "pttKey" }, { c: "pttGaming" }, { c: "talkSpeak" }, { p: "voice-input" }, // electron/voice-input.js
  ],
  performance: [{ p: "performance" }, { c: "limitsOn" }, { c: "videoPauseBattery" }],
};

const ACCENTS = [["sage", "Sage Slate"], ["crimson", "Crimson"], ["violet", "Violet"], ["cyan", "Cyan"], ["mint", "Mint"], ["amber", "Amber"], ["rose", "Rose"], ["auto", "Match wallpaper"]];

// The typing speeds as a choice, with a hand-edited value (settings.json) first as "Custom".
function speedOptions(ms) {
  const list = TYPING_CHOICES.map(([v, l]) => [String(v), l]);
  return list.some(([v]) => v === String(ms)) ? list : [[String(ms), `Custom (${wpmLabel(ms)})`], ...list];
}

// A row per site with its own agent mode ("siteMode:<site>"); "Same as everywhere else" removes it.
const MODE_OPTIONS = [["plan", "Plan (only looks)"], ["auto", "Auto (asks before risky steps)"], ["full", "Full auto (approves everything)"]];
function siteModeRows(s, save) {
  return Object.fromEntries(Object.entries(cleanSiteModes(s.siteModes)).map(([site, mode]) => [`siteMode:${site}`, {
    title: `On ${site}`, desc: "This site's own agent mode (and its subdomains').", k: `agent mode site per-site plan auto full ${site}`, reload: (v) => v === "",
    options: [["", "Same as everywhere else (remove)"], ...MODE_OPTIONS], get: () => cleanSiteModes(s.siteModes)[site] ?? "",
    set: (v) => { const m = cleanSiteModes(s.siteModes); if (v === "") delete m[site]; else m[site] = v; s.siteModes = m; save(); } }]));
}

// A row per site with its own typing speed ("typingSite:<site>"); "Same as everywhere else" removes it.
function typingSiteRows(s, save) {
  return Object.fromEntries(Object.entries(cleanTyping(s.typing).sites).map(([site, ms]) => [`typingSite:${site}`, {
    title: `On ${site}`, desc: "This site's own typing speed.", k: `typing speed site per-site wpm agent ${site}`, reload: (v) => v === "",
    options: [["", "Same as everywhere else (remove)"], ...speedOptions(ms)], get: () => String(cleanTyping(s.typing).sites[site] ?? ""),
    set: (v) => { s.typing = withTypingSpeed(s.typing, site, v === "" ? null : Number(v)); save(); } }]));
}

/**
 * The switches and choices. d (from main.js): { settings, saveSettings, send, setTheme, setAccent, setGlass,
 * setTabLayout, setDarkPages, setBackdrop, setFx, setAppLink, gaming, limits, showme }.
 * Each: { title, desc, k, get(), set(v), options? (a choice), short? (its words when they stand side by side),
 * ready()?, why? (shown when not ready) }.
 */
export function hubControls(d) {
  const s = d.settings;
  const save = () => d.saveSettings();
  const flag = (key, def) => ({ get: () => (s[key] === undefined || s[key] === null ? def : !!s[key]), set: (v) => { s[key] = v; save(); } });
  const game = (key, title, desc) => ({ title, desc, k: "gaming mode game", get: () => !!d.gaming?.options[key], set: (v) => d.gaming?.setOptions({ [key]: v }), ready: () => !!d.gaming });
  // A gradient other than the default red (electron/browser-colours.js; its maths, ui/gradient-theme.js, is a global there).
  const customGradient = () => { const g = d.colours?.()?.state?.().gradient, GT = globalThis.gpGradientTheme; return !!(g && GT && !(GT.isDefault(g.night, "night") && GT.isDefault(g.day, "day"))); };
  return {
    ...ghostHubControls(d), // buddyOn, buddySize, buddyPersonality, buddyNudges (electron/ghost-buddy-settings.js)
    ...(d.voice?.()?.hubControls() ?? {}), // voiceEngine, voiceName, voiceSpeed (electron/voice.js)
    ...(d.voiceInput?.()?.hubControls() ?? {}), // sttEngine, sttSize, sttLanguage, pttOn, pttKey, pttGaming, talkSpeak (electron/voice-input.js)
    ...(d.lock?.()?.hubControls() ?? {}), // lockStartup, lockIdle, lockOnPcLock, lockKeepTasks, lockGreetSpeak (electron/lock.js)
    ...(d.colours?.()?.hubControls() ?? {}), // followTab (electron/browser-colours.js)
    ...(d.videoWall?.()?.hubControls() ?? {}), // videoEffect, videoPickup, videoPauseBattery (electron/video-wallpaper.js)
    ...(d.showme?.hubControls?.() ?? {}), // ghostRender, visualModel, ghostRenderDebug (electron/showme.js: Ghost Render)
    theme: { title: "Theme", desc: "Night or Day, for the browser and its pages.", k: "dark light appearance mode colour", options: [["night", "Night"], ["day", "Day"]],
      get: () => s.theme, set: (v) => d.setTheme(v) },
    // "From browser colours": a custom gradient's own accent (Graphite: black and white); a named one keeps yours.
    accent: { title: "Accent colour", desc: "The colour of buttons, highlights, icons and the ghost. From browser colours takes it from your gradient (Graphite: black and white).", k: "color colour appearance theme wallpaper gradient graphite black white",
      options: customGradient() ? [["gradient", "From browser colours"], ...ACCENTS] : ACCENTS,
      get: () => (customGradient() && d.colours?.()?.state?.().gradient.accent === "follow" ? "gradient" : s.accent),
      set: (v) => (v === "gradient" ? d.colours?.()?.set({ accent: "follow" }) : d.setAccent(v)) },
    glass: { title: "Liquid glass", desc: "Full bends what's behind it at the edges, Frosted only blurs it, and Off is plain and the lightest to draw. Auto picks what this computer keeps smooth.", k: "glass transparent blur frosted refraction lens effects slow lag performance battery reduce transparency appearance",
      options: GLASS, get: () => cleanGlass(s.glass), set: (v) => d.setGlass(v) }, // electron/appearance.js
    startupAnimation: { title: "Startup animation", desc: "The ghost's short intro when the browser opens.", k: "intro splash launch", ...flag("startupAnimation", true) },
    tabLock: { title: "Lock the tab while Ghost-Prime works", desc: "Your clicks and typing in the tab it's working in are held, so it never carries on typing in the wrong place. Scrolling still works; Take over to use the tab.", k: "lock tab click intercept typing focus agent working interfere protect", ...flag("tabLock", true) }, // electron/tab-lock.js
    sounds: { title: "Sounds", desc: "Quiet UI sounds for sends, approvals and finished tasks.", k: "audio fx", ...flag("sounds", false), set: (v) => d.setFx({ sounds: v }) },
    restoreTabs: { title: "Restore tabs on startup", desc: "Reopen last session's tabs when the browser starts.", k: "session startup reopen", ...flag("restoreTabs", true) },
    searchSuggestions: { title: "Search suggestions", desc: "Suggestions from your search engine as you type in the address bar.", k: "omnibox address bar autocomplete", ...flag("searchSuggestions", true) },
    autoHideChrome: { title: "Auto-hide the bars and sidebar", desc: "The address bar, the tab panel and the sidebar slide away and the page keeps the whole window; point at an edge and that part slides in over the page. Ctrl+Shift+F or the pin in the address bar shows all. On by default with vertical tabs.", k: "auto hide autohide bars toolbar address sidebar tabs compact minimal fullscreen edge hover",
      get: () => s.autoHideChrome ?? !!s.verticalTabs, set: (v) => { s.autoHideChrome = !!v; save(); d.send?.("ui:autohide", !!v); } },
    nowPlayingDesktop: { title: "Now playing over every app", desc: "The player floats over all your apps and full-screen windows, not just this browser, on Windows, macOS and Linux. Drag it anywhere; it stays where you leave it.", k: "now playing spotify desktop overlay always on top every app floating player",
      ...flag("nowPlayingDesktop", true), set: (v) => { s.nowPlayingDesktop = v; save(); d.nowPlaying?.update?.(); } },
    nowPlayingLyrics: { title: "Lyrics in the player", desc: "Shows the line being sung, and all the lyrics with the ♫ button (from LRCLIB, free; only the song's title, artist and length are sent).", k: "lyrics spotify karaoke synced now playing lrclib",
      ...flag("nowPlayingLyrics", true), set: (v) => { s.nowPlayingLyrics = v; save(); d.nowPlaying?.update?.(); } },
    nowPlaying: { title: "Now playing", desc: "A small player floats over the page, bottom left, while music plays: on Spotify only, any tab, or the old island in the title bar.", k: "media island now playing spotify music player floating",
      options: [["spotify", "Spotify only"], ["any", "Any tab playing"], ["island", "Title-bar island"], ["off", "Off"]], get: () => (["spotify", "any", "island", "off"].includes(s.nowPlaying) ? s.nowPlaying : "spotify"),
      set: (v) => { s.nowPlaying = v; save(); d.send?.("ui:np-float", v !== "island"); d.nowPlaying?.update?.(); } },
    verticalTabs: { title: "Vertical tabs", desc: "Tabs in a column on the left instead of along the top. Ctrl+Shift+,", k: "sidebar tab layout", ...flag("verticalTabs", false), set: (v) => d.setTabLayout({ verticalTabs: v }) },
    miniWindows: { title: "Mini windows", desc: "Links from other apps open in a small floating window instead of a tab.", k: "popup floating external links", ...flag("miniWindows", true) },
    // PLAN / AUTO / FULL (electron/agent-mode.js); Shift+Tab in the composer cycles it.
    agentMode: { title: "Agent mode", desc: "Plan only looks and answers with a plan. Auto asks before risky steps (buying, sending, posting, deleting). Full auto approves everything by itself (each one is listed in the sidebar); only blocked sites stay blocked. Shift+Tab in the sidebar switches.", k: "agent mode plan auto full approve ask risky autonomous yolo shift tab",
      options: [["plan", "Plan (only looks)"], ["auto", "Auto (asks first)"], ["full", "Full (doesn't ask)"]], short: ["Plan", "Auto", "Full"],
      get: () => (["plan", "auto", "full"].includes(s.agentMode) ? s.agentMode : "auto"), set: (v) => { s.agentMode = v; save(); d.send?.("agent:mode", v); } },
    chromebookKeys: { title: "Chromebook top-row keys", desc: "Back, Forward, Refresh, Fullscreen and Overview do what their icons say, also when ChromeOS sends them as F1–F5; the brightness and volume keys are left to ChromeOS. Auto: on when this is a Chromebook.", k: "chromebook keyboard top row function f1 f2 f3 f4 f5 keys back refresh fullscreen overview chromeos",
      options: [["auto", "Auto"], ["on", "On"], ["off", "Off"]], get: () => (["auto", "on", "off"].includes(s.chromebookKeys) ? s.chromebookKeys : "auto"), set: (v) => { s.chromebookKeys = v; save(); } },
    chromebookLayout: { title: "Chromebook top row", desc: "Which keyboard you have. Newer: Back, Refresh, Fullscreen, Overview, Screenshot. Older (with a Forward key): Back, Forward, Refresh, Fullscreen, Overview.", k: "chromebook keyboard layout top row forward fullscreen screenshot",
      options: [["newer", "Back · Refresh · Fullscreen · Overview · Screenshot"], ["older", "Back · Forward · Refresh · Fullscreen · Overview"]], get: () => (s.chromebookLayout === "older" ? "older" : "newer"), set: (v) => { s.chromebookLayout = v; save(); } },
    planMode: { title: "Plan preview", desc: "Show Ghost-Prime's plan as an editable card before it runs a task.", k: "plan steps preview approve", options: [["always", "Always"], ["auto", "Long tasks only"], ["never", "Never"]],
      get: () => (["always", "auto", "never"].includes(s.planMode) ? s.planMode : "auto"), set: (v) => { s.planMode = v; save(); d.send?.("plan:mode", v); } },
    // The default for every site, then a picker that gives a site its own speed (a row per site below it).
    hardTasksFable: { title: "Try hard tasks again on Fable 5.2", desc: "When a task fails on Claude, Ghost-Prime tries it once more on Fable 5.2, the most capable model (slower and pricier), before giving up or moving to another AI. Everyday tasks stay on your chosen model.",
      k: "fable 5.2 hard tasks escalate retry most capable model claude", ...flag("hardTasksFable", false) },
    siteModeAdd: { title: "Give a site its own mode", desc: "For example Full auto on docs.google.com and Auto everywhere else. Pick a site, then set its mode in the row that appears.", k: "agent mode site per-site plan auto full approve ask",
      options: [["", "Choose a site…"], ...(d.typingSuggestions?.() ?? []).map((site) => [site, site])], get: () => "", reload: (v) => !!v,
      set: (v) => { if (!v) return; const m = cleanSiteModes(s.siteModes); m[v] ??= ["plan", "auto", "full"].includes(s.agentMode) ? s.agentMode : "auto"; s.siteModes = m; save(); } },
    ...siteModeRows(s, save),
    typingSpeed: { title: "Agent typing speed", desc: "How fast the agent types into fields, on every site without its own speed.", k: "typing type speed wpm words per minute keystroke slow fast agent",
      options: speedOptions(cleanTyping(s.typing).ms),
      get: () => String(cleanTyping(s.typing).ms), set: (v) => { s.typing = withTypingSpeed(s.typing, null, Number(v)); save(); } },
    typingAddSite: { title: "Give a site its own speed", desc: "Pick one of your open or most visited sites, then set its speed in the row that appears.", k: "typing speed site per-site wpm agent",
      options: [["", "Choose a site…"], ...(d.typingSuggestions?.() ?? []).map((site) => [site, site])], get: () => "", reload: (v) => !!v,
      set: (v) => { if (!v) return; s.typing = withTypingSpeed(s.typing, v, cleanTyping(s.typing).ms); save(); } },
    ...typingSiteRows(s, save),
    screenMode: { title: "Show me on the whole screen", desc: "A global hotkey asks about anything on your screen, in any app.", k: "screen mode hotkey global show me desktop alt+s", ...flag("screenMode", true),
      set: (v) => (d.showme?.setScreenMode ? d.showme.setScreenMode(v) : (s.screenMode = v, save())) },
    appLink: { title: "Let the Ghost-Prime PC app use this browser", desc: "The desktop app can work in your tabs.", k: "pc app link desktop ghost link", ...flag("appLink", false), set: (v) => d.setAppLink?.(v) },
    incognitoAgent: { title: "Ghost-Prime in incognito windows", desc: "The sidebar agent works in incognito windows with your usual AI sign-in, but no memory, chats or skills, and nothing it learns there is kept.", k: "incognito private agent ai sidebar memory claude token", ...flag("incognitoAgent", true) },
    cliServer: { title: "Let the ghost CLI use this browser", desc: "The ghost command in a terminal can ask the agent and open tabs, through a private socket only you can use. Risky steps still ask you first.", k: "cli terminal ghost command socket ask attach", ...flag("cliServer", true), set: (v) => d.setCli?.(v) },
    mcpServer: { title: "Let Claude control this browser", desc: "Starts a local MCP server (this computer only, with a token) so Claude Code or Claude Desktop can see and drive your tabs. Risky steps still ask you first. Connect with Ctrl+K → \"Copy the Claude Code command\".", k: "claude mcp control browser server code desktop connect ai agent", ...flag("mcpServer", false), set: (v) => d.setMcp?.(v) },
    darkPages: { title: "Dark mode for websites", desc: "Sites with a dark mode use it on Night, or force dark everywhere.", k: "dark reader night sites", options: [["match", "Match theme"], ["force", "Force dark"], ["off", "Off"]],
      get: () => s.darkPages, set: (v) => d.setDarkPages(v) },
    backdrop: { title: "Ghost backdrop", desc: "Our gradient behind websites with transparent backgrounds.", k: "background gradient wallpaper sites", ...flag("backdrop", false), set: (v) => d.setBackdrop(v) },
    // Userscripts (electron/userscripts-page.js): read as each page loads, so turning them off takes effect from the next load.
    userscripts: { title: "Userscripts", desc: "Run scripts you install on sites, like Tampermonkey. Off by default; turning it off stops them from the next page load.",
      k: "userscripts user scripts tampermonkey greasemonkey violentmonkey user.js", ...flag("userscripts", false) },
    gamingFreeze: game("freezeTabs", "Freeze background tabs", "In gaming mode, background tabs stop using CPU while you play."),
    gamingPauseTasks: game("pauseTasks", "Hold background tasks", "Scheduled tasks and watchers wait until you're done playing."),
    gamingPauseDownloads: game("pauseDownloads", "Pause downloads", "Downloads pause so the game gets the bandwidth."),
    gamingMute: game("muteOthers", "Mute other tabs", "Only the game's tab makes sound."),
    gamingHud: game("hud", "FPS and CPU readout", "A small readout in the island while you play."),
    gamingAuto: { title: "Gaming mode on game sites", desc: "Sites where you chose “always” turn gaming mode on by themselves. Turn off to forget them.", k: "gaming auto game sites always",
      get: () => (d.gaming?.options.autoSites.length ?? 0) > 0, ready: () => (d.gaming?.options.autoSites.length ?? 0) > 0, why: "Visit a game site and choose “Always” to add one.",
      state: () => { const n = d.gaming?.options.autoSites.length ?? 0; return n ? `${n} site${n === 1 ? "" : "s"}` : ""; },
      set: (v) => { if (!v) d.gaming?.setOptions({ autoSites: [] }); } },
    limitsOn: { title: "Resource limits", desc: "Cap RAM and CPU: the hungriest background tabs sleep first.", k: "ram cpu memory limiter gx performance", get: () => !!d.limits?.options.on,
      set: (v) => d.limits?.setOptions({ on: v }), ready: () => !!d.limits },
  };
}

// Counts and states for page rows, where they're cheap. c = internal.js's ctx; extra = ctx.hub().counts().
function pageState(id, c, d) {
  const n = (x, one, many = `${one}s`) => (typeof x === "number" ? `${x} ${x === 1 ? one : many}` : "");
  const q = (fn) => { try { return fn(); } catch { return undefined; } };
  const x = q(() => d?.counts?.()) ?? {};
  switch (id) {
    case "history": return n(q(() => c.store.history.length), "page");
    case "bookmarks": return n(q(() => c.store.bookmarks.length), "bookmark");
    case "downloads": return n(q(() => c.downloads.list().length), "file");
    case "vault": return n(q(() => c.vault.size), "password");
    case "extensions": return n(q(() => c.extensions.list().length), "extension");
    case "skills": return n(q(() => c.skills.list().length), "skill");
    case "memory": return q(() => d?.modelLabel?.()) ?? "";
    default: return n(x[id], ...({ boosts: ["boost"], userscripts: ["script"], apps: ["app"], spaces: ["space"],
      library: ["item"], connectors: ["server"], permissions: ["rule"], research: ["report"] }[id] ?? [""]));
  }
}

// ---------- The chrome around every page ----------

/** The page a ghost:// host belongs to (ghost://research/<id> belongs to Research). */
export const pageInfo = (host) => (host === "settings" ? { group: null, title: "Settings" } : PAGES[host] ?? null);

/** Sidebar + breadcrumb for a page on ghost://<host>. */
export function chrome(host) {
  const info = pageInfo(host);
  const groups = GROUPS.map((g) => {
    const items = Object.entries(PAGES).filter(([, p]) => p.group === g.id).map(([id, p]) =>
      `<a class="it${id === host ? " on" : ""}" href="ghost://${id}" data-k="${esc(`${p.title} ${p.desc} ${p.k} ${g.title}`.toLowerCase())}"${id === host ? ' aria-current="page"' : ""}>${esc(p.title)}</a>`).join("");
    return `<div class="gp-side-group" data-g="${g.id}"><a class="gh${info?.group === g.id ? " in" : ""}" href="ghost://settings#${g.id}">${HUB_ICON[g.id]}<span>${esc(g.title)}</span></a>${items}</div>`;
  }).join("");
  const onHub = host === "settings";
  // One floating pane of glass (ui/ghost-pages.css). On the hub its list follows what you're reading.
  const side = `<aside class="gp-side${onHub ? " is-hub" : ""}" data-lg="panel" aria-label="Settings">
    <a class="gp-brand${onHub ? " on" : ""}" href="ghost://settings">${MARK}<span>Settings</span></a>
    <form class="gp-side-search" action="ghost://settings" role="search">${HUB_ICON.search}<input id="gp-side-q" name="find" placeholder="Search settings" autocomplete="off" spellcheck="false" aria-label="Search settings"${onHub ? " autofocus" : ""}><kbd class="gp-kbd">/</kbd></form>
    <nav class="links gp-side-nav">${groups}<p class="gp-side-none" hidden>Nothing matches.</p></nav>
  </aside>`;
  const g = info?.group && GROUPS.find((x) => x.id === info.group);
  const crumb = onHub ? "" : !info ? `<nav class="gp-crumb" aria-label="Breadcrumb"><a class="back" href="ghost://settings">${HUB_ICON.back}Settings</a></nav>`
    : `<nav class="gp-crumb" aria-label="Breadcrumb"><a class="back" href="ghost://settings">${HUB_ICON.back}Settings</a>${g ? `<i>/</i><a href="ghost://settings#${g.id}">${esc(g.title)}</a>` : ""}<i>/</i><span>${esc(info.title)}</span></nav>`;
  return { side, crumb };
}

// Filters the sidebar (and the hub's rows, on the hub) as you type. "/" focuses the search.
export const CHROME_SCRIPT = `<script>(() => {
  const q = document.getElementById("gp-side-q"); if (!q) return;
  const norm = (s) => s.toLowerCase().trim().split(/\\s+/).filter(Boolean);
  const hit = (el, words) => words.every((w) => (el.dataset.k || el.textContent.toLowerCase()).includes(w));
  function run() {
    const words = norm(q.value);
    let any = false;
    document.querySelectorAll(".gp-side-group").forEach((g) => {
      let n = 0;
      g.querySelectorAll("a.it").forEach((a) => { const on = !words.length || hit(a, words); a.hidden = !on; if (on) n++; });
      g.hidden = !!words.length && !n; if (n) any = true;
    });
    if (window.gpHubFilter) any = window.gpHubFilter(words, hit) || any; // (rows of the hub that match count too)
    const none = document.querySelector(".gp-side-none"); if (none) none.hidden = !words.length || any;
  }
  q.addEventListener("input", run);
  q.form.addEventListener("submit", (e) => { if (window.gpHubFilter) e.preventDefault(); });
  addEventListener("keydown", (e) => {
    if (e.key === "/" && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && !document.activeElement?.isContentEditable) { e.preventDefault(); q.focus(); q.select(); }
    if (e.key === "Escape" && document.activeElement === q && q.value) { q.value = ""; run(); }
  });
  // "find" from the sidebar on another page (not "q": pages have their own q search box); ghost://settings?q= works too.
  const sp = new URLSearchParams(location.search), init = sp.get("find") || (window.gpHubFilter ? sp.get("q") : "");
  if (window.gpHubFilter && init) { q.value = init; }
  run();
})();</script>`;

// ---------- The hub ----------

const HUB_STYLE = `
  .wrap.hub { max-width: 920px; }
  .hub .lede { max-width: none; }
  @media (prefers-reduced-motion: no-preference) { html:has(.gp-side-nav a.gh:focus) { scroll-behavior: smooth; } }
  .hs-group { scroll-margin-top: var(--pg-top); margin: 0 0 46px; }
  .hs-group[hidden], .hs-row[hidden], .hs-sub[hidden], .hs-none[hidden] { display: none; }

  /* The title of a part stays with you while its rows pass under it. */
  .hs-head { position: sticky; top: var(--pg-top); z-index: 4; display: flex; align-items: center; gap: 13px; height: 52px; margin: 0 0 20px; padding: 0 22px 0 9px; border-radius: 26px; }
  .hs-ic { flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 17px; color: var(--gp-accent-ink); background: var(--lg-tile-hot); box-shadow: var(--lg-lip), var(--lg-line); }
  .hs-ic .gp-i { width: 18px; height: 18px; }
  .hs-head div { flex: 1; min-width: 0; display: flex; align-items: baseline; gap: 14px; }
  .hs-head h2 { flex: none; margin: 0; font: 600 16.5px/1.2 var(--gp-ui); letter-spacing: -.008em; }
  .hs-head p { min-width: 0; margin: 0; font-size: 13px; line-height: 1.2; color: var(--gp-text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .hs-sub { margin: 26px 0 0; padding: 0 22px 9px; font: 600 12.5px/1.2 var(--gp-ui); color: var(--gp-text-2); }
  .hs-head + .hs-sub { margin-top: 0; }
  .hs-card { margin: 0; }
  .hs-card + .hs-card { margin-top: 14px; }
  .hs-card:not(:has(> .hs-row:not([hidden]))) { display: none; }

  .hs-row { position: relative; display: flex; align-items: center; gap: 22px; min-height: 62px; padding: 11px 12px 12px 14px; border-radius: 16px; color: inherit; text-decoration: none; box-sizing: border-box; transition: background var(--gp-d-2); }
  /* a hairline between two rows, and none beside the one you point at */
  .hs-row:not([hidden]) ~ .hs-row:not([hidden])::before { content: ""; position: absolute; top: -.5px; left: 14px; right: 14px; height: 1px; background: var(--pg-hair); transition: opacity var(--gp-d-2); }
  .hs-row:hover::before, .hs-row:hover + .hs-row::before { opacity: 0; }
  .hs-row:hover { background: var(--pg-hover); }
  a.hs-row:active { background: var(--lg-tile-hot); }
  .hs-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 4px; }
  .hs-txt b { font: 500 14px/1.3 var(--gp-ui); color: var(--gp-text-1); }
  .hs-txt small { max-width: 74ch; font-size: 12.5px; line-height: 1.5; color: var(--gp-text-2); text-wrap: pretty; }
  .hs-txt small.why { font-weight: 500; }
  .hs-txt small.why a { color: var(--gp-accent-ink); text-decoration: none; }
  .hs-txt small.why a:hover { text-decoration: underline; }
  .hs-ctl { flex: none; display: flex; align-items: center; gap: 14px; }
  .hs-st { max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 450 13px/1.2 var(--gp-ui); color: var(--gp-text-2); font-variant-numeric: tabular-nums; }
  .hs-st:empty { display: none; }
  .hs-go { color: var(--gp-text-3); transition: transform var(--lg-d-spring) var(--lg-spring), color var(--gp-d-2); }
  a.hs-row:hover .hs-go { color: var(--gp-accent-ink); transform: translateX(3px); }
  .hs-go .gp-i { width: 17px; height: 17px; }

  /* A switch is a link (it works without the script too) that looks and feels like the material's switch. */
  a.hs-sw { display: block; }
  .hs-sw[aria-disabled="true"] { opacity: .42; cursor: not-allowed; }
  .hs-sw[data-setup] { cursor: pointer; }
  .hs-sel { min-width: 118px; max-width: 400px; }

  /* A choice drawn side by side. The <select> lies under the drawing, see-through but real: Tab reaches it,
     the arrow keys change it and a screen reader reads it, so the drawing itself is for eyes and pointers. */
  .hs-pick { position: relative; display: block; border-radius: 19px; }
  .hs-pick > .hs-sel { position: absolute; inset: 0; width: 100%; height: 100%; min-width: 0; max-width: none; min-height: 0; margin: 0; appearance: none; opacity: 0; pointer-events: none; }
  .hs-pick:has(> .hs-sel:focus-visible) { outline: 2px solid var(--gp-focus); outline-offset: 3px; }
  .hs-pick:has(> .hs-sel:disabled) { opacity: .45; pointer-events: none; }
  .hs-opt { cursor: pointer; }
  .hs-seg .hs-opt { flex: 1 0 auto; min-width: 52px; box-sizing: border-box; padding: 0 15px; font: 500 13px/32px var(--gp-ui); text-align: center; white-space: nowrap; }

  /* The accents, as the colours they are; a ring glides to the one you pick. */
  .hs-dots { position: relative; display: flex; gap: 10px; padding: 5px; anchor-scope: --hs-dot; }
  .hs-dot { position: relative; width: 28px; height: 28px; border-radius: 50%; transition: transform var(--lg-d-spring) var(--lg-spring); }
  .hs-dot:hover { transform: scale(1.12); }
  .hs-dot:active { transform: scale(.9); transition-duration: var(--lg-d-press); }
  .hs-dot > i { position: absolute; inset: 0; border-radius: 50%; background: linear-gradient(180deg, rgba(255, 255, 255, .42), rgba(255, 255, 255, 0) 52%), linear-gradient(150deg, var(--gp-ember), var(--gp-accent) 46%, var(--gp-accent-2)); box-shadow: inset 0 1.5px 1.5px -.5px rgba(255, 255, 255, .8), inset 0 -2px 4px -1px rgba(255, 255, 255, .3), 0 2px 6px -1px rgba(0, 0, 0, .4); }
  .hs-dot[data-v="auto"] > i { background: linear-gradient(180deg, rgba(255, 255, 255, .42), rgba(255, 255, 255, 0) 52%), conic-gradient(from 210deg, #ff4d2e, #ffb020, #2ee6a6, #18c8ff, #9b5cff, #ff5fa2, #ff4d2e); }
  .hs-dot[data-v="gradient"] > i { background: linear-gradient(180deg, rgba(255, 255, 255, .30), rgba(255, 255, 255, 0) 52%), linear-gradient(150deg, var(--gp-au-3), var(--gp-au-2) 40%, var(--gp-au-1)); }
  .hs-dot.on { anchor-name: --hs-dot; }
  .hs-dots::before { content: ""; position: absolute; position-anchor: --hs-dot; inset: calc(anchor(top) - 4px) calc(anchor(right) - 4px) calc(anchor(bottom) - 4px) calc(anchor(left) - 4px); border-radius: 50%; box-shadow: inset 0 0 0 2px var(--gp-accent-ink); transition: left 480ms var(--lg-spring-soft), right 360ms var(--lg-spring-soft); }

  /* Liquid glass: a picture of each choice. The bent light in "Full" is drawn with the engine's own curve. */
  .hs-row.hs-tall { flex-wrap: wrap; padding-bottom: 14px; }
  .hs-tall .hs-txt { flex: 1 0 100%; }
  .hs-tall .hs-ctl, .hs-tall .hs-pick { flex: 1; min-width: 0; }
  .hs-looks { position: relative; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; padding: 6px; border-radius: 22px; background: var(--lg-well); box-shadow: var(--lg-dent), var(--lg-line); anchor-scope: --hs-look; isolation: isolate; }
  .hs-look { position: relative; display: flex; flex-direction: column; padding: 6px 6px 9px; border-radius: 16px; }
  .hs-look b { padding: 9px 6px 0; font: 600 13px/1.2 var(--gp-ui); color: var(--gp-text-2); transition: color var(--gp-d-3); }
  .hs-look small { padding: 3px 6px 0; font-size: 11.5px; line-height: 1.3; color: var(--gp-text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .hs-look:hover b, .hs-look.on b { color: var(--gp-text-1); }
  .hs-look.on { anchor-name: --hs-look; }
  .hs-looks::before { content: ""; position: absolute; z-index: -1; position-anchor: --hs-look; inset: anchor(top) anchor(right) anchor(bottom) anchor(left); border-radius: 16px; background: var(--lg-tile-hot); box-shadow: var(--lg-lip), inset 0 0 0 1px color-mix(in srgb, var(--gp-accent) 46%, transparent), 0 5px 16px -6px color-mix(in srgb, var(--gp-accent) 50%, transparent);
    transition: left 520ms var(--lg-spring-soft), right 380ms var(--lg-spring-soft), top 420ms var(--lg-spring-soft), bottom 420ms var(--lg-spring-soft); }
  .hs-pic { display: block; width: 100%; height: auto; border-radius: 11px; background: var(--hs-bed); --hs-bed: color-mix(in oklab, var(--gp-accent-2) 26%, var(--gp-au-base)); }
  .hs-pic use { fill: none; stroke-linejoin: round; }
  .hs-pic .glow { stroke: url(#hs-fold); stroke-width: 13; opacity: .42; }
  .hs-pic .core { stroke: color-mix(in oklab, var(--gp-ember) 62%, var(--lg-tone)); stroke-width: 3; opacity: .72; }
  .hs-pic .s1 { stop-color: var(--gp-ember); } .hs-pic .s2 { stop-color: var(--gp-accent); } .hs-pic .s3 { stop-color: var(--gp-accent-2); }
  .hs-pic .bed { fill: var(--hs-bed); }
  .hs-pic .body { fill: color-mix(in srgb, var(--lg-tone) 9%, transparent); }
  .hs-pic .plain { fill: var(--gp-glass-solid); }
  .hs-pic .rim { fill: none; stroke: url(#hs-lit); stroke-width: 1.3; }
  .hs-pic .l1 { stop-color: var(--lg-hi); } .hs-pic .l2 { stop-color: var(--lg-lo); } .hs-pic .l3 { stop-color: var(--lg-mid); }
  .hs-pic .ink { fill: var(--gp-text-1); }
  .theme-day .hs-pic { --hs-bed: color-mix(in oklab, var(--gp-accent) 13%, #fff); }
  .theme-day .hs-pic .glow { opacity: .3; }
  .theme-day .hs-pic .core { stroke: var(--gp-accent); opacity: .42; }
  .theme-day .hs-pic .body { fill: rgba(255, 255, 255, .5); }

  .hs-saved { position: fixed; left: calc(50% + (var(--pg-side) + var(--pg-gap) * 2) / 2); bottom: 26px; z-index: 6; display: flex; align-items: center; gap: 9px; height: 42px; box-sizing: border-box; padding: 0 20px 0 15px; border-radius: 21px; font: 500 13.5px/1 var(--gp-ui); color: var(--gp-text-1); pointer-events: none;
    transform: translate(-50%, 34px) scale(.9); opacity: 0; transition: opacity var(--gp-d-3), transform var(--lg-d-spring) var(--lg-spring); }
  .hs-saved.on { opacity: 1; transform: translate(-50%, 0); }
  .hs-saved b { font-weight: 500; }
  .hs-saved .gp-i { width: 17px; height: 17px; color: var(--gp-accent-ink); stroke-width: 2.1; }
  .hs-saved.bad .gp-i { display: none; }
  .hs-saved.bad { padding-left: 20px; --lg-tint: linear-gradient(var(--gp-danger-tint), var(--gp-danger-tint)); }

  /* narrow: the bar along the top says which part you are in, so its title need not stay as well */
  @media (max-width: 880px) { .hs-saved { left: 50%; bottom: 18px; } .hs-head { position: relative; top: 0; } }
  @media (max-width: 700px) { .hs-head p { display: none; } .hs-looks { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  @media (max-width: 560px) { .hs-row { flex-wrap: wrap; gap: 12px; } .hs-row.p { flex-wrap: nowrap; } .hs-row.p .hs-st { display: none; } .hs-row.c .hs-txt { flex: 1 0 60%; } }`;

const HUB_SCRIPT = (token) => `<script>(() => {
  const T = ${JSON.stringify(token)}, still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const toast = document.querySelector(".hs-saved"); let tt;
  const say = (t, bad = false) => { toast.querySelector("b").textContent = t; toast.classList.toggle("bad", bad); toast.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => toast.classList.remove("on"), bad ? 3200 : 1600); };
  // The drawing over a choice: the option marked "on" is the one its select holds.
  const draw = (s) => s.parentElement.querySelectorAll(".hs-opt").forEach((o) => o.classList.toggle("on", o.dataset.v === s.value));
  const sels = document.querySelectorAll(".hs-sel");
  sels.forEach((s) => { s.dataset.was = s.value; draw(s); }); // draw: a saved value this version doesn't know shows as the one the select fell back to
  async function set(id, v) {
    const r = await fetch("ghost://settings/set?json=1&id=" + encodeURIComponent(id) + "&v=" + encodeURIComponent(v) + "&t=" + T).then((r) => r.json()).catch(() => null);
    const els = document.querySelectorAll('[data-id="' + id + '"]');
    if (!r?.ok) {
      els.forEach((el) => { if (el.dataset.was !== undefined) { el.value = el.dataset.was; draw(el); } }); // a choice goes back to what is saved
      say(r?.error || "Couldn't change that.", true); return null;
    }
    if (r.reload) { location.reload(); return r; }
    els.forEach((el) => {
      if (el.classList.contains("hs-sw")) el.setAttribute("aria-checked", String(!!r.value)); else { el.value = r.value; el.dataset.was = el.value; draw(el); }
    });
    say("Saved");
    return r;
  }
  document.addEventListener("click", (e) => {
    const o = e.target.closest(".hs-opt");
    if (o) {
      const s = o.closest(".hs-pick").querySelector(".hs-sel");
      s.focus({ preventScroll: true, focusVisible: false }); // so the arrow keys carry on from here
      if (!s.disabled && s.value !== o.dataset.v) { s.value = o.dataset.v; s.dispatchEvent(new Event("change", { bubbles: true })); }
      return;
    }
    const sw = e.target.closest(".hs-sw"); if (!sw) return;
    e.preventDefault();
    if (sw.getAttribute("aria-disabled") === "true") { if (sw.dataset.setup) location.href = sw.dataset.setup; return; }
    set(sw.dataset.id, sw.getAttribute("aria-checked") === "true" ? "0" : "1");
  });
  document.addEventListener("keydown", (e) => { const sw = e.target.closest?.(".hs-sw"); if (sw && e.key === " ") { e.preventDefault(); sw.click(); } });
  document.addEventListener("change", (e) => { const s = e.target.closest(".hs-sel"); if (s) { draw(s); set(s.dataset.id, s.value); } });
  // On Auto, say what this computer turned out to keep smooth.
  const now = document.querySelector('.hs-look.on[data-v="auto"] small');
  const tell = () => { const t = { full: "Full", frosted: "Frosted", solid: "Off" }[window.GpGlass?.tier]; if (now && t) now.textContent = "On this computer: " + t; };
  document.addEventListener("gp-glass", tell); tell();
  window.gpHubFilter = (words, hit) => {
    let any = false;
    document.querySelectorAll(".hs-group").forEach((g) => {
      let n = 0;
      let sub = null, inSub = 0;
      const closeSub = () => { if (sub) sub.hidden = !inSub; };
      g.querySelectorAll(".hs-row, .hs-sub").forEach((r) => {
        if (r.classList.contains("hs-sub")) { closeSub(); sub = r; inSub = 0; return; }
        const on = !words.length || hit(r, words); r.hidden = !on; if (on) { n++; inSub++; }
      });
      closeSub();
      g.hidden = !n; if (n) any = true;
    });
    const none = document.querySelector(".hs-none");
    none.hidden = any; none.querySelector("b").textContent = words.join(" ");
    return any;
  };
  // The sidebar's title for the part in view, kept in sight in the sidebar's own list.
  const heads = new Map([...document.querySelectorAll(".gp-side-group")].map((g) => [g.dataset.g, g.querySelector(".gh")]));
  const nav = document.querySelector(".gp-side-nav"), parts = [...document.querySelectorAll(".hs-group")], last = parts.at(-1);
  let read = ""; // the part at the line somebody reads at
  const mark = (id) => {
    const h = heads.get(id);
    if (!h || h.classList.contains("in")) return;
    heads.forEach((x) => x.classList.toggle("in", x === h));
    nav.scrollTo({ top: h.offsetTop - nav.clientHeight * .16, left: h.offsetLeft - nav.clientWidth * .3, behavior: still ? "auto" : "smooth" });
  };
  const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) mark(read = en.target.id); }), { rootMargin: "-20% 0px -70% 0px" });
  parts.forEach((g) => io.observe(g));
  // The last part is short and never comes up to that line: it counts as soon as all of it is there.
  new IntersectionObserver(([en]) => mark(en.isIntersecting ? last.id : read), { threshold: .98 }).observe(last);
})();</script>`;

// ---------- How a choice looks ----------
// Few and short enough to stand next to each other. An empty value is "choose one…", which needs a list.
const sideBySide = (options, words) => options.length < 5 && !options.some(([v]) => v === "") && words.join("").length <= 36;

// The accents that have a class of their own in ui/fx-accent.css; "auto" and "gradient" are drawn by HUB_STYLE. A dot
// is a small page of its own (.gp), so it can wear another accent; "gradient" is the one that takes this page's colours.
const dot = (v, theme) => (v === "gradient" ? "<i></i>" : `<i class="gp${theme === "day" ? " theme-day" : ""}${/^(crimson|auto)$/.test(v) ? "" : ` accent-${esc(v)}`}"></i>`);

// The pictures for "Liquid glass": bars of light behind one piece of glass, the way each choice draws it.
// BENT is that light seen through the rim, worked out with the ramp ui/liquid-glass.js bends with.
const LIGHT = "M33.4 -12L-28.6 88M57.4 -12L-4.6 88M81.4 -12L19.4 88M105.4 -12L43.4 88M129.4 -12L67.4 88M153.4 -12L91.4 88M177.4 -12L115.4 88M201.4 -12L139.4 88";
const BENT = "M55.1 18.5L54.8 19L55.8 21L56.2 23L55.9 27L54.1 32L47.4 43L45.4 47.5L44.8 50L44.6 52.5L45.1 55L46.1 57L45.8 57.5M79.1 18.5L78.8 19L79.8 21L80.2 23L79.9 27L78.1 32L71.4 43L69.4 47.5L68.8 50L68.6 52.5L69.1 55L70.1 57L69.8 57.5M103.1 18.5L102.8 19L103.8 21L104.2 23L103.9 27L102.1 32L95.4 43L93.4 47.5L92.8 50L92.6 52.5L93.1 55L94.1 57L93.8 57.5M119.7 57L117.6 55.5L117 54.7L116.6 51L117 48.8L118 46L121 40.4L125 34.9L127 32.9L129 31.4L130.5 30.7L132 30.6L133.5 31L135 32.3";
const PILL = 'x="24" y="19" width="112" height="38" rx="19"';
const LOOKS = { auto: "Fits this computer", full: "Bends and blurs", frosted: "Only blurs", solid: "Plain and lightest" };
function glassPicture(kind) {
  const light = (id, how = "") => `<g${how}><use class="glow" href="#hs-${id}"/><use class="core" href="#hs-${id}"/></g>`;
  const bent = light("bent", ' mask="url(#hs-edge)"');
  const inside = kind === "solid" ? `<rect class="plain" ${PILL}/>`
    : `<g clip-path="url(#hs-pill)"><rect class="bed" width="160" height="76"/>${light("light", ' filter="url(#hs-fog)"')}${kind === "frosted" ? "" : kind === "full" ? bent : `<g clip-path="url(#hs-half)">${bent}</g>`}</g><rect class="body" ${PILL}/>`;
  return `<svg class="hs-pic" viewBox="0 0 160 76">${kind === "auto" ? `<defs><path id="hs-light" d="${LIGHT}"/><path id="hs-bent" d="${BENT}"/>
      <linearGradient id="hs-fold" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="160" y2="76"><stop class="s1" offset="0"/><stop class="s2" offset=".45"/><stop class="s3" offset="1"/></linearGradient>
      <linearGradient id="hs-lit" x1="0" y1="0" x2="1" y2="1"><stop class="l1" offset="0"/><stop class="l2" offset=".42"/><stop class="l2" offset=".6"/><stop class="l3" offset="1"/></linearGradient>
      <clipPath id="hs-pill"><rect ${PILL}/></clipPath><clipPath id="hs-half"><path d="M0 0H92L68 76H0Z"/></clipPath>
      <filter id="hs-fog" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="5"/></filter>
      <filter id="hs-soft"><feGaussianBlur stdDeviation="3"/></filter>
      <mask id="hs-edge"><rect width="160" height="76" fill="#fff"/><rect x="34" y="29" width="92" height="18" rx="9" fill="#000" filter="url(#hs-soft)"/></mask></defs>` : ""}
    ${light("light")}${inside}<rect class="rim" ${PILL}/><rect class="ink" x="58" y="36" width="44" height="4" rx="2"/></svg>`;
}

function choiceHtml(id, c, ready, theme) {
  const cur = c.get(), words = c.short ?? c.options.map(([, l]) => l);
  const select = `<select class="hs-sel" data-id="${id}" aria-label="${esc(c.title)}" autocomplete="off"${ready ? "" : " disabled"}>${c.options.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  const each = (cls, inner) => c.options.map(([v, l], i) => `<span class="hs-opt${cls}${v === cur ? " on" : ""}" data-v="${esc(v)}"${inner ? ` title="${esc(l)}"` : ""}>${inner ? inner(v, l) : esc(words[i])}</span>`).join("");
  const drawn = id === "accent" ? `<span class="hs-dots" aria-hidden="true">${each(" hs-dot", (v) => dot(v, theme))}</span>`
    : id === "glass" ? `<span class="hs-looks" aria-hidden="true">${each(" hs-look", (v, l) => `${glassPicture(v)}<b>${esc(l)}</b><small>${esc(LOOKS[v] ?? "")}</small>`)}</span>`
    : sideBySide(c.options, words) ? `<span class="lg-seg hs-seg" aria-hidden="true">${each("")}</span>` : "";
  return drawn ? `<span class="hs-pick">${select}${drawn}</span>` : select;
}

function controlHtml(id, c, token, group, theme) {
  const ready = c.ready ? !!c.ready() : true;
  const state = c.state?.() ?? "";
  let ctl;
  if (c.options) ctl = choiceHtml(id, c, ready, theme);
  else {
    const on = !!c.get();
    // Not ready with a setup page (c.setupPage): the switch and its note lead there instead.
    const setup = !ready && c.setupPage ? ` data-setup="ghost://${esc(c.setupPage)}"` : "";
    ctl = `<a class="hs-sw lg-switch" role="switch" tabindex="0" data-id="${id}" aria-checked="${on}" aria-label="${esc(c.title)}"${ready ? ` href="ghost://settings/set?id=${id}&v=${on ? 0 : 1}&g=${group}&t=${token}"` : ` aria-disabled="true"${setup}`}><i></i></a>`;
  }
  return `<div class="hs-row c${id === "glass" ? " hs-tall" : ""}" data-k="${esc(`${c.title} ${c.desc} ${c.k ?? ""}`.toLowerCase())}">
    <div class="hs-txt"><b>${esc(c.title)}</b><small>${esc(c.desc)}</small>${!ready && c.why ? (c.setupPage ? `<small class="why"><a href="ghost://${esc(c.setupPage)}">${esc(c.why)}</a></small>` : `<small class="why">${esc(c.why)}</small>`) : ""}</div>
    <div class="hs-ctl"><span class="hs-st">${esc(state)}</span>${ctl}</div></div>`;
}

function hubBody({ ctx, deps, controls, token, theme }) {
  const groups = GROUPS.map((g) => {
    const row = (r) => {
      if (r.c) return controls[r.c] ? controlHtml(r.c, controls[r.c], token, g.id, theme) : "";
      if (r.cs) return Object.keys(controls).filter((id) => id.startsWith(r.cs)).map((id) => controlHtml(id, controls[id], token, g.id, theme)).join(""); // rows that come and go (typingSite:…)
      if (r.i) return `<div class="hs-row" data-k="${esc(`${r.i} ${r.d} ${r.k ?? ""}`.toLowerCase())}"><div class="hs-txt"><b>${esc(r.i)}</b><small>${esc(r.d)}</small></div><div class="hs-ctl"><span class="hs-st">${esc(r.s ?? "")}</span></div></div>`;
      const p = PAGES[r.p];
      const title = r.title ?? p.title, desc = r.desc ?? p.desc;
      return `<a class="hs-row p" href="ghost://${r.p}" data-k="${esc(`${title} ${desc} ${p.k} ${p.title}`.toLowerCase())}">
        <div class="hs-txt"><b>${esc(title)}</b><small>${esc(desc)}</small></div>
        <div class="hs-ctl"><span class="hs-st">${esc(pageState(r.p, ctx, deps))}</span><span class="hs-go">${HUB_ICON.chev}</span></div></a>`;
    };
    // One card for each heading, with the heading above it.
    const parts = [{ head: "", rows: "" }];
    for (const r of ROWS[g.id]) if (r.h) parts.push({ head: r.h, rows: "" }); else parts.at(-1).rows += row(r);
    const cards = parts.filter((p) => p.rows).map((p) => `${p.head ? `<p class="hs-sub">${esc(p.head)}</p>` : ""}<div class="card hs-card">${p.rows}</div>`).join("");
    return `<section class="hs-group" id="${g.id}" aria-labelledby="h-${g.id}"><header class="hs-head" data-lg="bar"><span class="hs-ic">${HUB_ICON[g.id]}</span>
      <div><h2 id="h-${g.id}">${esc(g.title)}</h2><p>${esc(g.desc)}</p></div></header>${cards}</section>`;
  }).join("");
  return `<h1>Settings<span>.</span></h1>
    <p class="lede">Everything Ghost-Prime can do, in one place. Flip a switch here, or open a page for the details. Press <kbd class="gp-kbd">/</kbd> to search.</p>
    <div class="card hs-none" hidden>${`<div class="empty"><p>No settings match “<b></b>”.</p></div>`}</div>
    ${groups}<div class="hs-saved" data-lg="bar" role="status" aria-live="polite">${svg('<path d="M5.5 12.5l4.3 4.3L18.5 8"/>')}<b></b></div>${HUB_SCRIPT(token)}`;
}

/**
 * ghost://settings. kit: { page, html, back, token, theme }; ctx: internal.js's ctx (ctx.hub() → deps for hubControls).
 * Actions (token checked by internal.js): set?id=&v= (json=1 answers JSON, else back to the hub).
 */
export function handleHub({ action, url, ctx, kit }) {
  const deps = ctx.hub?.() ?? null;
  const controls = deps ? hubControls(deps) : {};
  if (action === "set") {
    const id = url.searchParams.get("id"), raw = url.searchParams.get("v") ?? "";
    const json = url.searchParams.has("json");
    const c = Object.hasOwn(controls, id) ? controls[id] : null;
    let error = null, value = null, reload = false;
    try {
      if (!c) throw new Error("Unknown setting.");
      if (c.ready && !c.ready()) throw new Error(c.why || "Not available right now.");
      const v = c.options ? raw : raw === "1" || raw === "true";
      if (c.options && !c.options.some(([o]) => o === v)) throw new Error("Not one of the choices.");
      c.set(v);
      value = c.get();
      reload = !!c.reload?.(v); // the change adds or removes rows (a site's typing speed)
    } catch (e) { error = e.message; }
    if (json) return new Response(JSON.stringify(error ? { ok: false, error } : { ok: true, id, value, reload }), { headers: { "content-type": "application/json" } });
    const g = url.searchParams.get("g");
    return kit.back(`ghost://settings${g && GROUPS.some((x) => x.id === g) ? `#${g}` : ""}`);
  }
  if (action) return kit.back("ghost://settings");
  return kit.html(kit.page({ title: "Settings", theme: kit.theme, style: HUB_STYLE, wrapClass: "hub", body: hubBody({ ctx, deps, controls, token: kit.token, theme: kit.theme }) }));
}

/** Every Settings row as plain text, for Ghost-Prime's manual (src/ghost-manual.js): [{ title, desc, group, options }]. */
export function manualRows(d) {
  let controls = {};
  try { controls = hubControls(d); } catch {}
  const out = [];
  for (const g of GROUPS) {
    let head = "";
    for (const row of ROWS[g.id] ?? []) {
      if (row.h) { head = row.h; continue; }
      const where = `${g.title}${head ? ` → ${head}` : ""}`;
      if (row.c) { const c = controls[row.c]; if (c?.title) out.push({ title: c.title, desc: c.desc ?? "", group: where, options: Array.isArray(c.options) ? c.options.map((o) => o[1]).join(" · ") : "" }); }
      else if (row.p) { const p = PAGES[row.p]; if (p || row.title) out.push({ title: row.title ?? p?.title ?? row.p, desc: `${row.desc ?? p?.desc ?? ""} (page ghost://${row.p})`.trim(), group: where }); }
      else if (row.i) out.push({ title: row.i, desc: row.d ?? "", group: where });
    }
  }
  return out;
}
