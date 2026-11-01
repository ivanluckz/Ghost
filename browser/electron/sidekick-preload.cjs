// Bridge for the game sidekick's ask box and answer card (ui/sidekick.html, electron/sidekick.js).
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["sidekick:ask", "sidekick:cancel", "sidekick:size", "sidekick:faded"]);
const RECEIVE = new Set(["sidekick:open", "sidekick:card"]);

contextBridge.exposeInMainWorld("sidekick", {
  send(channel, data) { if (SEND.has(channel)) ipcRenderer.send(channel, data); },
  on(channel, cb) { if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data)); },
});
