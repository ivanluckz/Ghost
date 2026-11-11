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

// Bound to the live setting, so switching mid-task applies from the next step.
export const modeGate = (inner) => rules.modeGate(inner, agentMode);
export const modeApproval = (ask, onAuto) => rules.modeApproval(ask, onAuto, agentMode);
export const modeNote = () => rules.modeNote(agentMode());

export function setupAgentMode({ win }) {
  const own = (e) => e.sender === win()?.webContents; // only the browser's own UI, never a web page
  ipcMain.handle("agent-mode:get", () => agentMode());
  ipcMain.on("agent-mode:set", (e, mode) => { if (own(e)) setAgentMode(mode); });
  return { get: agentMode, set: setAgentMode };
}
