// Ghost Mode in the expanded island (electron/ghost-mode.js islandState): while you're away, a
// "Ghost Mode · away" card with I'm back; when you return, "While you were away": a recap that is
// read aloud (speechSynthesis, about 20 seconds) while a bar runs, and the replies held for your
// OK with one-tap Approve / Discard. The "Away" tile in Quick actions says you're away.
// Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const $ = (id) => document.getElementById(id);
  const box = $("ghost");
  if (!box) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const chip = (text, onclick, extra = {}) => el("button", { className: "ip-chip", type: "button", textContent: text, onclick, ...extra });
  const size = () => window.ipSize?.();
  const spoken = new Set();
  window.gpGhostSpoken = []; // what was read aloud (tests look)
  let sig = "", last = null;

  function speak(r, voice) {
    if (!r || spoken.has(r.id) || Date.now() - r.at > 5 * 60_000) return;
    spoken.add(r.id);
    if (!voice) return;
    window.gpGhostSpoken.push(r.speech);
    try {
      if (window.gpVoice) { window.gpVoice.speak(r.speech, { rate: 1.05 }); return; } // natural voice, else Windows (ui/gp-voice.js)
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(r.speech);
      u.rate = 1.05;
      speechSynthesis.speak(u);
    } catch {}
  }

  const tile = $("ghost-go");
  function paintTile(g) {
    if (!tile) return;
    tile.hidden = !g?.enabled;
    tile.setAttribute("aria-pressed", String(!!g?.away));
    tile.querySelector("span").textContent = g?.away ? "I'm back" : "I'm away";
    tile.title = g?.away ? "Back: show what happened while you were away" : "Ghost Mode: answer within your rules and run your away tasks";
    tile.onclick = () => act(g?.away ? "ghost-back" : "ghost-away");
  }

  function render(g) {
    last = g;
    paintTile(g);
    const show = !!(g && (g.away || g.recap || g.held?.length));
    if (!show) { if (!box.hidden) { box.hidden = true; box.replaceChildren(); sig = ""; size(); } return; }
    box.hidden = false;
    const s = JSON.stringify([g.away, g.recap?.id, g.held?.map((h) => [h.id, h.status, h.error])]);
    if (s === sig) return;
    sig = s;
    const kids = [];
    if (g.away) {
      const since = new Date(g.away.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      kids.push(el("div", { className: "ip-ghost-head" }, el("span", { className: "ip-ghost-dot", ariaHidden: "true" }),
        el("p", { className: "ip-head", textContent: `Ghost Mode · away since ${since}` }), chip("I'm back", () => act("ghost-back"), { id: "ghost-back" })),
        el("p", { className: "ip-ghost-sub", textContent: `${g.away.sent} replied · ${g.away.held} waiting for you` }));
    } else if (g.recap) {
      const r = g.recap;
      kids.push(el("div", { className: "ip-ghost-head" }, el("p", { className: "ip-head", textContent: r.title }),
        el("span", { className: "ip-ghost-sub", textContent: `Away ${r.away}` }),
        chip("Log", () => act("ghost-open"), { id: "ghost-log" }), chip("Done", () => act("ghost-dismiss"), { id: "ghost-dismiss" })),
        el("div", { className: "ip-ghost-bar", ariaHidden: "true" }, el("i")),
        el("ul", { id: "ghost-recap", className: "ip-ghost-lines" }, ...r.lines.map((l, i) => el("li", { textContent: l, style: `animation-delay:${i * 900}ms` }))));
      speak(r, g.voice);
    }
    if (g.held?.length) {
      kids.push(el("p", { className: "ip-sub", textContent: "Waiting for your OK" }));
      for (const h of g.held) {
        kids.push(el("div", { className: "ip-ghost-held", id: `ghost-held-${h.id}` },
          el("p", { className: "ip-ghost-who", textContent: `${h.sender} · ${h.app}` }),
          el("p", { className: "ip-ghost-msg", textContent: `“${h.text}”` }),
          el("p", { className: "ip-ghost-draft", textContent: h.reply }),
          el("p", { className: "ip-ghost-why", textContent: h.error ? `${h.reason} · ${h.error}` : h.reason }),
          el("div", { className: "ip-ghost-btns" },
            chip(h.status === "sending" ? "Sending…" : "Approve & send", () => act("ghost-approve", { id: h.id }), { className: "ip-chip ip-ghost-ok", disabled: h.status === "sending" }),
            chip("Discard", () => act("ghost-discard", h.id), { className: "ip-chip ip-ghost-no" }))));
      }
    }
    box.replaceChildren(...kids);
    size();
  }

  ov.on("island:state", (s) => { render(s?.ghost ?? null); if (s?.ghost && !box.hidden) $("quiet").hidden = true; });
  ov.on("island:focus-message", (id) => { if (String(id).startsWith("ghost:")) { sig = ""; render(last); box.scrollIntoView({ block: "nearest" }); } });
})();
