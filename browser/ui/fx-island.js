// Media island, in the middle of the title bar: what a tab is playing (electron/media.js sends
// "media:state"; buttons send "media:act" / "media:focus"), or, when nothing plays, what's going
// on: Ghost-Prime at work, background tasks, a skill being recorded, downloads ("island:activity").
// Clicking the title opens the expanded panel (electron/island-panel.js).
(() => {
  const ipc = window.api;
  const $ = (id) => document.getElementById(id);
  const island = $("island");
  if (!island) return;
  let state = null; // media
  let activity = null;
  let popped = null; // a note showing in the pill (an app's, a limit's, meeting notes', a timer running out): { id, sender, label, where, preview, icon }
  let popTimer = 0;
  const queue = []; // notes that arrived while another was showing
  let raf = 0;
  let timerTick = 0;
  let volumes = {}; // tab id -> 0..1 (tab-volume.js)
  let volTimer = 0;
  // By default the music has its own player floating over the page (electron/now-playing.js), and the title bar has no pill.
  // What has no other place still gets one for as long as it lasts: a note, a question for you, meeting notes, a timer.
  let floats = document.body.classList.contains("np-float");

  // mm:ss (h:mm:ss past an hour) left on the island timer (electron/island-timer.js).
  const left = (t) => (t.paused ? t.left : Math.max(0, t.endsAt - Date.now()));
  const clock = (ms) => {
    const s = Math.ceil(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`;
  };

  const fmt = (s) => {
    if (!Number.isFinite(s)) return "";
    s = Math.max(0, Math.round(s));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };

  // Where playback is now: the last reported position plus the time since, while playing.
  const now = () => {
    if (!state || !Number.isFinite(state.position) || !state.duration) return null;
    const p = state.position + (state.playing ? ((Date.now() - state.at) / 1000) * (state.rate || 1) : 0);
    return Math.min(state.duration, p);
  };

  function drawProgress() {
    const p = now();
    $("isl-bar").hidden = p == null;
    if (p != null) {
      $("isl-progress").style.width = `${(p / state.duration) * 100}%`;
      $("isl-bar").title = `${fmt(p)} / ${fmt(state.duration)}`;
    }
    raf = state?.playing ? requestAnimationFrame(drawProgress) : 0;
  }

  // The most pressing thing going on, as a line for the pill: [title, subtitle, needsYou].
  function activityLine(a) {
    if (!a) return null;
    if (a.agent?.waiting) return ["Ghost-Prime needs you", "Answer in the sidebar", true];
    if (a.jobs?.waiting) return [`${a.jobs.waiting === 1 ? "A task needs" : `${a.jobs.waiting} tasks need`} you`, "Open Tasks to answer", true];
    const notes = a.notes ? ["Taking notes", `${a.notes.app} · click to stop`, false] : null; // meeting notes (electron/meetings.js, fx-meetings.js)
    if (floats) return notes;
    if (a.agent?.running) return ["Ghost-Prime", a.agent.step || "Thinking…", false];
    if (notes) return notes;
    if (a.recording) return ["Recording a skill", `${a.recording.count} step${a.recording.count === 1 ? "" : "s"}`, false];
    if (a.jobs?.running) return [`${a.jobs.running} task${a.jobs.running === 1 ? "" : "s"} in the background`, "Working…", false];
    if (a.downloads) return [`Downloading ${a.downloads.active} file${a.downloads.active === 1 ? "" : "s"}`, a.downloads.progress != null ? `${Math.round(a.downloads.progress * 100)}%` : "", false];
    return null;
  }
  const activityCount = (a) => (a ? (a.agent ? 1 : 0) + (a.jobs?.running ?? 0) + (a.recording ? 1 : 0) + (a.downloads ? 1 : 0) : 0);

  function show(on) {
    document.body.classList.toggle("has-island", on);
    if (!on) { island.hidden = true; return; }
    if (island.hidden) {
      // Grow in from a dot.
      island.hidden = false;
      island.classList.add("is-entering");
      requestAnimationFrame(() => requestAnimationFrame(() => island.classList.remove("is-entering")));
    }
  }

  function paint() {
    const s = floats ? null : state;
    const line = activityLine(activity);
    cancelAnimationFrame(raf);
    // Gaming mode's readout takes the pill (a popped note or a question for you still come first).
    const g = floats ? null : activity?.gaming;
    island.classList.toggle("is-gaming", !!g && !popped && !line?.[2]);
    if (g && !popped && !line?.[2]) {
      show(true);
      island.classList.remove("is-activity", "needs-you", "is-marquee", "is-playing", "is-message", "is-timer");
      $("isl-act").hidden = true;
      $("isl-timer").hidden = true;
      $("isl-queue").hidden = true;
      $("isl-img").setAttribute("src", "");
      $("isl-title").textContent = g.fps != null ? `${g.fps} FPS` : "Gaming mode";
      $("isl-title").classList.toggle("gp-fps-low", g.fps != null && g.fps < 30);
      $("isl-artist").textContent = [g.cpu != null ? `CPU ${g.cpu}%` : null, g.mb ? `RAM ${(g.mb / 1024).toFixed(1)} GB` : null, g.frozen ? `${g.frozen} tab${g.frozen === 1 ? "" : "s"} frozen` : null].filter(Boolean).join(" · ");
      $("isl-bar").hidden = true;
      island.setAttribute("aria-label", `Gaming mode: ${$("isl-title").textContent}, ${$("isl-artist").textContent}`);
      island.title = g.played ? `Playing for ${Math.floor(g.played / 3600000) ? `${Math.floor(g.played / 3600000)} h ` : ""}${Math.floor(g.played / 60000) % 60} min · Ctrl+Alt+H asks the sidekick, Ctrl+Alt+C clips` : ""; // electron/sidekick.js
      return;
    }
    $("isl-title").classList.remove("gp-fps-low");
    if (island.title.startsWith("Playing for")) island.title = ""; // the sidekick's play time (above)
    // A popped note takes the pill for a moment: who, where and the first words.
    island.classList.toggle("is-message", !!popped);
    island.classList.toggle("is-done", !!popped?.done);
    $("isl-queue").hidden = !popped || !queue.length;
    $("isl-queue").textContent = `+${queue.length}`;
    if (popped) {
      show(true);
      island.classList.remove("is-activity", "needs-you", "is-marquee", "is-timer");
      $("isl-act").hidden = true;
      $("isl-timer").hidden = true;
      const img = $("isl-img");
      if (img.getAttribute("src") !== (popped.icon || "")) img.setAttribute("src", popped.icon || "");
      $("isl-title").textContent = popped.sender;
      $("isl-artist").textContent = [popped.where, popped.preview].filter(Boolean).join(" · ");
      $("isl-bar").hidden = true;
      island.setAttribute("aria-label", popped.done ? `${popped.sender}: ${popped.preview}` : `New ${popped.label} message from ${popped.sender}: ${popped.preview}`);
      return;
    }
    // A timer: the pill counts down when nothing plays, else it's a small chip beside the title.
    const t = activity?.timer;
    const timerMode = !!t && !s && !line?.[2];
    island.classList.toggle("is-timer", timerMode);
    island.classList.toggle("timer-break", t?.kind === "break");
    island.classList.toggle("timer-paused", !!t?.paused);
    $("isl-timer").hidden = !t || timerMode;
    paintTimer();
    if (timerMode) {
      show(true);
      island.classList.remove("is-activity", "needs-you", "is-marquee", "is-playing");
      $("isl-img").setAttribute("src", "");
      const n = activityCount(activity);
      $("isl-act").hidden = !n;
      $("isl-act").textContent = n > 1 ? String(n) : "";
      $("isl-act").title = line ? `${line[0]} · ${line[1]}` : "";
      $("isl-artist").textContent = `${t.label}${t.paused ? " · paused" : ""}`;
      $("isl-bar").hidden = true;
      $("isl-open").title = t.paused ? "Resume" : "Pause";
      island.setAttribute("aria-label", `${t.label}: ${clock(left(t))} left${t.paused ? ", paused" : ""}`);
      return;
    }
    show(!!s || !!line);
    if (!s && !line) return;
    const actMode = !s;
    island.classList.toggle("is-activity", actMode);
    island.classList.toggle("needs-you", !!line?.[2]);
    // With media showing, other activity is a small pulsing count beside the artwork.
    const n = activityCount(activity);
    $("isl-act").hidden = actMode || !n;
    $("isl-act").textContent = n > 1 ? String(n) : "";
    $("isl-act").classList.toggle("is-alert", !!line?.[2]);
    $("isl-act").title = line ? `${line[0]} · ${line[1]}` : "";
    if (actMode) {
      island.classList.remove("is-playing", "is-marquee");
      $("isl-img").setAttribute("src", "");
      $("isl-title").textContent = line[0];
      $("isl-artist").textContent = line[1];
      $("isl-bar").hidden = true;
      island.setAttribute("aria-label", `${line[0]}: ${line[1]}`);
      $("isl-open").title = "Open the island";
      return;
    }
    $("isl-open").title = "Go to the tab";
    island.classList.toggle("is-playing", !!s.playing);
    const img = $("isl-img");
    const art = s.artwork || s.favicon || "";
    if (img.getAttribute("src") !== art) img.setAttribute("src", art);
    img.onerror = () => img.setAttribute("src", "");
    $("isl-title").textContent = s.title;
    $("isl-artist").textContent = [s.artist, s.album].filter(Boolean).join(" · ") || s.host;
    const label = s.playing ? "Pause" : "Play";
    $("isl-play").title = label;
    $("isl-play").setAttribute("aria-label", label);
    $("isl-prev").classList.toggle("is-off", !s.canPrev);
    $("isl-next").classList.toggle("is-off", !s.canNext);
    $("isl-pip").hidden = !s.hasVideo;
    $("isl-pip").title = s.inPip ? "Close picture in picture" : "Picture in picture (Alt+P)";
    island.title = "";
    island.setAttribute("aria-label", `Now playing: ${s.title}${s.artist ? ` by ${s.artist}` : ""}`);
    drawProgress();
  }

  // Extra chips beside the title, in order of importance: the "Notes on" light (fx-meetings.js),
  // a count that needs you, the timer, waiting notes, then the plain activity count. At most two
  // show, so the title keeps its room; the pill widens a little for each.
  const CHIPS = ["isl-notes", "isl-act", "isl-timer", "isl-queue"];
  const rank = (c) => (c.id === "isl-notes" ? 0 : c.id === "isl-act" ? (c.classList.contains("is-alert") ? 1 : 4) : c.id === "isl-timer" ? 2 : 3);
  function limitChips() {
    const on = CHIPS.map((id) => $(id)).filter((c) => c && !c.hidden).sort((a, b) => rank(a) - rank(b));
    on.forEach((c, i) => c.classList.toggle("is-overflow", i >= 2));
    // The pill grows by what the chips take (the compact "Notes on" light is just a dot; with the
    // pill open on hover it has room anyway). The tab strip keeps clear of it too (fx-island.css).
    const wide = on.slice(0, 2).reduce((w, c) => w + (c.id === "isl-notes" ? 24 : c.offsetWidth + 8), 0);
    document.body.style.setProperty("--isl-chips", `${Math.min(110, wide)}px`);
  }
  new MutationObserver(limitChips).observe(island, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });

  // The countdown text and ring; ticks once a second while a timer runs.
  function paintTimer() {
    const t = activity?.timer;
    clearTimeout(timerTick);
    if (!t) return;
    const ms = left(t), txt = clock(ms);
    $("isl-timer").textContent = txt;
    $("isl-timer").title = `${t.label}${t.paused ? " (paused)" : ""} · open the island to change it`;
    if (island.classList.contains("is-timer")) $("isl-title").textContent = txt;
    // In steps that can be seen: it glides from one to the next, and rests in between instead of gliding for ever.
    $("isl-ring").style.strokeDashoffset = String(100 - Math.round((ms / t.total) * 200) / 2);
    if (!t.paused) timerTick = setTimeout(paintTimer, (ms % 1000) + 20);
  }

  // A short two-note chime (Web Audio, nothing to load) for a timer running out.
  function chime() {
    try {
      const ac = new AudioContext(), t0 = ac.currentTime;
      for (const [i, f] of [880, 1318.5].entries()) {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0, t0 + i * 0.18);
        g.gain.linearRampToValueAtTime(0.18, t0 + i * 0.18 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.18 + 0.9);
        o.connect(g).connect(ac.destination);
        o.start(t0 + i * 0.18); o.stop(t0 + i * 0.18 + 1);
      }
      setTimeout(() => ac.close(), 1600);
    } catch {}
  }

  // Shows a popped item (an app's or a limit's note, or a timer running out), then the next in line.
  function pop(m) {
    popped = m;
    clearTimeout(popTimer);
    island.classList.remove("is-message");
    void island.offsetWidth; // replay the arrival
    paint();
    popTimer = setTimeout(() => { popped = null; if (queue.length) pop(queue.shift()); else paint(); }, queue.length ? 4500 : 6500);
  }

  function render(s) {
    const was = state;
    state = s;
    paint();
    if (s && (!was || was.title !== s.title)) requestAnimationFrame(measureMarquee);
  }

  // A title wider than its box scrolls on hover, at a steady reading speed.
  function measureMarquee() {
    const t = $("isl-title");
    const box = $("isl-text").clientWidth || 1;
    const extra = t.scrollWidth - box;
    island.classList.toggle("is-marquee", extra > 4 && !!state && !floats);
    if (extra > 4) {
      island.style.setProperty("--marquee-x", `${-extra - 8}px`);
      island.style.setProperty("--marquee-s", `${Math.max(5, (extra + 80) / 30)}s`);
    }
  }

  const act = (action, arg) => ipc.send("media:act", { action, arg });
  const openPanel = () => {
    const r = island.getBoundingClientRect();
    const messageId = popped?.id; // a meeting-notes note opens the panel on its card (ui/meetings-island.js)
    if (popped) { popped = null; queue.length = 0; clearTimeout(popTimer); paint(); }
    ipc.send("island:toggle", { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height), messageId });
  };
  $("isl-play").onclick = () => {
    // Flip right away; the next state from the tab confirms it.
    if (state) render({ ...state, position: now() ?? state.position, at: Date.now(), playing: !state.playing });
    act("toggle");
  };
  $("isl-prev").onclick = () => act("previoustrack");
  $("isl-next").onclick = () => act("nexttrack");
  $("isl-pip").onclick = () => act("pip");
  $("isl-x").onclick = () => act("dismiss");
  $("isl-open").onclick = () => {
    if (island.classList.contains("is-timer")) return ipc.send("island:timer", "pause");
    return state && !popped && !floats ? ipc.send("media:focus") : openPanel();
  };
  $("isl-text").onclick = openPanel;
  $("isl-bar").onclick = (e) => {
    if (!state?.duration) return;
    const r = $("isl-bar").getBoundingClientRect();
    const t = ((e.clientX - r.left) / r.width) * state.duration;
    render({ ...state, position: t, at: Date.now() });
    act("seekto", t);
  };
  island.addEventListener("mouseenter", () => setTimeout(measureMarquee, 320));

  // Scrolling over the pill turns the playing tab up or down, with a readout for a moment.
  island.addEventListener("wheel", (e) => {
    if (!state?.tabId || popped || floats) return;
    e.preventDefault();
    const v = Math.round(Math.max(0, Math.min(1, (volumes[state.tabId] ?? 1) + (e.deltaY < 0 ? 0.05 : -0.05))) * 100) / 100;
    volumes[state.tabId] = v;
    ipc.send("tab:volume", { id: state.tabId, volume: v });
    $("isl-vol").hidden = false;
    $("isl-vol-fill").style.width = `${v * 100}%`;
    $("isl-vol-n").textContent = v ? `${Math.round(v * 100)}%` : "Muted";
    clearTimeout(volTimer);
    volTimer = setTimeout(() => { $("isl-vol").hidden = true; }, 1100);
  }, { passive: false });

  ipc.on("ui:np-float", (v) => { floats = !!v; paint(); });
  ipc.on("media:state", render);
  ipc.on("volume:state", (v) => { volumes = v ?? {}; });
  ipc.on("island:activity", (a) => { activity = a; paint(); });
  ipc.on("island:message", (m) => {
    if (popped && !popped.done) { queue.push(m); if (queue.length > 5) queue.shift(); paint(); return; }
    pop(m);
  });
  ipc.on("island:timer-done", ({ title, body }) => {
    chime();
    queue.length = 0;
    pop({ done: true, sender: title, where: "", preview: body, label: "timer" });
  });
  ipc.on("island:toggle-request", openPanel);
  ipc.on("island:open", ({ open }) => { island.classList.toggle("is-open", open); $("isl-text").setAttribute("aria-expanded", String(open)); });
})();
