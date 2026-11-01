// Bridge for the watch-along side card (ui/watchalong.html, electron/watchalong.js). Its own allow-list:
// it can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["wa:ready", "wa:seek", "wa:wait", "wa:continue", "wa:auto", "wa:finish", "wa:close", "wa:expand", "wa:library"]);
const RECEIVE = new Set(["wa:state", "wa:pos"]);

contextBridge.exposeInMainWorld("wa", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
  exportAs(fmt) { return ipcRenderer.invoke("wa:export", fmt); },
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice, so this page speaks with Kokoro too.
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
