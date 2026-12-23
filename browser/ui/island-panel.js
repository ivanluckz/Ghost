// The expanded media island (electron/island-panel.js sends "island:state"; actions go back as
// "island:act"). Media: artwork, a scrubber, ±10 s, volume, picture in picture and other playing
// tabs. Live: what Ghost-Prime is doing, background tasks, a skill being recorded, downloads.
// Then the timer, gaming mode and the quick actions grid (island-panel.html).
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const panel = $("panel"), scroll = $("scroll");
  let st = null, raf = 0, dragging = false, shown = "";
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const fmt = (s) => { if (!Number.isFinite(s)) return "–:––"; s = Math.max(0, Math.round(s)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
  const svg = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("viewBox", "0 0 24 24"); s.innerHTML = d; return s; };
  const GHOST = '<path fill="currentColor" d="M12 2.5C7.4 2.5 4.1 6 4.1 10.5V22l2.7-2.4 2.6 2.9 2.6-2.6 2.5 2.6 2.6-2.9 2.7 2.4V10.5C19.9 6 16.6 2.5 12 2.5Z"/><path fill="#fff" d="M7.6 13.4h2.2l1.5-5.3H9.1ZM12.8 13.4H15l1.5-5.3h-2.2Z"/>';

  // Where playback is now: the last reported position plus the time since, while playing.
  const now = () => {
    const m = st?.media;
    if (!m || !Number.isFinite(m.position) || !m.duration) return null;
    return Math.min(m.duration, m.position + (m.playing ? ((Date.now() - m.at) / 1000) * (m.rate || 1) : 0));
  };
  function tick() {
    const m = st?.media, p = now();
    if (m && p != null && !dragging) {
      // Only when it shows: every repaint here also draws the glass under it again.
      const at = Math.round((p / m.duration) * 1000), what = `${at} ${fmt(p)}`;
      if (what !== shown) {
        shown = what;
        $("scrub").value = String(at);
        $("scrub").style.setProperty("--fill", `${at / 10}%`);
        $("pos").textContent = fmt(p);
      }
    }
    raf = m?.playing ? requestAnimationFrame(tick) : 0;
  }

  // The artwork's two strongest colours tint the card.
  function tint(src) {
    if (!src) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const c = document.createElement("canvas"); c.width = c.height = 24;
        const x = c.getContext("2d"); x.drawImage(img, 0, 0, 24, 24);
        const d = x.getImageData(0, 0, 24, 24).data;
        const px = [];
        for (let i = 0; i < d.length; i += 4) { const [r, g, b] = [d[i], d[i + 1], d[i + 2]]; const max = Math.max(r, g, b), min = Math.min(r, g, b); px.push({ r, g, b, s: max - min, l: max }); }
        const vivid = px.filter((p) => p.l > 50).sort((a, b) => b.s - a.s);
        const a = vivid[0], b = vivid.find((p) => Math.abs(p.r - a.r) + Math.abs(p.g - a.g) + Math.abs(p.b - a.b) > 120) ?? vivid[Math.floor(vivid.length / 3)];
        if (a) panel.style.setProperty("--ip-c1", `rgb(${a.r},${a.g},${a.b})`);
        if (b) panel.style.setProperty("--ip-c2", `rgb(${b.r},${b.g},${b.b})`);
      } catch {} // a cross-origin image without CORS: keep the accent
    };
    img.src = src;
  }

  let lastArt = null;
  function render(s) {
    st = s;
    shown = "";
    cancelAnimationFrame(raf);
    const m = s.media;
    $("media").hidden = !m;
    if (m) {
      panel.classList.toggle("is-playing", !!m.playing);
      const art = m.artwork || m.favicon || "";
      if ($("art-img").getAttribute("src") !== art) $("art-img").setAttribute("src", art);
      if (art !== lastArt) { lastArt = art; tint(art); }
      $("src-fav").setAttribute("src", m.favicon || "");
      $("src-host").textContent = m.host || "";
      $("title").textContent = m.title || "";
      $("artist").textContent = [m.artist, m.album].filter(Boolean).join(" · ") || m.pageTitle || "";
      $("dur").textContent = fmt(m.duration);
      $("scrub").disabled = !m.duration;
      $("play").title = m.playing ? "Pause" : "Play";
      $("prev").classList.toggle("is-off", !m.canPrev);
      $("next").classList.toggle("is-off", !m.canNext);
      $("back10").classList.toggle("is-off", !m.duration);
      $("fwd10").classList.toggle("is-off", !m.duration);
      $("pip").hidden = !m.hasVideo;
      $("pip").setAttribute("aria-pressed", String(!!m.inPip));
      panel.classList.toggle("is-muted", !!s.muted);
      const v = Math.round((s.muted ? 0 : s.volume ?? 1) * 100);
      if (document.activeElement !== $("vol")) { $("vol").value = String(v); $("vol").style.setProperty("--fill", `${v}%`); }
      // Other tabs making sound: tap one to put it on the island.
      $("others").hidden = !s.others?.length;
      $("others").replaceChildren(...(s.others?.length ? [el("p", { className: "ip-head", textContent: "Also playing" }),
        ...s.others.map((o) => el("button", { className: "ip-item", type: "button", onclick: () => act("follow", o.tabId) },
          o.favicon ? el("img", { src: o.favicon, alt: "" }) : el("span", { className: "ip-ico" }, svg('<path fill="currentColor" d="M9 17V6l10-2v11"/>')),
          el("span", { className: "t" }, el("b", { textContent: o.title }), el("small", { textContent: o.host })))),
      ] : []));
      tick();
    }
    // Live activity.
    const items = [];
    if (s.agent?.running) items.push(el("button", { className: "ip-item", type: "button", onclick: () => act("agent") },
      el("span", { className: "ip-ico" }, svg(GHOST)), el("span", { className: "t" }, el("b", { textContent: s.agent.waiting ? "Ghost-Prime needs you" : "Ghost-Prime is working" }),
        el("small", { textContent: s.agent.step || "Thinking…" })), el("i", { className: `ip-dot${s.agent.waiting ? " is-wait" : ""}` })));
    for (const j of s.jobs ?? []) items.push(el("button", { className: "ip-item", type: "button", onclick: () => act("tasks") },
      el("span", { className: "ip-ico" }, svg('<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7.5V12l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>')),
      el("span", { className: "t" }, el("b", { textContent: j.title }), el("small", { textContent: j.status === "waiting" ? "Needs your answer · open Tasks" : j.step || "Working in the background" })),
      el("i", { className: `ip-dot${j.status === "waiting" ? " is-wait" : ""}` })));
    if (s.recording) items.push(el("button", { className: "ip-item", type: "button", onclick: () => act("recording") },
      el("span", { className: "ip-ico" }, svg('<circle cx="12" cy="12" r="5" fill="#ff3b4e"/>')),
      el("span", { className: "t" }, el("b", { textContent: "Teaching Ghost-Prime a skill" }), el("small", { textContent: `${s.recording.count} step${s.recording.count === 1 ? "" : "s"} so far · name and save it in the bar` })),
      el("i", { className: "ip-dot is-rec" })));
    if (s.downloads?.active) items.push(el("button", { className: "ip-item", type: "button", onclick: () => act("downloads") },
      el("span", { className: "ip-ico" }, svg('<path d="M12 4v11M7 11l5 5 5-5M5 20h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>')),
      el("span", { className: "t" }, el("b", { textContent: `Downloading ${s.downloads.active} file${s.downloads.active === 1 ? "" : "s"}` }),
        s.downloads.progress != null ? el("span", { className: "bar", style: `--p:${Math.round(s.downloads.progress * 100)}%` }, el("i")) : el("small", { textContent: "Starting…" }))));
    $("acts").hidden = !items.length;
    $("act-list").replaceChildren(...items);
    renderGaming(s.gaming);
    renderTimer(s.timer);
    $("q-gaming").setAttribute("aria-pressed", String(!!s.gaming));
    $("q-gaming").title = s.gaming ? "Turn gaming mode off" : "Gaming mode: frees up the computer for a game";
    // Meeting notes (meetings-island.js) hide this too when they add a row.
    $("quiet").hidden = !!m || items.length > 0 || !!s.gaming || !!s.timer;
    window.ipSize();
  }
  // Tell the main process how tall the card wants to be (up to MAX; past that it scrolls inside),
  // so the view covers only it. Also used by the section scripts when they change size.
  const MAX = 640;
  let told = 0;
  const size = () => {
    // Live folds away when none of its groups (here, meeting notes) has anything.
    $("live").hidden = ![...$("live").querySelectorAll(":scope > [id]")].some((g) => !g.hidden);
    const h = Math.ceil(Math.min(MAX, scroll.scrollHeight) + 30);
    if (h !== told) ov.send("island:size", told = h);
  };
  // At once, so the glass opens in its own size, and again with the next frame (a section may still have changed).
  window.ipSize = () => { size(); requestAnimationFrame(size); };
  $("q-gaming").onclick = () => act("gaming-toggle");

  // ---------- Timer and focus sessions (electron/island-timer.js) ----------
  let timerTick = 0;
  const clock = (ms) => {
    const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
  };
  function renderTimer(t) {
    clearTimeout(timerTick);
    $("timer-run").hidden = !t;
    $("timer-new").hidden = !!t;
    panel.classList.toggle("timer-break", t?.kind === "break");
    if (!t) return;
    const ms = t.paused ? t.left : Math.max(0, t.endsAt - Date.now());
    $("t-left").textContent = clock(ms);
    $("t-label").textContent = `${t.label}${t.paused ? " · paused" : ""}`;
    $("t-ring").style.strokeDashoffset = String(100 - (ms / t.total) * 100);
    $("t-pause").textContent = t.paused ? "Resume" : "Pause";
    if (!t.paused) timerTick = setTimeout(() => renderTimer(st?.timer), (ms % 1000) + 20);
  }
  for (const b of document.querySelectorAll("#timer-new [data-min]")) b.onclick = () => act("timer-start", { minutes: Number(b.dataset.min), kind: b.dataset.kind });
  $("t-form").onsubmit = (e) => { e.preventDefault(); const m = Number($("t-custom").value); if (m > 0) { act("timer-start", { minutes: m }); $("t-custom").value = ""; } };
  $("t-pause").onclick = () => act("timer-pause");
  $("t-add1").onclick = () => act("timer-add", 1);
  $("t-add5").onclick = () => act("timer-add", 5);
  $("t-stop").onclick = () => act("timer-stop");

  // ---------- Gaming mode (electron/gaming.js): the readout and its switches ----------
  const GAME_OPTS = [["freezeTabs", "Freeze background tabs"], ["pauseTasks", "Hold background tasks & watchers"],
    ["muteOthers", "Mute other tabs"], ["pauseDownloads", "Pause downloads"], ["hud", "Show FPS"]];
  let gameSig = "";
  function renderGaming(g) {
    $("game").hidden = !g;
    if (!g) return;
    const st = g.stats ?? {};
    $("g-fps").textContent = st.fps ?? "–";
    $("g-cpu").textContent = st.cpu != null ? `${st.cpu}%` : "–";
    $("g-ram").textContent = st.mb ? `${(st.mb / 1024).toFixed(1)} GB` : "–";
    $("g-frozen").textContent = String(g.frozen ?? 0);
    const sig = JSON.stringify(g.options);
    if (sig === gameSig) return;
    gameSig = sig;
    $("game-opts").replaceChildren(...GAME_OPTS.map(([key, label]) => el("label", { className: "ip-switch" },
      el("input", { type: "checkbox", checked: !!g.options[key], onchange: (e) => act("gaming-option", { key, value: e.target.checked }) }), el("span", { textContent: label }))));
  }
  $("game-off").onclick = () => act("gaming-toggle");

  $("play").onclick = () => { if (st?.media) { st.media = { ...st.media, position: now() ?? st.media.position, at: Date.now(), playing: !st.media.playing }; render(st); } act("toggle"); };
  $("prev").onclick = () => act("previoustrack");
  $("next").onclick = () => act("nexttrack");
  $("back10").onclick = () => { const p = now(); if (p != null) act("seekto", Math.max(0, p - 10)); };
  $("fwd10").onclick = () => { const p = now(); if (p != null) act("seekto", Math.min(st.media.duration - 1, p + 10)); };
  $("pip").onclick = () => act("pip");
  $("hide").onclick = () => act("dismiss");
  $("art").onclick = () => act("focus");
  $("mute").onclick = () => act("mute");
  $("scrub").addEventListener("input", () => {
    dragging = true;
    const m = st?.media; if (!m?.duration) return;
    const t = (Number($("scrub").value) / 1000) * m.duration;
    $("pos").textContent = fmt(t);
    $("scrub").style.setProperty("--fill", `${Number($("scrub").value) / 10}%`);
  });
  $("scrub").addEventListener("change", () => {
    const m = st?.media; dragging = false; if (!m?.duration) return;
    const t = (Number($("scrub").value) / 1000) * m.duration;
    st.media = { ...m, position: t, at: Date.now() };
    act("seekto", t);
    tick();
  });
  $("vol").addEventListener("input", () => { $("vol").style.setProperty("--fill", `${$("vol").value}%`); act("volume", Number($("vol").value) / 100); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") ov.send("island:close");
    if (e.key === " " && e.target === document.body) { e.preventDefault(); $("play").click(); }
  });

  ov.on("island:state", (s) => { if (s?.look) window.applyLook(s.look); render(s); });
  // Out of the pill (above the middle of this view) and back into it; main hides the view 190 ms after "leave".
  ov.on("island:leave", () => window.GpOverlay.shut(panel));
  ov.on("island:enter", () => { scroll.scrollTop = 0; window.GpOverlay.open(panel, { from: { x: innerWidth / 2, y: 0 }, list: scroll }); });
})();
