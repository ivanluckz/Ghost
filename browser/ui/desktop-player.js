// The desktop player's page (ui/desktop-player.html). electron/desktop-player.js sends "dp:state" and "dp:lyrics"
// through window.dp (electron/desktop-player-preload.cjs); in Chrome's picture-in-picture window the same page gets
// window.dp over HTTP instead (electron/player-server.js), with <body class="web">.
//   state:  { key, title, artist, album, artwork, playing, position, duration, rate, at, canSeek, canPrev, canNext,
//             volume, shuffle, loop, app, host, theme, tint, lyricsOn, open, chromeos, down, offset, idle, web }
//   lyrics: { key, status: "off" | "loading" | "ok" | "instrumental" | "none" | "error", synced: [{ t, text, words? }], plain }
// The clock, seeking, colours, artwork and title come from ui/player-core.js (shared with the in-window pill).
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const { fmt, stepVolume, createClock, applyTint, artSetter, fitTitle, bindSeek, bindWheelVolume } = window.GPPlayer;
  const dp = window.dp;
  const WEB = document.body.classList.contains("web");
  const ICON = { pause: "M7 5h4v14H7zM13 5h4v14h-4z", play: "M8 5v14l11-7z" };
  const LEAD = 0.25; // a line shows a quarter second before its time, as it starts being sung
  const H = { compact: 124, bare: 100, open: 400 }; // the window heights (electron/desktop-player.js uses the same)
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const RTL = /[֐-ࣿיִ-﷿ﹰ-ﻼ]/;

  let s = null; // the latest state
  let lyr = { status: "off" }; // the latest lyrics
  let open = false;
  let cur = -2; // the line shown as current (-1: before the first, -2: needs a redraw)
  let gap = null; // { at: line index the break follows (-1: the intro), p } while the music has no words
  let followOff = 0, lastWheel = 0; // the open lyrics stop following the song for a moment after you scroll them
  let scrub = null; // { f } while dragging the progress bar
  let readoutUntil = 0;
  let up = false; // the window's glass has opened (main shows and hides the window around that)
  const clock = createClock({ seekHold: WEB ? 2500 : 1600 }); // a seek round-trips over HTTP in Chrome's copy
  const now = clock.now;
  const setArt = artSetter($("art"));
  const dur = () => (s?.duration > 0 ? s.duration : 0);
  const pos = () => { const d = dur(), p = Math.max(0, now()); return d ? Math.min(d, p) : p; };
  const offset = () => (Number.isFinite(s?.offset) ? s.offset : 0); // + shows the lyrics later, − earlier
  const lyricTime = () => pos() + LEAD - offset();
  const songTimeFor = (lineT) => Math.max(0, lineT - LEAD + offset() + 0.02); // the inverse: when that line becomes current
  const canSeek = () => dur() > 0 && s?.canSeek !== false && !s?.idle;
  const lyricsOn = () => !!s?.lyricsOn && !s?.idle;

  // ---------- State ----------
  function sourceLabel(st) {
    if (st.idle) return st.web ? "Ghost-Prime" : "";
    if (st.app) return "Spotify app";
    const h = String(st.host ?? "").replace(/^www\./, "");
    if (/(^|\.)spotify\.com$/.test(h)) return "Spotify";
    if (h === "music.youtube.com") return "YouTube Music";
    if (/(^|\.)soundcloud\.com$/.test(h)) return "SoundCloud";
    if (/(^|\.)music\.apple\.com$/.test(h)) return "Apple Music";
    if (/(^|\.)deezer\.com$/.test(h)) return "Deezer";
    if (/(^|\.)tidal\.com$/.test(h)) return "TIDAL";
    if (/(^|\.)bandcamp\.com$/.test(h)) return "Bandcamp";
    return h;
  }

  function render() {
    const st = s;
    if (st.look) window.applyLook(st.look);
    applyTint(st);
    const b = document.body.classList;
    b.toggle("nolyrics", !lyricsOn());
    b.toggle("paused", !st.playing && !st.idle);
    b.toggle("idle", !!st.idle);
    b.toggle("down", !!st.down && !WEB);
    $("src").textContent = sourceLabel(st);
    const title = st.title || st.pageTitle || "Nothing playing";
    if ($("tt").textContent !== title) { $("tt").textContent = title; $("t").title = title; requestAnimationFrame(() => fitTitle($("t"))); }
    $("a").textContent = st.artist || (st.app ? "" : st.host) || "";
    setArt(st.artwork);
    const go = st.app ? "Go to Spotify" : st.web ? "Go to the music in Ghost-Prime" : "Go to the tab";
    $("go").title = go; $("go").setAttribute("aria-label", go);
    $("ic").setAttribute("d", st.playing ? ICON.pause : ICON.play);
    $("toggle").setAttribute("aria-label", st.playing ? "Pause" : "Play");
    $("prev").disabled = st.canPrev === false;
    $("next").disabled = st.canNext === false;
    $("float").hidden = !st.chromeos || WEB || !dp.float;
    const seek = $("seek");
    seek.setAttribute("aria-disabled", String(!canSeek()));
    seek.setAttribute("aria-valuemax", String(Math.round(dur())));
    showOffset();
    syncButtons();
    if (!lyricsOn() && open) setOpen(false);
  }

  function showOffset() {
    const o = offset();
    $("off").textContent = Math.abs(o) < 0.01 ? "in time" : `${o < 0 ? "−" : "+"}${Math.abs(o).toFixed(2).replace(/0$/, "")} s ${o < 0 ? "early" : "late"}`;
    $("sync").hidden = !(open && lyr.status === "ok" && lyr.synced?.length);
  }
  function syncButtons() { $("lyr").classList.toggle("on", open); $("lyr").setAttribute("aria-pressed", String(open)); }

  function onState(st) {
    const prevKey = s?.key;
    s = clock.take(st);
    if (!WEB && typeof st.open === "boolean" && st.open !== open) { open = st.open; applyOpen(); }
    render();
    if (!up && !WEB) { up = true; window.GpOverlay.open($("dp"), { from: { x: innerWidth / 2, y: innerHeight } }); }
    if (st.key !== prevKey) { cur = -2; gap = null; followOff = 0; $("back").hidden = true; }
    if (WEB) dp.fit?.(height());
    tick(true);
  }

  // ---------- Lyrics ----------
  function lineEl(text, i) {
    const p = document.createElement("p");
    const span = document.createElement("span");
    span.className = "ln";
    span.textContent = text || "♪";
    if (RTL.test(text)) { span.classList.add("rtl"); p.classList.add("rtl"); p.dir = "rtl"; }
    p.append(span);
    if (i != null) p.dataset.i = String(i);
    return p;
  }
  function message(text, retry) {
    const p = document.createElement("p");
    p.className = "msg";
    p.textContent = text;
    if (retry) { const b = document.createElement("button"); b.className = "retry"; b.type = "button"; b.textContent = " Retry"; b.style.cssText = "border:0;background:none;color:var(--accent);font:inherit;font-weight:650;cursor:pointer"; b.onclick = () => dp.act("retry"); p.append(b); }
    return p;
  }
  const STATUS = {
    loading: "Finding the lyrics…",
    error: "Couldn't reach the lyrics",
    none: "No lyrics for this song",
    instrumental: "♪ Instrumental",
    plain: "The lyrics aren't timed: open them with ♫",
  };

  function onLyrics(l) {
    lyr = l || { status: "off" };
    cur = -2; gap = null;
    const box = $("lyrics");
    box.replaceChildren();
    box.scrollTop = 0;
    const synced = lyr.status === "ok" && lyr.synced?.length ? lyr.synced : null;
    box.classList.toggle("synced", !!synced);
    box.classList.toggle("plain", !synced && lyr.status === "ok" && !!lyr.plain);
    if (synced) synced.forEach((line, i) => box.append(lineEl(line.text, i)));
    else if (lyr.status === "ok" && lyr.plain) for (const t of lyr.plain.split(/\r?\n/)) box.append(lineEl(t || " "));
    else box.append(message(STATUS[lyr.status === "ok" ? "none" : lyr.status] ?? "", lyr.status === "error"));
    showOffset();
    tick(true);
  }

  // Where a line ends: its last word plus a little, or a reading of its length; never past the next line. So the fill
  // stops when the phrase does, and a long break after it shows the dots instead of a line that keeps filling.
  function lineEnd(lines, i) {
    const L = lines[i], next = lines[i + 1]?.t ?? Math.min(L.t + 9, dur() || Infinity);
    let est;
    if (L.words?.length) { const w = L.words[L.words.length - 1]; est = w.t + Math.min(1.6, Math.max(0.35, w.text.trim().length * 0.11)); }
    else est = L.t + Math.min(7, Math.max(1.1, [...(L.text || "")].length * 0.085 + 0.6));
    return Math.max(L.t + 0.3, Math.min(next - 0.05, est));
  }
  // How far through line i the song is (0…1): by its words when the lyrics have word timings, else evenly.
  function lineProgress(lines, i, t) {
    const L = lines[i], end = lineEnd(lines, i);
    if (L.words?.length) {
      const total = L.words.reduce((n, w) => n + w.text.length, 0) || 1;
      let done = 0;
      for (let k = 0; k < L.words.length; k++) {
        const w = L.words[k], wEnd = L.words[k + 1]?.t ?? end;
        if (t < w.t) break;
        if (t >= wEnd) { done += w.text.length; continue; }
        done += w.text.length * Math.min(1, (t - w.t) / Math.max(0.12, wEnd - w.t));
        break;
      }
      return Math.min(1, done / total);
    }
    return Math.min(1, Math.max(0, (t - L.t) / Math.max(0.4, end - L.t)));
  }
  const lineAt = (lines, sec) => { let lo = 0, hi = lines.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].t <= sec) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; };

  function dotsEl(p) {
    const d = document.createElement("span");
    d.className = "dots";
    d.setAttribute("aria-label", "Instrumental");
    for (let k = 0; k < 3; k++) { const i = document.createElement("i"); if (p > k / 3 + 0.02) i.classList.add("on"); d.append(i); }
    return d;
  }
  function setDots(el, p) { const ds = el.querySelectorAll(".dots i"); ds.forEach((d, k) => d.classList.toggle("on", p > k / 3 + 0.02)); }

  // The compact view's line: the line being sung, the dots in a break, or what's happening with the lyrics.
  function setLine(kind, text, p) {
    const line = $("line"), now = $("now"), retry = $("retry");
    retry.hidden = kind !== "error";
    line.classList.toggle("dim", kind !== "sing");
    if (kind === "dots") {
      if (!now.querySelector(".dots")) { now.className = "ln"; now.replaceChildren(dotsEl(p)); }
      else setDots(now, p);
      return;
    }
    if (now.querySelector(".dots") || now.textContent !== text) now.textContent = text;
    now.className = kind === "sing" ? `ln sing${RTL.test(text) ? " rtl" : ""}` : "ln";
    if (kind === "sing") now.style.setProperty("--p", p.toFixed(3)); else now.style.removeProperty("--p");
  }

  function scrollToCurrent(el, smooth = true) {
    const box = $("lyrics");
    if (!el || !open) return;
    const top = el.offsetTop - box.clientHeight * 0.42 + el.offsetHeight / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: smooth && !reduced.matches ? "smooth" : "auto" });
  }

  // ---------- Every 100 ms ----------
  function tick(force = false) {
    if (!s || (document.hidden && !force)) return;
    paintBar();
    if (open) { $("el").textContent = fmt(scrub ? scrub.f * dur() : pos()); $("rem").textContent = dur() ? `−${fmt(dur() - (scrub ? scrub.f * dur() : pos()))}` : ""; }
    if (Date.now() > readoutUntil && !scrub && !$("time").hidden) { $("time").hidden = true; $("a").hidden = false; }
    if (followOff && Date.now() > followOff) { followOff = 0; $("back").hidden = true; cur = -2; }
    if (!lyricsOn()) return;
    if (lyr.key && s.key && lyr.key !== s.key) { setLine("status", STATUS.loading); return; } // another song's lyrics: never shown
    const synced = lyr.status === "ok" && lyr.synced?.length ? lyr.synced : null;
    if (!synced) {
      const kind = lyr.status === "ok" ? (lyr.plain ? "plain" : "none") : lyr.status;
      if (kind !== "off") setLine(kind === "error" ? "error" : "status", STATUS[kind] ?? "");
      if (kind === "plain" && open && !followOff && dur()) { // untimed lyrics roughly follow the song
        const box = $("lyrics"), target = (pos() / dur()) * (box.scrollHeight - box.clientHeight);
        if (Math.abs(box.scrollTop - target) > 24) box.scrollTo({ top: target, behavior: reduced.matches ? "auto" : "smooth" });
      }
      return;
    }
    // A preview while you drag the progress bar: the line at the spot you'd jump to.
    const t = scrub ? songLyricTime(scrub.f * dur()) : lyricTime();
    let i = lineAt(synced, t);
    // After the last line has been sung (the outro): no line is current any more.
    const outro = i === synced.length - 1 && t > lineEnd(synced, i) + 2;
    if (outro) i = synced.length;
    // A break: before the first line, or after a line has ended with the next one a while away.
    let g = null;
    if (i < 0 && synced[0].t > 3) g = { at: -1, from: 0, to: synced[0].t }; // an intro: dots until the first line
    else if (i >= 0 && !outro) { const end = lineEnd(synced, i), next = synced[i + 1]?.t; if (next != null && t > end + 0.15 && next - end > 3.5) g = { at: i, from: end, to: next }; }
    const gp = g ? Math.min(1, Math.max(0, (t - g.from) / Math.max(0.5, g.to - g.from))) : 0;
    if (g) setLine("dots", "", gp);
    else if (i >= 0 && !outro) setLine(synced[i].text ? "sing" : "status", synced[i].text || "♪", lineProgress(synced, i, t));
    else setLine("status", "♪");
    if (open) paintLyrics(synced, i, t, g, gp);
    cur = i;
  }
  const songLyricTime = (songT) => songT + LEAD - offset();

  let gapEl = null;
  function paintLyrics(lines, i, t, g, gp) {
    const box = $("lyrics");
    const changed = i !== cur || !!g !== !!gap || (g && gap && g.at !== gap.at);
    if (changed) {
      for (const p of box.querySelectorAll("p[data-i]")) {
        const k = Number(p.dataset.i);
        p.classList.toggle("cur", k === i && !g);
        p.classList.toggle("past", k < i || (g && k === i));
        const ln = p.firstChild;
        if (k !== i || g) { ln.classList.remove("sing"); ln.style.removeProperty("--p"); }
      }
      gapEl?.remove(); gapEl = null;
      if (g) {
        gapEl = document.createElement("p");
        gapEl.className = "gap";
        gapEl.append(dotsEl(gp));
        const after = g.at >= 0 ? box.querySelector(`p[data-i="${g.at}"]`) : null;
        if (after) after.after(gapEl); else box.prepend(gapEl);
      }
      gap = g;
      if (!followOff) scrollToCurrent(g ? gapEl : box.querySelector(`p[data-i="${i}"]`), cur !== -2);
    }
    if (g) { if (gapEl) setDots(gapEl, gp); return; }
    gap = null;
    const p = i >= 0 && i < lines.length ? box.querySelector(`p[data-i="${i}"]`) : null;
    if (p && lines[i].text) { const ln = p.firstChild; ln.classList.add("sing"); ln.style.setProperty("--p", lineProgress(lines, i, t).toFixed(3)); }
  }

  function paintBar() {
    const d = dur();
    const f = scrub ? scrub.f : d ? pos() / d : 0;
    $("seek").style.setProperty("--f", f.toFixed(4));
    if (!scrub && d && Date.now() % 1000 < 110) { $("seek").setAttribute("aria-valuenow", String(Math.round(pos()))); $("seek").setAttribute("aria-valuetext", `${fmt(pos())} of ${fmt(d)}`); }
  }
  setInterval(() => tick(), 100);
  // The lyrics box changes size when the window grows or shrinks: centre the current line again then.
  new ResizeObserver(() => { if (open) { cur = -2; gap = null; tick(true); } }).observe($("lyrics"));
  document.addEventListener("visibilitychange", () => tick(true));

  // ---------- Open and close the lyrics ----------
  function height() { return open ? H.open : lyricsOn() ? H.compact : H.bare; }
  function applyOpen() {
    document.body.classList.toggle("open", open);
    syncButtons(); showOffset();
    cur = -2; gap = null; gapEl?.remove(); gapEl = null;
    if (!open) { followOff = 0; $("back").hidden = true; }
    // Scroll to the current line once the window has grown.
    setTimeout(() => tick(true), 90);
  }
  function setOpen(v) {
    v = !!v && lyricsOn();
    if (v === open) return;
    open = v;
    applyOpen();
    if (WEB) dp.fit?.(height()); else dp.size(open);
  }

  // ---------- Seeking ----------
  function seekTo(t) {
    if (!canSeek()) return;
    t = Math.max(0, Math.min(t, dur() - 0.5));
    clock.seek(t);
    cur = -2; followOff = 0; $("back").hidden = true;
    dp.act("seekto", t);
    tick(true);
  }
  // The time (or volume) in place of the artist for a moment. readout(null, ms): what's shown goes in ms.
  function readout(text, ms = 1200) {
    if (text != null) { $("time").textContent = text; $("time").hidden = false; $("a").hidden = true; }
    readoutUntil = Date.now() + ms;
  }
  bindSeek($("seek"), { canSeek, dur, pos, seek: seekTo, readout, scrub: (f) => { scrub = f == null ? null : { f }; tick(true); } });

  // ---------- The open lyrics: scroll to read, click a line to play from there ----------
  const lyricsBox = $("lyrics");
  const pauseFollow = () => { if (!open) return; followOff = Date.now() + 5000; $("back").hidden = false; };
  lyricsBox.addEventListener("wheel", () => { lastWheel = Date.now(); pauseFollow(); }, { passive: true });
  lyricsBox.addEventListener("touchmove", () => { lastWheel = Date.now(); pauseFollow(); }, { passive: true });
  lyricsBox.addEventListener("keydown", (e) => { if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(e.key)) { e.stopPropagation(); pauseFollow(); } });
  lyricsBox.addEventListener("click", (e) => {
    if (Date.now() - lastWheel < 300) return; // the end of a scroll, not a choice
    const p = e.target.closest("p[data-i]");
    const lines = lyr.status === "ok" ? lyr.synced : null;
    if (!p || !lines?.length || !canSeek()) return;
    seekTo(songTimeFor(lines[Number(p.dataset.i)].t));
  });
  $("back").onclick = () => { followOff = 0; $("back").hidden = true; cur = -2; tick(true); };

  // ---------- Buttons ----------
  function toggle() {
    if (!s || s.idle) return;
    const playing = !s.playing;
    clock.toggle(playing);
    s = { ...s, playing };
    render();
    dp.act("toggle");
  }
  $("toggle").onclick = toggle;
  $("prev").onclick = () => dp.act("previoustrack");
  $("next").onclick = () => dp.act("nexttrack");
  $("lyr").onclick = () => setOpen(!open);
  $("go").onclick = () => dp.open();
  $("t").onclick = () => dp.open();
  $("x").onclick = () => dp.hide();
  $("float").onclick = () => dp.float?.();
  $("line").onclick = (e) => { if (e.target.closest("#retry")) return; if (lyr.status === "ok") setOpen(true); };
  $("retry").onclick = () => dp.act("retry");
  const nudge = (d) => { const v = Math.round((offset() + d) * 4) / 4; s = { ...s, offset: v }; showOffset(); cur = -2; dp.act("offset", v); tick(true); };
  $("earlier").onclick = () => nudge(-0.25);
  $("later").onclick = () => nudge(0.25);
  $("off").onclick = () => nudge(-offset());

  // Volume: the tab's own level, or the Spotify app's. Scroll over the controls (scrolling the lyrics scrolls them).
  function setVolume(v) {
    s = { ...s, volume: v };
    clock.volume(v);
    readout(`Volume ${Math.round(v * 100)}%`);
    dp.act("volume", v);
  }
  bindWheelVolume($("main"), { volume: () => (s?.idle ? null : s?.volume ?? null), change: setVolume });

  // Keys: Space play/pause, ←/→ 5 s, Shift+←/→ previous/next, ↑/↓ volume, L lyrics, Esc closes them, [ ] timing.
  addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key;
    if (k === " " || k === "k" || k === "K") { e.preventDefault(); if (!e.repeat) toggle(); }
    else if (k === "ArrowLeft" || k === "ArrowRight") {
      e.preventDefault();
      if (e.shiftKey) { if (!e.repeat) dp.act(k === "ArrowLeft" ? "previoustrack" : "nexttrack"); }
      else if (canSeek()) { seekTo(pos() + (k === "ArrowLeft" ? -5 : 5)); readout(`${fmt(pos())} / ${fmt(dur())}`); }
    } else if ((k === "ArrowUp" || k === "ArrowDown") && s?.volume != null) {
      e.preventDefault();
      setVolume(stepVolume(s.volume, k === "ArrowUp" ? 0.05 : -0.05));
    } else if (e.repeat) return; // the rest: once per press
    else if (k === "l" || k === "L") setOpen(!open);
    else if (k === "Escape") { if (open) setOpen(false); }
    else if (k === "[") nudge(-0.25);
    else if (k === "]") nudge(0.25);
  });
  // Space on a focused button would press it again on key-up (skipping another track): the shortcut above has it.
  addEventListener("keyup", (e) => { if (e.key === " " && e.target.closest?.("button")) e.preventDefault(); });

  // Right-click: the player's menu (shuffle, repeat, lyrics, Float in Chrome, hide…). Electron window only.
  addEventListener("contextmenu", (e) => { if (dp.menu) { e.preventDefault(); dp.menu(); } });
  dp.onLeave?.(() => { up = false; window.GpOverlay.shut($("dp")); });
  if (!WEB) window.GpOverlay.light($("dp"));
  let tall = innerHeight;
  addEventListener("resize", () => {
    requestAnimationFrame(() => fitTitle($("t")));
    // The window jumps to the size of the open lyrics; the glass flows there, away from the controls.
    const was = tall;
    tall = innerHeight;
    if (!WEB && tall > was) window.GpOverlay.flow($("dp"), was - 16, { list: $("lyrics"), up: !s?.down });
  });

  // Last, once everything above exists: in Chrome's copy the first update can already be waiting.
  dp.onState(onState);
  dp.onLyrics(onLyrics);
})();
