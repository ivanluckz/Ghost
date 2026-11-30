// The desktop player's page (ui/desktop-player.html; electron/desktop-player.js sends "dp:state" and "dp:lyrics").
(() => {
  const $ = (id) => document.getElementById(id);
  const PAUSE = "M7 5h4v14H7zM13 5h4v14h-4z", PLAY = "M8 5v14l11-7z";
  let s = null, at = 0, lyr = null, cur = -2, open = false;
  const pos = () => (!s ? 0 : Math.min(s.duration || Infinity, (s.position ?? 0) + (s.playing ? ((Date.now() - at) / 1000) * (s.rate || 1) : 0)));
  // The line being sung: the last one whose time has come (src/lyrics.js lineAt, here as the page can't import).
  const lineAt = (lines, sec) => { let lo = 0, hi = lines.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (lines[m].t <= sec + 0.15) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; };

  window.dp.onState((st) => {
    s = st; at = Date.now();
    document.documentElement.classList.toggle("theme-day", st.look?.theme === "day");
    document.body.classList.toggle("nolyrics", !st.lyricsOn);
    $("float").hidden = !st.chromeos || !!st.web || !window.dp.float;
    $("t").textContent = st.title || st.pageTitle || "Spotify";
    $("a").textContent = st.artist || st.host || "";
    if (st.artwork) $("art").src = st.artwork; else $("art").removeAttribute("src");
    $("ic").setAttribute("d", st.playing ? PAUSE : PLAY);
    $("toggle").setAttribute("aria-label", st.playing ? "Pause" : "Play");
    tick();
  });
  window.dp.onLyrics((l) => {
    lyr = l; cur = -2;
    const box = $("lyrics");
    box.classList.toggle("plain", !l.synced?.length);
    box.replaceChildren();
    if (l.synced?.length) for (const line of l.synced) { const p = document.createElement("p"); p.textContent = line.text || "♪"; box.append(p); }
    else if (l.plain) for (const t of l.plain.split(/\n/)) { const p = document.createElement("p"); p.textContent = t || " "; box.append(p); }
    const msg = l.loading ? "Finding the lyrics…" : l.instrumental ? "♪ Instrumental" : l.none ? "No lyrics for this song" : l.synced?.length ? "" : "Lyrics (not synced): open them with ♫";
    $("now").textContent = msg; $("now").classList.toggle("dim", !!msg);
    if (!l.synced?.length && !l.plain) { const p = document.createElement("p"); p.textContent = msg; box.append(p); }
    tick();
  });

  function tick() {
    $("pos").style.width = s?.duration ? `${(pos() / s.duration) * 100}%` : "0";
    const lines = lyr?.synced;
    if (!lines?.length) return;
    const i = lineAt(lines, pos());
    if (i === cur) return;
    cur = i;
    const text = i >= 0 ? lines[i].text || "♪" : "♪";
    $("now").textContent = text; $("now").classList.toggle("dim", i < 0 || !lines[i].text);
    const ps = $("lyrics").children;
    for (let k = 0; k < ps.length; k++) { ps[k].classList.toggle("cur", k === i); ps[k].classList.toggle("past", k < i); }
    if (open && i >= 0 && ps[i]) ps[i].scrollIntoView({ block: "center", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
  setInterval(tick, 250);
  const setOpen = (v) => { open = v; document.body.classList.toggle("open", v); $("lyr").classList.toggle("on", v); window.dp.size(v); cur = -2; setTimeout(tick, 60); };
  $("lyr").onclick = () => setOpen(!open);
  $("toggle").onclick = () => window.dp.act("toggle");
  $("prev").onclick = () => window.dp.act("previoustrack");
  $("next").onclick = () => window.dp.act("nexttrack");
  $("art").onclick = $("t").onclick = () => window.dp.open();
  $("x").onclick = () => window.dp.hide();
  $("float").onclick = () => window.dp.float?.();
})();
