// Bridge for the "Show me" overlay (ui/showme.html, electron/showme.js). Its own allow-list:
// it can't reach the main UI's channels. Generated cards and 3D scenes run in sandboxed frames
// inside it, which get no bridge at all.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["showme:ready", "showme:ask", "showme:audio", "showme:bounds", "showme:close", "showme:cancel", "showme:mute", "showme:status", "showme:three", "showme:mic",
  "showme:followup", "showme:quiz", "showme:redo", "showme:mark"]); // showme:mark: a mark's sentence started (draw it now) · click-to-ask (Ghost Render gr-ask), gr-quiz results, Redo a cached scene
const INVOKE = new Set(["showme:scene"]); // a scene card: Save to Library, Copy as image, Save as PNG, the history list, Open again
const RECEIVE = new Set(["showme:state", "showme:render", "showme:record", "showme:three", "showme:clear", "showme:grs"]); // showme:grs: Ghost Render elements as they stream in

contextBridge.exposeInMainWorld("showme", {
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  on(channel, cb) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
  invoke(channel, data) {
    return INVOKE.has(channel) ? ipcRenderer.invoke(channel, data) : Promise.resolve(null);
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
