// Synced lyrics in the media island. Main looks the track up on LRCLIB (electron/lyrics.js)
// and sends "lyrics:data"; this shows the current line, and the next one dimmed, in the
// island's text area, timed from the same interpolated position as the progress line.
// The lyrics button turns it on or off (remembered on this machine).
(() => {
  const ipc = window.api;
  const $ = (id) => document.getElementById(id);
  const island = $("island");
  const btn = $("isl-lyrics");
  if (!island || !btn) return;
  const cur = $("isl-lyr-cur");
  const next = $("isl-lyr-next");
  const LEAD = 0.2; // seconds: a line appears just before it's sung, like a karaoke cue
  const KEY = "gp-island-lyrics";
  let on = true;
  try { on = localStorage.getItem(KEY) !== "0"; } catch {}
  let state = null;
  let lyr = null;
  let idx = -2;
  let timer = 0;

  const ours = () => !!(lyr?.lines && state && lyr.title === state.title && lyr.artist === (state.artist || ""));
  const position = () => {
    if (!state || !Number.isFinite(state.position)) return null;
    const p = state.position + (state.playing ? ((Date.now() - state.at) / 1000) * (state.rate || 1) : 0);
    return state.duration ? Math.min(state.duration, p) : p;
  };
  // The last line whose time has come (lines are sorted).
  const lineAt = (t) => {
    const lines = lyr.lines;
    let lo = 0, hi = lines.length - 1, at = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (lines[mid].t <= t) { at = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return at;
  };

  function show(i) {
    if (i === idx) return;
    idx = i;
    const lines = lyr.lines;
    const text = lines[i]?.text || "♪";
    let n = i + 1;
    while (n < lines.length && !lines[n].text) n++;
    cur.textContent = text;
    cur.title = text;
    next.textContent = lines[n]?.text ?? "";
    // Restart the slide-in for the new line.
    island.classList.remove("lyr-tick");
    void island.offsetWidth;
    island.classList.add("lyr-tick");
  }

  function tick() {
    const p = position();
    if (p != null && ours()) show(lineAt(p + LEAD));
  }

  function update() {
    const have = ours();
    btn.hidden = !have;
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? "Hide lyrics" : "Show lyrics";
    const showing = have && on;
    island.classList.toggle("show-lyrics", showing);
    clearInterval(timer);
    timer = 0;
    if (!showing) { idx = -2; return; }
    tick();
    if (state.playing) timer = setInterval(tick, 150);
  }

  btn.onclick = (e) => {
    e.stopPropagation();
    on = !on;
    try { localStorage.setItem(KEY, on ? "1" : "0"); } catch {}
    idx = -2;
    update();
  };

  ipc.on("media:state", (s) => {
    // A seek or track change jumps; the next tick finds the right line.
    if (!s || s.title !== state?.title) idx = -2;
    state = s;
    update();
  });
  ipc.on("lyrics:data", (d) => {
    lyr = d;
    idx = -2;
    update();
  });
})();
