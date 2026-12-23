// Startup animation over the main window (styles in fx-intro.css). Runs before
// app.js so the cover is up before the first paint. The main process decides
// whether it plays (setting, GP_NO_INTRO) and keeps the page view hidden until
// "intro:done", because the native view would otherwise draw over the cover.
(() => {
  const api = window.api;
  if (!api?.invoke) return; // not in the app (e.g. test/ui-preview.js)
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (reduced) { document.documentElement.dataset.intro = "skipped"; api.invoke("intro:config", { reduced }).catch(() => {}); return; }

  const cover = document.createElement("div");
  cover.className = "gp-intro";
  cover.setAttribute("aria-hidden", "true");
  cover.innerHTML = '<div class="gp-intro-mark"><svg class="gp-mark hot" viewBox="0 0 32 32">'
    + '<defs><linearGradient id="gpIntroBody" x1="0" y1="0" x2="0" y2="1"><stop class="s1" offset="0"></stop><stop class="s2" offset=".38"></stop><stop class="s3" offset=".78"></stop><stop class="s4" offset="1"></stop></linearGradient></defs>'
    + '<path d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z" fill="url(#gpIntroBody)"></path>'
    + '<path class="gp-mark-eyes" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"></path></svg></div><i class="gp-intro-line"></i>';
  document.body.append(cover);

  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true;
    document.documentElement.dataset.intro = "skipped";
    cover.remove();
    api.send("intro:done");
  };
  // If the main process is slow to answer, show the UI rather than a blank cover.
  const giveUp = setTimeout(finish, 400);

  api.invoke("intro:config", { reduced }).then(({ play, theme, accent, accentVars } = {}) => {
    clearTimeout(giveUp);
    if (finished) return;
    if (!play) { finish(); return; }
    document.querySelector('link[rel="expect"]')?.remove(); // the cover is the first picture, and it needn't wait for the scripts (ui/index.html)
    // The accent's tokens (fx-accent.css) live on the .gp body; fx-theme.js keeps this class in sync later.
    if (accent && accent !== "crimson") document.body.classList.add(`accent-${accent}`);
    for (const [k, v] of Object.entries(accentVars ?? {})) document.body.style.setProperty(k, v); // "custom": a wallpaper colour
    cover.classList.toggle("is-day", theme === "day");
    cover.classList.add("is-playing");
    document.documentElement.dataset.intro = "played"; // lets tests tell whether it ran
    // Bring the page in as the cover starts to fade, then drop the cover. Counted from when the animation really runs:
    // the very first picture takes a while, and the end of the fade would be cut off. (A window nobody sees draws none.)
    const count = () => {
      setTimeout(() => api.send("intro:done"), 700);
      setTimeout(() => { finished = true; cover.remove(); }, 1020);
    };
    const runs = document.hidden ? null : cover.getAnimations({ subtree: true })[0];
    if (runs) runs.ready.then(count, count); else count();
  }).catch(finish);
})();
