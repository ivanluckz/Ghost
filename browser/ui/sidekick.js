// The game sidekick's question box and answer card (electron/sidekick.js; one page, two modes).
(() => {
  const sk = window.sidekick;
  const $ = (id) => document.getElementById(id);
  const mode = new URLSearchParams(location.search).get("mode");

  if (mode === "ask") {
    const form = $("ask"), input = $("q");
    form.hidden = false;
    sk.on("sidekick:open", ({ game, look }) => {
      window.applyLook?.(look ?? {});
      $("ask-game").textContent = game ? `Ask about ${game}` : "Ask about your game";
      input.value = "";
      setTimeout(() => input.focus(), 0);
    });
    form.onsubmit = (e) => { e.preventDefault(); const t = input.value.trim(); if (t) sk.send("sidekick:ask", t); else sk.send("sidekick:cancel"); input.value = ""; };
    input.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); sk.send("sidekick:cancel"); } });
    return;
  }

  // The card: shows, reports its height, and fades by itself (nothing to click: the game gets the clicks).
  const card = $("card");
  let fadeT = 0, goneT = 0;
  const size = () => requestAnimationFrame(() => sk.send("sidekick:size", card.hidden ? 40 : Math.ceil(card.getBoundingClientRect().height + 14)));
  sk.on("sidekick:card", (d) => {
    window.applyLook?.(d.look ?? {});
    clearTimeout(fadeT); clearTimeout(goneT);
    card.hidden = false;
    card.className = `sk-card is-${d.kind}`;
    card.dataset.kind = d.kind;
    $("c-title").textContent = d.title || "Sidekick";
    $("c-q").textContent = d.q ? `“${d.q}”` : "";
    $("c-text").textContent = d.text || "";
    const src = d.sources ?? [];
    $("c-src").hidden = !src.length;
    $("c-src").replaceChildren(...src.map((s) => Object.assign(document.createElement("li"), { textContent: `[${s.n}] ${s.host}`, title: s.title })));
    size();
    if (d.kind === "thinking") return; // stays until the answer replaces it
    const ms = Math.min(30000, 6000 + (d.text ?? "").length * 45);
    fadeT = setTimeout(() => {
      card.classList.add("is-fading");
      goneT = setTimeout(() => { card.hidden = true; sk.send("sidekick:faded", d.id); }, 650);
    }, ms);
  });
})();
