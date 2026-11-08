// Shared mutable state of the main process (moved out of main.js so the code that uses it can live in
// other files). Everything that used to be a module-level `let` in main.js is a property of S now:
// read it as S.tabs, assign it as S.tabs = new TabManager(...). Set up by main.js at startup.
export const S = {
  wardrobe: null,
  knowledge: null,
  tutor: null,
  ghostBuddy: null,
  ghostChat: null,
  slash: null,
  ghostCrew: null,
  ghostPet: null,
  lock: null,
  videoWall: null, // video wallpapers (electron/video-wallpaper.js)
  everyday: null,
  win: undefined,
  tabs: undefined,
  store: undefined,
  downloads: undefined,
  suggest: undefined,
  account: undefined,
  memory: undefined,
  chats: undefined,
  vault: undefined,
  link: undefined,
  adblock: undefined,
  media: undefined,
  browser: undefined,
  sidebarTools: undefined, // the sidebar agent's browser tools ({ server, toolNames, tools, newTask }), from createBrowserServer
  siteNotes: undefined, // memory for each site, taught skills, teach by showing
  skills: undefined, // memory for each site, taught skills, teach by showing
  recorder: undefined, // memory for each site, taught skills, teach by showing
  jobs: undefined, // background agents, scheduled tasks, page watchers
  schedules: undefined, // background agents, scheduled tasks, page watchers
  watchers: undefined, // background agents, scheduled tasks, page watchers
  triggers: undefined, // "when X happens, do Y" (electron/triggers-ui.js; triggers.triggers is the engine)
  habits: null, // Habit autopilot: routines noticed on-device, offered once (electron/habits.js)
  project: null, // Personal Project process journal: opt-in evidence log on allowed sites (electron/project.js)
  companions: null, // named specialist agents: "@Iris …" (electron/companions.js)
  builds: null, // the ghost designs companions and proposes connectors; suggests a companion after 3 alike requests (electron/ghost-builds.js)
  negotiator: null, // "Negotiate <goal>": drafted messages within a walk-away limit (electron/negotiator.js)
  ghostMode: null, // Ghost Mode: away tasks and rule-bound auto-replies, ghost://away (electron/ghost-mode.js)
  voice: null, // the app's voice: speak IPC, ghost://voice, "Change voice…" (electron/voice.js)
  voiceInput: null, // speech-to-text, push-to-talk, conversation mode, ghost://voice-input (electron/voice-input.js)
  research: null, // deep research reports on ghost://research (electron/research.js)
  duels: null, // agent duels on ghost://duels (electron/duels.js)
  plans: undefined, // plan preview & progress (electron/plans.js)
  historyIndex: undefined, // history by meaning, tab cleanup, highlights & notes, the in-page tools
  tabArchive: undefined, // history by meaning, tab cleanup, highlights & notes, the in-page tools
  highlights: undefined, // history by meaning, tab cleanup, highlights & notes, the in-page tools
  pageTools: undefined, // history by meaning, tab cleanup, highlights & notes, the in-page tools
  boosts: undefined, // per-site CSS/JS (electron/boosts.js) and apps the AI makes (electron/mini-apps.js)
  miniApps: undefined, // per-site CSS/JS (electron/boosts.js) and apps the AI makes (electron/mini-apps.js)
  userscripts: null, // Tampermonkey-style userscripts on ghost://userscripts (electron/userscripts-page.js)
  market: null, // the marketplace on ghost://market (electron/market.js)
  showme: null, // "Show me" (electron/showme.js)
  watchAlong: null, // Watch-along: notes, "Wait, what?" and flashcards for a video (electron/watchalong.js)
  drop: undefined, // send to phone / receive from it (electron/drop-ui.js, drop.js)
  rooms: undefined, // shared agent rooms: plan together over the LAN (electron/rooms-ui.js, rooms.js)
  meetings: undefined, // meeting notes from a call in a tab (electron/meetings.js)
  rewind: null, // every run's timeline, ghost://runs, redo from a step (electron/rewind.js)
  library: undefined, // everything the agents made: library.add(item) / list(query) / on("change") (electron/library.js, library-ui.js)
  permissions: undefined, // what the agent may do on each site: allow / ask / block (electron/permissions.js)
  messages: undefined, // Discord, Gmail, Instagram messages in the island (messages.js)
  sidekick: null, // the game sidekick in gaming mode (electron/sidekick.js)
  twin: null, // digital twin: your writing style, drafts in your voice, auto-replies, ghost://twin (electron/twin.js)
  gaming: undefined, // gaming mode (gaming.js) and its latest readout
  gamingStats: null, // gaming mode (gaming.js) and its latest readout
  tabNames: undefined, // tidy tab names (tab-names.js), resource limits and hot tabs (resource-limits.js)
  limits: undefined, // tidy tab names (tab-names.js), resource limits and hot tabs (resource-limits.js)
  islandPanel: undefined, // the media island's expanded panel; what's playing; the agent's current step
  lastMedia: null, // the media island's expanded panel; what's playing; the agent's current step
  lastStep: null, // the media island's expanded panel; what's playing; the agent's current step
  aiProviders: undefined, // the other AI providers (electron/ai-providers.js)
  connectors: undefined, // the user's MCP servers and ghost://connectors (electron/connectors.js)
  connectorsPage: undefined, // the user's MCP servers and ghost://connectors (electron/connectors.js)
  usage: undefined, // tokens and cost per provider per month (electron/usage.js)
  extensions: undefined, // Chrome extensions in the tabs' session (electron/extensions.js)
  volume: undefined, // per-tab volume and mute-all (electron/tab-volume.js)
  overlays: undefined, // command palette, tab previews, split view (overlays.js)
  panels: undefined, // web panels beside the page (panels.js)
  spaces: undefined, // spaces of tabs and link routing rules (spaces.js, routing.js)
  routing: undefined, // spaces of tabs and link routing rules (spaces.js, routing.js)
  minimap: undefined, // Ghost mode's floating step card (fx-minimap.js)
  linkPeek: null, // link peek card: open(url) (peek.js), for the page menu's "Peek at link"
  shadow: null, // the Shadow agent's offers beside the island (electron/shadow.js)
  seq: 0,
  sessionId: undefined,
  abortController: null,
  agentTab: null, // the tab the agent works in; the user can browse others meanwhile
  wallpaperAccent: null,
  browserIdle: null,
  toAgent: null,
  tasksTimer: null,
  islandTimer: null,
  permSeq: 0,
  vaultSeq: 0,
  focusMode: false,
  extAnchor: null, // the puzzle button's rect, from the last click
  linkActive: null, // the tab the app is working in right now, for the tab ring
  linkIdle: null,
  linkFromApp: process.argv.includes("--ghost-link"),
  appChat: null, // { abort, seq }
  newtabStore: null, // NewTabData: most-visited tiles and ghost://newtab
  introHold: false,
  introTimer: null,
  lastLayout: null,
  sessionTimer: null,
  closing: false, // once the window starts closing, tabs shutting down must not overwrite the session
  peekSeq: 0,
  mcpHost: null, // the MCP server that lets Claude control the browser (mcp-setup.js)
  lastMcpCall: null, // { name, ok, at } of the last tool call an MCP client made
  mcpBusy: 0, // MCP tool calls in flight (agent-run.js keeps the CDP attachment while > 0)
  widevineLate: null,
};
