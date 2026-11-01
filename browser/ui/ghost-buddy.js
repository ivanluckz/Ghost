// The ghost buddy's page (ui/ghost-buddy.html). electron/ghost-buddy.js decides where the window is
// and what's going on; this plays moods, reactions, the bubble, the quick menu and the confetti.
// The ghost itself is drawn in 3D by ui/ghost-buddy-3d.js (a module that attaches through
// window.GhostBuddy below); until it does, or if WebGL isn't there, the CSS/SVG ghost plays instead
// (CSS animations only, paused while the window is hidden).
(() => {
  const bridge = window.ghostBridge;
  const $ = (s) => document.querySelector(s);
  const ghost = $("#ghost"), bubble = $("#bubble"), menu = $("#menu"), fx = $("#fx");
  const query = new URLSearchParams(location.search);
  const T = { gaming: false, personality: "normal", mood: "idle", size: 62, room: null, running: false, paused: false, off: false, quality: query.get("q") || "balanced" };
  const test = window.__ghost = { mood: "idle", react: null, reacts: [], bubble: "", point: null, menu: false, flights: 0, confetti: 0, log: [], acts: [], size: 62, gaming: false,
    renderer: "css", anims: [] };
  let reactTimer = null, bubbleTimer = null, menuTimer = null, flyTimer = null, pointing = null, hit = false, gotState = false, flying = false;

  // ---------- The 3D ghost (ui/ghost-buddy-3d.js) ----------
  const CSS_CLIPS = ["celebrate", "cheer", "peek", "yawn", "oops", "wake", "spin"]; // what the CSS ghost can play by name
  let resolveAddons;
  let hitAt = { x: 0, y: 0, s: 1 };
  const GB = window.GhostBuddy = {
    T, test, engine: null, forceCss: query.get("gl") === "0",
    addonsReady: new Promise((r) => (resolveAddons = r)),
    reduced: () => document.body.classList.contains("gp-rm"),
    moving: () => flying || !!press?.drag,
    peeking: () => ghost.classList.contains("peeking"),
    resetHit: () => { hit = null; }, // the main process set the window's mouse itself (a drag onto the ghost, electron/ghost-drop.js): resend on the next move
    attach(view) {
      GB.engine = view;
      document.body.classList.add("gl");
      test.renderer = "webgl";
      if (gotState) view.state(T);
      if (pointing) view.point(pointing);
      if (test.expr) view.mood(test.expr);
      GB.clipsChanged();
      // The add-ons come with "ghost:ready"'s answer; the first one can be lost while the page is still
      // loading its modules, so ask again now (and once more if they're still not here).
      const ask = () => { if (!gotAddons) bridge.send("ghost:ready"); };
      ask(); setTimeout(ask, 3000);
    },
    fallback(reason) {
      try { GB.engine?.destroy(); } catch {}
      GB.engine = null;
      document.body.classList.remove("gl");
      test.renderer = "css"; test.glError = String(reason);
      console.warn("[ghost] 3D ghost unavailable, using the 2D one:", reason);
      GB.clipsChanged();
    },
    // The model moved (a jump, a flight's scale-up): the hit area follows it.
    onPose(_pose, at) {
      if (Math.abs(at.x - hitAt.x) + Math.abs(at.y - hitAt.y) < 0.6 && Math.abs(at.s - hitAt.s) < 0.01) return;
      hitAt = at;
      hitEl.style.transform = `translate(${at.x.toFixed(1)}px, ${at.y.toFixed(1)}px) scale(${at.s.toFixed(3)})`;
    },
    clipsChanged() {
      const names = GB.engine ? GB.engine.anim.playable().map((c) => c.name) : CSS_CLIPS;
      test.clips = names;
      bridge.send("ghost:clips", names);
    },
  };
  // A clip by name (the palette, the agent's buddy_animate, features): the CSS ghost spins for anything it doesn't know.
  function playAnim(name, params = {}) {
    test.anims.push(name); if (test.anims.length > 20) test.anims.shift();
    if (GB.engine) return GB.engine.play(name, params);
    play(CSS_CLIPS.includes(name) ? name : "spin");
    return true;
  }
  bridge.on("ghost:anim", (m) => { if (m?.name && !T.hidden) playAnim(String(m.name), m.params ?? {}); });
  // electron/ghost-events.js moods and electron/voice-events.js (listening / thinking / speaking + mic level).
  bridge.on("ghost:expr", (m) => { test.expr = m?.mood ?? null; GB.engine?.mood(test.expr); });
  bridge.on("ghost:voice", (v) => { test.voice = v?.state ?? null; GB.engine?.voice(v ?? {}); document.body.classList.toggle("listening", v?.state === "listening"); });
  let gotAddons = false;
  bridge.on("ghost:addons", (list) => { gotAddons = true; resolveAddons(Array.isArray(list) ? list : []); });

  const note = (x) => { test.log.push(x); if (test.log.length > 40) test.log.shift(); }; // for tests (window.__ghost)
  const act = (a) => { test.acts.push(a); if (test.acts.length > 20) test.acts.shift(); bridge.send("ghost:act", a); };
  const reduced = () => document.body.classList.contains("gp-rm");
  // Which bubbles each personality shows.
  const SAYS = { quiet: ["need", "nudge", "point"], normal: ["need", "nudge", "point", "done", "message"], chatty: ["need", "nudge", "point", "done", "message", "chat"] };
  const allowed = (kind) => (T.gaming ? ["need", "nudge"] : SAYS[T.personality] ?? SAYS.normal).includes(kind);

  // ---------- State ----------
  bridge.on("ghost:state", (s) => {
    Object.assign(T, s);
    if (s.look) window.applyLook?.(s.look);
    ghost.style.setProperty("--s", `${s.size}px`);
    if (ghost.dataset.mood !== s.mood) note(`mood ${s.mood} ${Date.now()}`);
    ghost.dataset.mood = s.mood;
    ghost.classList.toggle("minimal", !!s.gaming);
    ghost.classList.toggle("off", !!s.off);
    Object.assign(test, { mood: s.mood, size: s.size, gaming: !!s.gaming, hidden: !!s.hidden });
    if (s.hidden) { closeMenu(); hideBubble(); }
    const pl = menu.querySelector(".pl");
    pl.textContent = s.paused ? "Resume agent" : "Pause agent";
    pl.closest("button").disabled = !s.running;
    // "Lock Ghost-Prime" only once the lock is set up (electron/lock.js).
    let lk = menu.querySelector('button[data-act="lock"]');
    if (s.canLock && !lk) { lk = document.createElement("button"); lk.dataset.act = "lock"; lk.setAttribute("role", "menuitem"); lk.innerHTML = "<b>Lock Ghost-Prime</b><kbd>Ctrl+Alt+L</kbd>"; menu.append(lk); }
    else if (!s.canLock && lk) lk.remove();
    // The desktop pet (electron/ghost-pet.js): "Live on the desktop" / "Back into the browser".
    test.pet = s.pet ?? null;
    let pb = menu.querySelector('button[data-act="pet"]');
    if (s.pet?.available || s.pet?.on) { if (!pb) { pb = document.createElement("button"); pb.dataset.act = "pet"; pb.setAttribute("role", "menuitem"); pb.innerHTML = "<b></b>"; menu.append(pb); } pb.firstChild.textContent = s.pet.on ? "Back into the browser" : "Live on the desktop"; }
    else pb?.remove();
    if (!s.pet?.on && test.place) { test.place = null; ghost.style.left = ghost.style.top = ""; }
    if (s.mood !== "waiting" && bubble.classList.contains("need")) hideBubble();
    gotState = true;
    test.quality = s.quality;
    GB.engine?.state(T);
  });

  // ---------- Reactions ----------
  const DUR = { celebrate: 1500, cheer: 1700, peek: 2700, yawn: 2900, oops: 1100, wake: 1000, launch: 220, spin: 950 };
  bridge.on("ghost:react", ({ type, text, kind, ms, force } = {}) => {
    const quietSkip = T.gaming && !force && !["yawn", "say"].includes(type); // force: the desktop pet cheers a game clip even in gaming mode
    if (!quietSkip && type !== "say") {
      if (!(T.personality === "quiet" && type === "peek")) play(type);
      if ((type === "celebrate" || type === "cheer") && !reduced() && !T.gaming) confetti(type === "cheer" ? 16 : T.personality === "quiet" ? 10 : 24);
    }
    if (type === "yawn" && T.off) { ghost.classList.add("peeking"); GB.engine?.kick(); setTimeout(() => ghost.classList.remove("peeking"), ms || 8000); }
    if (text && allowed(kind ?? "chat")) say(text, { kind: kind ?? "chat", ms: ms ?? (kind === "done" ? 2600 : 3800) });
  });
  function play(type) {
    clearTimeout(reactTimer);
    ghost.dataset.react = "";
    void ghost.offsetWidth; // restart the animation
    ghost.dataset.react = type;
    test.react = type; test.reacts.push(type);
    GB.engine?.react(type);
    reactTimer = setTimeout(() => { ghost.dataset.react = ""; test.react = null; }, DUR[type] ?? 1500);
  }

  function confetti(n) {
    const cs = getComputedStyle(document.body);
    const colors = [cs.getPropertyValue("--gp-accent"), cs.getPropertyValue("--gp-mk-1"), cs.getPropertyValue("--gp-ember"), "#ffffff", "#ffd36b"].map((c) => c.trim()).filter(Boolean);
    const r = ghost.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height * 0.4;
    for (let i = 0; i < n; i++) {
      const p = document.createElement("i");
      const a = (-Math.PI / 2) + (Math.random() - 0.5) * Math.PI * 1.5, v = 50 + Math.random() * 80;
      if (Math.random() < 0.4) p.className = "dot";
      p.style.cssText = `--x:${cx}px;--y:${cy}px;--dx:${Math.cos(a) * v}px;--dy:${Math.sin(a) * v + 40 + Math.random() * 30}px;--r:${Math.round((Math.random() - 0.5) * 720)}deg;--c:${colors[i % colors.length]};--d:${(0.9 + Math.random() * 0.6).toFixed(2)}s;animation-delay:${(Math.random() * 0.12).toFixed(2)}s`;
      fx.append(p);
      setTimeout(() => p.remove(), 1800);
    }
    test.confetti++;
  }

  // ---------- The bubble ----------
  function say(text, { kind = "chat", ms = 3800 } = {}) {
    if (!menu.hidden) return;
    if (pointing && kind !== "point" && kind !== "need") return; // the label stays while it points
    clearTimeout(bubbleTimer);
    bubble.className = kind;
    bubble.querySelector(".t").textContent = text;
    bubble.hidden = false;
    test.bubble = text;
    place(bubble);
    if (ms) bubbleTimer = setTimeout(hideBubble, ms);
  }
  function hideBubble() { clearTimeout(bubbleTimer); bubble.hidden = true; test.bubble = ""; }

  // Above the ghost if there's room in the browser window (or screen), else below; kept inside it sideways.
  function place(el) {
    const g = ghost.getBoundingClientRect(), W = innerWidth, H = innerHeight;
    const room = T.room ?? { x: 0, y: 0, w: W, h: H };
    const rx0 = Math.max(4, room.x + 4), rx1 = Math.min(W - 4, room.x + room.w - 4), ry0 = Math.max(4, room.y + 4), ry1 = Math.min(H - 4, room.y + room.h - 4);
    const w = el.offsetWidth, h = el.offsetHeight, cx = g.left + g.width / 2;
    const lift = (T.off ? 0 : g.height * 0.18) + 10;
    // A pointing label goes below: Show me draws its own tag above the element.
    let above = g.top - lift - h >= ry0 && !T.off && !el.classList.contains("point");
    if (!above && el.classList.contains("point") && g.bottom + 12 + h > ry1) above = true;
    if (!above && !el.classList.contains("point") && g.bottom + 12 + h > ry1 && g.top - lift - h >= 4) above = true;
    const y = above ? g.top - lift - h : (T.off ? g.top + g.height * 1.25 + 8 : g.bottom + 12);
    const x = Math.min(Math.max(cx - w / 2, rx0), Math.max(rx0, rx1 - w));
    el.style.left = `${Math.round(x)}px`; el.style.top = `${Math.round(y)}px`;
    el.classList.toggle("above", above); el.classList.toggle("below", !above);
    el.style.setProperty("--tx", `${Math.round(Math.min(Math.max(cx - x, 14), w - 14))}px`);
  }

  // ---------- Flying and pointing ----------
  bridge.on("ghost:fly", ({ dur = 900, dir = 1, reduced: fade } = {}) => {
    hideBubble(); closeMenu();
    clearTimeout(flyTimer);
    test.flights++;
    if (fade) { ghost.classList.add("fading"); flyTimer = setTimeout(() => ghost.classList.remove("fading"), dur / 2); return; }
    ghost.style.setProperty("--fd", `${dur}ms`);
    ghost.style.setProperty("--dir", String(dir));
    ghost.classList.remove("flying"); void ghost.offsetWidth; ghost.classList.add("flying");
    flying = true;
    GB.engine?.fly(dur, dir);
    flyTimer = setTimeout(() => { ghost.classList.remove("flying"); flying = false; }, dur + 20);
  });
  bridge.on("ghost:point", (p) => {
    pointing = p;
    test.point = p;
    GB.engine?.point(p);
    ghost.classList.toggle("pointing", !!p);
    ghost.classList.toggle("left", p?.side === "left");
    if (!p) { if (bubble.classList.contains("point")) hideBubble(); return; }
    if (p.label) say(p.label, { kind: "point", ms: 0 });
  });

  bridge.on("ghost:at", (at) => { test.at = at; GB.engine?.at(at); });
  // The desktop pet: the window covers the display and the ghost moves inside it (its centre, in the window's px).
  bridge.on("ghost:place", (p) => { if (!p) return; test.place = p; ghost.style.left = `${p.x}px`; ghost.style.top = `${p.y}px`; });

  // ---------- The eyes follow the pointer ----------
  bridge.on("ghost:cursor", ({ dx, dy }) => {
    GB.engine?.cursor(dx, dy); // (the 3D ghost decides itself when it looks)
    if (pointing || T.mood === "sleep" || T.mood === "doze" || T.mood === "working") return;
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
    const look = ghost.querySelector(".look");
    look.style.transform = `translate(${((dx / d) * 2 * k).toFixed(2)}px, ${((dy / d) * 1.6 * k).toFixed(2)}px)`;
  });

  // ---------- Mouse: only the ghost, bubble and menu take it ----------
  // The 3D ghost takes the mouse only inside an ellipse fitted to its silhouette (it follows jumps and scale).
  function onModel(x, y) {
    const r = ghost.getBoundingClientRect(), s = T.size * hitAt.s;
    const cx = r.left + r.width / 2 + hitAt.x, cy = r.top + r.height / 2 + hitAt.y;
    return ((x - cx) / (s * 0.36)) ** 2 + ((y - cy) / (s * 0.47)) ** 2 <= 1;
  }
  const over = (x, y) => {
    const el = document.elementFromPoint(x, y), on = el?.closest("#ghost .hit, #menu:not([hidden]), #bubble.need:not([hidden]), [data-gp-hit]:not([hidden])"); // [data-gp-hit]: add-on UI (ui/ghost-drop.js)
    return !!on && (!GB.engine || !on.matches("#ghost .hit") || onModel(x, y));
  };
  function setHit(on) { if (on !== hit) { hit = on; bridge.send("ghost:hit", on); } }
  addEventListener("mousemove", (e) => { if (!press) setHit(over(e.clientX, e.clientY)); if (!menu.hidden) holdMenu(); }, { passive: true });
  addEventListener("mouseleave", () => { if (!press) setHit(false); });

  let press = null, clickTimer = null, lastClick = 0;
  const hitEl = ghost.querySelector(".hit");
  hitEl.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    press = { x: e.screenX, y: e.screenY, drag: false, id: e.pointerId };
    hitEl.setPointerCapture(e.pointerId);
  });
  hitEl.addEventListener("pointermove", (e) => {
    if (!press || press.drag) return;
    if (Math.hypot(e.screenX - press.x, e.screenY - press.y) > 5) { press.drag = true; closeMenu(); hideBubble(); bridge.send("ghost:drag", "start"); ghost.classList.add("dragging"); }
  });
  const release = (e) => {
    note(`release ${e?.type} ${Date.now()} press=${!!press}`);
    const p = press;
    press = null;
    if (!p) return;
    if (p.drag) { bridge.send("ghost:drag", "end"); ghost.classList.remove("dragging"); play("wake"); return; }
    const now = Date.now();
    if (now - lastClick < 300) { clearTimeout(clickTimer); lastClick = 0; closeMenu(); act("sidebar"); return; }
    lastClick = now;
    clickTimer = setTimeout(click, 300);
  };
  hitEl.addEventListener("pointerup", release);
  hitEl.addEventListener("pointercancel", release);
  // Right-click (or the ghost chat's "⋯", electron/ghost-chat.js): the quick menu.
  hitEl.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!menu.hidden) return closeMenu(); clearTimeout(clickTimer); lastClick = 0; openMenu(); });
  bridge.on("ghost:menu", () => { clearTimeout(clickTimer); openMenu(); });

  function click() {
    note(`click ${Date.now()} mood=${T.mood} pointing=${!!pointing}`);
    if (T.mood === "waiting") { hideBubble(); return act("approval"); }
    if (pointing) return act("home");
    if (!menu.hidden) return closeMenu();
    if (T.gaming) return; // tiny and quiet while you play
    // Talk to the ghost (electron/ghost-chat.js): a click opens the chat beside it, unless it's mid-reaction
    // (then the menu, as before). The menu is also on right-click and the chat's "⋯".
    if (T.chat && !test.react) { hideBubble(); return act("chat"); }
    openMenu();
  }
  function openMenu() {
    if (T.gaming || T.hidden) return;
    hideBubble();
    menu.hidden = false;
    test.menu = true;
    place(menu);
    play("wake");
    holdMenu();
  }
  function holdMenu() { clearTimeout(menuTimer); menuTimer = setTimeout(closeMenu, 4000); }
  function closeMenu() { clearTimeout(menuTimer); if (menu.hidden) return; menu.hidden = true; test.menu = false; }
  menu.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (!b || b.disabled) return;
    closeMenu();
    setHit(false);
    if (b.dataset.act === "hide") play("yawn");
    act(b.dataset.act);
  });
  bubble.addEventListener("click", () => { if (bubble.classList.contains("need")) { hideBubble(); act("approval"); } });

  // A random blink rhythm, so it doesn't look mechanical.
  ghost.querySelector(".eyes").style.animationDuration = `${(4.2 + Math.random() * 2.4).toFixed(2)}s`;
  document.addEventListener("visibilitychange", () => document.body.classList.toggle("paused", document.hidden));
  bridge.send("ghost:ready");
})();
