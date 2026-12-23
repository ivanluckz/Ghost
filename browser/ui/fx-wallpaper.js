// The wallpaper, blurred and dimmed, behind the main window's chrome (fx-wallpaper.css).
(() => {
  const api = window.api;
  if (!api?.invoke) return;
  const wall = document.createElement("div");
  wall.className = "gp-wall";
  wall.hidden = true;
  wall.setAttribute("aria-hidden", "true");
  const aurora = document.querySelector("body > .gp-aurora");
  if (aurora) aurora.after(wall); else document.body.prepend(wall);

  let shown = null;
  function apply(w) {
    shown = w;
    const id = w?.id ?? "ghost";
    // An image without its thumbnail falls back to the aurora rather than a flat colour.
    wall.hidden = id === "ghost" || (id === "image" && !w.thumb);
    document.body.classList.toggle("has-wall", !wall.hidden); // the silk steps aside (fx-glass.css)
    wall.dataset.wp = id;
    wall.style.backgroundImage = id === "image" && w.thumb ? `url("${w.thumb}")` : "";
    // A live scene behind the chrome is a still frame: animating under the blurred glass costs battery.
    window.gpLive?.unmount(wall);
    if (id.startsWith("live-")) window.gpLive?.mount(wall, id, { still: true });
    // A video wallpaper (fx-video-chrome.js, electron/video-wallpaper.js): its shader canvas fills the layer.
    if (id === "video" && w.video) window.gpVideoChrome?.show(wall, w.video); else window.gpVideoChrome?.hide();
    // A gradient the user made: drawn from its settings, in the current theme.
    if (w?.gradient) window.gpGradient?.apply(wall, w.gradient, { day: document.body.classList.contains("theme-day") });
    else delete wall.dataset.motion;
  }
  api.invoke("wallpaper:get").then(apply).catch(() => {});
  api.on("ui:wallpaper", apply);
  // Night and Day draw a custom gradient differently: redraw when the theme changes.
  new MutationObserver(() => { if (shown?.gradient && shown.id !== "video") apply(shown); }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
})();
