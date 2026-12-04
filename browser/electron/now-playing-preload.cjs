// Bridge for the floating now-playing pill (ui/now-playing.html, electron/now-playing.js): its own allow-list.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("np", {
  act: (action, arg) => ipcRenderer.send("np:act", { action, arg }), // toggle | nexttrack | previoustrack | seekto (s) | volume (0..1)
  open: () => ipcRenderer.send("np:open"),
  on: (cb) => ipcRenderer.on("np:state", (_e, s) => cb(s)),
});
