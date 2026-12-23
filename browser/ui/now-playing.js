// The floating now-playing pill's page (ui/now-playing.html; electron/now-playing.js sends "np:state").
// Seek by clicking or dragging the bar (the time shows while you point at it), scroll over the pill for volume,
// play/pause flips at once, the pill takes the album's colours (state.tint), long titles slide. The clock, seeking,
// colours, artwork and title come from ui/player-core.js (shared with the floating player).
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const { createClock, applyTint, artSetter, fitTitle, bindSeek, bindWheelVolume } = window.GPPlayer;
  const PAUSE = "M7 5h4v14H7zM13 5h4v14h-4z", PLAY = "M8 5v14l11-7z";
  const clock = createClock();
  const setArt = artSetter($("art"));
  let s = null, scrub = null, readoutUntil = 0, up = false;
  const dur = () => (s?.duration > 0 ? s.duration : 0);
  const pos = () => { const d = dur(), p = Math.max(0, clock.now()); return d ? Math.min(d, p) : p; };
  const canSeek = () => dur() > 0 && s?.canSeek !== false;
  const artist = () => s.artist || s.host || "";

  function render() {
    if (s.look) window.applyLook(s.look);
    applyTint(s);
    document.body.classList.toggle("paused", !s.playing);
    const title = s.title || s.pageTitle || "Spotify";
    if ($("tt").textContent !== title) { $("tt").textContent = title; $("t").title = title; requestAnimationFrame(() => fitTitle($("t"))); }
    if (Date.now() > readoutUntil && !scrub) { $("a").textContent = artist(); $("a").classList.remove("time"); }
    setArt(s.artwork);
    const go = s.app ? "Go to Spotify" : "Go to the tab";
    $("go").title = go; $("go").setAttribute("aria-label", go);
    $("ic").setAttribute("d", s.playing ? PAUSE : PLAY);
    $("toggle").setAttribute("aria-label", s.playing ? "Pause" : "Play");
    $("prev").disabled = s.canPrev === false;
    $("next").disabled = s.canNext === false;
    $("seek").setAttribute("aria-disabled", String(!canSeek()));
    $("seek").setAttribute("aria-valuemax", String(Math.round(dur())));
  }

  function tick() {
    if (!s) return;
    $("seek").style.setProperty("--f", (scrub ?? (dur() ? pos() / dur() : 0)).toFixed(4));
    if (!scrub && Date.now() > readoutUntil && $("a").classList.contains("time")) { $("a").textContent = artist(); $("a").classList.remove("time"); }
  }
  setInterval(tick, 200);
  // The time (or volume) in place of the artist for a moment. readout(null, ms): what's shown goes in ms.
  function readout(text, ms = 1200) {
    if (text != null) { $("a").textContent = text; $("a").classList.add("time"); }
    readoutUntil = Date.now() + ms;
  }

  // The pill wells up out of the corner of the page and sinks back into it; main hides the layer after that.
  window.np.on((st) => {
    if (st.gone) { up = false; return window.GpOverlay.shut($("np")); }
    s = clock.take(st);
    render(); tick();
    if (!up) { up = true; window.GpOverlay.open($("np"), { from: { x: 0, y: innerHeight } }); }
  });

  bindSeek($("seek"), {
    canSeek, dur, pos, readout,
    seek: (t) => { if (!canSeek()) return; t = Math.max(0, Math.min(t, dur() - 0.5)); clock.seek(t); window.np.act("seekto", t); tick(); },
    scrub: (f) => { scrub = f; tick(); },
  });
  // Scroll over the pill: volume (the tab's own level, or the Spotify app's).
  bindWheelVolume($("np"), {
    volume: () => s?.volume ?? null,
    change: (v) => { s = { ...s, volume: v }; clock.volume(v); readout(`Volume ${Math.round(v * 100)}%`); window.np.act("volume", v); },
  });

  $("toggle").onclick = () => {
    if (!s) return;
    const playing = !s.playing;
    clock.toggle(playing);
    s = { ...s, playing };
    render();
    window.np.act("toggle");
  };
  $("prev").onclick = () => window.np.act("previoustrack");
  $("next").onclick = () => window.np.act("nexttrack");
  $("go").onclick = $("t").onclick = () => window.np.open();
  addEventListener("keyup", (e) => { if (e.key === " " && e.target.closest?.("button")) e.preventDefault(); });
})();
