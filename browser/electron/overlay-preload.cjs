// Bridge for the overlay views drawn above the page (command palette, tab preview).
// Their own allow-list, so they can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["palette:query", "palette:pick", "palette:close", "preview:leave", "island:act", "island:close", "island:size", "mail:act", "mail:close", "mail:size"]);
const RECEIVE = new Set(["palette:open", "palette:items", "palette:hide", "palette:look", "preview:card", "preview:thumb", "preview:look", "island:state", "island:enter", "island:leave", "island:focus-message", "mail:state", "mail:enter", "mail:leave"]);

contextBridge.exposeInMainWorld("overlay", {
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  on(channel, cb) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
});
