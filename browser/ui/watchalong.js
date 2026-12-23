// Watch-along's side card (electron/watchalong.js sends its state; window.wa is the bridge).
(() => {
  const $ = (id) => document.getElementById(id);
  const wa = window.wa;
  let st = { phase: "closed" }, gone = 0, had = 0; // had: notes already on the card
  const clock = (s) => { s = Math.max(0, Math.round(Number(s) || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return `${h ? `${h}:${String(m).padStart(2, "0")}` : m}:${String(s % 60).padStart(2, "0")}`; };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const show = (id, on) => { $(id).hidden = !on; };

  function render() {
    const s = st;
    const card = $("card");
    if (s.phase === "closed") { // back up the way it came; main hides the view a moment later
      if (!card.hidden && !gone) { window.GpOverlay.shut(card); gone = setTimeout(() => { gone = 0; card.hidden = true; }, 180); }
      return;
    }
    if (s.look) window.applyLook?.(s.look);
    const opens = card.hidden || gone;
    clearTimeout(gone); gone = 0;
    card.hidden = false;
    if (opens) window.GpOverlay.open(card, { from: { x: innerWidth / 2, y: 0 } });
    document.body.classList.toggle("is-folded", !!s.folded);
    card.classList.toggle("is-busy", !!s.busy || ["asking", "explaining", "wrapping", "starting"].includes(s.phase));
    card.dataset.phase = s.phase;
    $("title").textContent = s.title || "Watch along";
    $("src").textContent = s.phase === "nomedia" || s.phase === "error" ? "Watch along" : s.sourceLabel ? `Watch along · ${s.sourceLabel}` : "Watch along";
    const live = ["watching", "asking", "explaining", "waiting"].includes(s.phase);
    show("wait", s.phase === "watching");
    $("wait").disabled = s.phase !== "watching";
    show("continue", ["waiting", "asking", "explaining"].includes(s.phase));
    $("continue").textContent = s.phase === "asking" || s.phase === "explaining" ? "Thinking… (Continue ▶)" : "Continue ▶";
    show("finish", live);
    $("auto").checked = !!s.autoExplain;
    show("askf", s.phase === "watching");
    const hint = s.phase === "asking" ? "Pausing to look at the last minute…" : s.phase === "explaining" ? "This part got dense: explaining it…" : s.hint;
    $("hint").textContent = hint || ""; show("hint", !!hint);
    $("error").textContent = s.error || ""; show("error", !!s.error);
    $("answer").textContent = s.answer || ""; show("answer", !!s.answer && s.phase === "waiting");
    $("summary").textContent = s.summary || ""; show("sum-sec", !!s.summary);
    const notes = $("notes");
    notes.replaceChildren(...(s.notes ?? []).map((n, i) => {
      const li = el("li", `${n.kind ? `k-${n.kind}` : ""}${i >= had ? " is-new" : ""}`);
      const b = el("button", "wa-ts", clock(n.t));
      b.type = "button"; b.dataset.t = n.t; b.title = `Jump to ${clock(n.t)}`;
      li.append(b, el("p", "", n.text));
      return li;
    }));
    had = (s.notes ?? []).length;
    show("empty", !had && live);
    $("terms").replaceChildren(...(s.terms ?? []).map((t) => { const x = el("span", "", t.term); x.title = t.def || ""; return x; }));
    show("terms-sec", !!(s.terms ?? []).length);
    $("cards").replaceChildren(...(s.flashcards ?? []).map((c) => { const d = el("div", "wa-fc"); d.append(el("b", "", c.q), el("span", "", c.a)); return d; }));
    show("cards-sec", !!(s.flashcards ?? []).length);
    show("done", s.phase === "done");
    $("lib").disabled = !s.saved;
    $("anki").disabled = !(s.flashcards ?? []).length;
    $("fold").textContent = s.folded ? "▴" : "▾";
    pos();
  }
  function pos() { $("pos").textContent = st.position != null && st.phase !== "done" ? `${clock(st.position)}${st.duration ? ` / ${clock(st.duration)}` : ""}${st.paused ? " · paused" : ""}` : ""; }

  wa.on("wa:state", (s) => { st = s ?? { phase: "closed" }; render(); });
  wa.on("wa:pos", (p) => { Object.assign(st, p); pos(); });

  $("notes").addEventListener("click", (e) => { const b = e.target.closest(".wa-ts"); if (b) wa.send("wa:seek", Number(b.dataset.t)); });
  $("cards").addEventListener("click", (e) => e.target.closest(".wa-fc")?.classList.toggle("is-open"));
  $("wait").onclick = () => wa.send("wa:wait", "");
  $("askf").onsubmit = (e) => { e.preventDefault(); const q = $("q").value.trim(); $("q").value = ""; wa.send("wa:wait", q); };
  $("continue").onclick = () => wa.send("wa:continue");
  $("finish").onclick = () => wa.send("wa:finish");
  $("close").onclick = () => { window.GpOverlay.shut($("card")); setTimeout(() => wa.send("wa:close"), 180); }; // main hides the view at once
  $("fold").onclick = () => wa.send("wa:expand", !!st.folded);
  $("auto").onchange = (e) => wa.send("wa:auto", e.target.checked);
  $("lib").onclick = () => wa.send("wa:library");
  const exp = async (fmt) => {
    const r = await wa.exportAs(fmt).catch((err) => ({ error: err.message }));
    const p = $("exported");
    p.hidden = !r || r.canceled;
    p.textContent = r?.error ? r.error : r?.file ? `Exported to ${r.file}` : "";
    p.dataset.file = r?.file ?? "";
  };
  $("md").onclick = () => exp("md");
  $("anki").onclick = () => exp("anki");
  wa.send("wa:ready");
})();
