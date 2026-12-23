// Shared mutable state of the main process (moved out of main.js so the code that uses it can live in
// other files). Everything that used to be a module-level `let` in main.js is a property of S now:
// read it as S.tabs, assign it as S.tabs = new TabManager(...). Set up by main.js at startup.
export const S = {
  tutor: null,
  ghostBuddy: null,
  ghostChat: null,
  slash: null,
  lock: null,
  videoWall: null, // video wallpapers (electron/video-wallpaper.js)
  glassTier: null, // with Liquid glass on Auto, what the main window found this computer keeps smooth (electron/appearance.js glassNow)
  everyday: null,
  win: undefined,
  tabs: undefined,
  tabsBack: false, // whether the window has its first tabs, those of the last session if there are any (electron/main.js openTabs)
  typedEarly: null, // an address that was entered before there was a tab (electron/page-actions.js navigate)
  store: undefined,
  downloads: undefined,
  suggest: undefined,
  account: undefined,
  memory: undefined,
  chats: undefined,
  vault: undefined,
  link: undefined,
  media: undefined,
  browser: undefined,
  tabChats: null, // the sidebar's chats, one per tab, running side by side (electron/tab-chats.js); each has its own tools, session id
  siteNotes: undefined, // memory for each site, taught skills, teach by showing
  skills: undefined, // memory for each site, taught skills, teach by showing
  recorder: undefined, // memory for each site, taught skills, teach by showing
  jobs: undefined, // background agents, scheduled tasks, page watchers
  schedules: undefined, // background agents, scheduled tasks, page watchers
  watchers: undefined, // background agents, scheduled tasks, page watchers
  builds: null, // the ghost proposes connectors (electron/ghost-builds.js)
  voice: null, // the app's voice: speak IPC, ghost://voice, "Change voice…" (electron/voice.js)
  voiceInput: null, // speech-to-text, push-to-talk, conversation mode, ghost://voice-input (electron/voice-input.js)
  research: null, // deep research reports on ghost://research (electron/research.js)
  plans: undefined, // plan preview & progress (electron/plans.js)
  historyIndex: undefined, // history by meaning
  boosts: undefined, // per-site CSS/JS (electron/boosts.js) and apps the AI makes (electron/mini-apps.js)
  miniApps: undefined, // per-site CSS/JS (electron/boosts.js) and apps the AI makes (electron/mini-apps.js)
  userscripts: null, // Tampermonkey-style userscripts on ghost://userscripts (electron/userscripts-page.js)
  showme: null, // "Show me" (electron/showme.js)
  watchAlong: null, // Watch-along: notes, "Wait, what?" and flashcards for a video (electron/watchalong.js)
  meetings: undefined, // meeting notes from a call in a tab (electron/meetings.js)
  library: undefined, // everything the agents made: library.add(item) / list(query) / on("change") (electron/library.js, library-ui.js)
  permissions: undefined, // what the agent may do on each site: allow / ask / block (electron/permissions.js)
  sidekick: null, // the game sidekick in gaming mode (electron/sidekick.js)
  gaming: undefined, // gaming mode (gaming.js) and its latest readout
  gamingStats: null, // gaming mode (gaming.js) and its latest readout
  tabNames: undefined, // tab names typed by the user (tab-names.js), resource limits and hot tabs (resource-limits.js)
  limits: undefined, // tab names typed by the user (tab-names.js), resource limits and hot tabs (resource-limits.js)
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
  spaces: undefined, // spaces of tabs (spaces.js)
  minimap: undefined, // Ghost mode's floating step card (fx-minimap.js)
  linkPeek: null, // link peek card: open(url) (peek.js), for the page menu's "Peek at link"
  seq: 0,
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
