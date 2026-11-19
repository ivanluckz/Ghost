import { ipcMain } from "electron";
import path from "node:path";
import { CommandPalette } from "./palette.js";
import { TabPreview } from "./preview.js";
import { mini } from "./mini-window.js";

/**
 * Wires the command palette, tab previews and split view to the window. main.js
 * passes what they reuse (its ACTIONS, settings and helpers) as `ctx`, so this file
 * holds the glue and main.js only gains a few lines.
 */
export function setupOverlays(ctx) {
  const { win, tabs, store, settings, saveSettings, send, root, actions, matchShortcut } = ctx;
  const preload = path.join(root, "electron/overlay-preload.cjs");
  const isNewTab = (url) => url.startsWith(ctx.newTabBase);

  // Open a page from the palette: in the current tab when it's a blank new tab, else a new one.
  const openUrl = (url) => {
    const t = tabs.active;
    if (t && isNewTab(t.wc.getURL())) { t.wc.loadURL(url); t.wc.focus(); }
    else { tabs.create(url); tabs.active?.wc.focus(); }
  };

  const palette = new CommandPalette(win, {
    preload,
    file: path.join(root, "ui/palette.html"),
    dataDir: ctx.dataDir,
    look: ctx.look,
    sources: {
      tabs: () => tabs.list().map((t) => ({ ...t, newTab: isNewTab(t.url), title: isNewTab(t.url) ? "New tab" : t.title })),
      history: () => store.history.slice(0, 3000),
      bookmarks: () => store.bookmarks,
      commands: () => paletteCommands(ctx),
    },
    on: {
      tab: (id) => { tabs.activate(id); tabs.active?.wc.focus(); },
      open: openUrl,
      search: (text) => openUrl(`https://www.google.com/search?q=${encodeURIComponent(text)}`),
      ask: (text) => { win.webContents.focus(); send("ui:ask", { text, run: true }); },
      shortcut: (input) => {
        const action = matchShortcut(input);
        if (!action) return false;
        palette.close();
        if (action !== "palette") actions[action]();
        return true;
      },
    },
  });

  const preview = new TabPreview(win, { preload, file: path.join(root, "ui/preview.html"), tabs, look: ctx.look });
  const fromUi = (e) => e.sender === win.webContents;
  ipcMain.on("preview:show", (e, { id, rect, vertical } = {}) => {
    if (fromUi(e) && !palette.visible) preview.show(id, rect, !!vertical);
  });
  ipcMain.on("preview:hide", (e) => { if (fromUi(e)) preview.hide(); });
  win.on("blur", () => preview.hide());
  win.on("resize", () => preview.hide());

  // Split view: the UI draws the divider in the gap between the two views.
  tabs.splitRatio = Number(settings.splitRatio) || 0.5;
  tabs.on("split", (state) => send("split:state", state));
  let ratioTimer = null;
  ipcMain.on("split:ratio", (e, r) => {
    if (!fromUi(e)) return;
    tabs.setSplitRatio(Number(r));
    clearTimeout(ratioTimer);
    ratioTimer = setTimeout(() => { settings.splitRatio = tabs.splitRatio; saveSettings(); }, 400);
  });
  ipcMain.on("split:exit", (e) => { if (fromUi(e)) tabs.unsplit(); });
  ipcMain.on("split:toggle", (e) => { if (fromUi(e)) tabs.toggleSplit(); });
  // The UI asks for the current state once it has loaded.
  win.webContents.on("did-finish-load", () => send("split:state", tabs.splitState()));

  return {
    palette,
    preview,
    togglePalette: () => { preview.hide(); palette.toggle(); },
  };
}

