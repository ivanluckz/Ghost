// Bridge for the link peek's frame (ui/peek.html) and the mini window's toolbar (ui/mini.html).
// Their own allow-list, so they can't reach the main UI's channels.
const { contextBridge, ipcRenderer } = require("electron");

const SEND = new Set(["peek:close", "peek:promote", "peek:inset", "mini:act"]);
const RECEIVE = new Set(["peek:open", "peek:state", "peek:summary", "peek:close", "mini:state"]);

contextBridge.exposeInMainWorld("overlay", {
  send(channel, data) {
    if (SEND.has(channel)) ipcRenderer.send(channel, data);
  },
  on(channel, cb) {
    if (RECEIVE.has(channel)) ipcRenderer.on(channel, (_e, data) => cb(data));
  },
});
