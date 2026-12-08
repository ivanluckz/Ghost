// What both player pages share: the floating player (ui/desktop-player.js, also Chrome's picture-in-picture copy)
// and the in-window pill (ui/now-playing.js). Each page loads this first and builds on window.GPPlayer:
//   fmt(sec) "1:23"                         stepVolume(v, d) → v + d, within 0…1, to the percent
//   createClock({ seekHold })               the song's clock (see below)
//   applyTint(st)                           the day/night theme and the album's colours (st.theme, st.tint)
//   artSetter(img) → set(url)               a new cover fades in once loaded; the old one dims until then
//   fitTitle(box)                           a long title slides to show the rest (cut off with "…" for reduced motion)
//   bindSeek(el, { canSeek, dur, pos, seek(t), scrub(f | null), readout(text, ms) })   click/drag the bar, ←/→ keys
//   bindWheelVolume(el, { volume() → v | null, change(v) })                           scroll for volume, by 5%
(() => {
  "use strict";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const fmt = (sec) => {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), x = String(sec % 60).padStart(2, "0");
    return h ? `${h}:${String(m).padStart(2, "0")}:${x}` : `${m}:${x}`;
  };
  const stepVolume = (v, d) => Math.round(Math.min(1, Math.max(0, v + d)) * 100) / 100;

  // The song's clock. Each update says where the song was and WHEN that was read (st.at), so it isn't late by however
  // long the update took. Small differences (under 0.4 s) are eased in, so nothing flickers; bigger ones (a seek, a new
  // song) jump. What was just asked for (play/pause, a seek, a volume) holds until an update agrees, so an update read
  // before the player acted can't undo it (the button flipping back, a volume step lost, the bar jumping back).
  //   take(st) → st (with those laid over)   now()   toggle(playing)   seek(t)   volume(v)
  function createClock({ seekHold = 1600 } = {}) {
    let c = { base: 0, t: Date.now(), rate: 1, playing: false, key: "" };
    let pendingPlay = null, pendingSeek = null, pendingVolume = null;
    const now = () => (c.playing ? c.base + ((Date.now() - c.t) / 1000) * c.rate : c.base);
    const rebase = (playing, rate = c.rate) => { c = { base: now(), t: Date.now(), rate, playing, key: c.key }; };
    function sync(st) {
      const key = st.key ?? `${st.title}|${st.artist}`, rate = st.rate || 1, playing = !!st.playing, at = st.at || Date.now();
      const fresh = Math.max(0, (st.position ?? 0) + (playing ? ((Date.now() - at) / 1000) * rate : 0));
      if (pendingSeek && pendingSeek.key === key && Date.now() < pendingSeek.until) {
        const expect = pendingSeek.pos + (c.playing ? ((Date.now() - pendingSeek.at) / 1000) * rate : 0);
        if (Math.abs(fresh - expect) > 1.5) { if (playing !== c.playing) rebase(playing, rate); return; } // from before the seek
      }
      pendingSeek = null;
      const was = now();
      const small = c.key === key && c.playing && playing && Math.abs(fresh - was) < 0.4;
      c = { base: small ? was + (fresh - was) * 0.35 : fresh, t: Date.now(), rate, playing, key };
    }
    return {
      now,
      take(st) {
        let held = false;
        if (pendingPlay && pendingPlay.key === (st.key ?? "") && Date.now() < pendingPlay.until) {
          if (!!st.playing === pendingPlay.playing) pendingPlay = null; else { st = { ...st, playing: pendingPlay.playing }; held = true; }
        } else pendingPlay = null;
        if (pendingVolume && Date.now() < pendingVolume.until) {
          if (st.volume != null && Math.abs(st.volume - pendingVolume.v) < 0.005) pendingVolume = null; else st = { ...st, volume: pendingVolume.v };
        } else pendingVolume = null;
        if (!held) sync(st);
        return st;
      },
      toggle(playing) { pendingPlay = { key: c.key, playing, until: Date.now() + 1800 }; rebase(playing); },
      seek(t) { c = { ...c, base: t, t: Date.now() }; pendingSeek = { key: c.key, pos: t, at: Date.now(), until: Date.now() + seekHold }; },
      volume(v) { pendingVolume = { v, until: Date.now() + 1500 }; },
    };
  }

  function applyTint(st) {
    const day = st.theme === "day", p = st.tint, root = document.documentElement;
    root.classList.toggle("theme-day", day);
    if (p) {
      root.style.setProperty("--tint-bg", day ? p.bgLight : p.bgDark);
      root.style.setProperty("--tint-fg", day ? p.fgLight : p.fgDark);
      root.style.setProperty("--accent", day ? p.accentLight : p.accentDark);
      root.style.setProperty("--accent-ink", day ? p.bgLight : p.bgDark);
    } else for (const v of ["--tint-bg", "--tint-fg", "--accent", "--accent-ink"]) root.style.removeProperty(v);
    document.body.classList.toggle("tinted", !!p);
  }

  function artSetter(img) {
    let shown = null;
    const blank = () => { img.removeAttribute("src"); img.classList.add("none"); img.classList.remove("swap"); };
    return (url) => {
      url = url || "";
      if (url === shown) return;
      shown = url;
      if (!url) return blank();
      img.classList.add("swap");
      const pre = new Image();
      pre.onload = () => { if (shown === url) { img.src = url; img.classList.remove("none", "swap"); } };
      pre.onerror = () => { if (shown === url) blank(); };
      pre.src = url;
    };
  }

  function fitTitle(box) {
    box.classList.remove("marquee");
    const over = box.scrollWidth - box.clientWidth; // the box's, not the inline title's (that has none)
    if (over > 4 && !reduced.matches) {
      box.style.setProperty("--shift", `${-over - 14}px`);
      box.style.setProperty("--dur", `${Math.min(18, Math.max(6, over / 16 + 4))}s`);
      box.classList.add("marquee");
    }
  }

  // The progress bar: pointing at it shows the time, dragging previews (scrub(f)), letting go seeks; ←/→ 5 s,
  // PageUp/PageDown 15 s, Home/End, Esc cancels a drag.
  function bindSeek(el, { canSeek, dur, pos, seek, scrub = () => {}, readout }) {
    let f = null;
    const at = (e) => { const r = el.getBoundingClientRect(); return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)); };
    const show = (x, ms) => readout(`${fmt(x * dur())} / ${fmt(dur())}`, ms);
    const end = (e, apply) => {
      if (f == null) return;
      const to = apply && e ? at(e) : null;
      f = null;
      el.classList.remove("drag");
      readout(null, 500);
      scrub(null);
      if (to != null) seek(to * dur());
    };
    el.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 || !canSeek()) return;
      e.preventDefault();
      try { el.setPointerCapture(e.pointerId); } catch {}
      f = at(e);
      el.classList.add("drag");
      show(f, 60_000);
      scrub(f);
    });
    el.addEventListener("pointermove", (e) => {
      if (f != null) { f = at(e); show(f, 60_000); scrub(f); } else if (canSeek()) show(at(e), 900);
    });
    el.addEventListener("pointerup", (e) => end(e, true));
    el.addEventListener("pointercancel", () => end(null, false));
    el.addEventListener("lostpointercapture", () => end(null, false));
    el.addEventListener("keydown", (e) => {
      if (!canSeek()) return;
      const step = { ArrowLeft: -5, ArrowRight: 5, PageDown: -15, PageUp: 15 }[e.key];
      const to = step != null && !e.shiftKey ? pos() + step : e.key === "Home" ? 0 : e.key === "End" ? dur() - 2 : null;
      if (to != null) { e.preventDefault(); e.stopPropagation(); seek(to); readout(`${fmt(Math.max(0, to))} / ${fmt(dur())}`, 1200); }
      else if (e.key === "Escape" && f != null) { e.stopPropagation(); end(null, false); }
    });
  }

  function bindWheelVolume(el, { volume, change }) {
    let acc = 0;
    el.addEventListener("wheel", (e) => {
      const v = volume();
      if (v == null) return;
      e.preventDefault();
      acc += e.deltaY;
      if (Math.abs(acc) < 40) return;
      const next = stepVolume(v, acc < 0 ? 0.05 : -0.05);
      acc = 0;
      change(next);
    }, { passive: false });
  }

  window.GPPlayer = { fmt, stepVolume, createClock, applyTint, artSetter, fitTitle, bindSeek, bindWheelVolume };
})();