/** Everything the palette can run: app actions and settings, reusing main.js's functions. */
function paletteCommands(ctx) {
  const { settings, actions, tabs } = ctx;
  const url = tabs.active?.wc.getURL() ?? "";
  const web = /^(https?|file):/.test(url);
  const turn = (on) => (on ? "Turn on" : "Turn off"); // title for a switch: what picking it does
  // Each section's commands get its group unless they name their own (module commands may).
  // Groups and their order: GROUPS in electron/palette.js. Titles: verb-first, sentence case,
  // "…" only when it asks for more; details go in `sub`, extra search words in `keywords`.
  const section = (group, list) => list.map((c) => ({ group, ...c }));
  const cmds = [
    ...section("Tabs & spaces", [
      { id: "new-tab", title: "New tab", keys: "Ctrl+T", icon: "plus", run: actions.newTab, keepFocus: true },
      ...(actions.closeIncognito && ctx.incognitoCount?.() ? [{ id: "close-incognito", title: `Close all incognito windows (${ctx.incognitoCount()})`, icon: "x", keywords: "private incognito close windows", run: actions.closeIncognito }] : []),
      ...(actions.incognito ? [{ id: "incognito", title: "New incognito window", keys: "Ctrl+Shift+N", icon: "eye", sub: "Nothing is kept: history, cookies and logins are gone when it closes", keywords: "private incognito window browsing secret guest", run: actions.incognito }] : []),
      { id: "mini-window", title: "New mini window", icon: "plus", run: () => mini?.open(), when: !!mini, keywords: "little small floating popup window", keepFocus: true },
      { id: "reopen", title: "Reopen closed tab", keys: "Ctrl+Shift+T", icon: "reopen", run: actions.reopenTab, when: tabs.closed.length > 0 },
      { id: "pin", title: tabs.active?.pinned ? "Unpin this tab" : "Pin this tab", icon: "plus", run: () => tabs.pin(tabs.activeId, !tabs.active?.pinned), keywords: "keep first" },
      { id: "group", title: tabs.active?.group ? "Remove this tab from its group" : "Add this tab to a new group", icon: "vtabs",
        run: () => (tabs.active?.group ? tabs.groupAdd(tabs.activeId, null) : tabs.groupNew([tabs.activeId])), keywords: "tab group organise" },
      { id: "sleep", title: "Put other tabs to sleep now", icon: "reopen", run: () => { for (const id of [...tabs.tabs.keys()]) if (id !== tabs.activeId) tabs.sleep(id); }, keywords: "memory discard free ram", when: tabs.tabs.size > 1 },
      { id: "reader", title: url.startsWith("ghost://reader") ? "Leave reader mode" : "Reader mode: read this article without clutter", keys: "Ctrl+Alt+R", icon: "find", run: actions.reader,
        when: !!tabs.active?.readerable || url.startsWith("ghost://reader"), keywords: "article read clean distraction" },
      { id: "split", title: tabs.splitVisible ? "Close split view" : "Open split view", sub: tabs.splitVisible ? undefined : "Two tabs side by side", keys: "Ctrl+Shift+\\", icon: "split", run: () => tabs.toggleSplit(), keywords: "side by side two panes split view" },
      { id: "vertical-tabs", title: `${turn(!settings.verticalTabs)} vertical tabs`, keys: "Ctrl+Shift+,", icon: "vtabs", run: actions.verticalTabs, keywords: "sidebar tab layout vertical tabs" },
      { id: "cleanup", title: "Clean up tabs", sub: "Close, archive or group old tabs", icon: "tabs", run: ctx.cleanUpTabs, keywords: "clean up my tabs close archive tidy declutter organize group" },
      { id: "archive", title: "Open archived tabs", icon: "archive", run: () => ctx.openInternal("archive"), keywords: "archived tabs restore closed cleanup" },
      ...(ctx.spaceCommands?.() ?? []), // spaces: switch, new, move tab, link routing (electron/spaces.js)
    ]),
    ...section("Navigate", [
      { id: "history", title: "Open history", keys: "Ctrl+H", icon: "history", run: actions.history, keywords: "history visited" },
      { id: "downloads", title: "Open downloads", keys: "Ctrl+J", icon: "download", run: actions.downloads, keywords: "downloads files" },
      { id: "bookmarks", title: "Open bookmarks", keys: "Ctrl+Shift+O", icon: "bookmark", run: actions.bookmarks, keywords: "bookmarks favourites favorites" },
      { id: "notes", title: "Open notes & highlights", icon: "note", run: () => ctx.openInternal("notes"), keywords: "notes highlights highlight annotate marker" },
      { id: "reload", title: "Reload page", keys: "Ctrl+R", icon: "reload", run: actions.reload, keywords: "refresh" },
      { id: "fullscreen", title: "Toggle full screen", keys: "F11", icon: "full", run: actions.fullscreen, keywords: "full screen fullscreen" },
    ]),
    ...section("Page tools", [
      { id: "bookmark", title: ctx.isBookmarked(url) ? "Remove bookmark" : "Bookmark this page", keys: "Ctrl+D", icon: "bookmark", run: actions.bookmark, when: web, keywords: "bookmark star save" },
      { id: "find", title: "Find in page", keys: "Ctrl+F", icon: "find", run: actions.find, keepFocus: true, when: web || url.startsWith("ghost://") },
      { id: "translate", title: "Translate this page", icon: "translate", run: ctx.translatePage, when: web, keywords: "language english spanish french german" },
      { id: "screenshot", title: "Take screenshot", keys: "Ctrl+Shift+S", icon: "camera", run: actions.screenshot, keywords: "capture image" },
      { id: "save-page", title: "Save page as…", keys: "Ctrl+S", icon: "download", run: actions.savePage, when: web && !!actions.savePage, keywords: "save html download" },
      { id: "print", title: "Print…", keys: "Ctrl+P", icon: "print", run: actions.print },
      { id: "zoom-in", title: "Zoom in", keys: "Ctrl+=", icon: "zoom", run: actions.zoomIn },
      { id: "zoom-out", title: "Zoom out", keys: "Ctrl+-", icon: "zoom", run: actions.zoomOut },
      { id: "zoom-reset", title: "Reset zoom", sub: "Actual size", keys: "Ctrl+0", icon: "zoom", run: actions.zoomReset, keywords: "actual size 100%" },
      { id: "source", title: "View page source", keys: "Ctrl+U", icon: "code", run: actions.viewSource, when: web },
      { id: "devtools", title: "Open page DevTools", keys: "F12", icon: "code", run: actions.pageDevTools, keywords: "devtools inspect developer console" },
    ]),
    ...section("Agent & tasks", [
      { id: "sidebar", title: "Toggle Ghost-Prime sidebar", keys: "Ctrl+E", icon: "brain", run: actions.toggleSidebar, keywords: "agent ai assistant chat sidebar", keepFocus: true },
      { id: "ask-tabs", title: "Ask Ghost-Prime about all open tabs", icon: "tabs", run: ctx.askAboutTabs, keywords: "compare summarize tabs agent ai" },
      { id: "tasks", title: "Show tasks", sub: "Background, scheduled and watched", icon: "clock", run: ctx.openTasks, keywords: "tasks jobs running schedule watchers agents tray" },
      { id: "background", title: "Run a task in the background…", icon: "clock", run: () => ctx.prefill("In the background, "), keywords: "parallel agent job async" },
      { id: "schedule", title: "Schedule a task…", icon: "clock", run: () => ctx.prefill("Every "), keywords: "recurring daily weekly monthly cron automate later" },
      { id: "watch", title: "Watch this page for changes…", icon: "eye", run: () => ctx.prefill("Watch this page and tell me when "), when: web, keywords: "price drop stock alert monitor notify" },
      ...(ctx.triggerCommands?.() ?? []), // triggers: when X happens, do Y (electron/triggers-ui.js)
      { id: "teach", title: "Teach Ghost-Prime a skill", sub: "Record what you do", icon: "record", run: ctx.startRecording, when: !ctx.recording(), keywords: "record macro show automate skill" },
      { id: "skills", title: "Manage skills & site notes", icon: "skill", run: () => ctx.openInternal("skills"), keywords: "skills macros recorded tasks automations sites share import" },
      ...ctx.skills().map((s) => ({ id: `skill:${s.id}`, title: `Run skill: ${s.name}`, icon: "skill", run: () => ctx.runSkill(s), keywords: `skill run ${s.description ?? ""}` })),
      { id: "permissions", title: "Set agent permissions", sub: "What Ghost-Prime may do on each site", icon: "shield", run: () => ctx.openInternal("permissions"),
        keywords: "agent permissions allow ask block rules approve purchase send delete safety agent actions" },
      // ghost://memory holds the AI providers, the agent's memory and the account (was two entries).
      { id: "memory", title: "Open AI providers, memory & account", sub: "OpenAI, Gemini, OpenRouter, Groq, Ollama…", icon: "brain", run: () => ctx.openInternal("memory"),
        keywords: "ghost-prime memory account agent api key login providers model gpt grok mistral deepseek llama local switch" },
      { id: "local-ai", title: "Set up local AI", sub: "Ollama, LM Studio, private mode", icon: "brain", run: () => ctx.openInternal("local-ai"), keywords: "local ai ollama lm studio llama.cpp offline private privacy local model qwen" },
    ]),
    ...section("Create", [
      ...(ctx.creations?.commands(web) ?? []), // Boost this site…, Make an app…, your apps, companions, library, Show me, connectors (main.js)
      ...(ctx.researchCommands?.() ?? []), // Start deep research…, research reports (electron/research.js)
    ]),
    ...section("Media & island", [
      { id: "island", title: "Open the island", keys: "Alt+I", icon: "full", run: actions.island, keywords: "media now playing dynamic timer focus island" },
      { id: "pip", title: "Pop out the video", sub: "Picture in picture", keys: "Alt+P", icon: "full", run: actions.pip, when: web, keywords: "picture in picture pip video float pop out" },
      { id: "timer", title: "Start a 25-minute focus session", icon: "clock", run: () => ctx.startTimer(25, "focus"), keywords: "pomodoro timer countdown concentrate island focus session 25 min" },
    ]),
    ...section("Messages & phone", [
      { id: "messages", title: "Set up island messages", sub: "Discord, Gmail, Instagram", icon: "note", run: ctx.messagesSettings, keywords: "messages notifications chat dm server reply inbox" },
      ...(ctx.dropCommands?.() ?? []), // send to phone, Drop pairing (electron/drop-ui.js); meeting notes (meetings.js, its own group)
    ]),
    ...section("Performance", [
      { id: "gaming", title: `${turn(!ctx.gaming())} gaming mode`, keys: "Ctrl+Alt+G", icon: "full", run: actions.gaming, keywords: "gaming mode game boost performance fps freeze tabs speed" },
      { id: "autohide", title: "Auto-hide the bars / show all", keys: "Ctrl+Shift+F", icon: "full", run: actions.autoHide, when: !!actions.autoHide, keywords: "auto hide show all bars toolbar pin sidebar tabs overlay" },
      { id: "focus-mode", title: "Toggle focus mode", keys: "F9", icon: "full", run: actions.focusMode, when: !!actions.focusMode, keywords: "focus mode hide toolbar distraction" },
      ...(ctx.tidyCommands?.() ?? []), // hot tabs, resource limits, tab and download names (main.js)
    ]),
    ...section("Privacy & safety", [
      { id: "vault", title: "Open password vault", icon: "key", run: actions.vault, keywords: "vault passwords logins" },
      { id: "adblock", title: `${turn(!settings.adblock)} ad blocker`, icon: "shield", run: () => ctx.setAdblock(!settings.adblock), keywords: "ads trackers block ad blocker" },
      { id: "clear", title: "Clear browsing data…", keys: "Ctrl+Shift+Delete", icon: "trash", run: actions.clearData, keywords: "cookies cache history delete" },
    ]),
    ...section("Settings & help", [
      { id: "settings", title: "Open settings", icon: "skill", run: () => ctx.openInternal("settings"), keywords: "settings preferences options configure hub" },
      { id: "extensions", title: "Manage extensions", icon: "code", run: () => ctx.openInternal("extensions"), keywords: "extensions chrome web store add-ons plugins addons crx" },
      { id: "theme-night", title: "Switch to night theme", icon: "moon", run: () => ctx.setTheme("night"), when: settings.theme !== "night", keywords: "night dark theme appearance" },
      { id: "theme-day", title: "Switch to day theme", icon: "sun", run: () => ctx.setTheme("day"), when: settings.theme !== "day", keywords: "day light theme appearance" },
      { id: "dark-match", title: "Match website dark mode to the theme", icon: "moon", run: () => ctx.setDarkPages("match"), when: settings.darkPages !== "match", keywords: "dark mode for websites" },
      { id: "dark-force", title: "Force dark mode on websites", icon: "moon", run: () => ctx.setDarkPages("force"), when: settings.darkPages !== "force", keywords: "dark mode for websites" },
      { id: "dark-off", title: "Turn off website dark mode", icon: "sun", run: () => ctx.setDarkPages("off"), when: settings.darkPages !== "off", keywords: "dark mode for websites" },
      { id: "backdrop", title: `${turn(!settings.backdrop)} Ghost backdrop behind websites`, icon: "moon", run: () => ctx.setBackdrop(!settings.backdrop), keywords: "ghost backdrop gradient" },
      { id: "suggestions", title: `${turn(!settings.searchSuggestions)} search suggestions`, icon: "search", keywords: "search suggestions google autocomplete",
        run: () => { settings.searchSuggestions = !settings.searchSuggestions; ctx.saveSettings(); } },
      { id: "restore", title: `${turn(!settings.restoreTabs)} restoring tabs on startup`, icon: "reopen", keywords: "restore tabs on startup session",
        run: () => { settings.restoreTabs = !settings.restoreTabs; ctx.saveSettings(); } },
      { id: "mini-links", title: `${turn(!mini?.enabled)} mini windows for links from other apps`, icon: "tabs", run: () => mini?.setEnabled(!mini.enabled),
        when: !!mini, keywords: "links from other apps in a mini window little arc external default browser open links small window" },
    ]),
  ];
  return cmds.filter((c) => c.when !== false).map(({ when, ...c }) => c);
}
