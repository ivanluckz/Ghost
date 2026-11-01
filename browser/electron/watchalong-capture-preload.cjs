// Bridge for watch-along's hidden audio capture window (it loads meeting notes' ui/meetings-capture.html;
// electron/watchalong.js). It can only hand over audio parts and a few events.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gpCapture", {
  chunk(d) { ipcRenderer.send("watchalong:chunk", d); },
  event(e) { ipcRenderer.send("watchalong:event", e); },
});
