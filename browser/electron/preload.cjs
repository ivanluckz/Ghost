const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["layout", "tab:new", "tab:close", "tab:activate", "tab:menu", "nav",
  "agent:send", "agent:stop", "agent:pause", "agent:resume", "agent:new", "agent:answer",
  "win:min", "win:max", "win:close", "app:menu", "shortcut",
  "bookmark:toggle", "zoom:reset", "find", "find:stop", "permission:answer",
  "download:open", "download:show", "internal:open",
  "omni:input", "omni:select", "omni:close", "omni:blur", "suggest:pick", "tabs:collapse", "agent:key", "tab:mute", "file:open", "file:show", "darkpages:set", "backdrop:set", "agent:use-login", "agent:token", "agent:provider", "chats:open", "chats:delete", "vault:answer", "model:menu", "adblock:menu", "update:restart"]);
const RECEIVE = new Set(["tabs", "agent:event", "agent:status", "ui:focus-address", "ui:toggle-sidebar", "ui:sidebar",
  "ui:theme", "win:state", "ui:find", "ui:ask", "find:result", "permission:ask", "permission:done",
  "downloads", "download:done", "omni:items", "ui:omni-done", "suggest:items", "suggest:select", "ui:tab-layout", "agent:account", "screenshot:done", "chat:load", "vault:offer", "vault:offer-done", "link:status", "agent:model", "update:ready"]);
const INVOKE = new Set(["history:suggest", "chats:list", "stt:dictate"]);
INVOKE.add("slash:list"); // the composer's "/" commands (ui/gp-slash.js, electron/slash.js)
// Tab previews and split view (electron/overlays.js).
for (const c of ["preview:show", "preview:hide", "split:ratio", "split:exit", "split:toggle"]) SEND.add(c);
RECEIVE.add("split:state");
// Startup animation and wallpaper (ui/fx-intro.js, ui/fx-wallpaper.js).
SEND.add("intro:done"); RECEIVE.add("ui:wallpaper"); INVOKE.add("intro:config"); INVOKE.add("wallpaper:get");
// Video wallpaper: colours sampled for "Match wallpaper", playback errors, its toast (ui/fx-video-chrome.js, electron/video-wallpaper.js).
SEND.add("videowall:colours"); SEND.add("videowall:error"); RECEIVE.add("videowall:toast");
// Ghost mode mini-map, voice and sounds (ui/fx-*.js).
for (const c of ["fx:minimap", "fx:minimap-click"]) SEND.add(c);
for (const c of ["media:act", "media:focus"]) SEND.add(c);
RECEIVE.add("media:state");
for (const c of ["appchat:mode", "appchat:state", "appchat:note"]) RECEIVE.add(c);
// Island lyrics, artwork colours and per-tab volume (ui/fx-lyrics.js, fx-artcolor.js, fx-volume.js).
SEND.add("tab:volume"); RECEIVE.add("lyrics:data"); RECEIVE.add("volume:state"); INVOKE.add("island:art");
for (const c of ["fx:settings", "fx:open-sidebar", "fx:minimap-data"]) RECEIVE.add(c);
// Accent, theme cross-fade origin and focus mode (ui/fx-theme.js).
SEND.add("focus-mode:set");
for (const c of ["ui:accent", "ui:theme-origin", "ui:focus-mode"]) RECEIVE.add(c);
RECEIVE.add("ui:gradient"); INVOKE.add("gradient:get"); // Browser colours: the gradient (ui/fx-theme.js, electron/browser-colours.js)
// Web panels: the strip and the open panel's header (ui/fx-panels.js, electron/panels.js).
for (const c of ["panels:toggle", "panels:close", "panels:add", "panels:menu", "panels:act", "panels:width", "panels:rect"]) SEND.add(c);
RECEIVE.add("panels:state");
// Extensions' toolbar button (electron/extensions.js) and the little touches (ui/fx-delight.js).
SEND.add("ext:menu");
// Tasks drawer, archive undo, translation offers, skill inputs (ui/app.js; electron/jobs.js, page-tools.js).
for (const c of ["tasks:get", "jobs:start", "jobs:stop", "jobs:remove", "jobs:answer", "jobs:open", "schedules:toggle", "schedules:run", "schedules:remove",
  "watchers:remove", "watchers:check", "watchers:open", "archive:undo", "translate:accept", "translate:never"]) SEND.add(c);
