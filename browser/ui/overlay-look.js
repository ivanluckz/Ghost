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
  // Reduced motion: the app's setting or the system's (fx-motion.css styles .gp-rm).
  b.classList.toggle("gp-rm", !!look.reduced || matchMedia("(prefers-reduced-motion: reduce)").matches);
  // Glass style (Settings → Appearance): soap-bubble films on the view's panels (ui/gp-bubble.js,
  // loaded on first use). Views whose look doesn't say yet get the default, bubbles.
  b.classList.toggle("glass-bubble", look.glass !== "liquid");
  if (look.glass !== "liquid" && !document.querySelector("script[data-gp-bubble]")) {
    const s = document.createElement("script");
    s.src = "gp-bubble.js";
    s.dataset.gpBubble = "";
    document.head.append(s);
  }
};
