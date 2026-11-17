// Companion ghosts' page (ui/ghost-crew.html). electron/ghost-crew.js says who's on screen and what they're
// doing; this lays out the slots (nearest the ghost buddy first), the name tags, one bubble at a time, the
// waiting dots, and speaks a reply in the companion's own voice (if it has one). Each ghost is the buddy's
// 2D figure (ui/ghost-figure.js) in the companion's colours and accessories: it thinks while it works,
// waves when it needs you, celebrates when it's done (or shakes on an error), then floats away. CSS only.
import { createFigure } from "./ghost-figure.js";

{
  const bridge = window.crewBridge;
  const $ = (s) => document.querySelector(s);
  const crew = $("#crew"), dotsEl = $("#dots");
  const SLOT = 96;
  const els = new Map(); // id → { el, fig, tag, bubble, data, seenStatus, bubbleAt, spokeAt }
  let S = { slots: [], queue: [], side: "left", W: 322, H: 250, gs: 40, rowY: 196 };
  const test = window.__ghost = { renderer: "svg", rigs: [], queued: [], log: [], spoke: [] };
  const note = (x) => { test.log.push(x); if (test.log.length > 60) test.log.shift(); };
  const MOOD = { working: "working", waiting: "waiting" };

  // Slot i's centre (i = 0 is nearest the buddy); the waiting dots at the far end.
  const slotX = (i) => (S.side === "left" ? S.W - SLOT * (i + 0.5) : SLOT * (i + 0.5));
  function render() {
    const ids = new Set(S.slots.map((s) => s.id));
    for (const [id, x] of els) if (!ids.has(id)) { x.el.remove(); els.delete(id); note(`gone ${id}`); }
    S.slots.forEach((s, i) => {
      let x = els.get(s.id);
      if (!x) {
        const el = document.createElement("div");
        el.className = "slot entering";
        el.innerHTML = '<div class="g"></div><div class="hitbox"></div><div class="bubble" hidden></div><div class="tag"></div>';
        el.dataset.id = s.id;
        crew.append(el);
        x = { el, fig: createFigure(el.querySelector(".g")), tag: el.querySelector(".tag"), bubble: el.querySelector(".bubble"), seenStatus: null, bubbleAt: 0, spokeAt: 0 };
        els.set(s.id, x);
        setTimeout(() => el.classList.remove("entering"), 600);
        note(`enter ${s.name}`);
      }
      x.data = s;
      const el = x.el;
      el.style.left = `${slotX(i)}px`; el.style.top = `${S.rowY}px`;
      el.style.setProperty("--gs", `${S.gs}px`);
      el.style.setProperty("--cc", s.colors?.swatch ?? s.color);
      for (const k of ["working", "waiting", "done", "error"]) el.classList.toggle(k, s.status === k);
      dress(x, s);
      if (s.leaving && !el.classList.contains("leaving")) x.history.push("leave");
      el.classList.toggle("leaving", !!s.leaving);
      x.tag.textContent = `${s.emoji ?? ""} ${s.name}`.trim();
      if (s.status !== x.seenStatus) {
        x.seenStatus = s.status; if (s.bubble) x.bubbleAt = Date.now(); note(`${s.name} ${s.status}`);
        x.fig.mood(MOOD[s.status] ?? "idle");
        if (s.status === "done") { x.fig.react("celebrate"); x.history.push("celebrate"); }
        else if (s.status === "error") { x.fig.react("oops"); x.history.push("oops"); }
        else x.history.push(MOOD[s.status] === "working" ? "think" : MOOD[s.status] === "waiting" ? "wave" : "idle");
      }
      if (s.status === "done" && s.voice && s.doneAt && x.spokeAt !== s.doneAt && !s.leaving) { x.spokeAt = s.doneAt; speak(s); }
    });
    // One bubble at a time: the newest.
    let owner = null;
    for (const x of els.values()) if (x.data.bubble && !x.data.leaving && (!owner || x.bubbleAt > owner.bubbleAt)) owner = x;
    for (const x of els.values()) {
      const show = x === owner;
      if (show) {
        x.bubble.innerHTML = "";
        const b = document.createElement("b"); b.textContent = `${x.data.name}: `;
        x.bubble.append(b, document.createTextNode(x.data.bubble));
        // Kept inside the window sideways.
        const left = parseFloat(x.el.style.left) || 0, w = Math.min(210, x.bubble.offsetWidth || 180);
        const shift = Math.min(Math.max(-w / 2, 6 - left), S.W - 6 - left - w);
        x.bubble.style.setProperty("--bx", `${Math.round(shift)}px`);
      }
      if (x.bubble.hidden === show) x.bubble.hidden = !show;
    }
    test.bubble = owner ? owner.data.bubble : "";
    // The waiting dots
    dotsEl.style.left = S.side === "left" ? "8px" : `${S.W - 20}px`;
    dotsEl.style.top = `${Math.max(4, S.rowY - S.queue.length * 7)}px`;
    dotsEl.replaceChildren(...S.queue.map((q) => { const i = document.createElement("i"); i.style.setProperty("--cc", q.color); i.title = q.name; return i; }));
    test.queued = S.queue.map((q) => ({ id: q.id, name: q.name }));
    test.slots = S.slots.map((s, i) => ({ id: s.id, name: s.name, tag: els.get(s.id)?.tag.textContent ?? "", status: s.status, leaving: s.leaving, x: Math.round((S.at?.x ?? screenX) + slotX(i)), y: Math.round((S.at?.y ?? screenY) + S.rowY) }));
    // For tests: each ghost's look and what it has done ("rigs", as the 3D view used to report them).
    test.rigs = S.slots.map((s) => { const x = els.get(s.id), i = x?.fig.info(); return { id: s.id, name: s.name, leaving: !!s.leaving, mood: x?.fig.el.dataset.mood, history: [...(x?.history ?? [])], skin: { mid: s.colors?.mid ?? null, shown: i?.colors.mid }, items: (i?.worn ?? []).map((w) => w.id) }; });
  }
  // The companion's look on its figure: its skin colours and accessories (electron/companion-looks.js render()).
  function dress(x, s) {
    x.history ??= [];
    const outfit = { skin: s.look?.skin ?? "own" }, colors = {};
    for (const it of s.items ?? []) {
      const slot = ["hat", "face", "held", "neck", "back"].find((k) => s.look?.[k] === it.id);
      if (slot) { outfit[slot] = it.id; if (it.color) colors[it.id] = it.color; }
    }
    x.fig.setOutfit(outfit, colors, { skin: s.colors ?? { top: "#ffb3b5", mid: s.color ?? "#e5484d", bot: "#721c1f", rim: "#ff9fa2" } });
    x.fig.el.style.setProperty("--s", `${Math.round(S.gs * 1.05)}px`);
  }

  function speak(s) {
    try {
      test.spoke.push({ id: s.id, voice: s.voice, text: s.bubble });
      window.gpVoice?.speak(s.bubble, { voice: s.voice, volume: 0.9 });
    } catch (err) { console.warn("[crew] speak:", err?.message ?? err); }
  }

  bridge.on("crew:state", (st) => {
    S = { ...S, ...st };
    window.__crewAt = S.at; // the layer's screen origin (tests)
    if (st.look) window.applyLook?.(st.look);
    render();
  });

  // ---------- The mouse: only a companion ghost (or a waiting bubble) takes it ----------
  let hit = false;
  const over = (x, y) => document.elementFromPoint(x, y)?.closest(".slot .hitbox, .slot.waiting .bubble, .slot .tag");
  addEventListener("mousemove", (e) => { const on = !!over(e.clientX, e.clientY); if (on !== hit) { hit = on; bridge.send("crew:hit", on); } }, { passive: true });
  addEventListener("mouseleave", () => { if (hit) { hit = false; bridge.send("crew:hit", false); } });
  crew.addEventListener("click", (e) => { const s = e.target.closest(".slot"); if (s && over(e.clientX, e.clientY)) { els.get(s.dataset.id)?.fig.react("wake"); bridge.send("crew:click", s.dataset.id); } });
  document.addEventListener("visibilitychange", () => document.body.classList.toggle("paused", document.hidden));
  bridge.send("crew:ready");
}
