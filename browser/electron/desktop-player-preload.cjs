// Bridge for the desktop player (ui/desktop-player.html, electron/desktop-player.js): its own allow-list.
// The Chrome picture-in-picture copy of the page gets the same window.dp over HTTP (electron/player-server.js SHIM),
// minus float() and menu(), which only make sense in this window.
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("dp", {
  // toggle | nexttrack | previoustrack | seekto (s) | volume (0..1) | shuffle (bool) | repeat (None|Track|Playlist)
  // | retry (lyrics) | offset (lyrics timing, s)
  act: (action, arg) => ipcRenderer.send("dp:act", { action, arg }),
  open: () => ipcRenderer.send("dp:open"),
  size: (big) => ipcRenderer.send("dp:size", !!big),
  hide: () => ipcRenderer.send("dp:hide"),
  float: () => ipcRenderer.send("dp:float"),
  menu: () => ipcRenderer.send("dp:menu"),
  onState: (cb) => ipcRenderer.on("dp:state", (_e, s) => cb(s)),
  onLyrics: (cb) => ipcRenderer.on("dp:lyrics", (_e, l) => cb(l)),
  onLeave: (cb) => ipcRenderer.on("dp:leave", () => cb()),
});
