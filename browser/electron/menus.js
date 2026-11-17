// Native menus: the app menu, tab, group, extensions, profile, ad-block and page context menus.
// Split out of main.js. Shared state is S (state.js); helpers that stayed in main.js are imported from it.
import { Menu, app, dialog } from "electron";
import { mini } from "./mini-window.js";
import { storeId } from "./extensions.js";
import { TYPING_CHOICES, cleanTyping, withTypingSpeed, wpmLabel } from "../src/typing-speed.js";
import { siteOf } from "../src/site-notes.js";
import { GRADIENTS, LIVE } from "./wallpaper.js";
import { privateMode } from "../src/local-models.js";
import { PROVIDERS, isProvider } from "../src/providers.js";
import { fmtTokens } from "./usage.js";
import { MODELS } from "../src/runner.js";
import { S } from "./state.js";
import { incognitoCount, openIncognito, ACCENTS, ACTIONS, adblockCount, addStoreExtension, claudeAuth, currentModel, hostOf, modelInfo, newTab, openExtensionPage, openProfile, profile, profiles, restartToUpdate, saveSettings, send, setAdblock, setModel, setProviderModel, settings, timer, toggleAdAllow, updater, wallpapers, zoom } from "./main.js";
import { openInternal, pictureInPicture, savePage, screenshot, toggleBookmark, viewSource } from "./page-actions.js";
import { askAboutTabs, cleanUpTabs, startRecording } from "./tasks-flow.js";
import { linkState, sendToApp, setAppLink, setChatSource } from "./app-link.js";
import { chooseWallpaperImage, openGradientEditor, pointerInWindow, setAccent, setBackdrop, setDarkPages, setFx, setReduceMotion, setTheme, setWallpaper, toggleDarkException } from "./appearance.js";
import { currentAuth, switchAuth } from "./agent-run.js";

