// The floating now-playing pill's page (ui/now-playing.html; electron/now-playing.js sends "np:state").
(() => {
  const $ = (id) => document.getElementById(id);
  const PAUSE = "M7 5h4v14H7zM13 5h4v14h-4z", PLAY = "M8 5v14l11-7z";
  let s = null, at = 0;
  window.np.on((st) => {
    s = st; at = Date.now();
    if (st.look?.theme === "day") document.documentElement.classList.add("theme-day"); else document.documentElement.classList.remove("theme-day");
    $("t").textContent = st.title || st.pageTitle || "Spotify";
    $("a").textContent = st.artist || st.host || "";
    if (st.artwork) $("art").src = st.artwork; else $("art").removeAttribute("src");
    $("ic").setAttribute("d", st.playing ? PAUSE : PLAY);
    $("toggle").setAttribute("aria-label", st.playing ? "Pause" : "Play");
    tick();
  });
  function tick() {
    if (!s?.duration) { $("pos").style.width = "0"; return; }
    const p = Math.min(s.duration, (s.position ?? 0) + (s.playing ? (Date.now() - at) / 1000 * (s.rate || 1) : 0));
    $("pos").style.width = `${(p / s.duration) * 100}%`;
  }
  setInterval(tick, 1000);
  $("toggle").onclick = () => window.np.act("toggle");
  $("prev").onclick = () => window.np.act("previoustrack");
  $("next").onclick = () => window.np.act("nexttrack");
  $("art").onclick = $("meta").onclick = () => window.np.open();
})();
