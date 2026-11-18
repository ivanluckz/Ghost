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
  messages: svg('<path d="M5 5.5h14a1.5 1.5 0 011.5 1.5v8a1.5 1.5 0 01-1.5 1.5h-8l-4.5 3.5v-3.5H5A1.5 1.5 0 013.5 15V7A1.5 1.5 0 015 5.5z"/>'),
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
  routing: { group: "general", title: "Link routing", desc: "Rules for where links from other apps and sites open.", k: "rules open links space panel mini window" },
  downloads: { group: "general", title: "Downloads", desc: "Files you downloaded, and where they're saved.", k: "files folder" },
  wardrobe: { group: "general", title: "Ghost wardrobe", desc: "Dress up the ghost buddy: hats, glasses, things to hold, capes, effects and colours. All free.", k: "ghost buddy wardrobe dress up outfit hat glasses accessories costume skin colour color clothes" }, // electron/ghost-wardrobe.js
  memory: { group: "ai", title: "AI provider & account", desc: "Claude login, API key, other providers and GHOST.md memory.", k: "model claude api key token gemini openai openrouter ollama account login memory ghost.md" },
  "local-ai": { group: "ai", title: "Local AI", desc: "Run models on this computer with Ollama or LM Studio.", k: "ollama lm studio llama offline private local model" },
  skills: { group: "ai", title: "Skills", desc: "Tasks Ghost-Prime knows how to do, and notes on how sites work.", k: "teach record macro site notes" },
  companions: { group: "ai", title: "Companions", desc: "Named specialist agents you can @mention.", k: "agents personas @ specialist" },
  triggers: { group: "ai", title: "Triggers", desc: "When something happens, Ghost-Prime does something.", k: "automation when then rules schedule watch" },
  project: { group: "ai", title: "Process journal", desc: "MYP Personal Project: evidence of your own process on sites you choose (opt-in, this device), tags, citations, export.", k: "personal project pp myp process journal reflection criteria atl sources citation apa mla evidence" },
  habits: { group: "ai", title: "Habit autopilot", desc: "Routines Ghost-Prime noticed (on this device, off by default), offered once as a skill on a schedule.", k: "habits routine repeat autopilot suggest pattern allowlist privacy" },
  studio: { group: "ai", title: "Studio", desc: "A code editor in the browser: open a folder, edit, run a terminal, ask Ghost-Prime about the code.", k: "ide code editor monaco terminal project folder files git programming developer" },
  library: { group: "ai", title: "Library", desc: "Everything the agents made: lists, notes, files and reports.", k: "outputs saved results" },
  // The study knowledge graph (electron/knowledge.js): off by default, its switch and study sites are on ghost://concepts.
  concepts: { group: "ai", title: "Concept map", desc: "Your study knowledge graph: concepts by MYP subject and unit, coloured by mastery. Off until you turn it on; stays on this PC.", k: "study knowledge graph concepts mind map mastery revise revision myp subjects units quiz flashcards private opt in" },
  palace: { group: "ai", title: "Memory palace", desc: "Walk through what you've studied in 3D: a wing per subject, an orb per concept.", k: "memory palace 3d study revise concepts orbs walk" },
  // MYP study tutors (electron/tutor.js): practice and feedback only, never graded coursework.
  exam: { group: "ai", title: "Exam simulator", desc: "Timed MYP-style practice exams from your notes, marked against criteria A–D with an indicative practice band.", k: "exam simulator practice test mock myp ib criteria band invigilator revision" },
  explain: { group: "ai", title: "Explain it back", desc: "Explain a topic out loud; the ghost finds gaps and misconceptions and asks one tough question each round.", k: "explain back voice tutor feynman teach study myp gaps misconceptions" },
  runs: { group: "ai", title: "Run timelines", desc: "Every agent run step by step: scrub it, redo from a step, copy it as a skill.", k: "rewind redo timeline replay steps screenshots history undo" },
  research: { group: "ai", title: "Research", desc: "Deep research reports across many sources.", k: "report sources deep" },
  duels: { group: "ai", title: "Agent duels", desc: "Two agents race on one task with different strategies; a judge picks, with a leaderboard.", k: "duel race judge strategies leaderboard compare" },
  connectors: { group: "ai", title: "Connectors", desc: "MCP servers Ghost-Prime can use as tools.", k: "mcp server tools github notion slack integrations plugins" },
  shadow: { group: "ai", title: "Shadow agent", desc: "Quiet offers to help on the island, its log and accept rate.", k: "shadow suggestions proactive offers chip fill form cheaper checkout summary" },
  permissions: { group: "privacy", title: "Permissions", desc: "What the agent may do on each site: allow, ask or block.", k: "rules allow block ask approvals safety agent" },
  vault: { group: "privacy", title: "Vault", desc: "Saved passwords, filled in when you sign in.", k: "passwords logins autofill import export" },
  lock: { group: "privacy", title: "Lock Ghost-Prime", desc: "Windows Hello or a password before any tab shows: password, when to lock, the greeting, Lock now.", k: "lock screen password pin windows hello face startup idle greeting welcome" },
  history: { group: "browsing", title: "History", desc: "Pages you visited, searchable by what they said. Clear browsing data.", k: "visited clear cookies cache browsing data" },
  bookmarks: { group: "browsing", title: "Bookmarks", desc: "Pages you starred.", k: "favourites favorites star" },
  boosts: { group: "browsing", title: "Boosts", desc: "Your own CSS and scripts for any site.", k: "css js userscript customise site style" },
  userscripts: { group: "browsing", title: "Userscripts", desc: "Tampermonkey-style scripts for sites: install from a link or write your own, see what each may do first.", k: "userscripts user scripts tampermonkey greasemonkey violentmonkey greasy fork user.js gm" }, // electron/userscripts-page.js
  apps: { group: "browsing", title: "Apps", desc: "Small apps the AI made for you, opened as tabs; what each may do (AI, agent, schedules), its limits and log.", k: "mini apps tools make agentic ai agent permissions consent revoke limits" },
  market: { group: "browsing", title: "Marketplace", desc: "Install and share skills, companions, boosts and apps, safety-checked first.", k: "market store share feed install community" },
  extensions: { group: "browsing", title: "Extensions", desc: "Chrome extensions running in your tabs.", k: "chrome web store crx addons plugins" },
  archive: { group: "browsing", title: "Archive", desc: "Tabs Ghost-Prime closed while tidying, with a note on each.", k: "closed tabs clean up restore" },
  notes: { group: "browsing", title: "Notes", desc: "Highlights and notes you made on web pages.", k: "highlights annotations" },
  meetings: { group: "media", title: "Meeting notes", desc: "Notes and action items from calls in a tab.", k: "meet zoom teams transcript call" },
  voice: { group: "media", title: "Voice", desc: "How Ghost-Prime sounds: the natural voice, who speaks, speed, volume and the model.", k: "voice speech tts read aloud natural kokoro windows speaker narrator preview download" },
  "voice-input": { group: "media", title: "Voice input", desc: "Talking to Ghost-Prime: speech-to-text (offline Whisper), push-to-talk anywhere and calls.", k: "speech to text stt whisper transcribe dictation microphone push to talk ptt call conversation talk model download language" },
  messages: { group: "messages", title: "Messages", desc: "Discord, Gmail and Instagram in the island.", k: "discord gmail instagram notifications island reply" },
  drop: { group: "messages", title: "Drop", desc: "Send tabs, text and files to your phone over Wi-Fi.", k: "phone send share qr airdrop" },
  rooms: { group: "messages", title: "Rooms", desc: "Plan together: a shared goal, the agent's run, options, votes and chat.", k: "room shared friend together plan trip vote collaborate" },
  twin: { group: "messages", title: "Digital twin", desc: "Learns how you write, drafts in your voice, routine auto-replies with undo.", k: "digital twin voice style writing auto reply auto-send drafts suggest learn inbox" },
  performance: { group: "performance", title: "Performance", desc: "Hot tabs, and RAM and CPU limits.", k: "ram cpu memory hot tabs task manager limits sleep" },
  negotiations: { group: "ai", title: "Negotiations", desc: "Every negotiation Ghost-Prime ran for you: what was said and how it ended.", k: "negotiator haggle deal price offer refund late checkout" },
  clips: { group: "media", title: "Game clips", desc: "Clips the game sidekick saved (Ctrl+Alt+C), with a quick trim.", k: "sidekick game clip video record highlight gaming" },
  away: { group: "ai", title: "Ghost Mode", desc: "While you're away: your reply rules, people it may answer, away tasks, held replies and the log.", k: "ghost mode away auto reply rules log out of office afk" },
  // Everyday AI (electron/everyday.js): tricks, the together journal and the daily check-in.
  tricks: { group: "ai", title: "Ghost tricks", desc: "Say a phrase, run a routine: grind mode, game time, wind down, code mode, and your own.", k: "tricks trick macro routine phrase hotkey grind mode game time wind down code mode" },
  appearance: { group: "general", title: "Browser colours", desc: "Edit the gradient behind the whole browser, Night and Day, or let it match the tab you're on.", k: "gradient colours colors theme background red black white match tab page tint appearance" }, // electron/browser-colours.js
  "video-wallpaper": { group: "general", title: "Video wallpaper", desc: "A video or GIF from your PC behind the browser: effects, colour pickup, pausing.", k: "video wallpaper live background mp4 webm gif effect shader neon aurora duotone colour accent" }, // electron/video-wallpaper.js
  together: { group: "ai", title: "Together", desc: "Our journal, streaks, the ghost's mood and personality, the daily check-in, and Forget everything.", k: "together journal streak mood personality check-in checkin daily recap week calendar managebac toddle" },
};

