// Tab lock: while Ghost-Prime's agent works in a tab, that tab ignores the user's own clicks and keys, so a
// stray click can't move the caret and have the agent carry on typing in the wrong field (like a shared
// doc's "someone is typing here" lock). Scrolling and moving the mouse still work, to watch it.
// The agent's own input (Playwright, over the DevTools protocol) arrives as the same events, so while one of its
// page actions runs, only what that action said it would do gets through: a click on its target, the keys it types
// (src/agent-input.js). A click elsewhere, or other keys, during the action is still held.
// "Take over" (pause) unlocks the tab at once. On by default: settings.tabLock = false turns it off
// (Settings → AI & agent → "Lock the tab while Ghost-Prime works", electron/settings-hub.js).
//   setupTabLock({ app, settings, send, workingIn(wc) → bool })   workingIn: an unpaused sidebar run uses wc

import { agentInput } from "../src/agent-input.js";

const BLOCKED_MOUSE = new Set(["mouseDown", "mouseUp", "contextMenu"]);

export function setupTabLock({ app, settings, send, workingIn }) {
  let lastNote = 0;
  const locked = (wc) => settings.tabLock !== false && workingIn(wc);
  // The agent's own clicks and keys come in as ordinary events too: let through only the ones its running action
  // said it would make (a click on its target, the keys it's typing). The user's input meanwhile stays held.
  const zoom = (wc) => { try { return wc.getZoomFactor() || 1; } catch { return 1; } };
  const agentsMouse = (wc, m) => agentInput.mouseIsAgents(m.x / zoom(wc), m.y / zoom(wc));
  const note = () => {
    if (Date.now() - lastNote < 4000) return;
    lastNote = Date.now();
    send("ui:toast", "Ghost-Prime is working in this tab. Take over to use it (or press Esc in the sidebar to stop).");
  };
  const watch = (wc) => {
    wc.on("before-mouse-event", (e, mouse) => { if (mouse.type !== "mouseMove") console.error("LOCKDBG", agentInput.active(), JSON.stringify(mouse)); if (BLOCKED_MOUSE.has(mouse.type) && locked(wc) && !agentsMouse(wc, mouse)) { e.preventDefault(); if (mouse.type === "mouseDown") note(); } });
    wc.on("before-input-event", (e, input) => { console.error("LOCKDBG", agentInput.active(), JSON.stringify(input)); if (locked(wc) && !agentInput.keyIsAgents(input.key)) { e.preventDefault(); if (input.type === "keyDown") note(); } });
  };
  app.on("web-contents-created", (_e, wc) => watch(wc));
  return { locked };
}
