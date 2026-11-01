// The expanded media island (electron/island-panel.js sends "island:state"; actions go back as
// "island:act"). Media: artwork, a scrubber, ±10 s, volume, picture in picture and other playing
// tabs. Live: what Ghost-Prime is doing, background tasks, a skill being recorded, downloads.
// Then messages, the timer, gaming mode and the quick actions grid (island-panel.html).
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const panel = $("panel");
  let st = null, raf = 0, dragging = false;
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
      $("scrub").value = String(Math.round((p / m.duration) * 1000));
      $("scrub").style.setProperty("--fill", `${(p / m.duration) * 100}%`);
      $("pos").textContent = fmt(p);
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
    renderMessages(s.messages ?? [], s.unread ?? 0);
    renderGaming(s.gaming);
    renderTimer(s.timer);
    $("q-gaming").setAttribute("aria-pressed", String(!!s.gaming));
    $("q-gaming").title = s.gaming ? "Turn gaming mode off" : "Gaming mode: frees up the computer for a game";
    // Drop and meeting notes (drop-island.js, meetings-island.js) hide this too when they add a row.
    $("quiet").hidden = !!m || items.length > 0 || !!s.messages?.length || !!s.gaming || !!s.timer;
    window.ipSize();
  }
  // Tell the main process how tall the card wants to be (up to MAX; past that it scrolls inside),
  // so the view covers only it. Also used by the section scripts when they change size.
  const MAX = 640;
  window.ipSize = () => requestAnimationFrame(() => {
    // Live folds away when none of its groups (here, Drop, meeting notes) has anything.
    $("live").hidden = ![...$("live").querySelectorAll(":scope > [id]")].some((g) => !g.hidden);
    ov.send("island:size", Math.ceil(Math.min(MAX, panel.scrollHeight) + 30));
  });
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
  const GAME_OPTS = [["freezeTabs", "Freeze background tabs"], ["pauseTasks", "Hold background tasks & watchers"], ["onlyDiscord", "Only Discord pops the island"],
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

  // ---------- Messages: Discord, Gmail, Instagram (electron/messages.js) ----------
  // Rebuilt only when the messages change, so a reply being typed survives playback updates.
  let msgSig = "", openId = null;
  const drafts = new Map(); // message id -> text being typed
  const QUICK = ["👍", "On my way!", "Thanks!", "Can't talk right now, I'll get back to you soon."];
  const ago = (ts) => { const m = Math.round((Date.now() - ts) / 60000); return m < 1 ? "now" : m < 60 ? `${m}m` : `${Math.round(m / 60)}h`; };
  function renderMessages(list, unread) {
    $("msgs").hidden = !list.length;
    $("msg-n").textContent = unread ? String(unread) : "";
    $("msg-all").hidden = !unread;
    const sig = JSON.stringify(list.map((x) => [x.id, x.read, x.replied ?? "", x.canReply])) + openId;
    if (sig === msgSig) return;
    msgSig = sig;
    $("msg-list").replaceChildren(...list.slice(0, 12).map(messageRow));
    if (openId) $("msg-list").querySelector(`[data-id="${openId}"] textarea`)?.focus();
  }
  function messageRow(x) {
    const where = x.server ? `${x.channel} · ${x.server}` : x.channel || x.subject || x.label;
    const row = el("div", { className: `ip-msg${x.read ? "" : " is-unread"}${x.id === openId ? " is-open" : ""}` });
    row.dataset.id = x.id;
    const head = el("button", { className: "ip-item", type: "button", onclick: () => { openId = openId === x.id ? null : x.id; msgSig = ""; if (!x.read) act("msg-read", x.id); render(st); } },
      x.icon ? el("img", { src: x.icon, alt: "", onerror: (e) => e.target.replaceWith(el("span", { className: "ip-ico", textContent: x.label[0] })) }) : el("span", { className: "ip-ico", textContent: x.label[0] }),
      el("span", { className: "t" }, el("b", { textContent: x.sender || x.label }), el("small", { textContent: `${x.label} · ${where}` }),
        el("span", { className: "ip-msg-body", textContent: x.replied ? `You: ${x.replied}` : x.body })),
      el("small", { className: "ip-msg-time", textContent: ago(x.at) }),
      x.read ? null : el("i", { className: "ip-dot" }));
    row.append(head);
    if (x.id === openId) {
      const ta = el("textarea", { className: "ip-reply", rows: 2, placeholder: x.canReply ? `Reply to ${x.sender}…` : "Tell Ghost-Prime what to say (optional)", value: drafts.get(x.id) ?? "" });
      const status = el("small", { className: "ip-reply-status" });
      ta.oninput = () => drafts.set(x.id, ta.value);
      const send = () => {
        if (!ta.value.trim() || !x.canReply) return;
        status.textContent = "Sending…"; status.className = "ip-reply-status";
        act("msg-reply", { id: x.id, text: ta.value });
      };
      ta.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(); } if (e.key === "Escape") { e.stopPropagation(); openId = null; msgSig = ""; render(st); } };
      // One tap fills a common answer in; Enter (or Send) sends it.
      const quick = x.canReply ? el("div", { className: "ip-quick" }, ...QUICK.map((q) => el("button", { className: "ip-chip sm", type: "button", textContent: q,
        onclick: () => { ta.value = ta.value.trim() ? `${ta.value.trim()} ${q}` : q; drafts.set(x.id, ta.value); ta.focus(); } }))) : null;
      row.append(el("div", { className: "ip-reply-box" }, quick, ta, status,
        el("div", { className: "ip-reply-btns" },
          x.canReply ? el("button", { className: "ip-chip ip-send", type: "button", textContent: "Send", onclick: send }) : null,
          x.canReply ? el("button", { className: "ip-chip", type: "button", textContent: "Suggest", title: "Draft a reply for me to edit", onclick: () => { status.textContent = "Writing a draft…"; act("msg-suggest", x.id); } }) : null,
          el("button", { className: "ip-chip ip-ghost", type: "button", title: "Ghost-Prime opens the conversation, writes the reply (from what you typed, or on its own) and asks before sending",
            onclick: () => act("msg-agent", { id: x.id, intent: ta.value }) }, svg(GHOST), "Ask Ghost-Prime"),
          el("button", { className: "ip-chip", type: "button", textContent: "Open", onclick: () => act("msg-open", x.id) }),
          el("button", { className: "ip-chip", type: "button", textContent: "Dismiss", onclick: () => { openId = null; act("msg-dismiss", x.id); } }))));
    }
    return row;
  }
  $("msg-all").onclick = () => act("msg-read");
  $("msg-gear").onclick = () => act("msg-settings");
  ov.on("island:draft", ({ id, text, error }) => {
    const box = $("msg-list").querySelector(`[data-id="${id}"]`);
    const ta = box?.querySelector("textarea"), status = box?.querySelector(".ip-reply-status");
    if (error) { if (status) { status.textContent = error; status.className = "ip-reply-status is-err"; } return; }
    drafts.set(id, text);
    if (ta) { ta.value = text; ta.focus(); ta.setSelectionRange(text.length, text.length); }
    if (status) status.textContent = "Draft ready: edit it, then Send.";
  });
  ov.on("island:reply-result", ({ id, ok, error }) => {
    const status = $("msg-list").querySelector(`[data-id="${id}"] .ip-reply-status`);
    if (ok) { drafts.delete(id); openId = null; msgSig = ""; if (st) render(st); return; }
    if (status) { status.textContent = error || "Couldn't send."; status.className = "ip-reply-status is-err"; }
  });
  // Opened from a message popping in the pill: go straight to its reply box.
  ov.on("island:focus-message", (id) => { openId = id; msgSig = ""; if (st) render(st); });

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
  ov.on("island:leave", () => panel.classList.add("is-leaving"));
  ov.on("island:enter", () => { panel.classList.remove("is-leaving"); panel.style.animation = "none"; void panel.offsetWidth; panel.style.animation = ""; });
})();
