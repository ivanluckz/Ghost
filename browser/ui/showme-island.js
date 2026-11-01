// "Show me" in the expanded island: ask about the page you're on and get the answer drawn over it
// (electron/showme.js; the same as Alt+S). Runs beside island-panel.js.
// It's the first tile in Quick actions (island-panel.html).
(() => {
  const btn = document.getElementById("showme-go");
  if (btn) btn.onclick = () => window.overlay.send("island:act", { action: "showme" });
})();
