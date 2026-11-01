// Bridge for the companion ghosts' window (ui/ghost-crew.html, electron/ghost-crew.js). Its own allow-list.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["crew:ready", "crew:hit", "crew:click"]);
const RECEIVE = new Set(["crew:state"]);

contextBridge.exposeInMainWorld("crewBridge", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
});

// The voice (electron/voice.js), for companions that have one; ui/gp-voice.js turns this into window.gpVoice.
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
