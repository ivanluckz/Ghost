// Theme for the overlay views (palette, tab preview): the same Night/Day classes
// and accent the main UI uses, sent by main with every open (electron/main.js overlayLook).
// A piece that isn't shown has no size to cut a lens for, so the glass passes it by when the look changes: it would come
// back with the lens of the other half of the day (a grey middle by Day), or with none. So it starts anew, and gets its
// lens when it is there again.
const anew = () => { for (const g of document.querySelectorAll("[data-lg]")) if (!g.offsetWidth) g.setAttribute("data-lg", g.dataset.lg); };
document.addEventListener("gp-glass", anew); // more or less glass (ui/liquid-glass.js)
window.applyLook = (look = {}) => {
  // (The two players carry the kit's class on <html>, where ui/player-core.js puts the album's colours.)
  const b = document.documentElement.classList.contains("gp") ? document.documentElement : document.body;
  const was = b.className;
  b.classList.toggle("theme-day", look.theme === "day");
  // Accent: either a class the kit styles or explicit token values.
  for (const c of [...b.classList]) if (c.startsWith("accent-") && c !== look.accentClass) b.classList.remove(c);
  if (look.accentClass) b.classList.add(look.accentClass);
  // Vars from an earlier look (a wallpaper colour since switched off) must not linger.
  for (const k of [...b.style]) if (k.startsWith("--gpa-")) b.style.removeProperty(k);
  for (const [k, v] of Object.entries(look.vars ?? {})) if (k.startsWith("--gp")) b.style.setProperty(k, v);
  // The browser gradient (electron/browser-colours.js): its classes and --gpg-*/--gpf-* tokens (ui/fx-accent.css).
  for (const k of [...b.style]) if (k.startsWith("--gpg-") || k.startsWith("--gpf-")) b.style.removeProperty(k);
  for (const c of [...b.classList]) if (c === "gp-grad" || c === "gp-follow" || c.startsWith("gpf-")) b.classList.remove(c);
  for (const [k, v] of Object.entries(look.grad?.vars ?? {})) if (/^--gp[gf]-/.test(k)) b.style.setProperty(k, v);
  for (const c of look.grad?.cls ?? []) if (/^(gp-grad|gp-follow|gpf-[a-z]+)$/.test(c)) b.classList.add(c);
  // Reduced motion: the system's setting (fx-motion.css styles .gp-rm).
  b.classList.toggle("gp-rm", matchMedia("(prefers-reduced-motion: reduce)").matches);
  // A view comes in its new look at once: fading over from the old one would show that one first (.ov-now is in ui/overlay-glass.css).
  if (b.className !== was) { b.classList.add("ov-now"); void b.offsetWidth; b.classList.remove("ov-now"); anew(); }
  // As much liquid glass as the main window draws (electron/appearance.js), in the views that load it.
  window.GpGlass?.start({ quality: look.glass, drift: 0 });
};
