// "Talk" in the expanded island's Quick actions: starts (or ends) a voice conversation with
// Ghost-Prime (electron/voice-input.js; the same as Ctrl+Alt+T or Ctrl+K → Talk with Ghost-Prime).
// Runs beside island-panel.js.
(() => {
  const btn = document.getElementById("talk-go");
  if (btn) btn.onclick = () => window.overlay.send("island:act", { action: "talk" });
})();
