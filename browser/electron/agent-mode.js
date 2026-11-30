// The sidebar agent's mode setting, PLAN / AUTO / FULL: what each does is in src/agent-mode.js.
// Settings → AI & agent → Agent mode, the composer's Mode row, and Shift+Tab in the composer change it.
import { ipcMain } from "electron";
import { saveSettings, send, settings } from "./main.js";
import * as rules from "../src/agent-mode.js";

export const { MODES, autoLine } = rules;
export const agentMode = () => (MODES.includes(settings.agentMode) ? settings.agentMode : "auto");

export function setAgentMode(mode) {
  if (!MODES.includes(mode)) return agentMode();
  settings.agentMode = mode;
  saveSettings();
  send("agent:mode", mode);
  return mode;
}

// The mode on a page: its site's own (Settings → AI & agent → "Give a site its own mode"), else the global one.
export const modeAt = (url) => rules.effectiveMode(agentMode(), settings.siteModes, url);
// Bound to the live setting and the tab's current page (url: () → string), so switching mid-task, or moving
// to a site with its own mode, applies from the next step.
export const modeGate = (inner, url = () => "") => rules.modeGate(inner, () => modeAt(url()));
export const modeApproval = (ask, onAuto, url = () => "") => rules.modeApproval(ask, onAuto, () => modeAt(url()));
export const modeNote = (url = "") => rules.modeNote(modeAt(url), settings.siteModes);

export function setupAgentMode({ win }) {
  const own = (e) => e.sender === win()?.webContents; // only the browser's own UI, never a web page
  ipcMain.handle("agent-mode:get", () => agentMode());
  ipcMain.on("agent-mode:set", (e, mode) => { if (own(e)) setAgentMode(mode); });
  return { get: agentMode, set: setAgentMode };
}