export const GROUPS = [
  { id: "general", title: "General", desc: "How Ghost-Prime looks and starts, and how it handles tabs and files." },
  { id: "ai", title: "AI & agent", desc: "Which AI runs Ghost-Prime, and what it knows and can do." },
  { id: "privacy", title: "Privacy & safety", desc: "What leaves this computer and what the agent may do." },
  { id: "browsing", title: "Browsing", desc: "Sites, tools for them, and what you saved." },
  { id: "media", title: "Media & island", desc: "The island in the title bar: timers, gaming mode and meetings." },
  { id: "messages", title: "Messages & phone", desc: "Messages in the island, and sending things to your phone." },
  { id: "performance", title: "Performance", desc: "Keep Ghost-Prime light on RAM and CPU." },
];

// The hub's rows, per group: a page ("p"), a switch or choice ("c"), or a note ("i").
const ROWS = {
  general: [
    { c: "chromebookKeys" }, { c: "chromebookLayout" },
    { h: "Appearance" }, { c: "theme" }, { p: "appearance" }, { c: "followTab" }, { c: "accent" }, { c: "reduceMotion" }, { c: "startupAnimation" }, { c: "sounds" }, { c: "showMeStyle" },
    { p: "video-wallpaper" }, { c: "videoEffect" }, { c: "videoPickup" }, // electron/video-wallpaper.js
    { h: "Ghost buddy" }, { c: "buddyOn" }, { c: "buddySize" }, { c: "buddyPersonality" }, { c: "buddyNudges" }, { c: "buddyCrew" }, { p: "wardrobe" },
    { h: "Tabs & windows" }, { c: "restoreTabs" }, { c: "sidebarOpen" },{ c: "verticalTabs" }, { c: "autoHideChrome" }, { c: "nowPlaying" }, { c: "tidyTabs" }, { c: "miniWindows" }, { p: "spaces" }, { p: "routing" },
    { h: "Address bar & files" }, { c: "searchSuggestions" }, { c: "downloadNames" }, { p: "downloads" },
  ],
  ai: [
    { h: "Which AI" }, { p: "memory" }, { p: "local-ai" }, { c: "localSmall" },
    { h: "How it works" }, { c: "agentMode" }, { c: "planMode" }, { c: "typingSpeed" }, { c: "typingAddSite" }, { cs: "typingSite:" }, { c: "screenMode" }, { c: "showMeInput" }, { c: "ghostRender" }, { c: "visualModel" }, { c: "ghostRenderDebug" }, { c: "voiceAutoSend" }, { c: "appLink" }, { c: "cliServer" }, { c: "mcpServer" }, { p: "permissions" }, { p: "connectors" },
    { h: "Shadow agent" }, { c: "shadowOn" }, { c: "shadowWhere" }, { c: "shadowFreq" }, { c: "shadowSmart" }, { p: "shadow" },
    { h: "Ghost Mode (while you're away)" }, { c: "ghostOn" }, { c: "ghostIdle" }, { c: "ghostLock" }, { c: "ghostCap" }, { c: "ghostVoice" },
    { c: "ghostDiscord" }, { c: "ghostGmail" }, { c: "ghostInstagram" }, { p: "away" },
    { h: "Tricks, moods & check-in" }, { p: "tricks" }, { p: "together" }, { c: "ghostPersonality" }, { c: "checkinOn" }, { c: "checkinVoice" }, // electron/everyday.js
    { h: "Study" }, { p: "concepts" }, { p: "palace" }, // electron/knowledge.js
    { h: "What it knows and makes" }, { p: "skills" }, { p: "companions" }, { p: "triggers" }, { p: "habits" }, { p: "project" }, { p: "studio" }, { p: "library" }, { p: "research" }, { p: "duels" }, { p: "negotiations" }, { p: "runs" }, { c: "rewindShots" },
  ],
  privacy: [
    { p: "permissions" }, { c: "localPrivate" }, { c: "incognitoAgent" }, { c: "adblock" }, { c: "habitsOn" }, { p: "project" },
    { i: "Prompt-injection warnings", d: "Pages can't give Ghost-Prime orders. Once a page tries, risky steps and forms always ask you first, and the approval card says why.", s: "Always on", k: "injection untrusted taint attack hidden instructions" },
    { p: "vault" }, { p: "history", title: "Clear browsing data", desc: "History, cookies and site data, cache and site permissions." },
    // Lock Ghost-Prime (electron/lock.js): rows from its hubControls(), the password and greeting on ghost://lock.
    { h: "Lock Ghost-Prime" }, { p: "lock" }, { c: "lockStartup" }, { c: "lockIdle" }, { c: "lockOnPcLock" }, { c: "lockKeepTasks" }, { c: "lockGreetSpeak" },
  ],
  browsing: [
    { p: "boosts" }, { c: "userscripts" }, { p: "userscripts" }, { p: "apps" }, { p: "market" }, { p: "extensions" }, { c: "darkPages" }, { c: "backdrop" },
    { i: "Peek", d: "Shift+click or long-press a link to preview it in a floating card, with a summary.", s: "Shift+click", k: "preview link card" },
    { i: "Reader & translate", d: "Pages in another language offer to translate; Ctrl+K → Translate this page does it on demand.", s: "Ctrl+K", k: "reader translate language" },
    { p: "history" }, { p: "bookmarks" }, { p: "archive" }, { p: "notes" },
  ],
  media: [
    { h: "The island" },
    { i: "The island",d: "What's playing, the agent's progress, timers and messages, in the title bar. Alt+I opens it.", s: "Alt+I", k: "island media now playing title bar" },
    { i: "Timers & focus sessions", d: "Quick timers and 25-minute focus sessions, from the island or Ctrl+K.", s: "Alt+I", k: "timer pomodoro focus countdown" },
    { i: "Lyrics", d: "Synced lyrics for what's playing, in the island's panel.", s: "In the island", k: "lyrics song music" },
    { c: "msgPop" }, { c: "msgDnd" },
    { h: "Gaming mode" }, { c: "gamingFreeze" }, { c: "gamingPauseTasks" }, { c: "gamingPauseDownloads" }, { c: "gamingMute" }, { c: "gamingOnlyDiscord" }, { c: "gamingHud" }, { c: "gamingAuto" },
    { h: "Game clips" }, { p: "clips" },
    { h: "Calls" }, { p: "meetings" },
    { h: "Voice" }, { c: "voiceEngine" }, { c: "voiceName" }, { c: "voiceSpeed" }, { p: "voice" }, // electron/voice.js
    { c: "sttEngine" }, { c: "sttSize" }, { c: "sttLanguage" }, { c: "pttOn" }, { c: "pttKey" }, { c: "pttGaming" }, { c: "talkSpeak" }, { p: "voice-input" }, // electron/voice-input.js
  ],
  messages: [{ p: "messages" }, { c: "msgEnabled" }, { c: "msgWindows" }, { p: "twin" }, { c: "twinLearn" }, { c: "twinVoice" }, { p: "drop" }, { p: "rooms" }],
  performance: [{ p: "performance" }, { c: "limitsOn" }, { c: "tidyTabs" }, { c: "downloadNames" }, { c: "videoPauseBattery" }],
};