export function showAppMenu({ x, y }) {
  const t = S.tabs.active;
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
  const openTasks = () => { S.win?.webContents.focus(); send("tasks:open"); };
  const prefill = (text) => { S.win?.webContents.focus(); send("ui:ask", { text, prefill: true }); };
  const apps = safe(() => S.miniApps.commands()).filter((c) => c.id.startsWith("app:"));
  const spaceList = S.spaces?.list ?? [];
  Menu.buildFromTemplate([
    ...(updater.ready ? [{ label: "Restart to update Ghost-Prime Browser", click: restartToUpdate }, sep] : []),
    { label: "New tab", accelerator: "Ctrl+T", click: newTab },
    { label: "New incognito window", accelerator: "Ctrl+Shift+N", click: ACTIONS.incognito },
    ...(incognitoCount() ? [{ label: `Close all incognito windows (${incognitoCount()})`, click: ACTIONS.closeIncognito }] : []),
    ...(mini ? [{ label: "New mini window", click: () => mini.open() }] : []),
    { label: "Reopen closed tab", accelerator: "Ctrl+Shift+T", enabled: S.tabs.closed.length > 0, click: () => S.tabs.reopenClosed() },
    { label: "Command palette…", accelerator: "Ctrl+K", click: ACTIONS.palette },
    ...(S.lock ? [{ label: "Lock Ghost-Prime now", accelerator: "Ctrl+Alt+L", click: () => S.lock.lockNow("manual") }] : []), // electron/lock.js
    sep,
    { label: "History", accelerator: "Ctrl+H", click: ACTIONS.history },
    { label: "Downloads", accelerator: "Ctrl+J", click: ACTIONS.downloads },
    { label: "Bookmarks", accelerator: "Ctrl+Shift+O", click: ACTIONS.bookmarks },
    { label: S.store.isBookmarked(url) ? "Remove bookmark" : "Bookmark this page", accelerator: "Ctrl+D", enabled: /^(https?|file):/.test(url), click: toggleBookmark },
    sep,
    { label: `Profile: ${profile.name}`, submenu: [...profiles.list.filter((p) => p.id !== profile.id).map((p) => ({ label: `Open ${p.name}`, click: () => openProfile(p.id) })),
      { label: "Add a profile…", click: () => openInternal("profiles", "?add=1") }, { label: "Manage profiles…", click: () => openInternal("profiles") }] },
    { label: "Tabs & spaces", submenu: [
      check("Split view", S.tabs.splitVisible, ACTIONS.splitView, { accelerator: "Ctrl+Shift+\\" }),
      check("Vertical tabs", settings.verticalTabs, ACTIONS.verticalTabs, { accelerator: "Ctrl+Shift+," }),
      { label: "Web panels", submenu: S.panels.menuItems() },
      sep,
      { label: "Clean up tabs", click: cleanUpTabs },
      { label: "Archived tabs", click: () => openInternal("archive") },
      { label: "Sleeping tabs", submenu: [{ label: "Tabs you haven't looked at let go of their pages, to save memory", enabled: false }, sep, ...sleepItems()] },
      sep,
      ...spaceList.map((s, i) => ({ label: `${s.emoji}  ${s.name}`, type: "radio", checked: s.id === S.spaces.current, accelerator: i < 9 ? `Ctrl+Alt+${i + 1}` : undefined, click: () => S.spaces.switchTo(s.id) })),
      { label: "New space", click: () => S.spaces?.newSpace() },
      { label: "Manage spaces…", click: () => openInternal("spaces") },
      { label: "Link routing rules…", click: () => openInternal("routing") },
      sep,
      check("Tidy tab names (sends tab titles to your AI)", settings.tidyTabs, () => S.tabNames.set(!settings.tidyTabs)),
      check("Restore tabs on startup", settings.restoreTabs, () => { settings.restoreTabs = !settings.restoreTabs; saveSettings(); }),
    ] },
    { label: "Tools", submenu: [
      { label: "Find…", accelerator: "Ctrl+F", click: ACTIONS.find },
      { label: "Print…", accelerator: "Ctrl+P", click: ACTIONS.print },
      { label: "Save page as…", accelerator: "Ctrl+S", click: ACTIONS.savePage },
      { label: "Take screenshot", accelerator: "Ctrl+Shift+S", click: ACTIONS.screenshot },
      { label: url.startsWith("ghost://reader") ? "Leave reader mode" : "Reader mode", accelerator: "Ctrl+Alt+R", enabled: !!t?.readerable || url.startsWith("ghost://reader"), click: ACTIONS.reader },
      { label: `Translate page to ${S.pageTools?.target ?? "your language"}`, enabled: web, click: () => S.pageTools.translate(t?.wc) },
      ...pick(safe(() => S.showme?.commands()), "showme").map((m) => ({ ...m, label: "Show me…", accelerator: "Alt+S" })),
      sep,
      { label: "Boost this site…", enabled: web, click: () => S.boosts.prompt(t?.wc) },
      { label: "Boosts…", click: () => openInternal("boosts") },
      { label: "Make an app…", click: () => openInternal("apps") },
      ...(apps.length ? [{ label: "Your apps", submenu: apps.map((c) => ({ label: c.title.replace(/^Open app: /, ""), click: c.run })) }] : []),
      sep,
      ...pick(safe(() => S.research?.commands()), "research").map((m) => ({ ...m, label: "Deep research…" })),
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
      { label: "Companions", submenu: orNone(items(safe(() => S.companions?.commands()))) },
      { label: "Triggers", submenu: orNone(items(safe(() => S.triggers?.commands()))) },
      { label: S.recorder.recording ? "Recording a skill… (save it in the bar above the page)" : "Teach Ghost-Prime a skill (record what you do)", enabled: !S.recorder.recording, click: startRecording },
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
      { label: "Play / pause", enabled: !!S.lastMedia, click: () => S.media.act("toggle") },
      { label: "Previous track", enabled: !!S.lastMedia, click: () => S.media.act("previoustrack") },
      { label: "Next track", enabled: !!S.lastMedia, click: () => S.media.act("nexttrack") },
      sep,
      { label: "Picture in picture", accelerator: "Alt+P", enabled: web, click: ACTIONS.pip },
      { label: "Open the island", accelerator: "Alt+I", click: ACTIONS.island },
      { label: "Start a 25-minute focus session", click: () => timer.start(25, { kind: "focus" }) },
      ...items(safe(() => S.meetings?.commands())),
      sep,
      { label: "Mute all other tabs", enabled: S.tabs.tabs.size > 1, click: () => S.volume.muteOthers(S.tabs.activeId) },
      { label: "Unmute all tabs", enabled: !!S.volume?.anyMuted(), click: () => S.volume.unmuteAll() },
    ] },
    { label: "Phone & messages", submenu: [
      ...items(safe(() => S.drop?.commands())),
      sep,
      { label: "Island messages (Discord, Gmail, Instagram)…", click: () => openInternal("messages") },
    ] },
    { label: "Performance", submenu: [ // gaming.js, resource-limits.js, download-names.js
      check("Gaming mode", S.gaming?.isOn, ACTIONS.gaming, { accelerator: "Ctrl+Alt+G" }),
      { label: "Hot tabs (CPU and memory per tab)…", click: () => openInternal("performance") },
      { label: "Put the hungriest background tabs to sleep", enabled: !!S.limits, click: () => S.limits?.killHot() },
      check("Resource limits (RAM and CPU)", S.limits?.options.on, () => S.limits.setOptions({ on: !S.limits.options.on })),
      check("Descriptive download names", settings.downloadNames !== false, () => { settings.downloadNames = settings.downloadNames === false; saveSettings(); }),
    ] },
    { label: "View", submenu: [
      check("Full screen", S.win.isFullScreen(), ACTIONS.fullscreen, { accelerator: "F11" }),
      check("Focus mode", S.focusMode, ACTIONS.focusMode, { accelerator: "F9" }),
      { label: "Zoom in", accelerator: "Ctrl+=", click: () => zoom(0.5) },
      { label: "Zoom out", accelerator: "Ctrl+-", click: () => zoom(-0.5) },
      { label: "Actual size", accelerator: "Ctrl+0", click: () => zoom(0) },
      sep,
      { label: "Night theme", type: "radio", checked: settings.theme === "night", click: () => setTheme("night", pointerInWindow() ?? { x, y }) },
      { label: "Day theme", type: "radio", checked: settings.theme === "day", click: () => setTheme("day", pointerInWindow() ?? { x, y }) },
      { label: "Accent colour", submenu: [...ACCENTS.map(([id, label]) => ({ label, type: "radio", checked: settings.accent === id, click: () => setAccent(id) })),
        { label: "Match wallpaper", type: "radio", checked: settings.accent === "auto", click: () => setAccent("auto") }] },
      { label: "Browser colours…", click: () => openInternal("appearance") }, // the editable gradient (electron/browser-colours.js)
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
      { label: "Ghost-Prime on GitHub", click: () => S.tabs.create("https://github.com/ivanluckz/Ghost") },
      { label: "Report a problem", click: () => S.tabs.create("https://github.com/ivanluckz/Ghost/issues") },
      sep,
      { label: "About Ghost-Prime Browser", click: () => dialog.showMessageBox(S.win, { type: "info", title: "About Ghost-Prime Browser",
        message: "Ghost-Prime Browser", detail: `Version ${app.getVersion()}\nElectron ${process.versions.electron} · Chromium ${process.versions.chrome}` }) },
    ] },
    sep,
    { label: "Quit", accelerator: "Ctrl+Q", click: ACTIONS.quit },
  ]).popup({ window: S.win, x, y });
}

