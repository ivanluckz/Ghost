// The ghost chat panel (ui/ghost-chat.html). electron/ghost-chat.js owns the conversation (the sidebar's)
// and where this window is; this draws the last few messages as bubbles, approval and question cards,
// the input with "/" commands (ui/gp-slash.js) and speaks replies with gpVoice (ui/gp-voice.js).
(() => {
  const bridge = window.ghostChat;
  const $ = (s) => document.querySelector(s);
  const panel = $("#panel"), log = $("#log"), input = $("#input"), form = $("#composer");
  const test = window.__ghostChat = { msgs: [], spoken: [], speaking: false, state: null, sends: [] };
  let st = { msgs: [], running: false, voice: true }, typed = new Set(), first = true, voiceH = null, up = false;

  const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };

  // ---------- Drawing ----------
  function render() {
    window.applyLook?.(st.look ?? {});
    document.body.classList.toggle("running", !!st.running);
    $("#status").textContent = st.presenting ? "showing you…" : st.running ? (st.step ? `${st.step}…` : "thinking…") : "here for you";
    $("#voice").setAttribute("aria-pressed", String(!!st.voice));
    $("#voice").title = st.voice ? "Replies are spoken · click to mute" : "Replies are muted · click to speak them";
    $("#mic").hidden = !st.mic;
    $("#mic").classList.toggle("on", !!st.calling);
    const nodes = [];
    if (!st.msgs.length) nodes.push(el("div", { className: "empty", textContent: "Ask me anything, or type / for commands." }));
    for (const m of st.msgs) nodes.push(node(m));
    if (st.running && !st.msgs.some((m) => (m.role === "approval" || m.role === "ask") && m.resolved == null)) {
      nodes.push(el("div", { className: "dots", ariaLabel: "Thinking" }, el("i"), el("i"), el("i")));
      if (st.step) nodes.push(el("div", { className: "step", textContent: st.step }));
    }
    log.replaceChildren(...nodes);
    log.scrollTop = log.scrollHeight;
    if (st.open && !up) { // poured out of the ghost
      up = true;
      window.GpOverlay.open(panel, { from: { x: st.side === "left" ? innerWidth : 0, y: innerHeight - 50 } });
    }
    test.msgs = st.msgs.map((m) => ({ role: m.role, text: m.text ?? m.action ?? m.question ?? "", resolved: m.resolved ?? null }));
    first = false;
    size();
  }
  // Every push draws all of them again: only the ones that weren't there yet come in with a move.
  const drawn = new Set();
  function node(m) {
    const n = plain(m), key = m.id ?? `${m.role}:${m.text}`;
    if (n.classList.contains("b") && !first && !drawn.has(key)) n.classList.add("is-new");
    drawn.add(key);
    return n;
  }
  function plain(m) {
    if (m.role === "user") return el("div", { className: "b user", textContent: m.text });
    if (m.role === "note") return el("div", { className: `b note${m.error ? " err" : ""}`, textContent: m.text });
    if (m.role === "ghost") {
      const b = el("div", { className: "b ghost" });
      // A new reply types itself out (the panel's "streaming"); the ones already seen just show.
      if (!first && !typed.has(m.id) && !document.body.classList.contains("gp-rm")) typeOut(b, m.text);
      else b.textContent = m.text;
      typed.add(m.id);
      return b;
    }
    if (m.role === "approval") return approval(m);
    if (m.role === "ask") return askCard(m);
    return el("div", { className: "b note", textContent: m.text ?? "" });
  }
  const typing = new Map(); // id → the text shown so far, so a re-render mid-way carries on
  function typeOut(b, text) {
    b.classList.add("typing");
    let i = 0;
    const step = Math.max(2, Math.ceil(text.length / 60));
    const t = setInterval(() => {
      i = Math.min(text.length, i + step);
      b.textContent = text.slice(0, i);
      log.scrollTop = log.scrollHeight;
      if (i >= text.length) { clearInterval(t); b.classList.remove("typing"); size(); }
    }, 16);
    typing.set(b, t);
  }
  function approval(m) {
    const done = m.resolved != null;
    // The ghost's proposals (a connector): ui/gp-build-card.js, electron/ghost-builds.js.
    if (m.card && !done && window.gpBuildCard) {
      const bc = window.gpBuildCard({ card: m.card }, (choice, value) => {
        answer(m, value);
      });
      if (bc) { bc.dataset.qid = m.qid; return bc; }
    }
    const card = el("section", { className: `card${done ? " done" : ""}` },
      el("div", { className: "k", textContent: "Needs your OK" }),
      el("div", { className: "what", textContent: m.action || "Ghost-Prime wants to do something" }),
      m.details ? el("div", { className: "det", textContent: m.details }) : null);
    card.dataset.qid = m.qid;
    if (done) card.append(el("div", { className: "res", textContent: m.resolved === true ? "Allowed" : "Denied" }));
    else card.append(el("div", { className: "row" },
      el("button", { type: "button", className: "no lg-press", textContent: "Deny", onclick: () => answer(m, false) }),
      el("button", { type: "button", className: "yes lg-tinted ov-main lg-press", textContent: "Allow", onclick: () => answer(m, true) })));
    return card;
  }
  function askCard(m) {
    const done = m.resolved != null;
    const card = el("section", { className: `card${done ? " done" : ""}` },
      el("div", { className: "k", textContent: "A question" }), el("div", { className: "what", textContent: m.question }));
    card.dataset.qid = m.qid;
    if (done) card.append(el("div", { className: "res", textContent: "Answered" }));
    else {
      const f = el("form", {}, el("input", { type: "text", placeholder: "Your answer", ariaLabel: "Your answer" }), el("button", { type: "submit", className: "lg-tinted ov-main lg-press", textContent: "Answer" }));
      f.onsubmit = (e) => { e.preventDefault(); const v = f.querySelector("input").value.trim(); if (v) answer(m, v); };
      card.append(f);
    }
    return card;
  }
  function answer(m, value) {
    m.resolved = typeof value === "boolean" ? value : true; // drawn as answered now; main confirms
    bridge.send("gchat:answer", { id: m.qid, value });
    render();
  }

  // The window is as tall as what it shows (electron/ghost-chat.js sizes it; it never covers the ghost).
  let lastH = 0;
  function size() {
    requestAnimationFrame(() => {
      const minLog = form.classList.contains("slash-open") ? 250 : 36;
      const h = $("header").offsetHeight + form.offsetHeight + Math.min(Math.max(log.scrollHeight, minLog), 360) + 32; // (6 under the form, 6 above the panel, 20 below it)
      if (Math.abs(h - lastH) > 1) { lastH = h; bridge.send("gchat:size", h); }
    });
  }
  new MutationObserver(size).observe(form, { attributes: true, attributeFilter: ["class"] });

  // ---------- Speaking ----------
  bridge.on("gchat:speak", ({ text } = {}) => {
    if (!text) return;
    test.spoken.push(text);
    try {
      voiceH?.cancel?.();
      if (!window.gpVoice) return;
      voiceH = window.gpVoice.speak(text, {
        onStart: () => { test.speaking = true; bridge.send("gchat:speaking", true); },
        onEnd: () => { test.speaking = false; bridge.send("gchat:speaking", false); },
      });
    } catch (err) { console.warn("[ghost-chat] speak:", err?.message ?? err); }
  });
  const hush = () => { try { voiceH?.cancel?.(); } catch {} if (test.speaking) { test.speaking = false; bridge.send("gchat:speaking", false); } };

  // ---------- Input ----------
  const slash = window.GpSlash?.attach(input, { mount: form, load: () => bridge.invoke("slash:list"), onRun: (text) => send(text) });
  function send(text) {
    text = String(text ?? "").trim();
    if (!text) return;
    test.sends.push(text);
    hush();
    bridge.send("gchat:send", text);
    input.value = "";
  }
  form.addEventListener("submit", (e) => { e.preventDefault(); send(input.value); });
  $("#voice").onclick = () => { st.voice = !st.voice; if (!st.voice) hush(); bridge.send("gchat:voice", st.voice); render(); };
  $("#sidebar").onclick = () => bridge.send("gchat:sidebar");
  $("#more").onclick = () => bridge.send("gchat:menu");
  $("#close").onclick = () => bridge.send("gchat:close");
  $("#mic").onclick = () => bridge.send("gchat:mic");
  addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !slash?.open) { e.preventDefault(); hush(); bridge.send("gchat:close"); }
  });

  bridge.on("gchat:state", (s) => { st = { ...st, ...s }; test.state = { running: st.running, voice: st.voice, presenting: st.presenting }; test.open = !!st.open; render(); });
  bridge.on("gchat:at", (at) => { test.at = at; });
  bridge.on("gchat:side", (side) => { panel.classList.toggle("side-left", side === "left"); panel.classList.toggle("side-right", side !== "left"); test.side = side; });
  bridge.on("gchat:focus", () => { input.focus(); test.focused = Date.now(); });
  bridge.on("gchat:closing", () => { slash?.close(); test.open = false; st.open = up = false; window.GpOverlay.shut(panel); }); // (main hides the layer once it is back in the ghost)
  input.focus(); // (letters typed on a slow moment are here before "gchat:focus" is)
  bridge.send("gchat:ready");
})();
