// The floating now-playing pill's page (ui/now-playing.html; electron/now-playing.js sends "np:state").
// Seek by clicking or dragging the bar (the time shows while you point at it), scroll over the pill for volume,
// play/pause flips at once, the pill takes the album's colours (state.tint), long titles slide.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const PAUSE = "M7 5h4v14H7zM13 5h4v14h-4z", PLAY = "M8 5v14l11-7z";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let s = null, scrub = null, readoutUntil = 0, wheelAcc = 0;
  let pendingPlay = null, pendingSeek = null, pendingVolume = null; // what was just asked for: a late update can't undo it
  // The song's clock: each update says where it was and when that was read (st.at).
  let clock = { base: 0, t: Date.now(), playing: false, rate: 1, key: "" };
  const now = () => (clock.playing ? clock.base + ((Date.now() - clock.t) / 1000) * clock.rate : clock.base);
  const dur = () => (s?.duration > 0 ? s.duration : 0);
  const pos = () => { const d = dur(), p = Math.max(0, now()); return d ? Math.min(d, p) : p; };
  const canSeek = () => dur() > 0 && s?.canSeek !== false;
  const fmt = (sec) => { sec = Math.max(0, Math.floor(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = String(sec % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`; };
  const keyOf = (st) => `${st?.title}|${st?.artist}`;

  function render() {
    const day = s.look?.theme === "day";
    document.documentElement.classList.toggle("theme-day", day);
    const p = s.tint, root = document.documentElement.style;
    if (p) { root.setProperty("--tint-bg", day ? p.bgLight : p.bgDark); root.setProperty("--tint-fg", day ? p.fgLight : p.fgDark); root.setProperty("--accent", day ? p.accentLight : p.accentDark); }
    else for (const v of ["--tint-bg", "--tint-fg", "--accent"]) root.removeProperty(v);
    document.body.classList.toggle("tinted", !!p);
    document.body.classList.toggle("paused", !s.playing);
    const title = s.title || s.pageTitle || "Spotify";
    if ($("tt").textContent !== title) { $("tt").textContent = title; $("t").title = title; requestAnimationFrame(fitTitle); }
    if (Date.now() > readoutUntil && !scrub) { $("a").textContent = s.artist || s.host || ""; $("a").classList.remove("time"); }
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

  let artUrl = null;
  function setArt(url) {
    url = url || "";
    if (url === artUrl) return;
    artUrl = url;
    const img = $("art");
    if (!url) { img.removeAttribute("src"); return; }
    img.classList.add("swap");
    const pre = new Image();
    pre.onload = () => { if (artUrl === url) { img.src = url; img.classList.remove("swap"); } };
    pre.onerror = () => { if (artUrl === url) { img.removeAttribute("src"); img.classList.remove("swap"); } };
    pre.src = url;
  }
  function fitTitle() {
    const box = $("t");
    box.classList.remove("marquee");
    const over = box.scrollWidth - box.clientWidth;
    if (over > 4 && !reduced.matches) { box.style.setProperty("--shift", `${-over - 12}px`); box.style.setProperty("--dur", `${Math.min(16, Math.max(6, over / 14 + 4))}s`); box.classList.add("marquee"); }
  }

  window.np.on((st) => {
    const key = keyOf(st);
    if (pendingPlay && pendingPlay.key === key && Date.now() < pendingPlay.until) {
      if (!!st.playing === pendingPlay.playing) pendingPlay = null; else st = { ...st, playing: pendingPlay.playing, held: true };
    } else pendingPlay = null;
    if (pendingVolume && Date.now() < pendingVolume.until) { if (st.volume != null && Math.abs(st.volume - pendingVolume.v) < 0.005) pendingVolume = null; else st = { ...st, volume: pendingVolume.v }; } else pendingVolume = null;
    s = st;
    if (!st.held) {
      const at = st.at || Date.now(), rate = st.rate || 1;
      const fresh = Math.max(0, (st.position ?? 0) + (st.playing ? ((Date.now() - at) / 1000) * rate : 0));
      const stale = pendingSeek && pendingSeek.key === key && Date.now() < pendingSeek.until && Math.abs(fresh - (pendingSeek.pos + (Date.now() - pendingSeek.at) / 1000)) > 1.5;
      if (!stale) { pendingSeek = null; const was = now(); const small = clock.key === key && clock.playing && st.playing && Math.abs(fresh - was) < 0.4;
        clock = { base: small ? was + (fresh - was) * 0.35 : fresh, t: Date.now(), playing: !!st.playing, rate, key }; }
    }
    render();
    tick();
  });

  function tick() {
    if (!s) return;
    const f = scrub ? scrub.f : dur() ? pos() / dur() : 0;
    $("seek").style.setProperty("--f", f.toFixed(4));
    if (!scrub && Date.now() > readoutUntil && $("a").classList.contains("time")) { $("a").textContent = s.artist || s.host || ""; $("a").classList.remove("time"); }
  }
  setInterval(tick, 200);
  const readout = (text, ms = 1200) => { $("a").textContent = text; $("a").classList.add("time"); readoutUntil = Date.now() + ms; };

  function seekTo(t) {
    if (!canSeek()) return;
    t = Math.max(0, Math.min(t, dur() - 0.5));
    clock = { ...clock, base: t, t: Date.now() };
    pendingSeek = { key: clock.key, pos: t, at: Date.now(), until: Date.now() + 1600 };
    window.np.act("seekto", t);
    tick();
  }
  const seek = $("seek");
  const fracAt = (e) => { const r = seek.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
  seek.addEventListener("pointerdown", (e) => { if (e.button !== 0 || !canSeek()) return; e.preventDefault(); try { seek.setPointerCapture(e.pointerId); } catch {} scrub = { f: fracAt(e) }; seek.classList.add("drag"); readout(`${fmt(scrub.f * dur())} / ${fmt(dur())}`, 60_000); tick(); });
  seek.addEventListener("pointermove", (e) => { if (scrub) { scrub.f = fracAt(e); readout(`${fmt(scrub.f * dur())} / ${fmt(dur())}`, 60_000); tick(); } else if (canSeek()) readout(`${fmt(fracAt(e) * dur())} / ${fmt(dur())}`, 800); });
  const end = (e, apply) => { if (!scrub) return; const f = apply && e ? fracAt(e) : null; scrub = null; seek.classList.remove("drag"); readoutUntil = Date.now() + 500; if (f != null) seekTo(f * dur()); else tick(); };
  seek.addEventListener("pointerup", (e) => end(e, true));
  seek.addEventListener("pointercancel", () => end(null, false));
  seek.addEventListener("lostpointercapture", () => end(null, false));
  seek.addEventListener("keydown", (e) => {
    const step = { ArrowLeft: -5, ArrowRight: 5, PageDown: -15, PageUp: 15 }[e.key];
    if (step != null && canSeek()) { e.preventDefault(); seekTo(pos() + step); readout(`${fmt(pos())} / ${fmt(dur())}`); }
  });

  // Scroll over the pill: volume (the tab's own level, or the Spotify app's).
  $("np").addEventListener("wheel", (e) => {
    if (s?.volume == null) return;
    e.preventDefault();
    wheelAcc += e.deltaY;
    if (Math.abs(wheelAcc) < 40) return;
    const v = Math.round(Math.min(1, Math.max(0, s.volume + (wheelAcc < 0 ? 0.05 : -0.05))) * 100) / 100;
    wheelAcc = 0;
    s = { ...s, volume: v };
    pendingVolume = { v, until: Date.now() + 1500 };
    readout(`Volume ${Math.round(v * 100)}%`);
    window.np.act("volume", v);
  }, { passive: false });

  $("toggle").onclick = () => {
    if (!s) return;
    const playing = !s.playing;
    pendingPlay = { key: keyOf(s), playing, until: Date.now() + 1800 };
    clock = { base: now(), t: Date.now(), playing, rate: clock.rate, key: clock.key };
    s = { ...s, playing };
    render();
    window.np.act("toggle");
  };
  $("prev").onclick = () => window.np.act("previoustrack");
  $("next").onclick = () => window.np.act("nexttrack");
  $("go").onclick = $("t").onclick = () => window.np.open();
  addEventListener("keyup", (e) => { if (e.key === " " && e.target.closest?.("button")) e.preventDefault(); });
})();
