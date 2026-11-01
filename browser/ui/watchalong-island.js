// "Watch along" in the expanded island's Quick actions (electron/watchalong.js; the same as Alt+W).
// Runs beside island-panel.js.
(() => {
  const btn = document.getElementById("watch-go");
  if (btn) btn.onclick = () => window.overlay.send("island:act", { action: "watch-along" });
})();