const ACCENTS = [["sage", "Sage Slate"], ["crimson", "Crimson"], ["violet", "Violet"], ["cyan", "Cyan"], ["mint", "Mint"], ["amber", "Amber"], ["rose", "Rose"], ["auto", "Match wallpaper"]];

// The typing speeds as a choice, with a hand-edited value (settings.json) first as "Custom".
function speedOptions(ms) {
  const list = TYPING_CHOICES.map(([v, l]) => [String(v), l]);
  return list.some(([v]) => v === String(ms)) ? list : [[String(ms), `Custom (${wpmLabel(ms)})`], ...list];
}

// A row per site with its own typing speed ("typingSite:<site>"); "Same as everywhere else" removes it.
function typingSiteRows(s, save) {
  return Object.fromEntries(Object.entries(cleanTyping(s.typing).sites).map(([site, ms]) => [`typingSite:${site}`, {
    title: `On ${site}`, desc: "This site's own typing speed.", k: `typing speed site per-site wpm agent ${site}`, reload: (v) => v === "",
    options: [["", "Same as everywhere else (remove)"], ...speedOptions(ms)], get: () => String(cleanTyping(s.typing).sites[site] ?? ""),
    set: (v) => { s.typing = withTypingSpeed(s.typing, site, v === "" ? null : Number(v)); save(); } }]));
}

/**
 * The switches and choices. d (from main.js): { settings, saveSettings, send, setTheme, setAccent, setReduceMotion,
 * setTabLayout, setAdblock, setDarkPages, setBackdrop, setFx, setAppLink, tabNames, gaming, messages(), limits, showme, localAi }.
 * Each: { title, desc, k, get(), set(v), options? (a choice), ready()?, why? (shown when not ready) }.
 */
