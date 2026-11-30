// Bridge for the desktop player (ui/desktop-player.html, electron/desktop-player.js): its own allow-list.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dp", {
  act: (action) => ipcRenderer.send("dp:act", { action }),
  open: () => ipcRenderer.send("dp:open"),
  size: (big) => ipcRenderer.send("dp:size", !!big),
  hide: () => ipcRenderer.send("dp:hide"),
  float: () => ipcRenderer.send("dp:float"),
  onState: (cb) => ipcRenderer.on("dp:state", (_e, s) => cb(s)),
  onLyrics: (cb) => ipcRenderer.on("dp:lyrics", (_e, l) => cb(l)),
});
