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

  // The silk behind the window (and the aurora or the wallpaper in its place) flows while Ghost-Prime works, in any
  // tab, and comes to rest when it stops, waits or is paused: glass over something that moves is drawn again for
  // every frame, so nothing moves for its own sake.
  ipc.on("agent:status", (s) => {
    const works = s.chats?.length ? s.chats.some((c) => c.state === "running") : s.running && !s.paused && !s.queued;
    GpGlass.flow(!!works);
  });

  // The ghosts blink. The kit's endless animation would keep the window busy in every frame for one wink in six seconds
  // (it is off in ui/fx-glass.css), so each wink is played by itself, for the ghosts that can be seen, and by all of
  // them at once: it is one ghost, and the window draws a third of a second instead of one wink after the other.
  // The working and the thinking ghost have eyes of their own.
  const wink = { transform: ["scaleY(1)", "scaleY(.12)", "scaleY(1)"] };
  const seen = (e) => { const r = e.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }); };
  setInterval(() => {
    if (document.hidden || window.__gpAsleep || gaming || window.gpMotion?.still()) return;
    for (const eyes of document.querySelectorAll(".gp-mark:not(.is-working, .is-thinking, .is-paused) .gp-mark-eyes")) {
      if (seen(eyes)) eyes.animate(wink, { duration: 320, easing: "ease-in-out" });
    }
  }, 6400);

  // More tabs than fit: a plain mouse wheel over the strip scrolls it. (Two fingers sideways still go to the next
  // space, ui/fx-spaces.js, when there are spaces.)
  const tabs = document.getElementById("tabs");
  tabs.addEventListener("wheel", (e) => {
    if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY) || document.body.classList.contains("tabs-vertical")) return;
    if (tabs.scrollWidth <= tabs.clientWidth) return;
    e.preventDefault();
    tabs.scrollLeft += e.deltaY;
  }, { passive: false });
})();
