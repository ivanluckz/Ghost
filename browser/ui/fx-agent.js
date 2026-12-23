// Ghost mode while the agent works: a breathing energy frame that flares on each
// action, a mini-map of the run's steps floating over the page, word-by-word
// replies, and step rows that animate as they finish.
// Loaded after app.js and reads a few of its globals (stepRows, stepLabel,
// labelText, pendingCards, runningSteps), always guarded, so it degrades to no
// effects rather than breaking the sidebar if those change.
(() => {
  const ipc = window.api;
  const body = document.body;
  const q = (s) => document.querySelector(s);
  const reduced = () => body.classList.contains("gp-rm") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const appGlobal = (fn, fallback) => { try { return fn(); } catch { return fallback; } };

  // ---------- Energy frame ----------
  const energy = q(".gp-energy");
  if (energy) energy.append(Object.assign(document.createElement("i"), { className: "fx-breath" }),
    Object.assign(document.createElement("i"), { className: "fx-flare" }));
  let hitTimer = null;
  function flare() {
    if (!energy || reduced()) return;
    energy.classList.remove("fx-hit");
    void energy.offsetWidth; // restart the animation
    energy.classList.add("fx-hit");
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => energy.classList.remove("fx-hit"), 950);
  }

  // ---------- Typing: reveal a reply word by word ----------
  // The final HTML is already in place (links, code, lists); only its text nodes
  // are split into spans, which are unwrapped again once the fade has finished.
  function typeIn(msg) {
    if (reduced()) return;
    const walker = document.createTreeWalker(msg, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement.closest(".gp-by") || !n.textContent.trim() ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let i = 0;
    for (const node of nodes) {
      const frag = document.createDocumentFragment();
      for (const part of node.textContent.split(/(\s+)/)) {
        if (!part) continue;
        if (/^\s+$/.test(part)) frag.append(part);
        else {
          const w = document.createElement("span");
          w.className = "fx-w";
          w.style.setProperty("--i", i++);
          w.textContent = part;
          frag.append(w);
        }
      }
      node.replaceWith(frag);
    }
    if (!i) return;
    // Short replies type at a relaxed pace; long ones finish in under two seconds.
    const step = Math.max(6, Math.min(32, 1800 / i));
    msg.style.setProperty("--fx-step", `${step}ms`);
    msg.classList.add("fx-typing");
    const unwrap = () => {
      // Don't pull the text out from under a selection the user is making.
      const sel = getSelection();
      if (sel.rangeCount && !sel.isCollapsed && msg.contains(sel.anchorNode)) return setTimeout(unwrap, 1000);
      for (const w of msg.querySelectorAll(".fx-w")) w.replaceWith(...w.childNodes);
      msg.normalize();
      msg.classList.remove("fx-typing");
      msg.style.removeProperty("--fx-step");
    };
    setTimeout(unwrap, i * step + 450);
  }

  // ---------- Step rows ----------
  function animateStep(id) {
    const row = appGlobal(() => stepRows.get(id));
    if (!row || reduced()) return;
    if (row.classList.contains("is-done")) {
      row.querySelector(".gp-st path")?.setAttribute("pathLength", "1");
      row.classList.add("fx-done");
    } else if (row.classList.contains("is-fail")) {
      row.classList.add("fx-fail");
      row.addEventListener("animationend", () => row.classList.remove("fx-fail"), { once: true });
    }
  }

  // ---------- Mini-map ----------
  // The page is a native layer above this UI, so the card is its own small
  // transparent view (electron/fx-minimap.js); this side decides what it shows.
  const MM = { w: 268, head: 46, row: 26, foot: 20, pad: 12, max: 5 };
  const run = { steps: [], total: 0, failed: 0, outcome: null, lingerUntil: 0 };
  let wasRunning = false;
  let lingerTimer = null;

  const stepText = (e) => appGlobal(() => labelText(stepLabel(e.name, e.input ?? {})), e.name);

  function onEvent(e) {
    if (e.type === "text") {
      const msgs = document.querySelectorAll("#log .gp-msg-agent");
      const msg = msgs[msgs.length - 1];
      if (msg && !msg.dataset.fxTyped) { msg.dataset.fxTyped = "1"; typeIn(msg); }
    } else if (e.type === "approval") {
      // Motion board: an approval with the sidebar closed opens it (the card springs in there).
      if (body.classList.contains("sb-closed")) q("#toggle-sidebar")?.click();
    } else if (e.type === "tool_start") {
      if (e.name === "ask_user" || e.name === "request_approval") return;
      flare();
      run.steps.push({ id: e.id, name: e.name, label: stepText(e), state: "run" });
      run.total++;
    } else if (e.type === "tool_end") {
      animateStep(e.id);
      const s = run.steps.find((x) => x.id === e.id);
      if (s && s.state === "run") {
        s.state = e.isError ? "fail" : "done";
        if (e.isError) run.failed++;
      }
    } else if (e.type === "result" || e.type === "error") {
      for (const s of run.steps) if (s.state === "run") s.state = "fail";
      run.outcome = e.type === "error" ? "error" : e.subtype === "success" ? "done" : e.subtype === "stopped" ? "stopped" : "error";
    }
    if (run.steps.length > 40) run.steps.splice(0, run.steps.length - 40);
    scheduleMiniMap();
  }

  function onStatus(s) {
    if (s.running && !wasRunning) Object.assign(run, { steps: [], total: 0, failed: 0, outcome: null });
    if (!s.running && wasRunning) {
      // Keep the card up for a moment so the outcome registers, then fade it.
      run.lingerUntil = Date.now() + 2600;
      clearTimeout(lingerTimer);
      lingerTimer = setTimeout(scheduleMiniMap, 2700);
    }
    wasRunning = s.running;
    scheduleMiniMap();
  }

  let lastSent = "";
  let frame = 0;
  function scheduleMiniMap() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; sendMiniMap(); });
  }
  function sendMiniMap() {
    const page = q("#page");
    const running = body.classList.contains("is-running");
    const lingering = !running && Date.now() < run.lingerUntil && run.total > 0;
    const r = page?.getBoundingClientRect();
    const fits = r && r.width > 520 && r.height > 320;
    const visible = !!fits && (running || lingering) && body.classList.contains("sb-closed");
    const steps = run.steps.slice(-MM.max).map(({ name, label, state }) => ({ name, label, state }));
    const rows = Math.max(1, steps.length);
    const h = MM.head + rows * MM.row + MM.foot;
    const waiting = running && appGlobal(() => pendingCards > 0, false);
    const paused = body.classList.contains("is-paused");
    const thinking = running && !paused && !waiting && appGlobal(() => runningSteps === 0, false);
    const state = !running ? (run.outcome ?? "done") : paused ? "paused" : waiting ? "waiting" : thinking ? "thinking" : "working";
    const data = {
      visible,
      rect: fits ? { x: Math.round(r.right - MM.w - 14 - MM.pad), y: Math.round(r.bottom - h - 14 - MM.pad), width: MM.w + MM.pad * 2, height: h + MM.pad * 2 } : null,
      theme: body.classList.contains("theme-day") ? "day" : "night",
      reduced: reduced(),
      state, steps, total: run.total, failed: run.failed,
    };
    const json = JSON.stringify(data);
    if (json === lastSent) return;
    lastSent = json;
    ipc.send("fx:minimap", data);
  }

  ipc.on("agent:event", onEvent);
  ipc.on("agent:status", onStatus);
  ipc.on("fx:open-sidebar", () => {
    if (body.classList.contains("sb-closed")) q("#toggle-sidebar")?.click();
    q("#prompt")?.focus();
  });
  // The page rect moves with the sidebar, the window, info bars and vertical tabs.
  if (q("#page")) new ResizeObserver(scheduleMiniMap).observe(q("#page"));
  new MutationObserver(scheduleMiniMap).observe(body, { attributes: true, attributeFilter: ["class", "style"] });
  addEventListener("resize", scheduleMiniMap);
})();