for (const c of ["tasks:state", "tasks:open", "tasks:attention", "skill:form", "recorder:inputs", "archive:done", "translate:offer"]) RECEIVE.add(c);
// The media island in the middle of the title bar, and its expanded panel (ui/fx-island.js, electron/island-panel.js).
RECEIVE.add("ui:asleep");
RECEIVE.add("gaming:state"); RECEIVE.add("gaming:offer"); SEND.add("gaming:set"); // gaming mode (electron/gaming.js) // the window is in the background (main.js setAsleep)
SEND.add("island:toggle"); SEND.add("island:timer"); RECEIVE.add("island:activity"); RECEIVE.add("island:open"); RECEIVE.add("island:message"); RECEIVE.add("island:timer-done"); RECEIVE.add("island:toggle-request");
// Teach by showing: the recording bar (ui/app.js, electron/recorder.js).
for (const c of ["recorder:start", "recorder:save", "recorder:discard"]) SEND.add(c);
RECEIVE.add("recorder:ui"); RECEIVE.add("recorder:saved");
// Hovering the collapsed vertical tabs opens them over a still of the page (ui/fx-peek.js).
// Pinned tabs and tab groups (electron/tabs.js).
for (const c of ["group:menu", "group:toggle", "group:set", "tab:pin"]) SEND.add(c);
RECEIVE.add("group:rename");
SEND.add("reader:toggle"); SEND.add("profile:menu"); RECEIVE.add("ui:profile"); RECEIVE.add("ui:toast");
SEND.add("vt:peek"); SEND.add("vt:peek-ready"); RECEIVE.add("vt:peek-shots"); RECEIVE.add("vt:peek-end"); RECEIVE.add("ext:state"); RECEIVE.add("ext:added");
// Spaces: the switcher in the tab strip (ui/fx-spaces.js, electron/spaces.js).
for (const c of ["spaces:switch", "spaces:step", "spaces:new", "spaces:menu"]) SEND.add(c);
RECEIVE.add("spaces:state");
// Renaming a tab in the strip (electron/tab-names.js).
SEND.add("tab:set-name"); RECEIVE.add("tab:rename");
// "Always allow on this site" / "Always ask" on a permission rule's approval card (electron/permissions.js).
SEND.add("permissions:always");
// Companions: the @name picker in the composer (ui/fx-companions.js, electron/companions.js).
SEND.add("companions:get"); SEND.add("companions:open"); RECEIVE.add("companions:state");
// "Save to library" on a reply (ui/fx-library.js, electron/library-ui.js).
SEND.add("library:save"); RECEIVE.add("library:saved");
// Plan preview & progress (ui/fx-plan.js, electron/plans.js).
RECEIVE.add("ui:autohide"); RECEIVE.add("ui:np-float"); RECEIVE.add("ah:cover-shots"); RECEIVE.add("ah:end"); SEND.add("ah:cover"); SEND.add("ah:cover-ready"); SEND.add("ah:click"); SEND.add("ah:focus-page"); SEND.add("autohide:set"); // auto-hide bars, floating now-playing pill (ui/fx-compact.js)
SEND.add("agent-mode:set"); INVOKE.add("agent-mode:get"); RECEIVE.add("agent:mode"); // PLAN / AUTO / FULL (electron/agent-mode.js)
SEND.add("plan:run"); SEND.add("plan:menu"); INVOKE.add("plan:make"); INVOKE.add("plan:mode"); RECEIVE.add("plan:state"); RECEIVE.add("plan:mode");
// Shadow agent's offer chip beside the island (ui/fx-shadow.js, electron/shadow.js).
SEND.add("shadow:tap"); SEND.add("shadow:dismiss"); RECEIVE.add("shadow:chip");
SEND.add("ghostdrop:tab"); // a tab dragged from the strip toward the ghost buddy (ui/ghost-drop-tabs.js, electron/ghost-drop.js)
// Agent duels: the split card in the Tasks drawer (ui/fx-duels.js, electron/duels.js).
for (const c of ["duels:get", "duels:open", "duels:stop"]) SEND.add(c);
RECEIVE.add("duels:state");
// Negotiator cards in the sidebar (ui/fx-negotiator.js, electron/negotiator.js).
for (const c of ["negotiator:get", "negotiator:start", "negotiator:act"]) SEND.add(c);
for (const c of ["negotiator:state", "negotiator:result", "negotiator:focus"]) RECEIVE.add(c);
// Ghost tricks: the drafted trick's card in the sidebar (ui/fx-tricks.js, electron/tricks.js).
for (const c of ["tricks:save", "tricks:dismiss", "tricks:edit"]) SEND.add(c);
SEND.add("builds:choice"); // Edit / Never on the ghost's proposal cards (ui/gp-build-card.js, electron/ghost-builds.js)
for (const c of ["tricks:draft", "tricks:saved"]) RECEIVE.add(c);

contextBridge.exposeInMainWorld("api", {
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  on(channel, cb) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
  invoke(channel, data) {
    return INVOKE.has(channel) ? ipcRenderer.invoke(channel, data) : Promise.reject(new Error(`blocked: ${channel}`));
  },
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice.
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