export function showTabMenu(id) {
  const t = S.tabs.tabs.get(id);
  if (!t) return;
  const ids = [...S.tabs.tabs.keys()];
  const url = S.tabs.urlOf(id); // a sleeping tab's own page is empty
  const web = /^https?:/i.test(url);
  const sep = { type: "separator" };
  // Twelve items at the top (separators aside); the rest under More.
  const [rename, restoreName] = S.tabNames?.menuItems(id) ?? []; // Rename tab… / Restore original name (tab-names.js)
  const [pin, moveTo] = S.spaces?.tabMenuItems(id) ?? []; // Pin tab, Move to space ▸ (spaces.js)
  Menu.buildFromTemplate([
    { label: "New tab", click: newTab },
    sep,
    { label: "Reload", click: () => t.wc.reload() },
    ...[pin, rename, moveTo].filter(Boolean),
    ...groupMenuItems(t), // tab groups (electron/tabs.js)
    sep,
    S.tabs.splitVisible && (S.tabs.split.left === id || S.tabs.split.right === id)
      ? { label: "Close split view", accelerator: "Ctrl+Shift+\\", click: () => S.tabs.unsplit() }
      : { label: "Open in split view", click: () => S.tabs.splitWith(id) },
    ...(S.drop?.tabMenuItems(t) ?? []), // Send tab to your phone (electron/drop-ui.js)
    sep,
    { label: t.wc.audioMuted ? "Unmute site" : "Mute site", click: () => { t.wc.setAudioMuted(!t.wc.audioMuted); S.tabs.notify(); } },
    t.asleep ? { label: "Wake tab", click: () => S.tabs.wake(id) }
      : { label: "Put tab to sleep", enabled: !!S.limits && id !== S.tabs.activeId, click: () => S.limits.sleep(id, { force: true }) },
    { label: "More", submenu: [
      { label: "Duplicate", click: () => S.tabs.create(url) },
      { label: S.store.isBookmarked(url) ? "Remove bookmark" : "Bookmark tab", click: () => { S.store.toggleBookmark(url, t.title); S.tabs.notify(); } },
      ...(restoreName ? [restoreName] : []),
      sep,
      { label: "Boost this site…", enabled: web, click: () => { S.tabs.activate(id); S.boosts.prompt(t.wc); } },
      { label: "Add this site to web panels", enabled: web, click: () => S.panels.addFromTab(t) },
      sep,
      { label: "Mute all other tabs", enabled: ids.length > 1, click: () => S.volume.muteOthers(id) },
      { label: "Unmute all tabs", enabled: S.volume.anyMuted(), click: () => S.volume.unmuteAll() },
      sep,
      { label: "Close tabs to the right", enabled: ids.indexOf(id) < ids.length - 1, click: () => S.tabs.closeToRight(id) },
      { label: "Reopen closed tab", accelerator: "Ctrl+Shift+T", enabled: S.tabs.closed.length > 0, click: () => S.tabs.reopenClosed() },
      sep,
      { label: settings.verticalTabs ? "Turn off vertical tabs" : "Turn on vertical tabs", accelerator: "Ctrl+Shift+,", click: ACTIONS.verticalTabs },
    ] },
    sep,
    { label: "Close tab", accelerator: "Ctrl+W", click: () => S.tabs.close(id) },
    { label: "Close other tabs", enabled: ids.length > 1, click: () => S.tabs.closeOthers(id) },
  ]).popup({ window: S.win });
}

