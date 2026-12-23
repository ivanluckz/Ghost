// The game sidekick's question box and answer card (electron/sidekick.js; one page, two modes).
(() => {
  const sk = window.sidekick;
  const $ = (id) => document.getElementById(id);
  const mode = new URLSearchParams(location.search).get("mode");

  if (mode === "ask") {
    const form = $("ask"), input = $("q");
    form.hidden = false;
    const field = window.GpOverlay.field(input);
    sk.on("sidekick:open", ({ game, look, gone }) => {
      if (gone) return field.shut(), window.GpOverlay.shut(form); // main hides this view once the glass is away
      window.applyLook?.(look ?? {});
      $("ask-game").textContent = game ? `Ask about ${game}` : "Ask about your game";
      field.open();
      window.GpOverlay.open(form, { from: { x: innerWidth - 70, y: 0 } });
      setTimeout(() => input.focus(), 0);
    });
    form.onsubmit = (e) => { e.preventDefault(); const t = input.value.trim(); if (t) sk.send("sidekick:ask", t); else sk.send("sidekick:cancel"); input.value = ""; };
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); sk.send("sidekick:cancel"); } });
    return;
  }

  // The card: shows, reports its height, and goes by itself (nothing to click: the game gets the clicks).
  const card = $("card");
  const ROOM = 26; // above and below the card in its window, for its shadow (electron/sidekick.js EDGE)
  let fadeT = 0, goneT = 0;
  const size = () => requestAnimationFrame(() => sk.send("sidekick:size", card.hidden ? 40 : Math.ceil(card.getBoundingClientRect().height + ROOM)));
  sk.on("sidekick:card", (d) => {
    window.applyLook?.({ ...d.look, glass: "solid" }); // a window sees nothing behind it
    clearTimeout(fadeT); clearTimeout(goneT);
    const was = d.fresh || card.hidden || card.classList.contains("ov-shut") ? 0 : window.GpOverlay.height(card);
    card.hidden = false;
    for (const k of ["thinking", "answer", "toast", "error"]) card.classList.toggle(`is-${k}`, k === d.kind);
    card.dataset.kind = d.kind;
    $("c-title").textContent = d.title || "Sidekick";
    $("c-q").textContent = d.q ? `“${d.q}”` : "";
    $("c-text").textContent = d.text || "";
    const src = d.sources ?? [];
    $("c-src").hidden = !src.length;
    $("c-src").replaceChildren(...src.map((s) => Object.assign(document.createElement("li"), { textContent: `[${s.n}] ${s.host}`, title: s.title })));
    size();
    if (was) window.GpOverlay.flow(card, was); // the answer takes the place of "Looking at your game…"
    else window.GpOverlay.open(card, { from: { x: innerWidth - 70, y: 0 } });
    if (d.kind === "thinking") return; // stays until the answer replaces it
    const ms = Math.min(30000, 6000 + (d.text ?? "").length * 45);
    fadeT = setTimeout(() => {
      window.GpOverlay.shut(card);
      goneT = setTimeout(() => { card.hidden = true; sk.send("sidekick:faded", d.id); }, 190);
    }, ms);
  });
})();
