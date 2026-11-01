// Bridge for the ghost buddy (ui/ghost-buddy.html, electron/ghost-buddy.js). Its own allow-list:
// it can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["ghost:ready", "ghost:hit", "ghost:drag", "ghost:act", "ghost:clips", "ghost:wardrobe"]);
const RECEIVE = new Set(["ghost:state", "ghost:react", "ghost:fly", "ghost:point", "ghost:cursor", "ghost:at", "ghost:anim", "ghost:addons", "ghost:expr", "ghost:voice", "ghost:outfit"]);
RECEIVE.add("ghost:menu"); // the ghost chat's "⋯" opens the quick menu (electron/ghost-chat.js)
RECEIVE.add("ghost:place"); // the desktop pet: where the ghost is inside its display-sized window (electron/ghost-pet.js)
// Drag to the ghost and Shadow's offers on it (ui/ghost-drop.js; electron/ghost-drop.js, ghost-suggest.js).
for (const c of ["ghostdrop:ready", "ghostdrop:hover", "ghostdrop:drop", "ghostdrop:act", "ghostsuggest:tap", "ghostsuggest:dismiss"]) SEND.add(c);
for (const c of ["ghostdrop:state", "ghostdrop:menu", "ghostdrop:card", "ghostsuggest:show"]) RECEIVE.add(c);
let webUtils = null;
try { ({ webUtils } = require("electron")); } catch {}

contextBridge.exposeInMainWorld("ghostBridge", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
  pathOf(file) { try { return webUtils?.getPathForFile(file) || ""; } catch { return ""; } }, // a file dropped on the ghost: its path (read only in the main process)
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice, so this page speaks with Kokoro too.
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