export function showGroupMenu(gid) {
  const g = S.tabs.groups.get(gid);
  if (!g) return;
  Menu.buildFromTemplate([
    { label: "Rename group…", click: () => send("group:rename", gid) },
    { label: "Colour", submenu: Object.entries(GROUP_COLOR_NAMES).map(([c, label]) => ({ label, type: "radio", checked: g.color === c, click: () => S.tabs.groupSet(gid, { color: c }) })) },
    { label: g.collapsed ? "Expand group" : "Collapse group", click: () => S.tabs.groupSet(gid, { collapsed: !g.collapsed }) },
    { label: "New tab in group", click: () => { const id = S.tabs.create(); S.tabs.groupAdd(id, gid); } },
    { type: "separator" },
    { label: "Ungroup", click: () => S.tabs.ungroup(gid) },
    { label: "Close group", click: () => S.tabs.closeGroup(gid) },
  ]).popup({ window: S.win });
}

export function showExtensionsMenu(rect) {
  S.extAnchor = rect;
  const list = S.extensions.list().filter((e) => e.enabled && e.loaded);
  Menu.buildFromTemplate([
    ...list.map((e) => (e.popup || e.options
      ? { label: e.name, click: () => openExtensionPage(e.id, e.popup ? "popup" : "options") }
      : { label: `${e.name}  ·  runs on pages`, enabled: false })),
    ...(list.length ? [{ type: "separator" }] : []),
    { label: "Manage extensions…", click: ACTIONS.extensions },
    { label: "Chrome Web Store", click: () => S.tabs.create("https://chromewebstore.google.com/") },
  ]).popup({ window: S.win, x: Math.round(rect.left), y: Math.round(rect.bottom + 4) });
}

export function showProfileMenu({ x, y } = {}) {
  Menu.buildFromTemplate([
    { label: "Profiles", enabled: false },
    ...profiles.list.map((p) => (p.id === profile.id
      ? { label: `${p.name}  ·  this window`, type: "radio", checked: true }
      : { label: `${p.name}  ·  open in its own window`, type: "radio", checked: false, click: () => openProfile(p.id) })),
    { type: "separator" },
    { label: "Add a profile…", click: () => openInternal("profiles", "?add=1") },
    { label: "Manage profiles…", click: () => openInternal("profiles") },
  ]).popup({ window: S.win, x, y });
}

