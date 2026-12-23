// Bridge for the "Add web panel" view (electron/panels.js). Its own allow-list, so the
// dialog can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["panelAdd:pick", "panelAdd:close"]);
const RECEIVE = new Set(["panelAdd:open", "panelAdd:hide", "panelAdd:icon", "panelAdd:error"]);

contextBridge.exposeInMainWorld("panelAdd", {
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  on(channel, cb) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
});
