// Liquid glass in the main window (ui/liquid-glass.js): how much of it is drawn (Settings, Liquid glass)
// and none in gaming mode. On Auto the engine finds out what this computer keeps smooth; main hears it
// and never lets the other views draw more (electron/appearance.js glassFound).
(() => {
  const ipc = window.api;
  let chosen = "auto", gaming = false;
  document.addEventListener("gp-glass", (e) => { if (chosen === "auto" && !gaming) ipc.send("glass:tier", e.detail.tier); });
  ipc.on("ui:glass", (m) => {
    chosen = m.glass;
    if (gaming) return;
    // A choice just made also forgets what Auto had learned; at startup it keeps that.
    if (m.chosen) GpGlass.setQuality(chosen);
    else GpGlass.start({ quality: chosen });
  });
  ipc.on("gaming:state", (m) => { gaming = !!m.on; GpGlass.start({ quality: gaming ? "solid" : chosen }); });
})();
