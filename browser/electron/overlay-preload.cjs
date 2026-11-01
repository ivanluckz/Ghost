// Bridge for the overlay views drawn above the page (command palette, tab preview).
// Their own allow-list, so they can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["palette:query", "palette:pick", "palette:close", "preview:leave", "island:act", "island:close", "island:size"]);
const RECEIVE = new Set(["palette:open", "palette:items", "palette:hide", "palette:look", "preview:card", "preview:thumb", "preview:look", "island:state", "island:enter", "island:leave", "island:draft", "island:reply-result", "island:focus-message"]);

contextBridge.exposeInMainWorld("overlay", {
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  on(channel, cb) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
});

// The voice (electron/voice.js); ui/gp-voice.js turns this into window.gpVoice (the island's Ghost Mode recap).
contextBridge.exposeInMainWorld("gpVoiceIpc", {
  speak: (m) => ipcRenderer.send("voice:speak", m),
  cancel: (id) => ipcRenderer.send("voice:cancel", id),
  warm: () => ipcRenderer.send("voice:warm"),
  prefs: () => ipcRenderer.invoke("voice:prefs"),
  on: (cb) => { for (const ch of ["voice:chunk", "voice:end", "voice:error"]) ipcRenderer.on(ch, (_e, d) => cb(ch, d)); },
});
