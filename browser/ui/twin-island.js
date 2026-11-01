// Digital twin in the expanded island (electron/twin.js islandState): in Live, an auto-reply waiting
// to go out, with a 10-second countdown and Undo; in an open reply box, Suggest becomes "Suggest in
// my voice" (with a toggle back to the plain one) and a drafted reply shows its confidence.
// Runs beside island-panel.js and only decorates what it draws.
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const live = $("live"), list = $("msg-list");
  if (!live || !list) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const box = el("div", { id: "twin", className: "ip-twin" });
  box.hidden = true;
  live.append(box);
  let tw = null, sig = "", tick = 0;
  const size = () => window.ipSize?.();

  function renderPending() {
    const p = tw?.pending ?? [];
    const s = JSON.stringify(p.map((x) => x.id));
    if (s === sig) return;
    sig = s;
    clearInterval(tick);
    box.hidden = !p.length;
    box.replaceChildren(...p.map((x) => {
      const left = el("b", { className: "ip-twin-left" });
      const bar = el("i");
      const paint = () => { const ms = Math.max(0, x.sendAt - Date.now()); left.textContent = `${Math.ceil(ms / 1000)} s`; bar.style.width = `${(ms / x.total) * 100}%`; };
      paint();
      return el("div", { className: "ip-twin-card", role: "alert" },
        el("div", { className: "ip-twin-head" }, el("p", { className: "ip-head", textContent: `Auto-reply to ${x.to} · ${x.label}` }), left),
        el("p", { className: "ip-twin-text", textContent: `“${x.text}”` }),
        el("span", { className: "ip-twin-bar" }, bar),
        el("div", { className: "ip-twin-btns" },
          el("button", { className: "ip-chip ip-twin-undo", type: "button", textContent: "Undo", onclick: () => act("twin-undo", x.id) }),
          el("small", { textContent: `${Math.round(x.score * 100)}% sure · in your voice` })));
    }));
    if (p.length) tick = setInterval(() => { for (const [i, x] of p.entries()) { const c = box.children[i]; if (!c) continue; const ms = Math.max(0, x.sendAt - Date.now());
      c.querySelector(".ip-twin-left").textContent = `${Math.ceil(ms / 1000)} s`; c.querySelector(".ip-twin-bar i").style.width = `${(ms / x.total) * 100}%`; } }, 250);
    size();
  }

  // The open reply box: Suggest in my voice, its toggle, and the draft's confidence.
  function decorate() {
    const row = list.querySelector(".ip-msg.is-open");
    if (!row || !tw?.learn) return;
    const btns = row.querySelector(".ip-reply-btns");
    const suggest = btns && [...btns.querySelectorAll(".ip-chip")].find((b) => /^Suggest/.test(b.textContent));
    if (!suggest) return;
    const voice = tw.voice && tw.ready;
    const want = voice ? "Suggest in my voice" : "Suggest";
    if (suggest.textContent !== want) { suggest.textContent = want; suggest.title = voice ? "Draft a reply the way you write it" : "Draft a reply for me to edit"; }
    let tg = btns.querySelector(".ip-twin-toggle");
    if (!tg) { tg = el("button", { className: "ip-chip sm ip-twin-toggle", type: "button" }); suggest.after(tg); }
    tg.setAttribute("aria-pressed", String(!!tw.voice));
    const tt = tw.voice ? "Voice on" : "Voice off"; if (tg.textContent !== tt) tg.textContent = tt;
    tg.title = !tw.ready ? `Learning how you write (${tw.samples} message${tw.samples === 1 ? "" : "s"} so far)` : tw.voice ? "Drafts in your voice: tap for the plain Suggest" : "Plain drafts: tap for drafts in your voice";
    tg.onclick = () => act("twin-voice", !tw.voice);
    const d = tw.drafts?.[row.dataset.id];
    let badge = row.querySelector(".ip-twin-conf");
    if (!d) { badge?.remove(); return; }
    if (!badge) { badge = el("small", { className: "ip-twin-conf" }); row.querySelector(".ip-reply-status")?.after(badge); }
    const pc = Math.round(d.score * 100);
    badge.className = `ip-twin-conf${pc >= 75 ? " is-high" : pc < 45 ? " is-low" : ""}`;
    const bt = `In your voice · ${pc}% confident${d.risky ? " · needs your eye (money, plans or a promise)" : ""}`; if (badge.textContent !== bt) badge.textContent = bt;
    badge.title = `How routine: ${Math.round(d.routine * 100)}% · how much it sounds like you: ${Math.round(d.match * 100)}%`;
  }
  new MutationObserver(() => decorate()).observe(list, { childList: true, subtree: true });

  ov.on("island:state", (s) => { tw = s?.twin ?? null; renderPending(); decorate(); });
})();
