// The daily check-in in the expanded island (electron/checkin.js islandState().checkin): a short
// line in the ghost's voice, then one clickable row per thing that has data (what's due, what
// changed, a game deal, while you were away). Read aloud once when "Say it out loud" is on
// (window.gpVoice, ui/gp-voice.js). It closes itself after about ten seconds unless the pointer
// is on it. Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const box = document.getElementById("checkin");
  if (!box) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  document.head.append(el("style", { textContent: `
    .ip-checkin { padding: 12px 14px 10px; }
    .ip-ci-head { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .ip-ci-head p { flex: 1; margin: 0; font: 600 13px/1.35 var(--gp-ui); color: var(--gp-text-1); }
    .ip-ci-list { display: flex; flex-direction: column; gap: 4px; margin: 0; padding: 0; list-style: none; }
    .ip-ci-row { display: flex; align-items: center; gap: 10px; width: 100%; padding: 7px 9px; border: 0; border-radius: 10px; text-align: left; cursor: pointer;
      color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 12.5px/1.35 var(--gp-ui); animation: ipCiIn .32s both; }
    .ip-ci-row:hover, .ip-ci-row:focus-visible { background: var(--gp-hover); outline: 0; box-shadow: inset 0 0 0 1px var(--gp-line-accent); }
    .ip-ci-row .ic { flex: none; width: 18px; text-align: center; font-size: 13px; } .ip-ci-row .tx { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .ip-ci-empty { margin: 2px 0 0; font-size: 12px; color: var(--gp-text-3); }
    .ip-ci-bar { height: 2px; margin: 8px 0 0; border-radius: 2px; background: var(--gp-line-2); overflow: hidden; } .ip-ci-bar i { display: block; height: 100%; width: 100%; background: var(--gp-accent); transform-origin: left; animation: ipCiBar 10s linear both; }
    .ip-checkin.is-held .ip-ci-bar i { animation-play-state: paused; }
    @keyframes ipCiIn { from { opacity: 0; transform: translateY(4px); } }
    @keyframes ipCiBar { to { transform: scaleX(0); } }
    @media (prefers-reduced-motion: reduce) { .ip-ci-row { animation: none; } }` }));
  const ICON = { book: "📘", clock: "⏰", ask: "❔", check: "✅", eye: "👀", chat: "💬", tag: "🏷️", ghost: "👻", fire: "🔥" };
  const spoken = new Set();
  window.gpCheckinSpoken = []; // what was read aloud (tests look)
  let sig = "", timer = 0, left = 10_000, startedAt = 0;

  function arm() { clearTimeout(timer); startedAt = Date.now(); timer = setTimeout(() => act("ev-checkin-timeout"), left); }
  box.addEventListener("pointerenter", () => { clearTimeout(timer); left = Math.max(1500, left - (Date.now() - startedAt)); box.classList.add("is-held"); });
  box.addEventListener("pointerleave", () => { box.classList.remove("is-held"); if (!box.hidden) arm(); });

  function speak(c) {
    if (!c.spoken || !c.speech || spoken.has(c.id)) return;
    spoken.add(c.id);
    window.gpCheckinSpoken.push(c.speech);
    try {
      if (window.gpVoice) { window.gpVoice.speak(c.speech, { rate: 1.05 }); return; }
      speechSynthesis.cancel();
      speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(c.speech), { rate: 1.05 }));
    } catch {}
  }

  function render(c) {
    if (!c) { if (!box.hidden) { box.hidden = true; box.replaceChildren(); sig = ""; clearTimeout(timer); window.ipSize?.(); } return; }
    document.getElementById("quiet").hidden = true;
    if (sig === c.id) return;
    sig = c.id;
    box.hidden = false;
    box.replaceChildren(
      el("div", { className: "ip-ci-head" }, el("p", { id: "checkin-title", textContent: c.title }),
        el("button", { className: "ip-chip sm", type: "button", id: "checkin-done", textContent: "Done", onclick: () => act("ev-checkin-done") })),
      c.lines.length ? el("ul", { className: "ip-ci-list", id: "checkin-lines" }, ...c.lines.map((l, i) => {
        const b = el("button", { className: "ip-ci-row", type: "button", style: `animation-delay:${i * 70}ms`, onclick: () => act("ev-checkin-open", l.id) },
          el("span", { className: "ic", ariaHidden: "true", textContent: ICON[l.icon] ?? "•" }), el("span", { className: "tx", textContent: l.text }));
        b.dataset.line = l.id;
        b.dataset.kind = l.kind;
        return el("li", {}, b);
      }))
        : el("p", { className: "ip-ci-empty", textContent: c.empty || "Nothing new." }),
      el("div", { className: "ip-ci-bar", ariaHidden: "true" }, el("i")));
    left = 10_000;
    arm();
    speak(c);
    window.ipSize?.();
  }

  ov.on("island:state", (s) => render(s?.everyday?.checkin ?? null));
})();
