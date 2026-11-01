// Bridge for the lock screen (ui/lock.html, electron/lock.js). Its own allow-list: the lock
// screen can only ask to unlock, reset, and move the window; it can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const INVOKE = new Set(["lock:hello", "lock:password", "lock:reset", "lock:state"]);
const SEND = new Set(["lock:win", "lock:greeted"]);
const RECEIVE = new Set(["lock:state", "lock:unlocked", "lock:locked", "lock:look"]);

contextBridge.exposeInMainWorld("gpLock", {
  invoke: (channel, data) => (INVOKE.has(channel) ? ipcRenderer.invoke(channel, data) : Promise.reject(new Error("not allowed"))),
  send: (channel, data) => { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on: (channel, cb) => { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice (the greeting).
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
