// The ghost buddy's drop menu (in ui/ghost-buddy.html; main side: electron/ghost-drop.js). It hooks in from
// outside: its own elements, its own channels, and two small hooks in ui/ghost-buddy.js ([data-gp-hit]
// elements take the mouse; GhostBuddy.resetHit()).
//   drag on   the ghost lights up as the pointer comes near (eyes wide, arms open, a glow: its "listening"
//             pose, ui/ghost-figure.js), and takes the drop only on the ghost itself
//   drop      → main classifies it → a ring of actions around the ghost, with a caption below
//   card      a result (summary, explanation, flashcards) or "working on it", above the ghost
(() => {
  const bridge = window.ghostBridge;
  const ghost = document.getElementById("ghost");
  if (!bridge || !ghost) return;
  const GB = () => window.GhostBuddy; // (ui/ghost-buddy.js is a module: it sets this up after this script runs)
  const css = document.createElement("link");
  css.rel = "stylesheet"; css.href = "ghost-drop.css";
  document.head.append(css);
  const test = (window.__ghost ??= {}).drop = { state: null, menu: null, card: null, drops: 0, acts: [], lit: "" };

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const btn = (cls, text, onClick) => { const b = el("button", cls, text); b.type = "button"; b.dataset.gpHit = ""; b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); }); return b; };
  const centre = () => { const r = ghost.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, s: r.width || 62 }; };
  // The part of this layer that is inside the browser window: with the ghost in a corner, the rest hangs out of it.
  const room = () => { const r = GB()?.T.room ?? { x: 0, y: 0, w: innerWidth, h: innerHeight }; return { left: Math.max(4, r.x + 4), top: Math.max(4, r.y + 4), right: Math.min(innerWidth, r.x + r.w) - 4, bottom: Math.min(innerHeight, r.y + r.h) - 4 }; };
  const clampX = (x, w) => { const r = room(); return Math.min(Math.max(x, r.left), Math.max(r.left, r.right - w)); };
  const clampY = (y, h) => { const r = room(); return Math.min(Math.max(y, r.top), Math.max(r.top, r.bottom - h)); };
  const reduced = () => document.body.classList.contains("gp-rm");
  // The glass behind a piece's words (ui/overlay-glass.css).
  const plate = (kind, cut) => { const i = el("i", "lg-plate ov-near"); i.dataset.lg = kind; if (cut) i.dataset.lgCut = JSON.stringify(cut); i.setAttribute("aria-hidden", "true"); window.GpOverlay.mind(i); return i; };
  const SMALL = { bezel: 11, bend: 9, frost: 11 }; // calm enough in the middle for words on something 30 px high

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
      if (active) GB()?.lit?.(over ? 1 : near ? 0.5 : 0.15); // eyes wide, arms up, glow
      else GB()?.lit?.(null);
    } catch {}
  }
  bridge.on("ghostdrop:state", (s) => {
    const was = main.active;
    main = s ?? { active: false };
    test.state = main;
    if (was && !main.active) { local = { active: false, over: false }; GB()?.resetHit?.(); } // main gave the mouse back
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
  let menu = null, menuTimer = null, ringGone = null;
  const act = (id, action) => { test.acts.push(action); if (test.acts.length > 20) test.acts.shift(); bridge.send("ghostdrop:act", { id, action }); };
  function holdMenu(ms = 15000) { clearTimeout(menuTimer); menuTimer = setTimeout(() => { if (menu) act(menu.id, "close"); }, ms); }
  bridge.on("ghostdrop:menu", (m) => {
    menu = m;
    test.menu = m ? { kind: m.kind, label: m.label, actions: m.actions.map((a) => a.id) } : null;
    clearTimeout(menuTimer);
    if (!m) { // the drops fly back into the ghost
      if (ring.hidden || ringGone) return;
      ring.classList.add("is-going");
      ringGone = setTimeout(() => { ringGone = null; ring.replaceChildren(); ring.hidden = true; }, reduced() ? 0 : 175);
      return;
    }
    clearTimeout(ringGone); ringGone = null;
    ring.classList.remove("is-going");
    ring.replaceChildren();
    ring.hidden = false;
    GB()?.hush?.();
    m.actions.forEach((a, i) => {
      const b = btn("gd-act", a.label, () => act(m.id, a.id));
      b.dataset.action = a.id;
      b.prepend(plate("chip", SMALL));
      b.style.setProperty("--i", i);
      ring.append(b);
    });
    const cap = el("div", "gd-cap");
    cap.dataset.gpHit = "";
    cap.append(plate("chip", SMALL), el("span", "gd-cap-t", m.label), btn("gd-x", "×", () => act(m.id, "close")));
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
      return { b, w, h, x: c.x + Math.cos(a) * R * 1.2 - w / 2, y: clampY(c.y + Math.sin(a) * R - h / 2, h) };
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
    const put = (n, x, y, w, h) => {
      n.style.left = `${Math.round(x)}px`; n.style.top = `${Math.round(y)}px`;
      n.style.setProperty("--dx", `${Math.round(c.x - x - w / 2)}px`); n.style.setProperty("--dy", `${Math.round(c.y - y - h / 2)}px`);
    };
    for (const p of box) put(p.b, p.x, p.y, p.w, p.h);
    const cap = ring.querySelector(".gd-cap");
    if (cap) { // below the ring, or above it where the window ends
      const w = cap.offsetWidth, h = cap.offsetHeight, low = Math.max(...box.map((p) => p.y + p.h)) + 8;
      put(cap, clampX(c.x - w / 2, w), low + h <= room().bottom ? Math.max(low, c.y + R + 22 - h) : clampY(Math.min(...box.map((p) => p.y)) - 8 - h, h), w, h);
    }
  }

  // ---------- The result card ----------
  const card = el("div", "gd-card ov-away");
  card.hidden = true;
  card.dataset.gpHit = "";
  card.setAttribute("role", "status");
  document.body.append(card);
  const BUTTON = { copy: "Copy", keep: "Save to Library", library: "Open Library", tasks: "Open Tasks", close: "Close" };
  let cardGone = null;
  bridge.on("ghostdrop:card", (c) => {
    test.card = c ? { title: c.title, text: c.text, busy: c.busy, error: c.error, buttons: c.buttons, note: c.note ?? "" } : null;
    clearTimeout(cardGone);
    if (!c) { // it goes back into the ghost, and its buttons with it
      if (card.hidden) return;
      window.GpOverlay.shut(card);
      cardGone = setTimeout(() => { card.hidden = true; card.replaceChildren(); }, 185);
      return;
    }
    GB()?.hush?.();
    const was = card.hidden || card.classList.contains("ov-shut") ? null : card.getBoundingClientRect();
    card.hidden = false;
    if (!card.firstChild) card.append(plate("panel", { bezel: 18, bend: 16, frost: 18 }), el("i", "gb-drop"));
    for (const n of [...card.children].slice(2)) n.remove(); // (the glass stays: only the words are new)
    const head = el("div", "gd-card-h");
    head.append(el("b", "", c.title));
    if (c.busy) head.append(el("i", "gd-spin"));
    head.append(btn("gd-x", "×", () => act(c.id, "close")));
    card.append(head);
    if (c.error) card.append(el("p", "gd-err", c.error));
    if (c.text) { const t = el("div", "gd-card-t"); t.append(el("div", "ov-scroll", c.text)); card.append(t); }
    if (c.note) card.append(el("p", "gd-note", c.note));
    const row = el("div", "gd-card-b");
    for (const b of c.buttons ?? []) if (b !== "close") row.append(btn(`gd-btn lg-press${b === "keep" || b === "library" ? " pri lg-tinted ov-main" : ""}`, BUTTON[b] ?? b, () => act(c.id, b)));
    if (row.childElementCount) card.append(row);
    placeAll();
    const now = card.getBoundingClientRect(), up = !card.classList.contains("below");
    if (was) window.GpOverlay.turn(card, { x: was.x - now.x, y: was.y - now.y, w: was.width, h: was.height });
    else {
      const words = [...card.children].slice(2);
      words.forEach((n, i) => n.style.setProperty("--i", String((up ? words.length - 1 - i : i) * 4))); // from the ghost outwards
      window.GpOverlay.open(card, { from: edge() });
    }
  });

  // The spot of the card's edge nearest to the ghost: it comes out there.
  const edge = () => { const b = card.getBoundingClientRect(); return { x: b.x + parseFloat(card.style.getPropertyValue("--tx")), y: card.classList.contains("below") ? b.top : b.bottom }; };
  function placeAbove(node) {
    // The side with more room, and never taller than that: what doesn't fit scrolls inside the card.
    const c = centre(), r = room(), gap = c.s * 0.62 + 10, over = c.y - gap - r.top, under = r.bottom - c.y - gap, up = over >= Math.min(150, under) || over >= under;
    node.style.maxHeight = `${Math.round(Math.max(120, Math.min(180, up ? over : under)))}px`;
    const w = node.offsetWidth, h = node.offsetHeight, y = up ? c.y - gap - h : c.y + gap;
    node.style.left = `${Math.round(clampX(c.x - w / 2, w))}px`;
    node.style.top = `${Math.round(clampY(y, h))}px`;
    node.style.setProperty("--tx", `${Math.round(Math.min(Math.max(c.x - parseFloat(node.style.left), 20), w - 20))}px`);
    node.classList.toggle("below", !up); node.classList.toggle("above", up);
  }
  function placeAll() {
    placeRing();
    if (card.hidden) return;
    placeAbove(card);
    window.GpOverlay.aim(card, edge());
  }
  addEventListener("resize", placeAll);
  bridge.on("ghost:state", () => requestAnimationFrame(placeAll));
  bridge.on("ghost:fly", () => { if (menu) act(menu.id, "close"); });
  if (reduced()) document.body.classList.add("gd-still");
  bridge.send("ghostdrop:ready");
})();
