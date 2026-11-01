// The ghost buddy's drop menu and suggestion bubble (in ui/ghost-buddy.html; main side: electron/ghost-drop.js,
// electron/ghost-suggest.js). It hooks in from outside: its own elements, its own channels, and two small
// hooks in ui/ghost-buddy.js ([data-gp-hit] elements take the mouse; GhostBuddy.resetHit()).
//   drag on   the ghost lights up as the pointer comes near (eyes wide, arms up, glow: the 3D ghost's
//             "listening" pose, the CSS ghost's glow), and takes the drop only on the ghost itself
//   drop      → main classifies it → a ring of actions around the ghost, with a caption below
//   card      a result (summary, explanation, translation, flashcards) or "working on it", above the ghost
//   tip       a Shadow offer: text + 1–3 one-tap buttons + ×; it folds to a small dot after a while
(() => {
  const bridge = window.ghostBridge;
  const ghost = document.getElementById("ghost");
  if (!bridge || !ghost) return;
  const GB = window.GhostBuddy;
  const css = document.createElement("link");
  css.rel = "stylesheet"; css.href = "ghost-drop.css";
  document.head.append(css);
  const test = (window.__ghost ??= {}).drop = { state: null, menu: null, card: null, tip: null, drops: 0, acts: [], lit: "" };

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const btn = (cls, text, onClick) => { const b = el("button", cls, text); b.type = "button"; b.dataset.gpHit = ""; b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); }); return b; };
  const centre = () => { const r = ghost.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, s: r.width || 62 }; };
  const clampX = (x, w) => Math.min(Math.max(x, 4), Math.max(4, innerWidth - w - 4));
  const reduced = () => document.body.classList.contains("gp-rm");

  // ---------- Lighting up while a drag is on ----------
  let local = { active: false, over: false }, main = { active: false }, litKey = "";
  function light() {
    const active = !!(main.active || local.active), over = !!(main.over || local.over), near = !!(main.near || over);
    const key = active ? (over ? "over" : near ? "near" : "on") : "";
    if (key === litKey) return;
    litKey = test.lit = key;
    document.body.classList.toggle("gd-drag", active);
    document.body.classList.toggle("gd-near", near && active);
    document.body.classList.toggle("gd-over", over && active);
    try {
      if (active) GB?.engine?.voice({ state: "listening", level: over ? 1 : near ? 0.5 : 0.15 }); // eyes wide, arms up, glow
      else GB?.engine?.voice({ state: window.__ghost?.voice ?? null, level: 0 });
    } catch {}
  }
  bridge.on("ghostdrop:state", (s) => {
    const was = main.active;
    main = s ?? { active: false };
    test.state = main;
    if (was && !main.active) { local = { active: false, over: false }; GB?.resetHit?.(); } // main gave the mouse back
    light();
  });

  const onGhost = (e) => { const c = centre(); return Math.hypot(e.clientX - c.x, e.clientY - c.y) <= c.s * 1.25; };
  let lastHover = 0, leaveTimer = null;
  const hover = () => { const n = Date.now(); if (n - lastHover > 250) { lastHover = n; bridge.send("ghostdrop:hover"); } };
  document.addEventListener("dragenter", (e) => { e.preventDefault(); hover(); }, true);
  document.addEventListener("dragover", (e) => {
    clearTimeout(leaveTimer);
    const on = onGhost(e);
    if (on) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "copy"; }
    else if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
    local = { active: true, over: on };
    light();
    hover();
  }, true);
  document.addEventListener("dragleave", () => { clearTimeout(leaveTimer); leaveTimer = setTimeout(() => { local = { active: false, over: false }; light(); }, 120); }, true);
  document.addEventListener("drop", (e) => {
    e.preventDefault();
    local = { active: false, over: false };
    light();
    if (!onGhost(e) || !e.dataTransfer) return;
    const dt = e.dataTransfer;
    const get = (t) => { try { return dt.getData(t) || ""; } catch { return ""; } };
    const html = get("text/html");
    let img = "";
    const m = html && /<img\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/i.exec(html);
    if (m && html.replace(/<img\b[^>]*>/gi, "").replace(/<[^>]+>/g, "").trim().length < 20) img = m[1].replace(/&amp;/g, "&");
    const list = [...(dt.files ?? [])].slice(0, 10);
    const payload = { types: [...(dt.types ?? [])].slice(0, 20), text: get("text/plain").slice(0, 100_000), uri: get("text/uri-list").slice(0, 4000), img: img.slice(0, 4000), tab: get("application/x-ghost-tab").slice(0, 40), files: [] };
    test.drops++;
    test.lastDrop = { types: payload.types, files: list.length };
    // Files: their path (read in the main process, on this computer); without one, a small text file's text.
    Promise.all(list.map(async (f) => {
      let p = "";
      try { p = bridge.pathOf?.(f) || ""; } catch {}
      if (p) return { name: f.name, size: f.size, path: p };
      if (f.size <= 256 * 1024 && /^(text\/|application\/(json|xml|javascript))|^$/.test(f.type || "")) { try { return { name: f.name, size: f.size, text: await f.text() }; } catch {} }
      return { name: f.name, size: f.size };
    })).then((files) => { payload.files = files; bridge.send("ghostdrop:drop", payload); });
  }, true);

  // ---------- The ring of actions ----------
  const ring = el("div", "gd-ring");
  ring.hidden = true;
  document.body.append(ring);
  let menu = null, menuTimer = null;
  const act = (id, action) => { test.acts.push(action); if (test.acts.length > 20) test.acts.shift(); bridge.send("ghostdrop:act", { id, action }); };
  function holdMenu(ms = 15000) { clearTimeout(menuTimer); menuTimer = setTimeout(() => { if (menu) act(menu.id, "close"); }, ms); }
  bridge.on("ghostdrop:menu", (m) => {
    menu = m;
    test.menu = m ? { kind: m.kind, label: m.label, actions: m.actions.map((a) => a.id) } : null;
    ring.replaceChildren();
    ring.hidden = !m;
    clearTimeout(menuTimer);
    if (!m) { placeAll(); return; }
    m.actions.forEach((a, i) => {
      const b = btn("gd-act", a.label, () => act(m.id, a.id));
      b.dataset.action = a.id;
      b.style.setProperty("--i", i);
      ring.append(b);
    });
    const cap = el("div", "gd-cap");
    cap.dataset.gpHit = "";
    cap.append(el("span", "gd-cap-t", m.label), btn("gd-x", "×", () => act(m.id, "close")));
    cap.querySelector(".gd-x").setAttribute("aria-label", "Close");
    ring.append(cap);
    ring.addEventListener("pointermove", () => holdMenu(), { passive: true });
    holdMenu();
    placeAll();
  });
  function placeRing() {
    if (!menu || ring.hidden) return;
    const c = centre(), btns = [...ring.querySelectorAll(".gd-act")], n = btns.length;
    const R = Math.max(86, c.s * 1.45);
    const box = btns.map((b, i) => {
      const a = (-90 + (i * 360) / n) * (Math.PI / 180);
      const w = b.offsetWidth, h = b.offsetHeight;
      return { b, w, h, x: c.x + Math.cos(a) * R * 1.2 - w / 2, y: Math.min(Math.max(c.y + Math.sin(a) * R - h / 2, 4), innerHeight - h - 4) };
    });
    // Long labels can touch: nudge neighbours on the same row apart, then keep them in the window.
    for (let k = 0; k < 8; k++) {
      for (let i = 0; i < box.length; i++) for (let j = i + 1; j < box.length; j++) {
        const p = box[i], q = box[j];
        if (Math.abs(p.y - q.y) >= Math.max(p.h, q.h) + 4) continue;
        const over = Math.min(p.x + p.w, q.x + q.w) - Math.max(p.x, q.x) + 6;
        if (over <= 0) continue;
        const dir = p.x + p.w / 2 <= q.x + q.w / 2 ? 1 : -1;
        p.x -= (dir * over) / 2; q.x += (dir * over) / 2;
      }
      for (const p of box) p.x = clampX(p.x, p.w);
    }
    for (const p of box) { p.b.style.left = `${Math.round(p.x)}px`; p.b.style.top = `${Math.round(p.y)}px`; }
    const cap = ring.querySelector(".gd-cap");
    if (cap) { const w = cap.offsetWidth; cap.style.left = `${Math.round(clampX(c.x - w / 2, w))}px`; cap.style.top = `${Math.round(Math.min(c.y + R + 22, innerHeight - cap.offsetHeight - 4))}px`; }
  }

  // ---------- The result card ----------
  const card = el("div", "gd-card");
  card.hidden = true;
  card.dataset.gpHit = "";
  card.setAttribute("role", "status");
  document.body.append(card);
  const BUTTON = { copy: "Copy", keep: "Save to Library", library: "Open Library", tasks: "Open Tasks", close: "Close" };
  bridge.on("ghostdrop:card", (c) => {
    test.card = c ? { title: c.title, text: c.text, busy: c.busy, error: c.error, buttons: c.buttons, note: c.note ?? "" } : null;
    card.replaceChildren();
    card.hidden = !c;
    if (c) {
      const head = el("div", "gd-card-h");
      head.append(el("b", "", c.title));
      if (c.busy) head.append(el("i", "gd-spin"));
      head.append(btn("gd-x", "×", () => act(c.id, "close")));
      card.append(head);
      if (c.error) card.append(el("p", "gd-err", c.error));
      if (c.text) card.append(el("div", "gd-card-t", c.text));
      if (c.note) card.append(el("p", "gd-note", c.note));
      const row = el("div", "gd-card-b");
      for (const b of c.buttons ?? []) if (b !== "close") row.append(btn(`gd-btn${b === "keep" || b === "library" ? " pri" : ""}`, BUTTON[b] ?? b, () => act(c.id, b)));
      if (row.childElementCount) card.append(row);
    }
    placeAll();
  });

  // ---------- Shadow's offers (ghost suggestions) ----------
  const tip = el("div", "gd-tip");
  tip.hidden = true;
  tip.dataset.gpHit = "";
  tip.setAttribute("role", "status");
  const dot = btn("gd-dot", "", () => openTip());
  dot.hidden = true;
  dot.setAttribute("aria-label", "Show the suggestion");
  document.body.append(tip, dot);
  let sug = null, tipTimer = null, folded = false;
  bridge.on("ghostsuggest:show", (s) => {
    sug = s;
    test.tip = s ? { id: s.id, text: s.text, sub: s.sub, detector: s.detector, actions: s.actions, folded: false } : null;
    clearTimeout(tipTimer);
    tip.replaceChildren();
    folded = false;
    if (s) {
      const top = el("div", "gd-tip-h");
      top.append(el("span", "gd-tip-t", s.text), btn("gd-x", "×", () => { bridge.send("ghostsuggest:dismiss", { id: s.id }); sug = null; test.tip = null; placeAll(); }));
      top.querySelector(".gd-x").setAttribute("aria-label", "Not now");
      tip.append(top);
      if (s.sub) tip.append(el("small", "gd-tip-s", s.sub));
      const row = el("div", "gd-tip-b");
      s.actions.forEach((label, i) => row.append(btn(`gd-btn${i === 0 ? " pri" : ""}`, label, () => { bridge.send("ghostsuggest:tap", { id: s.id, i }); sug = null; test.tip = null; placeAll(); })));
      tip.append(row);
      tip.addEventListener("pointermove", () => foldLater(), { passive: true });
      foldLater();
    }
    placeAll();
  });
  function foldLater() { clearTimeout(tipTimer); tipTimer = setTimeout(() => { folded = true; if (test.tip) test.tip.folded = true; placeAll(); }, 20000); }
  function openTip() { folded = false; if (test.tip) test.tip.folded = false; foldLater(); placeAll(); }

  // The buddy's own bubble and menu go first; the card goes before the tip.
  const bubble = document.getElementById("bubble"), buddyMenu = document.getElementById("menu");
  const busy = () => (bubble && !bubble.hidden) || (buddyMenu && !buddyMenu.hidden);
  function placeAbove(node) {
    const c = centre(), w = node.offsetWidth, h = node.offsetHeight;
    let y = c.y - c.s * 0.62 - 10 - h;
    if (y < 4) y = c.y + c.s * 0.62 + 10;
    node.style.left = `${Math.round(clampX(c.x - w / 2, w))}px`;
    node.style.top = `${Math.round(Math.max(4, Math.min(y, innerHeight - h - 4)))}px`;
    node.style.setProperty("--tx", `${Math.round(Math.min(Math.max(c.x - parseFloat(node.style.left), 14), w - 14))}px`);
    node.classList.toggle("below", y > c.y);
  }
  function placeAll() {
    placeRing();
    if (!card.hidden) placeAbove(card);
    const showTip = !!sug && !folded && card.hidden && !menu && !busy();
    tip.hidden = !showTip;
    dot.hidden = !(sug && !showTip && card.hidden && !menu);
    if (showTip) placeAbove(tip);
    if (!dot.hidden) { const c = centre(); dot.style.left = `${Math.round(c.x + c.s * 0.34)}px`; dot.style.top = `${Math.round(c.y - c.s * 0.62)}px`; }
    if (test.tip) test.tip.visible = showTip;
  }
  for (const n of [bubble, buddyMenu]) if (n) new MutationObserver(placeAll).observe(n, { attributes: true, attributeFilter: ["hidden"] });
  addEventListener("resize", placeAll);
  bridge.on("ghost:state", () => requestAnimationFrame(placeAll));
  bridge.on("ghost:fly", () => { if (menu) act(menu.id, "close"); });
  if (reduced()) document.body.classList.add("gd-still");
  bridge.send("ghostdrop:ready");
})();
