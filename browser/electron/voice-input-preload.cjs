// Bridge for the voice input window (ui/voice-input.html, electron/voice-input.js): the push-to-talk
// pill and the conversation card. Its own allow-list: it can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["vi:ready", "vi:frames", "vi:mic", "vi:speaking", "vi:end", "vi:size", "vi:said"]);
const RECEIVE = new Set(["vi:state", "vi:mic", "vi:say", "vi:hush", "vi:look", "vi:line"]);

contextBridge.exposeInMainWorld("voiceInput", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice.
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
