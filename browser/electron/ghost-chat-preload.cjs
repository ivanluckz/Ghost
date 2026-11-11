// Bridge for the ghost chat panel (ui/ghost-chat.html, electron/ghost-chat.js). Its own allow-list:
// it can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["gchat:ready", "gchat:send", "gchat:answer", "gchat:close", "gchat:sidebar", "gchat:menu", "gchat:voice", "gchat:mic", "gchat:speaking", "gchat:size"]);
SEND.add("builds:choice"); // Edit / Never on the ghost's proposal cards (ui/gp-build-card.js, electron/ghost-builds.js)
const RECEIVE = new Set(["gchat:state", "gchat:focus", "gchat:speak", "gchat:side", "gchat:closing", "gchat:at"]);
const INVOKE = new Set(["slash:list"]); // the "/" commands (electron/slash.js)

contextBridge.exposeInMainWorld("ghostChat", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
  invoke(channel, data) { return INVOKE.has(channel) ? ipcRenderer.invoke(channel, data) : Promise.reject(new Error(`blocked: ${channel}`)); },
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice, so replies speak with Kokoro.
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