// The shield chip in the address bar: what was blocked here, and the switches.
export function showAdblockMenu({ x, y }) {
  const url = S.tabs.active?.wc.getURL() ?? "";
  const n = adblockCount(S.tabs.activeId);
  Menu.buildFromTemplate([
    { label: `${n} ad${n === 1 ? "" : "s"} and tracker${n === 1 ? "" : "s"} blocked on this page`, enabled: false },
    { type: "separator" },
    { label: `Block on ${hostOf(url) || "this site"}`, type: "checkbox", enabled: /^https?:/.test(url),
      checked: !settings.adblockAllow.includes(hostOf(url)), click: () => toggleAdAllow(url) },
    { label: "Block ads & trackers everywhere", type: "checkbox", checked: settings.adblock, click: () => setAdblock(!settings.adblock) },
  ]).popup({ window: S.win, x, y });
}

// Extra items for the page's right-click menu.
export function pageMenuItems(tab, p) {
  const wc = tab.wc;
  const items = [];
  // Sign-in fields in the page itself (the Vault script runs in the main frame only).
  if (p.isEditable && /^input-(password|text|email|tel)$/.test(p.formControlType ?? "") && (!p.frameURL || p.frameURL === wc.getURL())) {
    const logins = S.vault.locked ? [] : S.vault.forUrl(wc.getURL());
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
    if (S.link?.connected) items.push({ label: "Send to the Ghost-Prime app", click: () => sendToApp(`On the page ${wc.getURL()}, the user selected this text:\n\n"${text.slice(0, 2000)}"\n\nHelp them with it.`) });
    items.push({ type: "separator" });
  }
  // A link: peek at it in a floating card (electron/peek.js; Shift+click does the same).
  if (p.linkURL && /^https?:/i.test(p.linkURL) && S.linkPeek) items.push({ label: "Peek at link", click: () => S.linkPeek.open(p.linkURL) }, { type: "separator" });
  if (p.linkURL && /^https?:/i.test(p.linkURL)) items.splice(items.length - (S.linkPeek ? 1 : 0), 0, { label: "Open link in incognito window", click: () => openIncognito(p.linkURL) }); // electron/incognito.js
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
      ...(web ? [{ label: "Add this site to web panels", click: () => S.panels.addFromTab(tab) }] : []),
    ];
    const more = [
      { label: "Save page as…", click: () => savePage(wc) },
      { label: "Print…", click: () => wc.print({}, () => {}) },
      ...(web ? [{ label: "Show the original (untranslated)", click: () => S.pageTools.showOriginal(wc) }] : []),
      ...(storeId(url) ? [{ label: "Add this extension to Ghost-Prime", click: () => addStoreExtension(url) }] : []),
      ...(S.link?.connected && web ? [{ label: "Send this page to the Ghost-Prime app",
        click: () => sendToApp(`The user wants help with the page they're on (${url}): "${tab.title}".`) }] : []),
      { type: "separator" },
      { label: "View page source", click: () => viewSource(wc) },
    ];
    items.push(
      ...(web ? [{ label: `Translate page to ${S.pageTools.target}`, click: () => S.pageTools.translate(wc) }] : []),
      { label: S.store.isBookmarked(url) ? "Remove bookmark" : "Bookmark this page", enabled: /^(https?|file):/.test(url), click: () => { S.store.toggleBookmark(url, tab.title); S.tabs.notify(); } },
      { label: "Take screenshot", click: () => screenshot(wc) },
      ...(S.drop?.menuItems(tab, p) ?? []).filter((m) => m.type !== "separator"), // Send page to your phone
      { type: "separator" },
      ...(web ? [{ label: "Boost this site…", click: () => S.boosts.prompt(wc) },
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
  if (!plainPage) items.push(...(S.drop?.menuItems(tab, p) ?? [])); // Send link / text / image to your phone (the page's is above)
  return items;
}

export function groupMenuItems(t) {
  const others = S.tabs.groupList().filter((g) => g.id !== t.group);
  return [
    { label: "Add tab to new group", click: () => { const gid = S.tabs.groupNew([t.id]); if (gid) send("group:rename", gid); } },
    ...(others.length ? [{ label: "Add tab to group", submenu: others.map((g) => ({ label: `${groupLabel(g)} (${g.count})`, click: () => S.tabs.groupAdd(t.id, g.id) })) }] : []),
    ...(t.group ? [{ label: "Remove from group", click: () => S.tabs.groupAdd(t.id, null) }] : []),
  ];
}

export const groupLabel = (g) => g.name || `${GROUP_COLOR_NAMES[g.color] ?? "Unnamed"} group`;

export const GROUP_COLOR_NAMES = { crimson: "Red", amber: "Amber", mint: "Green", cyan: "Blue", violet: "Violet", rose: "Pink", grey: "Grey" };

// Every minute, tabs you haven't looked at for settings.sleepAfter minutes let go of their pages.
// Never the agent's tab while it works, a tab playing media, or one in a web panel.
export const SLEEP_CHOICES = [[0, "Never"], [15, "After 15 minutes"], [30, "After 30 minutes"], [60, "After 1 hour"], [120, "After 2 hours"]];

// "Agent typing speed" (the Agent menu): the default for every site, and on a web page a submenu
// for that site's own speed. A value only settings.json can hold shows as "Custom".
export const setTyping = (site, ms) => { settings.typing = withTypingSpeed(settings.typing, site, ms); saveSettings(); };

export const typingItems = (url) => {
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
export function typingSuggestions() {
  const seen = new Set(Object.keys(cleanTyping(settings.typing).sites)), out = [];
  const add = (site) => { if (site && !seen.has(site)) { seen.add(site); out.push(site); } };
  for (const t of S.tabs?.list() ?? []) add(siteOf(t.url));
  const visits = new Map();
  for (const h of S.store?.history ?? []) { const site = siteOf(h.url); if (site) visits.set(site, (visits.get(site) ?? 0) + 1); }
  [...visits].sort((a, b) => b[1] - a[1]).forEach(([site]) => add(site));
  return out.slice(0, 15);
}

export const sleepItems = () => SLEEP_CHOICES.map(([m, label]) => ({ label, type: "radio", checked: (settings.sleepAfter || 0) === m,
  click: () => { settings.sleepAfter = m; saveSettings(); } }));

export function wallpaperItems() {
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
    { label: "Video wallpaper", submenu: S.videoWall?.menuItems() ?? [] }]; // saved videos, Choose video…, effect (electron/video-wallpaper.js)
}

// Which AI runs the agent: Claude (if set up) and every connected provider, then a way to add more.
export const providerItems = () => {
  const auth = currentAuth();
  const items = [{ label: "AI provider", enabled: false }];
  // Private mode (ghost://local-ai): nothing to switch to until it's turned off there.
  if (privateMode(settings)) return [...items, { label: "Private mode: local model only", type: "radio", checked: true, enabled: false },
    { label: "Local AI settings…", click: () => openInternal("local-ai") }];
  if (claudeAuth()) items.push({ label: "Claude (Anthropic)", type: "radio", checked: !isProvider(auth), click: () => switchAuth(claudeAuth()) });
  for (const p of S.aiProviders.list()) {
    if (p.connected) items.push({ label: p.label, type: "radio", checked: auth === p.id, click: () => switchAuth(p.id) });
  }
  items.push({ label: "Connect another provider…", click: () => openInternal("memory") });
  items.push({ label: "If it fails, continue on another AI", type: "checkbox", checked: !!settings.fallback,
    click: () => { settings.fallback = !settings.fallback; saveSettings(); } });
  const u = S.usage.summary().total;
  items.push({ label: `This month: ${u.tasks} tasks · ${fmtTokens(u.tokens)} tokens${u.cost ? ` · ${u.cost.toFixed(2)}` : ""}`, click: () => openInternal("memory") });
  return items;
};

// Grouped: the provider, then a disabled heading over the latest models, then the older ones.
export const modelItems = () => {
  const auth = currentAuth();
  if (isProvider(auth)) {
    const current = S.aiProviders.model(auth);
    const ids = [...new Set([current, ...S.aiProviders.models(auth)])].slice(0, 40);
    return [...providerItems(), { type: "separator" }, { label: `${PROVIDERS[auth].label} models`, enabled: false },
      ...ids.map((id) => ({ label: id, type: "radio", checked: id === current, click: () => setProviderModel(auth, id) })),
      ...(S.aiProviders.models(auth).length > 40 ? [{ label: "More models on Memory & account…", click: () => openInternal("memory") }] : [])];
  }
  return [...providerItems(), { type: "separator" }, ...["latest", "older"].flatMap((group, i) => [
    ...(i ? [{ type: "separator" }] : []),
    { label: group === "latest" ? "Latest" : "Older models", enabled: false },
    ...MODELS.filter((m) => m.group === group).map((m) => ({ label: m.note ? `${m.label}  ·  ${m.note}` : m.label,
      type: "radio", checked: m.id === currentModel(), click: () => setModel(m.id) })),
  ])];
};
