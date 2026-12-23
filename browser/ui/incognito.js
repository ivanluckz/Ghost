// An incognito window's new tab (ui/incognito.html). Only its look: how much liquid glass to draw, from the
// address like the new tab's (#night.violet.lg-frosted), or found out by itself (ui/liquid-glass.js).
(() => {
  const look = () => window.GpGlass?.start({ quality: /\.lg-(full|frosted|solid)\b/.exec(location.hash)?.[1] ?? "auto" });
  look();
  addEventListener("hashchange", look); // the setting changed while the page is open (reskinPages in electron/appearance.js)
})();
