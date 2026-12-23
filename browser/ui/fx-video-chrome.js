// The video wallpaper behind the main window's chrome (fx-wallpaper.js calls show/hide). Drawn small
// (the shader blurs it), and it's the one place that samples the video for "Match wallpaper": the
// colours go to main (electron/video-wallpaper.js), which re-skins the whole app.
(() => {
  const api = window.api;
  if (!api || !window.gpVideoWall) return;
  let wall = null, toastTimer = null;
  const body = document.body;
  window.gpVideoWallState = { on: false };

  function show(layer, cfg) {
    if (!cfg) return hide();
    if (wall && wall.layer !== layer) hide();
    if (!wall) {
      wall = gpVideoWall.create(layer, {
        // Blurred behind the glass, so small and 15 fps are plenty (the new-tab page draws it full size).
        maxWidth: 400, fps: Math.min(15, cfg.fps ?? 15), sampleMs: cfg.sampleMs ?? 2000,
        onColours: (c) => api.send("videowall:colours", c),
        onError: (m) => api.send("videowall:error", m),
      });
      wall.layer = layer;
    }
    wall.set({ ...cfg, extraBlur: 6 });
    body.classList.add("gp-vw-live");
    window.gpVideoWallState = { on: true, get wall() { return wall?.state; }, cfg, get canvas() { return wall?.canvas; }, get video() { return wall?.video; } };
  }
  function hide() {
    wall?.destroy();
    wall = null;
    body.classList.remove("gp-vw-live");
    window.gpVideoWallState = { on: false };
  }
  window.gpVideoChrome = { show, hide };

  api.on("videowall:toast", ({ text } = {}) => {
    let t = document.querySelector(".gp-vw-toast");
    if (!t) { t = document.createElement("div"); t.className = "gp-vw-toast"; t.dataset.lg = "bar"; t.setAttribute("role", "status"); body.append(t); }
    t.textContent = text ?? "";
    t.classList.add("is-on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove("is-on"), 6000);
  });
})();
