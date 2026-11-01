// Bridge for the whole-screen annotation layer (ui/screen-layer.html, electron/screen-overlay.js).
// Receive-only apart from "ready": the layer never takes mouse input (it's click-through).
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["screen-layer:ready"]);
const RECEIVE = new Set(["screen-layer:draw", "screen-layer:clear"]);

contextBridge.exposeInMainWorld("screenLayer", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
});
