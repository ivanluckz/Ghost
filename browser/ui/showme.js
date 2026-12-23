// "Show me" overlay (electron/showme.js; reusable by any host that loads ui/showme.html with a
// window.showme bridge: electron/showme-preload.cjs). Everything is laid out in the host's
// coordinates (the tab, or a whole screen): "showme:state" gives the area, the pointer and the
// phase; "showme:render" an answer. The page reports the box it covers ("showme:bounds") so the
// host can size its view to just that and leave the rest clickable.
// Cards and 3D scenes the AI wrote run in sandboxed srcdoc frames (scripts only: no same-origin,
// no popups, no navigation) under a CSP with no network; nothing from the AI enters this page's DOM
// as HTML.
(() => {
  const sm = window.showme;
  const $ = (id) => document.getElementById(id);
  const root = $("root"), pill = $("pill"), ask = $("ask"), q = $("q"), group = $("group"), list = $("list"), follow = $("follow"), speechEl = $("speech");
  const PAD = 22; // room for shadows and glow around what's shown
  let st = { phase: "idle", area: { w: 900, h: 600 }, cursor: null, voice: false, muted: false, followUp: false };
  let gpos = null; // the answer's top-left, in area coordinates
  let three = null, threeWait = [], threeLoader = false;
  let accent = "#ff1a3c";
  let sentKey = "";
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  let reduced = false; // the system's reduced motion as main sees it (overlayLook().reduced in electron/main.js): this overlay has no fx-motion.js
  function applyLook(look) {
    // Only a view over the page (the host says so) has something behind it to see. Over other apps the pieces are solid.
    if (look) { window.applyLook?.({ ...look, glass: st.over === "page" ? look.glass : "solid" }); reduced = !!look.reduced; }
    const a = getComputedStyle(document.body).getPropertyValue("--gp-accent").trim();
    if (a && a !== accent) { accent = a; sm.send("showme:status", { accent }); }
  }

  // ---------- Phases ----------
  sm.on("showme:state", (s) => {
    if (s.phase && s.phase !== "idle") wiped();
    const was = st.phase, old = floating(), at = old && place4(old);
    st = { ...st, ...s };
    if (s.look) applyLook(s.look);
    if (s.style) document.body.classList.toggle("sm-notebook", s.style === "notebook"); // settings.showMeStyle
    if (s.phase) phase(was);
    const now = floating();
    if (now && old && now !== old) hold(at); // the view keeps the old one's room until the glass has left it
    layout();
    if (now && now !== old) {
      if (at) window.GpOverlay.turn(now, { x: at.x - now.offsetLeft, y: at.y - now.offsetTop, w: at.w, h: at.h });
      else window.GpOverlay.open(now, { from: st.cursor ? inView(st.cursor) : { x: inView(place4(now)).x + now.offsetWidth / 2, y: innerHeight } });
    }
  });

  // ---------- How the pieces come and go (ui/overlay-glass.js) ----------
  // The pill or the question box while it floats by the pointer (with an answer up they lie in its header).
  const floating = () => (group.hidden ? [pill, ask].find((n) => !n.hidden) ?? null : null);
  const place4 = (n) => ({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight }); // in the host's coordinates
  const inView = (p) => ({ x: p.x - corner.x, y: p.y - corner.y }); // …and in this page's
  let corner = { x: 0, y: 0 }; // the view's own corner in the host's coordinates
  let held = null, heldT = 0; // a rectangle the view still has to cover
  function hold(r, ms = 460) {
    held = r;
    clearTimeout(heldT);
    heldT = setTimeout(() => { held = null; layout(); }, ms);
  }
  // The answer comes out of its edge that is nearest to where the question was asked.
  function groupIn() {
    const g = place4(group), p = st.cursor ?? { x: g.x + g.w / 2, y: g.y };
    tall = g.h;
    window.GpOverlay.open(group, { from: inView({ x: clamp(p.x, g.x, g.x + g.w), y: clamp(p.y, g.y, g.y + g.h) }) });
  }
  // Its glass flows to every new height while the answer is written. (Called before the frame is painted.)
  let tall = 0;
  function grow() {
    const h = group.offsetHeight, was = tall;
    tall = h;
    if (!h || !was || h === was || drag) return;
    const seen = was * (window.GpOverlay.height(group) / h); // …from the height it has reached, if it is still on its way
    if (h < seen) hold({ ...place4(group), h: seen }, 380);
    window.GpOverlay.flow(group, seen, { list, foot: $("foot") });
  }

  // The hotkey shown in hints: Alt+S in a tab; the host can name another (st.followUpHint, e.g. the screen mode's global one).
  const hotkey = () => String(st.followUpHint || "Alt+S");
  const keysOf = (combo) => combo.split("+").flatMap((k, i) => (i ? ["+", kbd(k)] : [kbd(k)]));
  function phase(was) {
    const p = st.phase;
    $("foot").replaceChildren(...keysOf(hotkey()), " follow-up · ", kbd("Esc"), " close");
    pill.className = `sm-pill is-${p}`;
    pill.hidden = !["listening", "transcribing", "thinking", "error"].includes(p);
    ask.hidden = p !== "typing";
    $("pill-text").textContent = { listening: "Listening…", transcribing: "Got it…", thinking: "Thinking…", error: st.error || "Something went wrong." }[p] ?? "";
    const sub = p === "thinking" ? st.question : p === "listening" ? `Let go of ${hotkey()} when you're done` : "";
    $("pill-sub").textContent = sub ? (p === "thinking" ? `“${sub}”` : sub) : "";
    $("pill-sub").hidden = !sub;
    if (p === "typing") {
      if (was !== "typing") q.value = "";
      q.placeholder = st.followUp ? "Ask a follow-up…" : "Ask about what's on screen…";
      const hint = $("ask-hint");
      hint.classList.toggle("is-warn", !!st.hint);
      hint.textContent = st.hint || "";
      // Typing first (the default, settings.showMeInput): Enter to ask, the mic button to talk. Voice first: hold the key to talk.
      if (!st.hint) hint.append(...(st.voiceFirst ? ["Hold ", ...keysOf(hotkey()), " to talk · ", kbd("Esc"), " to close"] : [kbd("Enter"), " to ask · ", ...(st.voice ? ["🎙 to talk · "] : []), kbd("Esc"), " to close"]));
      $("mic").hidden = !st.voice;
      setTimeout(() => q.focus(), 0);
    }
    if (p !== "listening") stopWave();
    if (p === "thinking" && !st.muted) window.gpVoice?.warm(); // load the natural voice while the answer is written
    if (p === "idle") clear();
    st.hint = null;
    status();
  }
  const kbd = (t) => el("kbd", { textContent: t });

  ask.onsubmit = (e) => { e.preventDefault(); const text = q.value.trim(); if (text) sm.send("showme:ask", text); };
  $("mic").onclick = () => sm.send("showme:mic");
  // (Main catches real Esc presses first; this is for input that bypasses it.)
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); sm.send("showme:cancel"); } });
  $("close").onclick = () => sm.send("showme:close");
  $("mute").onclick = () => {
    st.muted = !st.muted;
    $("mute").setAttribute("aria-pressed", String(st.muted));
    $("mute").title = st.muted ? "Unmute the voice" : "Mute the voice";
    sm.send("showme:mute", st.muted);
    if (st.muted) { window.gpVoice ? window.gpVoice.cancel() : speechSynthesis.cancel(); speechEl.classList.add("is-silent"); group.classList.remove("is-speaking"); }
    status();
  };

  // ---------- The status chip: Listening · Thinking · Speaking (in the answer's header) ----------
  // The floating pill says Listening / Thinking while there's no answer up (and in the header for a
  // follow-up); with an answer up this chip says what Show me is doing now.
  let narrating = false; // sentences are being spoken (or, muted, paced at reading speed)
  function status() {
    const chip = $("status");
    if (!chip) return;
    const p = st.phase, pillUp = !pill.hidden;
    const k = pillUp || group.hidden ? ""
      : p === "listening" || p === "transcribing" ? "listening"
      : p === "thinking" || (grsCard?.dataset.status === "streaming" && !narrating) ? "thinking"
      : narrating ? (st.muted ? "showing" : "speaking") : "";
    const text = { listening: "Listening", thinking: "Thinking", speaking: "Speaking", showing: "Explaining" }[k] ?? "";
    if (chip.dataset.state === k) return;
    chip.dataset.state = k;
    chip.hidden = !k;
    chip.className = `sm-status is-${k || "idle"}`;
    $("status-text").textContent = text;
    chip.title = k === "showing" ? "Muted: building at reading pace" : text;
  }

  // ---------- The pointer: a small buddy that flies to what each sentence is about ----------
  // Ghost Render's onBeat says which element (or part of one) a sentence is about; the buddy flies
  // there on a curve with a fading comet trail, and sits at the target's corner so it doesn't cover it.
  // Page marks are pointed at by the page's own annotations and the ghost buddy (electron/showme.js).
  // Reduced motion: it jumps, no trail.
  const buddy = $("buddy"), trail = $("trail");
  let bpos = null, bRaf = 0, bHide = 0, bWait = 0, comet = [];
  const still = () => reduced || document.body.classList.contains("gp-rm") || !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  window.__smVisits = []; // (for tests) where the pointer went, in order
  function pointAt(target, info = {}) {
    clearTimeout(bHide); clearTimeout(bWait);
    if (!buddy || !target?.isConnected || group.hidden) return;
    const lr = list.getBoundingClientRect(), r0 = target.getBoundingClientRect();
    const out = r0.top < lr.top + 4 || r0.bottom > lr.bottom - 4;
    if (out) target.scrollIntoView({ block: "nearest", behavior: still() ? "auto" : "smooth" });
    bWait = setTimeout(() => fly(target, info), out && !still() ? 280 : 0);
  }
  function spot(target) {
    const g = group.getBoundingClientRect(), r = target.getBoundingClientRect();
    const part = target.matches("[data-part]");
    // A part: its lower right corner. A whole element: its right edge, near the top.
    const x = part ? r.right - Math.min(6, r.width / 4) : r.right - 6, y = part ? r.bottom - Math.min(6, r.height / 4) : r.top + Math.min(22, r.height / 2);
    return { x: clamp(x - g.left, 8, g.width - 22), y: clamp(y - g.top, 8, g.height - 22) };
  }
  function place2(p) { buddy.style.transform = `translate(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px)`; }
  function fly(target, info) {
    if (!target.isConnected) return;
    const to = spot(target);
    const from = bpos ?? (() => { const g = group.getBoundingClientRect(), m = group.querySelector(".sm-mark")?.getBoundingClientRect(); return m ? { x: m.left - g.left, y: m.top - g.top } : { x: to.x, y: to.y - 30 }; })();
    buddy.hidden = false;
    buddy.classList.remove("is-off");
    const gid = target.closest(".gr-el")?.dataset.gid ?? "";
    buddy.dataset.target = `${gid}${info.part ? `:${target.getAttribute("data-part")}` : ""}`;
    window.__smVisits.push({ gid, part: info.part ? target.getAttribute("data-part") : null, beat: info.beat ?? null, x: Math.round(to.x), y: Math.round(to.y), text: String(info.text ?? "").slice(0, 80) });
    cancelAnimationFrame(bRaf);
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    if (still() || dist < 2) { bpos = to; place2(to); comet = []; drawTrail(performance.now()); return; }
    // A curve: the control point off to one side of the straight line, by a quarter of its length.
    const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2, nx = -(to.y - from.y) / (dist || 1), ny = (to.x - from.x) / (dist || 1);
    const bend = Math.min(90, dist * 0.28) * (to.x >= from.x ? -1 : 1);
    const c = { x: mx + nx * bend, y: my + ny * bend };
    const dur = clamp(260 + dist * 0.9, 320, 760), t0 = performance.now();
    sizeTrail();
    const step = (now) => {
      const k = clamp((now - t0) / dur, 0, 1), e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const u = 1 - e, p = { x: u * u * from.x + 2 * u * e * c.x + e * e * to.x, y: u * u * from.y + 2 * u * e * c.y + e * e * to.y };
      bpos = p; place2(p);
      comet.push({ x: p.x + 7, y: p.y + 7, t: now });
      drawTrail(now);
      if (k < 1 || comet.length) bRaf = requestAnimationFrame(step);
      if (k >= 1) bpos = to;
    };
    bRaf = requestAnimationFrame(step);
  }
  function sizeTrail() {
    const dpr = window.devicePixelRatio || 1, w = group.offsetWidth, h = group.offsetHeight;
    if (trail.width !== Math.round(w * dpr) || trail.height !== Math.round(h * dpr)) { trail.width = Math.round(w * dpr); trail.height = Math.round(h * dpr); }
  }
  // The comet: the last ~320 ms of the path, thick and bright at the head, thin and faded at the tail.
  function drawTrail(now) {
    const g = trail.getContext("2d"), dpr = window.devicePixelRatio || 1, LIFE = 320;
    comet = comet.filter((p) => now - p.t < LIFE);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, trail.width, trail.height);
    if (comet.length < 2) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.lineCap = "round";
    const ink = document.body.classList.contains("sm-notebook") ? "#f2b705" : accent; // the notebook's buddy is yellow
    for (let i = 1; i < comet.length; i++) {
      const a = comet[i - 1], b = comet[i], life = 1 - (now - b.t) / LIFE;
      g.strokeStyle = ink; g.globalAlpha = Math.max(0, life) * 0.9;
      g.shadowColor = ink; g.shadowBlur = 8 * life;
      g.lineWidth = 0.8 + 4.6 * life * life; // thick and bright at the head, a thread at the tail
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    }
    g.globalAlpha = 1;
  }
  /** The narration is over: the buddy rests a moment, then fades. */
  function parkBuddy(ms = 1600) {
    clearTimeout(bHide);
    bHide = setTimeout(() => { buddy?.classList.add("is-off"); bHide = setTimeout(() => { if (buddy) buddy.hidden = true; bpos = null; }, 400); }, ms);
  }
  function resetBuddy() {
    clearTimeout(bHide); clearTimeout(bWait); cancelAnimationFrame(bRaf);
    comet = []; bpos = null;
    if (buddy) { buddy.hidden = true; buddy.classList.remove("is-off"); delete buddy.dataset.target; }
    trail?.getContext("2d").clearRect(0, 0, trail.width, trail.height);
  }
  function onBeat(b) {
    if (b.done) { narrating = false; status(); parkBuddy(); return; }
    narrating = true; status();
    if (b.mark?.mk) sm.send("showme:mark", { k: b.mark.mk }); // drawn on the page now (electron/showme.js)
    const target = b.part ?? b.wrap;
    if (target) pointAt(target, b);
    else if (b.mark && bpos) pointAt(group.querySelector(".sm-mark"), b); // "over there, on the page": back to the header
  }

  // ---------- Layout and the bounds the host sizes its view to ----------
  let raf = 0;
  const relayout = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; layout(); }); };
  new ResizeObserver(relayout).observe(pill);
  new ResizeObserver(relayout).observe(ask);
  new ResizeObserver(() => { grow(); relayout(); }).observe(group);

  function layout() {
    const W = st.area.w, H = st.area.h;
    root.style.width = `${W}px`;
    root.style.height = `${H}px`;
    const showGroup = !group.hidden;
    const floaters = [pill, ask].filter((n) => !n.hidden);
    // With an answer up, the pill and the question box live in its header; otherwise by the pointer.
    for (const n of [pill, ask]) { const home = showGroup ? follow : root; if (n.parentNode !== home) home.append(n); }
    follow.hidden = !(showGroup && floaters.length);
    if (!showGroup) {
      for (const n of floaters) {
        const w = n.offsetWidth, h = n.offsetHeight;
        let x, y;
        if (st.cursor) {
          x = st.cursor.x + 16; y = st.cursor.y + 20;
          if (x + w > W - 10) x = st.cursor.x - w - 16;
          if (y + h > H - 10) y = st.cursor.y - h - 18;
        } else { x = (W - w) / 2; y = H - h - 56; }
        n.style.left = `${clamp(x, 10, W - w - 10)}px`;
        n.style.top = `${clamp(y, 10, H - h - 10)}px`;
      }
    } else {
      group.style.maxHeight = `${H - 20}px`;
      const gw = group.offsetWidth, gh = group.offsetHeight;
      gpos ??= { x: W - gw - 16, y: 16 };
      gpos.x = clamp(gpos.x, 10, Math.max(10, W - gw - 10));
      gpos.y = clamp(gpos.y, 10, Math.max(10, H - gh - 10));
      group.style.left = `${gpos.x}px`;
      group.style.top = `${gpos.y}px`;
    }
    const nodes = showGroup ? [group] : floaters;
    let box = null, gbox = null;
    if (nodes.length) {
      let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
      for (const n of [...nodes.map(place4), ...(held ? [held] : [])]) { x1 = Math.min(x1, n.x); y1 = Math.min(y1, n.y); x2 = Math.max(x2, n.x + n.w); y2 = Math.max(y2, n.y + n.h); }
      x1 = Math.max(0, x1 - PAD); y1 = Math.max(0, y1 - PAD); x2 = Math.min(W, x2 + PAD); y2 = Math.min(H, y2 + PAD + 8);
      box = { x: Math.floor(x1), y: Math.floor(y1), w: Math.ceil(x2 - x1), h: Math.ceil(y2 - y1) };
      if (showGroup) gbox = { x: group.offsetLeft, y: group.offsetTop, w: group.offsetWidth, h: group.offsetHeight };
    }
    corner = box ? { x: box.x, y: box.y } : { x: 0, y: 0 };
    root.style.transform = box ? `translate(${-box.x}px, ${-box.y}px)` : "none";
    const solid = nodes.map(place4); // what the pointer can touch; around it clicks belong to the page
    const key = JSON.stringify([box, gbox, solid]);
    if (key !== sentKey) { sentKey = key; sm.send("showme:bounds", { box, group: gbox, solid }); }
  }

  // Dragging the answer by its header.
  let drag = null;
  $("head").addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || e.target.closest("button")) return;
    drag = { x: e.screenX, y: e.screenY };
    $("head").setPointerCapture(e.pointerId);
  });
  $("head").addEventListener("pointermove", (e) => {
    if (!drag || !gpos) return;
    gpos.x += e.screenX - drag.x; gpos.y += e.screenY - drag.y;
    drag = { x: e.screenX, y: e.screenY };
    layout();
  });
  for (const ev of ["pointerup", "pointercancel"]) $("head").addEventListener(ev, () => { drag = null; });

  // ---------- Answers ----------
  sm.on("showme:render", (r) => {
    wiped();
    if (r.replace !== false) { list.replaceChildren(); gpos = null; }
    if (r.look) applyLook(r.look);
    if (r.area) st.area = r.area;
    const added = (r.visuals ?? []).map((v) => list.appendChild(v.kind === "scene" ? sceneCard(v) : card(v)));
    if (r.replace === false && added[0]) setTimeout(() => added[0].scrollIntoView({ behavior: "smooth", block: "nearest" }), 60); // a follow-up's new card
    group.classList.toggle("has-scene", !!list.querySelector(".is-scene"));
    const fresh = group.hidden;
    group.hidden = false;
    if (!gpos) gpos = placeNear(r.anchor);
    layout();
    if (fresh) groupIn();
    say(r.speech ?? "");
    if (fresh || r.visuals?.length) cue();
  });

  // Beside what the answer is about: right of it, else left, else docked at the right.
  function placeNear(a) {
    const W = st.area.w, H = st.area.h, gw = group.offsetWidth || 400, gh = Math.min(group.offsetHeight || 320, H - 20);
    if (!a) return { x: W - gw - 16, y: 16 };
    let x = a.x + a.w + 30;
    if (x + gw > W - 10) x = a.x - gw - 30;
    if (x < 10) x = W - gw - 16;
    return { x, y: clamp(a.y - 12, 10, H - gh - 10) };
  }

  // ---------- Ghost Render: GRS elements drawn as they stream in (ui/ghost-render.js) ----------
  // Built from DOM nodes with text only: nothing from the model is parsed as HTML or run. 3D parts
  // scenes use the same sandboxed scene frame as above, with Ghost Render's own builder as the code.
  let grs = null, grsCard = null;
  sm.on("showme:grs", (m) => {
    if (!m || !window.GhostRender) return;
    if (m.op === "begin") {
      wiped();
      if (m.replace !== false) { list.replaceChildren(); gpos = null; }
      grs?.flushSteps?.();
      voiceCancel();
      resetBuddy(); narrating = false; window.__smVisits = [];
      speechEl.replaceChildren();
      speechEl.className = "sm-speech";
      grsCard = el("article", { className: "sm-card is-grs" });
      grsCard.dataset.status = "streaming";
      if (m.hid) { grsCard.dataset.hid = String(m.hid); grsCard.dataset.askable = "1"; askable(grsCard); } // click-to-ask (ghost-render.js emits gr-ask / gr-quiz)
      list.appendChild(grsCard);
      grs = window.GhostRender.create(grsCard, { speak: () => grsSpeak, make3d: grsScene, onLayout: relayout, onBeat, reduceMotion: reduced || document.body.classList.contains("gp-rm") });
      grsCard.dataset.reduceMotion = reduced || document.body.classList.contains("gp-rm") ? "1" : "0"; // (for tests)
      if (!m.add || !group.dataset.layout) group.dataset.layout = m.layout || "card"; // a click-to-ask answer keeps the scene's layout
      const fresh = group.hidden;
      group.hidden = false;
      layout();
      if (m.add) setTimeout(() => grsCard?.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
      if (!gpos) gpos = m.layout === "full" ? { x: Math.max(10, (st.area.w - group.offsetWidth) / 2), y: 16 } : m.layout === "side" ? null : placeNear(m.anchor);
      layout();
      if (fresh) groupIn();
      cue();
      status();
      return;
    }
    if (m.op === "kept") { kept(m); return; }
    if (m.op === "model") { modelArrived(m.mk, m.model); return; }
    if (!grs) return;
    if (m.op === "el") {
      if (m.el.t === "scene" && m.el.layout && group.dataset.layout !== "full" && !grsCard?.previousElementSibling) group.dataset.layout = m.el.layout; // a layout that came after the first sentence
      const node = grs.add(m.el);
      if (m.el.t === "3d" || m.el.t === "molecule") group.classList.add("has-scene");
      if (node && m.replace === false) setTimeout(() => node.scrollIntoView({ behavior: "smooth", block: "nearest" }), 60);
      relayout();
    } else if (m.op === "end") {
      grs.end(m.stats);
      grsCard.dataset.status = "done";
      status();
      if (m.metrics) grsCard.dataset.metrics = JSON.stringify(m.metrics);
      if (m.debug) grsCard.append(el("p", { className: "gr-debug is-on", textContent: m.debug }));
      relayout();
    }
  });
  // ---------- Kept scenes: the card's buttons, the cache note, click-to-ask (electron/showme.js) ----------
  const cardOf = (hid) => [...list.querySelectorAll(".sm-card.is-grs")].find((c) => c.dataset.hid === String(hid)) ?? null;
  const ICONS = {
    library: "M6 4.5h12v15l-6-4-6 4z",
    copy: "M8.5 8.5h10v10h-10zM5.5 15.5v-10h10",
    png: "M12 4.5v10M7.5 10.5 12 15l4.5-4.5M5 19.5h14",
  };
  const icon = (d) => { const s = document.createElementNS("http://www.w3.org/2000/svg", "svg"); s.setAttribute("class", "gp-i"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", d); s.append(p); return s; };
  function kept(m) {
    const c = cardOf(m.hid);
    if (!c || !sm.invoke) return;
    c.querySelector(".sm-cached")?.remove();
    if (m.cached) {
      const redo = el("button", { type: "button", className: "sm-link", textContent: "Redo" });
      redo.onclick = () => { redo.disabled = true; sm.send("showme:redo", { hid: m.hid }); };
      c.prepend(el("p", { className: "sm-cached", title: "The same question here a moment ago: shown again with no AI call" }, "from a moment ago · ", redo));
    }
    if (c.querySelector(".sm-acts")) { relayout(); return; }
    const btn = (act, label, run) => {
      const b = el("button", { type: "button", className: "sm-act", title: label }, icon(ICONS[act]), el("span", { textContent: label }));
      b.dataset.act = act;
      b.onclick = async () => { if (b.disabled) return; b.disabled = true; try { await run(b); } finally { b.disabled = false; } };
      return b;
    };
    const flash = (b, text) => { const s = b.querySelector("span"), was = s.dataset.was ??= s.textContent; s.textContent = text; setTimeout(() => { s.textContent = was; }, 1800); };
    const shot = async (op) => { // the card without its buttons, as the host sees it
      c.classList.add("is-capturing");
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = c.getBoundingClientRect();
      try { return await sm.invoke("showme:scene", { op, hid: m.hid, rect: { x: r.left, y: r.top, width: r.width, height: r.height } }); }
      finally { c.classList.remove("is-capturing"); }
    };
    c.append(el("div", { className: "sm-acts" },
      btn("library", "Save to Library", async (b) => { const r = await sm.invoke("showme:scene", { op: "library", hid: m.hid }); if (r?.ok) c.dataset.saved = r.id; flash(b, r?.ok ? "Saved" : "Couldn't save"); }),
      btn("copy", "Copy as image", async (b) => { const r = await shot("copy"); if (r?.ok) c.dataset.copied = `${r.w}x${r.h}`; flash(b, r?.ok ? "Copied" : "Couldn't copy"); }),
      btn("png", "Save as PNG", async (b) => { const r = await shot("png"); if (r?.ok) flash(b, "Saved"); else if (!r?.canceled) flash(b, "Couldn't save"); })));
    relayout();
  }

  // Click-to-ask: Ghost Render emits gr-ask {id, t, part, label} on a click on a part, and gr-quiz on a quiz
  // answer. Harmless when they never fire. One follow-up at a time; quick repeat clicks count once.
  let askTimer = 0, askBusyUntil = 0;
  function askable(card) {
    card.addEventListener("gr-ask", (e) => {
      const d = e.detail && typeof e.detail === "object" ? e.detail : {};
      if (Date.now() < askBusyUntil || ["thinking", "listening", "transcribing"].includes(st.phase)) return;
      const str = (v, n) => (v == null ? "" : String(v).slice(0, n));
      const msg = { id: str(d.id, 60), t: str(d.t, 30), part: str(d.part, 30), label: str(d.label, 80), hid: card.dataset.hid };
      if (!msg.label && !msg.part) return;
      clearTimeout(askTimer);
      askTimer = setTimeout(() => { askBusyUntil = Date.now() + 1500; sm.send("showme:followup", msg); }, 300);
    });
    card.addEventListener("gr-quiz", (e) => {
      const d = e.detail && typeof e.detail === "object" ? e.detail : {};
      const keep = {};
      for (const k of ["id", "q", "question", "label", "answer", "choice"]) if (d[k] != null) keep[k] = String(d[k]).slice(0, 200);
      if (typeof d.correct === "boolean") keep.correct = d.correct;
      sm.send("showme:quiz", { ...keep, hid: card.dataset.hid });
    });
  }

  // The header's history list: the last scenes, open one again (no AI call).
  const histBtn = $("hist"), histBox = $("hist-list");
  if (histBtn && sm.invoke) {
    histBtn.hidden = false;
    histBtn.onclick = async () => {
      if (!histBox.hidden) { histBox.hidden = true; histBtn.setAttribute("aria-expanded", "false"); relayout(); return; }
      const r = await sm.invoke("showme:scene", { op: "history" });
      const items = r?.items ?? [];
      const when = (t) => { const d = new Date(t); return d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString([], { day: "numeric", month: "short" }); };
      histBox.replaceChildren(...(items.length ? items.map((x) => {
        const b = el("button", { type: "button", className: "sm-hist-row", title: "Open again" }, el("span", { textContent: x.question || x.title || "Show me scene" }), el("small", { textContent: when(x.at) }));
        b.dataset.id = x.id;
        b.onclick = async () => { histBox.hidden = true; histBtn.setAttribute("aria-expanded", "false"); await sm.invoke("showme:scene", { op: "open", id: x.id }); };
        return b;
      }) : [el("p", { className: "sm-hist-empty", textContent: "No scenes yet." })]));
      histBox.hidden = false;
      histBtn.setAttribute("aria-expanded", "true");
      relayout();
    };
  }

  const voiceCancel = () => { window.gpVoice ? window.gpVoice.cancel() : speechSynthesis.cancel(); };
  // One sentence at a time: Ghost Render reveals each step as its sentence starts. The caption is a subtitle,
  // like Clicky's: only the sentence being spoken; when the narration ends it goes back to the opening line,
  // so the card never fills up with a paragraph of everything that was said.
  let captionFirst = null, captionTimer = null;
  function grsSpeak(text, { onEnd } = {}) {
    clearTimeout(captionTimer);
    const span = el("span", { textContent: `${text} ` });
    if (!speechEl.querySelector("span")) captionFirst = text; // a new answer: its opening line
    speechEl.replaceChildren(span);
    relayout();
    let ended = false;
    const done = () => {
      if (ended) return; ended = true; span.classList.add("said"); group.classList.remove("is-speaking"); speechEl.classList.add("is-done");
      // Nothing more within a moment: the narration is over, show the opening line again.
      captionTimer = setTimeout(() => { if (span.isConnected && captionFirst && captionFirst !== text) { speechEl.replaceChildren(el("span", { className: "said", textContent: captionFirst })); relayout(); } }, 1200);
      onEnd?.();
    };
    if (st.muted || (!window.gpVoice && !window.speechSynthesis)) { span.classList.add("said"); setTimeout(done, Math.min(2200, 500 + text.length * 18)); return; }
    speechEl.classList.remove("is-done");
    const opts = { lang: navigator.language || "en-US", rate: 1.04, onStart: () => { group.classList.add("is-speaking"); span.classList.add("said"); }, onEnd: done };
    if (window.gpVoice) { window.gpVoice.speak(text, opts); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = opts.lang; u.rate = 1.04;
    const v = voiceFor(u.lang); if (v) u.voice = v;
    u.onstart = opts.onStart; u.onend = u.onerror = done;
    speechSynthesis.speak(u);
    setTimeout(() => { if (!speechSynthesis.speaking) done(); }, 2500 + text.length * 60);
  }
  function grsScene(e) {
    const { modelData, mk, modelPending, ...spec } = e;
    const code = `(${window.GhostRender.build3d.toString()})(THREE, scene, camera, controls, label, onFrame, model, ${JSON.stringify(spec)});`;
    const early = mk != null ? modelsDue.get(mk) : null; // found before the scene was built
    const pending = !!modelPending && !early;
    const model = modelData ?? early?.model ?? (pending ? { data: null, name: "" } : null);
    const c = sceneCard({ kind: "scene", title: spec.title || "3D view", code, height: spec.h || 280, model });
    if (early) modelsDue.delete(mk);
    if (pending) { c.__modelWait = true; modelsDue.set(mk, c); }
    c.classList.add("is-embed");
    return c;
  }

  sm.on("showme:clear", () => clear());
  function clear() {
    grs = null; grsCard = null;
    resetBuddy(); narrating = false;
    clearTimeout(askTimer);
    if (histBox) histBox.hidden = true;
    window.gpVoice ? window.gpVoice.cancel() : speechSynthesis.cancel(); // ui/gp-voice.js
    stopWave();
    st.phase = "idle";
    // What is up goes back to where it came from (the host hides the view a moment later), then it is taken down.
    const last = group.hidden ? floating() : group;
    if (!last || window.GpOverlay.still()) return wipe();
    window.GpOverlay.shut(last);
    clearTimeout(wipeT);
    wipeT = setTimeout(wipe, 180);
  }
  let wipeT = 0;
  const wiped = () => { if (wipeT) wipe(); }; // something new comes while the old is still leaving
  function wipe() {
    clearTimeout(wipeT); wipeT = 0;
    clearTimeout(heldT); held = null;
    for (const n of [group, pill, ask]) n.classList.remove("ov-shut");
    list.replaceChildren();
    speechEl.replaceChildren();
    group.hidden = true;
    pill.hidden = ask.hidden = true;
    gpos = null; tall = 0;
    layout();
    status();
  }

  // ---------- Cards (sandboxed frames) ----------
  const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; "
    + "connect-src data: blob:; frame-src 'none'; child-src 'none'; worker-src 'none'; object-src 'none'; manifest-src 'none'; form-action 'none'; base-uri 'none'";
  const day = () => document.body.classList.contains("theme-day");
  const ember = () => getComputedStyle(document.body).getPropertyValue("--gp-ember").trim() || "#ff8a3d";
  const vars = () => (day()
    ? `--ink:#1f1416;--muted:#6a5a5e;--line:rgba(60,14,24,.22);--glass:rgba(60,14,24,.06);color-scheme:light;`
    : `--ink:#f6eff1;--muted:#b8abae;--line:rgba(255,226,231,.24);--glass:rgba(255,236,240,.07);color-scheme:dark;`) + `--accent:${accent};--accent-2:${ember()};`;
  const REPORT = `(()=>{let l=0;const r=()=>{const h=Math.ceil(Math.max(document.documentElement.scrollHeight,document.body.scrollHeight));if(h!==l){l=h;parent.postMessage({gpShow:"h",h},"*");}};new ResizeObserver(r).observe(document.body);addEventListener("load",r);setTimeout(r,60);r();})();`;
  const BASE = `html,body{margin:0;background:transparent}body{color:var(--ink);font:13.5px/1.55 "Segoe UI Variable Text","Segoe UI",system-ui,-apple-system,sans-serif;overflow:hidden;-webkit-font-smoothing:antialiased;padding-bottom:2px}
p{margin:0 0 .6em}h1,h2,h3,h4{font-size:14px;margin:.5em 0 .35em;font-weight:650}svg{display:block;max-width:100%;height:auto;margin:10px auto 4px;overflow:visible;color:var(--ink)}
svg text:not([fill]){fill:var(--ink)}svg text{font-family:inherit}ul,ol{margin:.3em 0 .6em;padding-left:1.25em}li{margin:.2em 0}b,strong{font-weight:650}em{color:var(--accent)}
code,kbd{font:12px ui-monospace,"Cascadia Mono",Consolas,monospace;background:var(--glass);border:1px solid var(--line);border-radius:5px;padding:0 4px}
table{border-collapse:collapse;width:100%;font-size:12.5px;margin:.4em 0}td,th{border-bottom:1px solid var(--line);padding:5px 6px;text-align:left}th{color:var(--muted);font-weight:600}
.muted,small{color:var(--muted)}a{color:var(--accent);pointer-events:none;text-decoration:none}
@media (prefers-reduced-motion: reduce){*{animation-duration:.01s!important;animation-iteration-count:1!important}}`;
  const doc = (head, body) => `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${FRAME_CSP}"><meta name="referrer" content="no-referrer">${head}</head><body>${body}</body></html>`;
  const frame = (title) => {
    const f = document.createElement("iframe");
    f.className = "sm-frame";
    f.setAttribute("sandbox", "allow-scripts"); // no allow-same-origin, popups, forms or top navigation
    f.setAttribute("referrerpolicy", "no-referrer");
    f.setAttribute("allow", "");
    f.title = title || "Explanation";
    return f;
  };

  function card(v) {
    const f = frame(v.title);
    f.style.height = "40px";
    f.srcdoc = doc(`<style>:root{${vars()}}${BASE}</style>`, `${v.html}<script>${REPORT}<\/script>`);
    return el("article", { className: "sm-card is-card" }, v.title ? el("h3", { className: "sm-title", textContent: v.title }) : null, f);
  }

  function sceneCard(v) {
    const f = frame(v.title);
    f.style.height = `${v.height || 300}px`;
    const credit = v.model ? [v.model.name, v.model.author && `by ${v.model.author}`, v.model.license].filter(Boolean).join(" · ") : "";
    const c = el("article", { className: "sm-card is-scene" }, el("h3", { className: "sm-title", textContent: v.title || "3D model" }), f,
      el("p", { className: "sm-tip" }, el("span", { textContent: "Drag to turn · scroll to zoom" }), credit ? el("span", { className: "sm-credit", textContent: `Model: ${credit}`, title: v.model.source || credit }) : null));
    c.dataset.status = "loading";
    c.__model = v.model?.data ?? null;
    const build = () => { f.srcdoc = sceneDoc(v); };
    if (three && (!v.model || three.gltf)) build();
    else { threeWait.push(build); if (v.model) threeLoader = true; sm.send("showme:three", { loader: threeLoader }); }
    return c;
  }
  sm.on("showme:three", (t) => {
    three = { ...three, ...t };
    const ready = threeWait.splice(0);
    for (const fn of ready) fn();
  });

  function sceneDoc(v) {
    const url = (b64) => `data:text/javascript;base64,${b64}`;
    const imports = { three: url(three.module), "three/core": url(three.core), "three/orbit": url(three.orbit) };
    if (v.model && three.gltf) Object.assign(imports, { "three/gltf": url(three.gltf), "three/bgu": url(three.bgu), "three/skel": url(three.skel) });
    const safe = (s) => String(s ?? "").replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
    const opts = { accent, day: day(), model: !!(v.model && three.gltf), labels: v.labels ?? [] };
    const style = `<style>:root{${vars()}}html,body{margin:0;height:100%;overflow:hidden;background:transparent;font:12px "Segoe UI",system-ui,sans-serif}
canvas{display:block;width:100%;height:100%;cursor:grab;touch-action:none;outline:none}canvas:active{cursor:grabbing}
#labels{position:absolute;inset:0;pointer-events:none;overflow:hidden}
.lbl{position:absolute;left:0;top:0;font:600 11.5px/1.2 "Segoe UI",system-ui,sans-serif;color:${day() ? "#1f1416" : "#fff7f8"};white-space:nowrap;padding:4px 9px;border-radius:999px;
background:${day() ? "rgba(255,250,251,.92)" : "rgba(20,8,12,.86)"};border:1px solid color-mix(in srgb,var(--accent) 55%,transparent);box-shadow:0 6px 18px rgba(0,0,0,.3),0 0 12px color-mix(in srgb,var(--accent) 30%,transparent);will-change:transform}
.lbl::after{content:"";position:absolute;left:50%;top:100%;width:1px;height:9px;background:color-mix(in srgb,var(--accent) 80%,transparent)}
#msg{position:absolute;left:14px;right:14px;bottom:14px;margin:0;padding:9px 12px;border-radius:10px;color:var(--ink);background:var(--glass);border:1px solid var(--line);font-size:12.5px;line-height:1.4}</style>`;
    return doc(`${style}<script type="importmap">${JSON.stringify({ imports })}<\/script>`,
      `<canvas id="c" tabindex="0"></canvas><div id="labels"></div><p id="msg" hidden></p>
<script>window.onerror=function(m){window.__gpErr=String(m)};window.__gpScene=function(THREE,scene,camera,controls,label,onFrame,model){\n${safe(v.code)}\n};<\/script>
<script type="module">import * as THREE from "three";import {OrbitControls} from "three/orbit";${opts.model ? 'import {GLTFLoader} from "three/gltf";' : "const GLTFLoader=null;"}
(${harness.toString()})(THREE,OrbitControls,GLTFLoader,${JSON.stringify(opts)});<\/script>`);
  }

  // Runs inside the scene frame: renderer, lights, camera, OrbitControls, labels, the model, the loop.
  function harness(THREE, OrbitControls, GLTFLoader, opts) {
    const post = (m) => parent.postMessage({ gpShow: "scene", ...m }, "*");
    const msg = (t) => { const p = document.getElementById("msg"); p.textContent = t; p.hidden = false; };
    const canvas = document.getElementById("c"), box = document.getElementById("labels");
    let renderer;
    try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "low-power" }); }
    catch (e) { msg("This 3D view needs WebGL, which isn't available on this computer right now."); post({ status: "nowebgl", error: String(e?.message ?? e) }); return; }
    renderer.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.05, 500);
    camera.position.set(3.4, 2.3, 4.4);
    scene.add(new THREE.HemisphereLight(0xfff3f0, opts.day ? 0xd9c9cc : 0x2a1218, opts.day ? 1.5 : 1.2));
    const key = new THREE.DirectionalLight(0xffffff, 2.4); key.position.set(4, 7, 5); scene.add(key);
    const rim = new THREE.DirectionalLight(new THREE.Color(opts.accent), 1.6); rim.position.set(-5, 2.5, -4); scene.add(rim);
    const fill = new THREE.DirectionalLight(0x9fd8ff, 0.5); fill.position.set(-3, -2, 5); scene.add(fill);
    const controls = new OrbitControls(camera, canvas);
    controls.enableDamping = true; controls.dampingFactor = 0.08; controls.autoRotate = true; controls.autoRotateSpeed = 1.1;
    controls.addEventListener("start", () => { controls.autoRotate = false; });
    const labels = [], frames = [];
    const label = (text, at) => { const d = document.createElement("div"); d.className = "lbl"; d.textContent = String(text).slice(0, 60); box.append(d); labels.push({ d, at }); return d; };
    const onFrame = (fn) => { if (typeof fn === "function") frames.push(fn); };
    const helpers = new Set(scene.children);

    async function loadModel() {
      if (!opts.model || !GLTFLoader) return null;
      const data = await new Promise((resolve) => {
        addEventListener("message", function on(e) { if (e.source === parent && e.data?.gpModel !== undefined) { removeEventListener("message", on); resolve(e.data.gpModel); } });
        post({ status: "want-model" });
        setTimeout(() => resolve(null), 32000); // a model being found can take a while (electron/showme.js findModel)
      });
      if (!data) return null;
      try {
        const gltf = await new GLTFLoader().parseAsync(data, "");
        const m = gltf.scene;
        // Centred on the origin, about 4 units across, so the AI's label coordinates make sense.
        const b = new THREE.Box3().setFromObject(m), size = b.getSize(new THREE.Vector3()), c = b.getCenter(new THREE.Vector3());
        const s = 4 / Math.max(size.x, size.y, size.z, 1e-6);
        const g = new THREE.Group(); m.position.sub(c); g.add(m); g.scale.setScalar(s);
        scene.add(g);
        return g;
      } catch (e) { post({ status: "model-error", error: String(e?.message ?? e) }); return null; }
    }

    (async () => {
      const model = await loadModel();
      try {
        if (typeof window.__gpScene !== "function") throw new Error(window.__gpErr || "the scene's code didn't load");
        window.__gpScene(THREE, scene, camera, controls, label, onFrame, model);
      } catch (e) { if (!model) msg("The 3D model couldn't be built: " + (e?.message ?? e)); post({ status: "code-error", error: String(e?.message ?? e) }); }
      for (const l of opts.labels || []) label(l.text, l.at);
      // Fit the camera to what was made, keeping its direction.
      scene.updateMatrixWorld(true); // so a loaded model's scale counts in the fit
      const content = new THREE.Box3();
      let meshes = 0;
      scene.traverse((o) => { if ((o.isMesh || o.isLine || o.isPoints) && !helpers.has(o)) { content.expandByObject(o); meshes++; } });
      if (!content.isEmpty()) {
        const sphere = content.getBoundingSphere(new THREE.Sphere()), r = Math.max(sphere.radius, 0.05);
        const dist = (r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2))) * 1.22; // some room around it, and for labels
        const dir = camera.position.clone().sub(controls.target).normalize();
        controls.target.copy(sphere.center);
        camera.position.copy(sphere.center).addScaledVector(dir, dist);
        camera.near = dist / 200; camera.far = dist * 30; camera.updateProjectionMatrix();
        controls.minDistance = r * 0.5; controls.maxDistance = dist * 4;
        const floorY = content.min.y - r * 0.02;
        const shadow = new THREE.Mesh(new THREE.CircleGeometry(r * 1.25, 64), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: opts.day ? 0.10 : 0.28, depthWrite: false }));
        shadow.rotation.x = -Math.PI / 2; shadow.position.set(sphere.center.x, floorY, sphere.center.z); scene.add(shadow);
        if (window.__gpReal) renderer.toneMapping = THREE.NeutralToneMapping; // a real object: its true colours, not the filmic look
        const gc = new THREE.Color(window.__gpReal ? (opts.day ? "#9a9aa0" : "#6a6a72") : opts.accent);
        const grid = new THREE.PolarGridHelper(r * 1.25, 12, 4, 64, gc, gc);
        grid.material.transparent = true; grid.material.opacity = 0.22; grid.material.depthWrite = false; grid.position.set(sphere.center.x, floorY + r * 0.002, sphere.center.z); scene.add(grid);
      }
      const size = () => { const w = innerWidth, h = innerHeight; renderer.setSize(w, h, false); camera.aspect = w / Math.max(1, h); camera.updateProjectionMatrix(); };
      addEventListener("resize", size); size();
      const v = new THREE.Vector3();
      // One frame now and the status with it: a frame scrolled out of view gets no animation frames.
      controls.update();
      renderer.render(scene, camera);
      post({ status: "ok", meshes, labels: labels.length, model: !!model });
      document.body.dataset.model = String(!!model);
      let last = performance.now(), first = false;
      const t0 = last;
      const tick = (now) => {
        const dt = Math.min(0.1, (now - last) / 1000), t = (now - t0) / 1000;
        last = now;
        for (const f of [...frames]) { try { f(t, dt); } catch (e) { frames.splice(frames.indexOf(f), 1); console.warn(e); } }
        controls.update();
        renderer.render(scene, camera);
        const w = innerWidth, h = innerHeight;
        for (const L of labels) {
          const at = L.at;
          if (at?.isObject3D) at.getWorldPosition(v); else if (at?.isVector3) v.copy(at); else if (Array.isArray(at)) v.set(+at[0] || 0, +at[1] || 0, +at[2] || 0); else v.set(0, 0, 0);
          v.project(camera);
          const vis = v.z > -1 && v.z < 1;
          L.d.style.display = vis ? "" : "none";
          if (vis) L.d.style.transform = `translate(${((v.x + 1) / 2 * w).toFixed(1)}px, ${((1 - v.y) / 2 * h).toFixed(1)}px) translate(-50%, calc(-100% - 9px))`;
        }
        if (first) { first = false; post({ status: "ok", meshes, labels: labels.length, model: !!model });
          document.body.dataset.model = String(!!model); }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    })();
  }

  function sendModel(c, win) {
    const m = c.__model; let buf = null;
    if (m) { const bin = atob(m); buf = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i); }
    try { win.postMessage({ gpModel: buf ? buf.buffer : null }, "*", buf ? [buf.buffer] : []); } catch {}
  }
  /** A real 3D model found after its scene was drawn (op "model"): handed to the frame that's waiting for it. */
  const modelsDue = new Map(); // mk → the scene card, or the model when it came first
  function modelArrived(mk, model) {
    const c = modelsDue.get(mk);
    if (!c || !c.classList) { modelsDue.set(mk, { model }); return; }
    modelsDue.delete(mk);
    c.__modelWait = false; c.__model = model?.data ?? null;
    if (model) { const credit = [model.name, model.author && `by ${model.author}`, model.license].filter(Boolean).join(" · "); c.querySelector(".sm-tip")?.append(el("span", { className: "sm-credit", textContent: `Model: ${credit}`, title: model.source || credit })); }
    if (c.__modelAsk) sendModel(c, c.__modelAsk);
    relayout();
  }

  // Messages from the frames: a card's height, a scene's state.
  addEventListener("message", (e) => {
    const d = e.data;
    if (!d || typeof d !== "object" || typeof d.gpShow !== "string") return;
    const f = [...list.querySelectorAll("iframe")].find((x) => x.contentWindow === e.source);
    if (!f) return;
    const c = f.closest(".sm-card");
    if (d.gpShow === "h" && c.classList.contains("is-card")) { f.style.height = `${clamp(Number(d.h) || 0, 24, 560)}px`; relayout(); }
    if (d.gpShow === "scene") {
      if (d.status === "want-model") {
        if (c.__modelWait) { c.__modelAsk = e.source; return; } // still being found (electron/showme.js withModel): answered by op "model"
        sendModel(c, e.source); return;
      }
      c.dataset.status = String(d.status).slice(0, 20);
      if (d.meshes != null) c.dataset.meshes = String(d.meshes);
      sm.send("showme:status", { scene: c.dataset.status, error: d.error ? String(d.error).slice(0, 200) : undefined });
    }
  });

  // ---------- Speech ----------
  let voices = [];
  const loadVoices = () => { voices = speechSynthesis.getVoices(); };
  loadVoices();
  speechSynthesis.addEventListener?.("voiceschanged", loadVoices);
  function voiceFor(lang) {
    const base = lang.slice(0, 2).toLowerCase();
    const pool = voices.filter((v) => v.lang?.toLowerCase().startsWith(base));
    return pool.find((v) => v.localService && /natural|aria|jenny|zira|samantha/i.test(v.name)) ?? pool.find((v) => v.localService) ?? pool[0] ?? null;
  }
  function say(text) {
    window.gpVoice ? window.gpVoice.cancel() : speechSynthesis.cancel();
    speechEl.replaceChildren();
    speechEl.className = "sm-speech";
    let at = 0;
    for (const w of String(text).split(/(\s+)/)) {
      if (!w) continue;
      if (/^\s+$/.test(w)) speechEl.append(w);
      else { const s = el("span", { textContent: w }); s.dataset.at = String(at); speechEl.append(s); }
      at += w.length;
    }
    group.classList.remove("is-speaking");
    if (!text || st.muted || (!window.gpVoice && !window.speechSynthesis)) { speechEl.classList.add("is-silent"); return; }
    const caption = (e) => { const upto = e.charIndex + (e.charLength || 1); for (const s of speechEl.querySelectorAll("span:not(.said)")) if (Number(s.dataset.at) < upto) s.classList.add("said"); };
    // The natural voice when it's ready, else the Windows voice (ui/gp-voice.js); same captions either way.
    if (window.gpVoice) {
      window.gpVoice.speak(text, { lang: navigator.language || "en-US", rate: 1.04, onStart: () => group.classList.add("is-speaking"), onBoundary: caption,
        onEnd: () => { group.classList.remove("is-speaking"); speechEl.classList.add("is-done"); } });
      return;
    }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = navigator.language || "en-US";
    const v = voiceFor(u.lang);
    if (v) u.voice = v;
    u.rate = 1.04;
    u.onstart = () => group.classList.add("is-speaking");
    u.onboundary = (e) => { const upto = e.charIndex + (e.charLength || 1); for (const s of speechEl.querySelectorAll("span:not(.said)")) if (Number(s.dataset.at) < upto) s.classList.add("said"); };
    u.onend = u.onerror = () => { group.classList.remove("is-speaking"); speechEl.classList.add("is-done"); };
    speechSynthesis.speak(u);
    setTimeout(() => { if (!speechSynthesis.speaking) speechEl.classList.add("is-done"); }, 1500); // no voices installed
  }

  // A soft two-note chime when an answer appears.
  let actx = null;
  function cue() {
    if (st.muted) return;
    try {
      actx ??= new AudioContext();
      const t = actx.currentTime;
      for (const [f, d] of [[660, 0], [990, 0.07]]) {
        const o = actx.createOscillator(), g = actx.createGain();
        o.type = "sine"; o.frequency.value = f;
        g.gain.setValueAtTime(0, t + d); g.gain.linearRampToValueAtTime(0.045, t + d + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.28);
        o.connect(g).connect(actx.destination); o.start(t + d); o.stop(t + d + 0.3);
      }
    } catch {}
  }

  // ---------- The microphone (hold Alt+S) → 16 kHz mono WAV for speech-to-text ----------
  let rec = null;
  sm.on("showme:record", ({ cmd } = {}) => { if (cmd === "start") record(); else if (rec) finishRec(rec, cmd === "stop"); });
  async function record() {
    if (rec) return;
    const r = rec = { chunks: [], t0: Date.now(), want: null };
    try { r.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (err) { if (rec === r) rec = null; return sm.send("showme:audio", { error: err?.name === "NotFoundError" ? "No microphone found. Type your question instead." : "Ghost-Prime couldn't use the microphone. Type your question instead." }); }
    if (r.want !== null) { for (const t of r.stream.getTracks()) t.stop(); if (r.want) sm.send("showme:audio", { error: "That was too short. Hold Alt+S while you talk." }); return; }
    r.ctx = new AudioContext();
    r.an = r.ctx.createAnalyser(); r.an.fftSize = 512;
    r.ctx.createMediaStreamSource(r.stream).connect(r.an);
    r.mr = new MediaRecorder(r.stream);
    r.mr.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
    r.mr.onstop = () => done(r);
    r.mr.start(200);
    wave(r);
  }
  function finishRec(r, keep) {
    rec = null;
    r.keep = keep;
    if (!r.mr) { r.want = keep; return; }
    if (r.mr.state !== "inactive") r.mr.stop();
  }
  async function done(r) {
    for (const t of r.stream.getTracks()) t.stop();
    r.ctx.close().catch(() => {});
    stopWave();
    if (!r.keep) return;
    try {
      const ac = new AudioContext({ sampleRate: 16000 });
      const buf = await ac.decodeAudioData(await new Blob(r.chunks, { type: r.mr.mimeType || "audio/webm" }).arrayBuffer());
      ac.close().catch(() => {});
      sm.send("showme:audio", { wav: wav(buf.getChannelData(0), buf.sampleRate), ms: Date.now() - r.t0 });
    } catch { sm.send("showme:audio", { error: "The recording couldn't be read. Type your question instead." }); }
  }
  function wav(samples, rate) {
    const b = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const w = (o, s) => { for (let i = 0; i < s.length; i++) b.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); b.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVEfmt "); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true);
    b.setUint32(24, rate, true); b.setUint32(28, rate * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); w(36, "data"); b.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) b.setInt16(44 + i * 2, clamp(samples[i], -1, 1) * 0x7fff, true);
    return new Uint8Array(b.buffer);
  }
  // The waveform in the pill, and the orb swelling with your voice.
  let waveRaf = 0;
  function wave(r) {
    const cv = $("wave"), g = cv.getContext("2d"), data = new Uint8Array(r.an.frequencyBinCount), bars = 16;
    const hist = new Array(bars).fill(0);
    const tick = () => {
      r.an.getByteTimeDomainData(data);
      let sum = 0;
      for (const x of data) sum += ((x - 128) / 128) ** 2;
      const lvl = clamp((Math.log10(Math.sqrt(sum / data.length) + 1e-4) + 3) / 2.2, 0, 1);
      hist.push(lvl); hist.shift();
      pill.querySelector(".sm-orb").style.setProperty("--lvl", lvl.toFixed(3));
      g.clearRect(0, 0, cv.width, cv.height);
      g.fillStyle = accent;
      hist.forEach((v, i) => { const h = 3 + v * (cv.height - 4); g.globalAlpha = 0.35 + 0.65 * (i / bars); g.beginPath(); g.roundRect(i * 6 + 1, (cv.height - h) / 2, 3.5, h, 2); g.fill(); });
      waveRaf = requestAnimationFrame(tick);
    };
    tick();
  }
  function stopWave() { cancelAnimationFrame(waveRaf); waveRaf = 0; pill.querySelector(".sm-orb")?.style.removeProperty("--lvl"); }

  applyLook(null);
  sm.send("showme:ready");
  layout();
})();