export function hubControls(d) {
  const s = d.settings;
  const save = () => d.saveSettings();
  const flag = (key, def) => ({ get: () => (s[key] === undefined || s[key] === null ? def : !!s[key]), set: (v) => { s[key] = v; save(); } });
  const game = (key, title, desc) => ({ title, desc, k: "gaming mode game", get: () => !!d.gaming?.options[key], set: (v) => d.gaming?.setOptions({ [key]: v }), ready: () => !!d.gaming });
  const msg = (key, title, desc) => ({ title, desc, k: "messages island discord gmail instagram notification", get: () => !!d.messages?.()?.prefs[key], set: (v) => d.messages?.()?.setPrefs({ [key]: v }), ready: () => !!d.messages?.() });
  const local = (key) => ({ get: () => !!s.localAi?.[key], ready: () => !!d.localAi?.connected(), why: "Connect a local model first (Local AI).",
    set: (v) => { const la = s.localAi ?? {}; d.localAi?.setPrivacy({ small: la.small, private: la.private, [key]: v }); } });
  return {
    ...ghostHubControls(d), // buddyOn, buddySize, buddyPersonality, buddyNudges, buddyCrew (electron/ghost-buddy-settings.js)
    ...(d.ghostMode?.()?.hubControls() ?? {}), // ghostOn, ghostIdle, ghostLock, ghostCap, ghostVoice, ghost<App> (electron/ghost-mode.js)
    ...(d.voice?.()?.hubControls() ?? {}), // voiceEngine, voiceName, voiceSpeed (electron/voice.js)
    ...(d.voiceInput?.()?.hubControls() ?? {}), // sttEngine, sttSize, sttLanguage, pttOn, pttKey, pttGaming, talkSpeak (electron/voice-input.js)
    ...(d.lock?.()?.hubControls() ?? {}), // lockStartup, lockIdle, lockOnPcLock, lockKeepTasks, lockGreetSpeak (electron/lock.js)
    ...(d.everyday?.()?.hubControls() ?? {}), // ghostPersonality, checkinOn, checkinVoice (electron/together.js, checkin.js)
    ...(d.colours?.()?.hubControls() ?? {}), // followTab (electron/browser-colours.js)
    ...(d.videoWall?.()?.hubControls() ?? {}), // videoEffect, videoPickup, videoPauseBattery (electron/video-wallpaper.js)
    ...(d.showme?.hubControls?.() ?? {}), // ghostRender, visualModel, ghostRenderDebug (electron/showme.js: Ghost Render)
    theme: { title: "Theme", desc: "Night or Day, for the browser and its pages.", k: "dark light appearance mode colour", options: [["night", "Night"], ["day", "Day"]],
      get: () => s.theme, set: (v) => d.setTheme(v) },
    accent: { title: "Accent colour", desc: "The colour of buttons, highlights and the ghost.", k: "color colour appearance theme wallpaper", options: ACCENTS,
      get: () => s.accent, set: (v) => d.setAccent(v) },
    reduceMotion: { title: "Reduce motion", desc: "Calmer animations everywhere, whatever the system says.", k: "animation accessibility", ...flag("reduceMotion", false), set: (v) => d.setReduceMotion(v) },
    startupAnimation: { title: "Startup animation", desc: "The ghost's short intro when the browser opens.", k: "intro splash launch", ...flag("startupAnimation", true) },
    sounds: { title: "Sounds", desc: "Quiet UI sounds for sends, approvals and finished tasks.", k: "audio fx", ...flag("sounds", false), set: (v) => d.setFx({ sounds: v }) },
    sidebarOpen: { title: "Open the sidebar at startup", desc: "Off: the window opens with just the page; Ctrl+E or the ghost opens it. Ghost-Prime keeps working while it's closed.", k: "sidebar agent chat start closed",
      get: () => s.sidebarAtStart === "open", set: (v) => { s.sidebarAtStart = v ? "open" : "closed"; save(); } },
    restoreTabs: { title: "Restore tabs on startup", desc: "Reopen last session's tabs when the browser starts.", k: "session startup reopen", ...flag("restoreTabs", true) },
    searchSuggestions: { title: "Search suggestions", desc: "Suggestions from your search engine as you type in the address bar.", k: "omnibox address bar autocomplete", ...flag("searchSuggestions", true) },
    autoHideChrome: { title: "Auto-hide the bars and sidebar", desc: "The address bar, the tab panel and the sidebar slide away and the page keeps the whole window; point at an edge and that part slides in over the page. Ctrl+Shift+F or the pin in the address bar shows all. On by default with vertical tabs.", k: "auto hide autohide bars toolbar address sidebar tabs compact minimal fullscreen edge hover",
      get: () => s.autoHideChrome ?? !!s.verticalTabs, set: (v) => { s.autoHideChrome = !!v; save(); d.send?.("ui:autohide", !!v); } },
    nowPlaying: { title: "Now playing", desc: "A small player floats over the page, bottom left, while music plays: on Spotify only, any tab, or the old island in the title bar.", k: "media island now playing spotify music player floating",
      options: [["spotify", "Spotify only"], ["any", "Any tab playing"], ["island", "Title-bar island"], ["off", "Off"]], get: () => (["spotify", "any", "island", "off"].includes(s.nowPlaying) ? s.nowPlaying : "spotify"),
      set: (v) => { s.nowPlaying = v; save(); d.send?.("ui:np-float", v !== "island"); d.nowPlaying?.update?.(); } },
    verticalTabs: { title: "Vertical tabs", desc: "Tabs in a column on the left instead of along the top. Ctrl+Shift+,", k: "sidebar tab layout", ...flag("verticalTabs", false), set: (v) => d.setTabLayout({ verticalTabs: v }) },
    tidyTabs: { title: "Tidy tab names", desc: "Short, clear names for long tab titles. Sends tab titles to your AI.", k: "short ai titles rename arc tab names", ...flag("tidyTabs", false),
      set: (v) => (d.tabNames ? d.tabNames.set(v) : (s.tidyTabs = v, save())) },
    miniWindows: { title: "Mini windows", desc: "Links from other apps open in a small floating window instead of a tab.", k: "popup floating external links", ...flag("miniWindows", true) },
    downloadNames: { title: "Descriptive download names", desc: "Rename downloads like “invoice-acme-march.pdf” instead of “file(3).pdf”.", k: "rename files filename downloads", ...flag("downloadNames", true) },
    shadowOn: { title: "Shadow agent", desc: "Offers help in a chip beside the island (fill a form, a cheaper tab, a failed checkout). Never acts by itself.", k: "shadow suggestions proactive offers chip",
      get: () => s.shadow?.on !== false, set: (v) => { s.shadow = { ...(s.shadow ?? {}), on: v }; save(); } },
    // Where Shadow's offers show (electron/ghost-suggest.js) and how often (its hourly cap).
    shadowWhere: { title: "Where suggestions show", desc: "On the ghost buddy (it peeks with a bubble and one-tap buttons), beside the island, or both. With the ghost off or hidden they show on the island.", k: "shadow suggestions ghost buddy bubble island chip where",
      options: [["ghost", "On the ghost"], ["island", "Island"], ["both", "Both"]], get: () => (["ghost", "island", "both"].includes(s.shadow?.where) ? s.shadow.where : "ghost"), set: (v) => { s.shadow = { ...(s.shadow ?? {}), where: v }; save(); } },
    shadowFreq: { title: "How often", desc: "At most this many offers an hour (one per page, none in gaming mode or quiet hours).", k: "shadow suggestions frequency often hourly limit",
      options: [["2", "Rarely (2 an hour)"], ["4", "Normal (4)"], ["8", "Often (8)"]], get: () => { const n = Number(s.shadow?.perHour ?? 4); return n <= 2 ? "2" : n <= 5 ? "4" : "8"; }, set: (v) => { s.shadow = { ...(s.shadow ?? {}), perHour: Number(v) }; save(); } },
    shadowSmart: { title: "Smart suggestions", desc: "The local model checks and words each offer, with some page text. Nothing goes to a cloud AI.", k: "shadow suggestions local model smart",
      get: () => !!s.shadow?.smart, set: (v) => { s.shadow = { ...(s.shadow ?? {}), smart: v }; save(); }, ready: () => !!d.localAi?.connected(), why: "Connect a local model first (Local AI)." },
    localSmall: { title: "Local model for small features", desc: "Summaries, link peeks, tab names and translations run on your local model.", k: "ollama local private offline", ...local("small") },
    // PLAN / AUTO / FULL (electron/agent-mode.js); Shift+Tab in the composer cycles it.
    agentMode: { title: "Agent mode", desc: "Plan only looks and answers with a plan. Auto asks before risky steps (buying, sending, posting, deleting). Full auto approves everything by itself (each one is listed in the sidebar); only blocked sites stay blocked. Shift+Tab in the sidebar switches.", k: "agent mode plan auto full approve ask risky autonomous yolo shift tab",
      options: [["plan", "Plan (only looks)"], ["auto", "Auto (asks first)"], ["full", "Full (doesn't ask)"]],
      get: () => (["plan", "auto", "full"].includes(s.agentMode) ? s.agentMode : "auto"), set: (v) => { s.agentMode = v; save(); d.send?.("agent:mode", v); } },
    chromebookKeys: { title: "Chromebook top-row keys", desc: "Back, Forward, Refresh, Fullscreen and Overview do what their icons say, also when ChromeOS sends them as F1–F5; the brightness and volume keys are left to ChromeOS. Auto: on when this is a Chromebook.", k: "chromebook keyboard top row function f1 f2 f3 f4 f5 keys back refresh fullscreen overview chromeos",
      options: [["auto", "Auto"], ["on", "On"], ["off", "Off"]], get: () => (["auto", "on", "off"].includes(s.chromebookKeys) ? s.chromebookKeys : "auto"), set: (v) => { s.chromebookKeys = v; save(); } },
    chromebookLayout: { title: "Chromebook top row", desc: "Which keyboard you have. Newer: Back, Refresh, Fullscreen, Overview, Screenshot. Older (with a Forward key): Back, Forward, Refresh, Fullscreen, Overview.", k: "chromebook keyboard layout top row forward fullscreen screenshot",
      options: [["newer", "Back · Refresh · Fullscreen · Overview · Screenshot"], ["older", "Back · Forward · Refresh · Fullscreen · Overview"]], get: () => (s.chromebookLayout === "older" ? "older" : "newer"), set: (v) => { s.chromebookLayout = v; save(); } },
    planMode: { title: "Plan preview", desc: "Show Ghost-Prime's plan as an editable card before it runs a task.", k: "plan steps preview approve", options: [["always", "Always"], ["auto", "Long tasks only"], ["never", "Never"]],
      get: () => (["always", "auto", "never"].includes(s.planMode) ? s.planMode : "auto"), set: (v) => { s.planMode = v; save(); d.send?.("plan:mode", v); } },
    // The default for every site, then a picker that gives a site its own speed (a row per site below it).
    typingSpeed: { title: "Agent typing speed", desc: "How fast the agent types into fields, on every site without its own speed.", k: "typing type speed wpm words per minute keystroke slow fast agent",
      options: speedOptions(cleanTyping(s.typing).ms),
      get: () => String(cleanTyping(s.typing).ms), set: (v) => { s.typing = withTypingSpeed(s.typing, null, Number(v)); save(); } },
    typingAddSite: { title: "Give a site its own speed", desc: "Pick one of your open or most visited sites, then set its speed in the row that appears.", k: "typing speed site per-site wpm agent",
      options: [["", "Choose a site…"], ...(d.typingSuggestions?.() ?? []).map((site) => [site, site])], get: () => "", reload: (v) => !!v,
      set: (v) => { if (!v) return; s.typing = withTypingSpeed(s.typing, v, cleanTyping(s.typing).ms); save(); } },
    ...typingSiteRows(s, save),
    screenMode: { title: "Show me on the whole screen", desc: "A global hotkey asks about anything on your screen, in any app.", k: "screen mode hotkey global show me desktop alt+s", ...flag("screenMode", true),
      set: (v) => (d.showme?.setScreenMode ? d.showme.setScreenMode(v) : (s.screenMode = v, save())) },
    rewindShots: { title: "Screenshots in run timelines", desc: "A small screenshot after each step that changes the page, kept on this computer (ghost://runs).", k: "rewind redo timeline screenshots runs privacy", ...flag("rewindShots", true) },
    voiceAutoSend: { title: "Send voice prompts automatically", desc: "A dictated prompt sends when you stop talking, without Enter.", k: "voice dictation microphone speech", ...flag("voiceAutoSend", false), set: (v) => d.setFx({ voiceAutoSend: v }) },
    appLink: { title: "Let the Ghost-Prime PC app use this browser", desc: "The desktop app can work in your tabs.", k: "pc app link desktop ghost link", ...flag("appLink", false), set: (v) => d.setAppLink?.(v) },
    incognitoAgent: { title: "Ghost-Prime in incognito windows", desc: "The sidebar agent works in incognito windows with your usual AI sign-in, but no memory, chats or skills, and nothing it learns there is kept.", k: "incognito private agent ai sidebar memory claude token", ...flag("incognitoAgent", true) },
    cliServer: { title: "Let the ghost CLI use this browser", desc: "The ghost command in a terminal can ask the agent, open folders and files in Studio, and open tabs, through a private socket only you can use. Risky steps still ask you first.", k: "cli terminal ghost command studio socket ask attach", ...flag("cliServer", true), set: (v) => d.setCli?.(v) },
    mcpServer: { title: "Let Claude control this browser", desc: "Starts a local MCP server (this computer only, with a token) so Claude Code or Claude Desktop can see and drive your tabs. Risky steps still ask you first. Connect with Ctrl+K → \"Copy the Claude Code command\".", k: "claude mcp control browser server code desktop connect ai agent", ...flag("mcpServer", false), set: (v) => d.setMcp?.(v) },
    localPrivate: { title: "Private mode", desc: "Never send page content to the cloud: everything, including the agent, runs on the local model.", k: "private local ai offline ollama cloud privacy", ...local("private") },
    adblock: { title: "Block ads & trackers", desc: "Blocks ads and trackers on every site; allow a site from its address bar shield.", k: "adblock privacy tracking", ...flag("adblock", true), set: (v) => d.setAdblock(v) },
    darkPages: { title: "Dark mode for websites", desc: "Sites with a dark mode use it on Night, or force dark everywhere.", k: "dark reader night sites", options: [["match", "Match theme"], ["force", "Force dark"], ["off", "Off"]],
      get: () => s.darkPages, set: (v) => d.setDarkPages(v) },
    backdrop: { title: "Ghost backdrop", desc: "Our gradient behind websites with transparent backgrounds.", k: "background gradient wallpaper sites", ...flag("backdrop", false), set: (v) => d.setBackdrop(v) },
    // Userscripts (electron/userscripts-page.js): read as each page loads, so turning them off takes effect from the next load.
    userscripts: { title: "Userscripts", desc: "Run scripts you install on sites, like Tampermonkey. Off by default; turning it off stops them from the next page load.",
      k: "userscripts user scripts tampermonkey greasemonkey violentmonkey user.js", ...flag("userscripts", false) },
    msgPop: msg("pop", "Pop the island for new messages", "Shows who and what for a few seconds, then goes back."),
    msgDnd: msg("dnd", "Do not disturb", "Collect messages quietly. Keywords still get through."),
    msgEnabled: msg("enabled", "Show messages in the island", "New Discord, Gmail and Instagram messages from your open tabs."),
    msgWindows: msg("windows", "Windows notifications", "Also show a Windows notification for new messages."),
    // The digital twin (electron/twin.js): opt-in learning, and drafts in your voice.
    twinLearn: { title: "Learn how I write", desc: "On this computer, from replies you send. Off until you turn it on.", k: "digital twin learn style voice writing",
      get: () => !!d.twin?.()?.prefs().learn, set: (v) => d.twin?.()?.setPrefs({ learn: v }), ready: () => !!d.twin?.() },
    twinVoice: { title: "Drafts in my voice", desc: "Suggest in the island writes like you, with a confidence score.", k: "digital twin voice suggest drafts",
      get: () => !!d.twin?.()?.prefs().voice, set: (v) => d.twin?.()?.setPrefs({ voice: v }), ready: () => !!d.twin?.() },
    gamingFreeze: game("freezeTabs", "Freeze background tabs", "In gaming mode, background tabs stop using CPU while you play."),
    gamingPauseTasks: game("pauseTasks", "Hold background tasks", "Scheduled tasks and watchers wait until you're done playing."),
    gamingPauseDownloads: game("pauseDownloads", "Pause downloads", "Downloads pause so the game gets the bandwidth."),
    gamingMute: game("muteOthers", "Mute other tabs", "Only the game's tab makes sound."),
    gamingOnlyDiscord: game("onlyDiscord", "Only Discord in the island", "Other messages wait quietly while you play."),
    gamingHud: game("hud", "FPS and CPU readout", "A small readout in the island while you play."),
    gamingAuto: { title: "Gaming mode on game sites", desc: "Sites where you chose “always” turn gaming mode on by themselves. Turn off to forget them.", k: "gaming auto game sites always",
      get: () => (d.gaming?.options.autoSites.length ?? 0) > 0, ready: () => (d.gaming?.options.autoSites.length ?? 0) > 0, why: "Visit a game site and choose “Always” to add one.",
      state: () => { const n = d.gaming?.options.autoSites.length ?? 0; return n ? `${n} site${n === 1 ? "" : "s"}` : ""; },
      set: (v) => { if (!v) d.gaming?.setOptions({ autoSites: [] }); } },
    habitsOn: { title: "Habit autopilot", desc: "Notice routines on this device (which sites, when; actions only on allowed sites) and offer once to automate them. Raw events go after 30 days.",
      k: "habits routine autopilot privacy logging", ...flag("habitsOn", false), set: (v) => (d.habits?.setOn ? d.habits.setOn(v) : (s.habitsOn = v, save())) },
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
    case "archive": return n(q(() => c.tabArchive.items.length), "tab");
    case "notes": return n(q(() => c.highlights.items.length), "highlight");
    case "memory": return q(() => d?.modelLabel?.()) ?? "";
    case "local-ai": return d?.localAi ? (q(() => d.localAi.connected()) ? "Connected" : "Not connected") : "";
    case "messages": return q(() => (c.messages?.()?.prefs.enabled ? "On" : "Off")) ?? "";
    default: return n(x[id], ...({ boosts: ["boost"], userscripts: ["script"], apps: ["app"], spaces: ["space"], routing: ["rule"], triggers: ["trigger"], companions: ["companion"],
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
  const side = `<aside class="gp-side" aria-label="Settings">
    <a class="gp-brand${onHub ? " on" : ""}" href="ghost://settings">${MARK}<span>Settings</span></a>
    <form class="gp-side-search" action="ghost://settings" role="search">${HUB_ICON.search}<input id="gp-side-q" name="find"placeholder="Search settings" autocomplete="off" spellcheck="false" aria-label="Search settings"${onHub ? " autofocus" : ""}><kbd class="gp-kbd">/</kbd></form>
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
    const none = document.querySelector(".gp-side-none"); if (none) none.hidden = !words.length || any;
    if (window.gpHubFilter) window.gpHubFilter(words, hit);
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

export const CHROME_STYLE = `
  .gp-shell { position: relative; z-index: 1; display: grid; grid-template-columns: 252px minmax(0, 1fr); min-height: 100vh; }
  .gp-side { position: sticky; top: 0; height: 100vh; box-sizing: border-box; overflow-y: auto; scrollbar-width: thin; padding: 22px 12px 28px 16px;
    display: flex; flex-direction: column; gap: 14px; background: linear-gradient(180deg, var(--gp-glass-1), transparent 85%);
    -webkit-backdrop-filter: blur(var(--gp-blur-2)) saturate(var(--gp-sat)); backdrop-filter: blur(var(--gp-blur-2)) saturate(var(--gp-sat)); box-shadow: inset -1px 0 0 var(--gp-line-1); }
  .gp-brand { display: flex; align-items: center; gap: 10px; padding: 2px 8px 4px; color: var(--gp-text-1); text-decoration: none; font: italic 600 23px/1 var(--gp-display); letter-spacing: -.01em; }
  .gp-brand .gp-mark { width: 24px; height: 24px; }
  .gp-brand:hover span { color: var(--gp-accent-ink); }
  .gp-side-search { flex: none; height: 36px; display: flex; align-items: center; gap: 8px; padding: 0 8px 0 11px; border-radius: 11px; color: var(--gp-text-3);
    background: var(--gp-glass-1); box-shadow: inset 0 1px 0 var(--gp-spec), inset 0 0 0 1px var(--gp-line-2); transition: box-shadow var(--gp-d-2); }
  .gp-side-search .gp-i { width: 15px; height: 15px; }
  .gp-side-search:focus-within { box-shadow: inset 0 0 0 1px var(--gp-line-accent), 0 0 0 3px var(--gp-accent-tint); }
  .gp-side-search input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: 0; background: transparent; color: var(--gp-text-1); font: 400 13px var(--gp-ui); }
  .gp-side-search input:focus, .gp-side-search input:focus-visible { outline: none; box-shadow: none; }
  .gp-side { scrollbar-color: var(--gp-line-2) transparent; }
  .gp-side::-webkit-scrollbar { width: 6px; } .gp-side::-webkit-scrollbar-thumb { border-radius: 3px; background: var(--gp-line-2); } .gp-side::-webkit-scrollbar-track { background: transparent; }
  .gp-side-search input::placeholder { color: var(--gp-text-3); }
  .gp-side-search:focus-within .gp-kbd { opacity: 0; }
  .gp-side-nav { display: flex; flex-direction: column; gap: 10px; margin: 0; }
  .gp-side-group { display: flex; flex-direction: column; gap: 1px; }
  .gp-side-group[hidden], .gp-side-group a[hidden] { display: none !important; }
  .gp-side-group a { text-decoration: none; }
  .gp-side-group a.gh { display: flex; align-items: center; gap: 9px; padding: 6px 8px; border-radius: 9px; font: 600 10.5px/1 var(--gp-ui); letter-spacing: .1em; text-transform: uppercase; color: var(--gp-text-3); }
  .gp-side-group a.gh .gp-i { width: 15px; height: 15px; color: var(--gp-text-3); transition: color var(--gp-d-2); }
  .gp-side-group a.gh:hover, .gp-side-group a.gh.in { color: var(--gp-text-1); }
  .gp-side-group a.gh:hover .gp-i, .gp-side-group a.gh.in .gp-i { color: var(--gp-accent-ink); }
  .gp-side-group a.it { position: relative; display: block; padding: 6px 10px 6px 32px; border-radius: 9px; font: 500 13px/1.25 var(--gp-ui); color: var(--gp-text-2); transition: background var(--gp-d-2), color var(--gp-d-2); }
  .gp-side-group a.it:hover { background: var(--gp-hover); color: var(--gp-text-1); }
  .gp-side-group a.it.on { color: var(--gp-text-1); background: var(--gp-accent-tint); box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
  .gp-side-group a.it.on::before { content: ""; position: absolute; left: 15px; top: 50%; width: 5px; height: 5px; margin-top: -2.5px; border-radius: 50%; background: var(--gp-accent); box-shadow: 0 0 8px var(--gp-accent); }
  .gp-side-none { margin: 4px 10px; font-size: 12px; color: var(--gp-text-3); }
  .gp-crumb { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; margin: 0 0 22px; font: 500 12px/1 var(--gp-ui); color: var(--gp-text-3); }
  .gp-crumb a { display: inline-flex; align-items: center; gap: 4px; padding: 6px 9px; border-radius: 8px; color: var(--gp-text-2); text-decoration: none; transition: background var(--gp-d-2), color var(--gp-d-2); }
  .gp-crumb a:hover { background: var(--gp-hover); color: var(--gp-text-1); }
  .gp-crumb a.back { padding-left: 5px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .gp-crumb a .gp-i { width: 14px; height: 14px; }
  .gp-crumb i { font-style: normal; opacity: .5; }
  .gp-crumb span { color: var(--gp-text-1); padding: 6px 2px; }
  @media (max-width: 880px) {
    .gp-shell { display: block; }
    .gp-side { position: relative; height: auto; overflow: visible; padding: 14px 16px 12px; gap: 10px; box-shadow: inset 0 -1px 0 var(--gp-line-1); }
    .gp-side-nav { flex-direction: row; flex-wrap: wrap; gap: 4px; }
    .gp-side-group a.it { display: none; }
    .gp-side-group a.gh { padding: 8px 10px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); }
    .gp-side-group a.it:not([hidden]) { display: none; }
  }
  @media print { .gp-side, .gp-crumb { display: none !important; } .gp-shell { display: block; } }`;

// ---------- The hub ----------

const HUB_STYLE = `
  .wrap.hub { max-width: 900px; }
  .hs-group { scroll-margin-top: 24px; margin: 0 0 30px; }
  .hs-group[hidden], .hs-row[hidden] { display: none; }
  .hs-head { display: flex; align-items: center; gap: 12px; margin: 0 0 10px; padding: 0 4px; }
  .hs-ic { flex: none; width: 34px; height: 34px; display: grid; place-items: center; border-radius: 11px; color: var(--gp-accent-ink);
    background: var(--gp-accent-tint); box-shadow: inset 0 1px 0 var(--gp-spec), inset 0 0 0 1px var(--gp-line-accent); }
  .hs-ic .gp-i { width: 18px; height: 18px; }
  .hs-head h2 { margin: 0; font: 600 16px/1.2 var(--gp-ui); letter-spacing: -.005em; }
  .hs-head p { margin: 3px 0 0; font-size: 12.5px; color: var(--gp-text-3); }
  .hs-card { padding: 4px; margin: 0; }
  .hs-row { display: flex; align-items: center; gap: 16px; min-height: 58px; padding: 9px 12px 9px 16px; border-radius: 13px; color: inherit; text-decoration: none; box-sizing: border-box; }
  .hs-row + .hs-row { box-shadow: inset 0 1px 0 var(--gp-line-1); }
  .hs-row + .hs-row:hover, .hs-row:hover { box-shadow: none; }
  a.hs-row:hover, .hs-row.c:hover { background: var(--gp-hover); }
  .hs-txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
  .hs-txt b { font: 500 13.5px/1.3 var(--gp-ui); color: var(--gp-text-1); }
  .hs-txt small { font-size: 12px; line-height: 1.45; color: var(--gp-text-3); }
  .hs-txt small.why { color: var(--gp-text-2); }
  a.hs-row:hover .hs-txt b { color: var(--gp-accent-ink); }
  .hs-ctl { flex: none; display: flex; align-items: center; gap: 10px; }
  .hs-st { font: 500 11.5px/1 var(--gp-mono); color: var(--gp-text-3); padding: 5px 8px; border-radius: 7px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); white-space: nowrap; max-width: 220px; overflow: hidden; text-overflow: ellipsis; }
  .hs-st:empty { display: none; }
  .hs-go { color: var(--gp-text-3); transition: transform var(--gp-d-2) var(--gp-ease-out), color var(--gp-d-2); }
  a.hs-row:hover .hs-go { color: var(--gp-accent-ink); transform: translateX(2px); }
  .hs-go .gp-i { width: 16px; height: 16px; }
  .hs-sw { position: relative; flex: none; width: 42px; height: 24px; border-radius: 12px; cursor: pointer; display: block;
    background: var(--gp-glass-2); box-shadow: inset 0 1px 2px rgba(0,0,0,.3), inset 0 0 0 1px var(--gp-line-2); transition: background var(--gp-d-3) var(--gp-ease-out), box-shadow var(--gp-d-3); }
  .hs-sw:not([aria-checked="true"]) { background: color-mix(in srgb, var(--gp-text-3) 30%, transparent); }
  .hs-sub { margin: 0; padding: 14px 16px 6px; font: 600 10.5px/1 var(--gp-ui); letter-spacing: .1em; text-transform: uppercase; color: var(--gp-text-3); }
  .hs-sub[hidden] { display: none; }
  .hs-sub + .hs-row { box-shadow: none; }
  .hs-sw i { position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff;
    box-shadow: 0 1px 3px rgba(0,0,0,.35); transition: transform var(--gp-d-3) var(--gp-ease-out), background var(--gp-d-3); }
  .hs-sw[aria-checked="true"] { background: var(--gp-ember-grad); box-shadow: inset 0 1px 0 rgba(255,255,255,.25), 0 0 14px color-mix(in srgb, var(--gp-accent) 45%, transparent); }
  .hs-sw[aria-checked="true"] i { transform: translateX(18px); background: #fff; }
  .hs-sw[aria-disabled="true"] { opacity: .45; cursor: not-allowed; }
  .hs-sw:focus-visible, .hs-sel:focus-visible { outline: 2px solid var(--gp-accent); outline-offset: 2px; }
  .hs-sel { height: 32px; padding: 0 30px 0 12px; border: 0; border-radius: 10px; color: var(--gp-text-1); font: 500 12.5px var(--gp-ui); cursor: pointer; appearance: none;
    background: var(--gp-glass-1) url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='%23999' stroke-width='2' stroke-linecap='round'%3E%3Cpath d='M7 10l5 5 5-5'/%3E%3C/svg%3E") no-repeat right 9px center / 14px;
    box-shadow: inset 0 0 0 1px var(--gp-line-2); }
  .hs-sel option { color: #111; }
  .hs-saved { position: fixed; left: 50%; bottom: 24px; z-index: 5; transform: translate(-50%, 20px); opacity: 0; pointer-events: none; padding: 9px 14px; border-radius: 11px;
    font: 500 12.5px/1 var(--gp-ui); color: var(--gp-text-1); background: var(--gp-sheen), var(--gp-glass-3, var(--gp-glass-2)); box-shadow: inset 0 1px 0 var(--gp-spec), inset 0 0 0 1px var(--gp-line-2), var(--gp-shadow-2);
    -webkit-backdrop-filter: blur(var(--gp-blur-2)); backdrop-filter: blur(var(--gp-blur-2)); transition: opacity var(--gp-d-3), transform var(--gp-d-3) var(--gp-ease-out); }
  .hs-saved.on { opacity: 1; transform: translate(-50%, 0); }
  .hs-none[hidden] { display: none; }
  @media (max-width: 560px) { .hs-row { flex-wrap: wrap; } .hs-st { display: none; } }`;

const HUB_SCRIPT = (token) => `<script>(() => {
  const T = ${JSON.stringify(token)};
  const toast = document.querySelector(".hs-saved"); let tt;
  const say = (t) => { toast.textContent = t; toast.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => toast.classList.remove("on"), 1600); };
  async function set(id, v) {
    const r = await fetch("ghost://settings/set?json=1&id=" + encodeURIComponent(id) + "&v=" + encodeURIComponent(v) + "&t=" + T).then((r) => r.json()).catch(() => null);
    if (!r?.ok) { say(r?.error || "Couldn't change that."); return null; }
    if (r.reload) { location.reload(); return r; }
    document.querySelectorAll('[data-id="' + id + '"]').forEach((el) => {
      if (el.classList.contains("hs-sw")) el.setAttribute("aria-checked", String(!!r.value)); else el.value = r.value;
    });
    say("Saved");
    return r;
  }
  document.addEventListener("click", (e) => {
    const sw = e.target.closest(".hs-sw"); if (!sw) return;
    e.preventDefault();
    if (sw.getAttribute("aria-disabled") === "true") { if (sw.dataset.setup) location.href = sw.dataset.setup; return; }
    set(sw.dataset.id, sw.getAttribute("aria-checked") === "true" ? "0" : "1");
  });
  document.addEventListener("keydown", (e) => { const sw = e.target.closest?.(".hs-sw"); if (sw && e.key === " ") { e.preventDefault(); sw.click(); } });
  document.addEventListener("change", (e) => { const s = e.target.closest(".hs-sel"); if (s) set(s.dataset.id, s.value); });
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
  };
  // The sidebar's group heading for the section in view.
  const heads = new Map([...document.querySelectorAll(".gp-side-group")].map((g) => [g.dataset.g, g.querySelector(".gh")]));
  const io = new IntersectionObserver((es) => es.forEach((en) => { if (en.isIntersecting) heads.forEach((h, id) => h.classList.toggle("in", id === en.target.id)); }), { rootMargin: "-20% 0px -70% 0px" });
  document.querySelectorAll(".hs-group").forEach((g) => io.observe(g));
})();</script>`;

function controlHtml(id, c, token, group) {
  const ready = c.ready ? !!c.ready() : true;
  const state = c.state?.() ?? "";
  let ctl;
  if (c.options) {
    const cur = c.get();
    ctl = `<select class="hs-sel" data-id="${id}" aria-label="${esc(c.title)}"${ready ? "" : " disabled"}>${c.options.map(([v, l]) => `<option value="${esc(v)}"${v === cur ? " selected" : ""}>${esc(l)}</option>`).join("")}</select>`;
  } else {
    const on = !!c.get();
    // Not ready with a setup page (c.setupPage): the switch and its note lead there instead.
    const setup = !ready && c.setupPage ? ` data-setup="ghost://${esc(c.setupPage)}"` : "";
    ctl = `<a class="hs-sw" role="switch" tabindex="0" data-id="${id}" aria-checked="${on}" aria-label="${esc(c.title)}"${ready ? ` href="ghost://settings/set?id=${id}&v=${on ? 0 : 1}&g=${group}&t=${token}"` : ` aria-disabled="true"${setup}`}><i></i></a>`;
  }
  return `<div class="hs-row c" data-k="${esc(`${c.title} ${c.desc} ${c.k ?? ""}`.toLowerCase())}">
    <div class="hs-txt"><b>${esc(c.title)}</b><small>${esc(c.desc)}</small>${!ready && c.why ? (c.setupPage ? `<small class="why"><a href="ghost://${esc(c.setupPage)}">${esc(c.why)}</a></small>` : `<small class="why">${esc(c.why)}</small>`) : ""}</div>
    <div class="hs-ctl"><span class="hs-st">${esc(state)}</span>${ctl}</div></div>`;
}

function hubBody({ ctx, deps, controls, token }) {
  const groups = GROUPS.map((g) => {
    const rows = ROWS[g.id].map((r) => {
      if (r.h) return `<p class="hs-sub">${esc(r.h)}</p>`;
      if (r.c)return controls[r.c] ? controlHtml(r.c, controls[r.c], token, g.id) : "";
      if (r.cs) return Object.keys(controls).filter((id) => id.startsWith(r.cs)).map((id) => controlHtml(id, controls[id], token, g.id)).join(""); // rows that come and go (typingSite:…)
      if (r.i) return `<div class="hs-row" data-k="${esc(`${r.i} ${r.d} ${r.k ?? ""}`.toLowerCase())}"><div class="hs-txt"><b>${esc(r.i)}</b><small>${esc(r.d)}</small></div><div class="hs-ctl"><span class="hs-st">${esc(r.s ?? "")}</span></div></div>`;
      const p = PAGES[r.p];
      const title = r.title ?? p.title, desc = r.desc ?? p.desc;
      return `<a class="hs-row p" href="ghost://${r.p}" data-k="${esc(`${title} ${desc} ${p.k} ${p.title}`.toLowerCase())}">
        <div class="hs-txt"><b>${esc(title)}</b><small>${esc(desc)}</small></div>
        <div class="hs-ctl"><span class="hs-st">${esc(pageState(r.p, ctx, deps))}</span><span class="hs-go">${HUB_ICON.chev}</span></div></a>`;
    }).join("");
    return `<section class="hs-group" id="${g.id}" aria-labelledby="h-${g.id}"><header class="hs-head"><span class="hs-ic">${HUB_ICON[g.id]}</span>
      <div><h2 id="h-${g.id}">${esc(g.title)}</h2><p>${esc(g.desc)}</p></div></header><div class="card hs-card">${rows}</div></section>`;
  }).join("");
  return `<h1>Settings<span>.</span></h1>
    <p class="lede">Everything Ghost-Prime can do, in one place. Flip a switch here, or open a page for the details. Press <kbd class="gp-kbd">/</kbd> to search.</p>
    <div class="card hs-none" hidden>${`<div class="empty"><p>No settings match “<b></b>”.</p></div>`}</div>
    ${groups}<div class="hs-saved" role="status" aria-live="polite"></div>${HUB_SCRIPT(token)}`;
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
  return kit.html(kit.page({ title: "Settings", theme: kit.theme, style: HUB_STYLE, wrapClass: "hub", body: hubBody({ ctx, deps, controls, token: kit.token }) }));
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
