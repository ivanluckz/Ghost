// Bridge for the hidden meeting-notes capture window (ui/meetings-capture.html, electron/meetings.js):
// it can only hand over audio chunks and a few events.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gpCapture", {
  chunk(d) { ipcRenderer.send("meetings:chunk", d); },
  event(e) { ipcRenderer.send("meetings:event", e); },
});
