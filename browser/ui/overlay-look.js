// Theme for the overlay views (palette, tab preview): the same Night/Day classes
// and accent the main UI uses, sent by main with every open (electron/main.js overlayLook).
window.applyLook = (look = {}) => {
  const b = document.body;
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
  // The motion level from Settings (look.motion: full | calm | still): .gp-rm for still, .gp-calm for calm.
  b.classList.toggle("gp-rm", matchMedia("(prefers-reduced-motion: reduce)").matches || look.motion === "still");
  b.classList.toggle("gp-calm", look.motion === "calm");
};
