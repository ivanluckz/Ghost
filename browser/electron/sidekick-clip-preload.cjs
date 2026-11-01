// Bridge for the hidden replay-buffer window (ui/sidekick-clip.html, electron/sidekick.js):
// it can only hand over a finished clip and a few events.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("gpClip", {
  save(id, bytes, seconds) { ipcRenderer.send("sidekick:clip-data", { id, bytes, seconds }); },
  event(e) { ipcRenderer.send("sidekick:clip-event", e); },
});
