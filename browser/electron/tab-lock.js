// Tab lock: while Ghost-Prime's agent works in a tab, that tab ignores the user's own clicks and keys, so a
// stray click can't move the caret and have the agent carry on typing in the wrong field (like a shared
// doc's "someone is typing here" lock). Scrolling and moving the mouse still work, to watch it.
// The agent's own input comes over the DevTools protocol (Playwright), which these events don't see.
// "Take over" (pause) unlocks the tab at once. On by default: settings.tabLock = false turns it off
// (Settings → AI & agent → "Lock the tab while Ghost-Prime works", electron/settings-hub.js).
//   setupTabLock({ app, settings, send, workingIn(wc) → bool })   workingIn: an unpaused sidebar run uses wc

const BLOCKED_MOUSE = new Set(["mouseDown", "mouseUp", "contextMenu"]);

export function setupTabLock({ app, settings, send, workingIn }) {
  let lastNote = 0;
  const locked = (wc) => settings.tabLock !== false && workingIn(wc);
  const note = () => {
    if (Date.now() - lastNote < 4000) return;
    lastNote = Date.now();
    send("ui:toast", "Ghost-Prime is working in this tab. Take over to use it (or press Esc in the sidebar to stop).");
  };
  const watch = (wc) => {
    wc.on("before-mouse-event", (e, mouse) => { if (BLOCKED_MOUSE.has(mouse.type) && locked(wc)) { e.preventDefault(); if (mouse.type === "mouseDown") note(); } });
    wc.on("before-input-event", (e, input) => { if (locked(wc)) { e.preventDefault(); if (input.type === "keyDown") note(); } });
  };
  app.on("web-contents-created", (_e, wc) => watch(wc));
  return { locked };
}
