// The game sidekick in gaming mode's island section (electron/sidekick.js islandState): play time,
// Ask / Clip, the replay-buffer and break-reminder switches, and deals & patch notes for the game in
// front (fetched on a click, cached a day, dismissible) or "Ask Patch Pat". Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const game = document.getElementById("game");
  if (!ov || !game) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const chip = (text, onclick, extra = {}) => el("button", { className: "ip-chip sm", type: "button", textContent: text, onclick, ...extra });
  const style = el("style", { textContent: `.ip-sk { margin-top: 10px; display: flex; flex-direction: column; gap: 8px; }
    .ip-sk-row { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
    .ip-sk-time { flex: 1; font-size: 12px; color: var(--gp-text-2); }
    .ip-sk-intel { border-radius: 12px; padding: 8px 10px; background: color-mix(in srgb, var(--gp-text-1) 5%, transparent); }
    .ip-sk-intel p { margin: 0 0 4px; font: 600 10.5px/1 var(--gp-ui, inherit); letter-spacing: .08em; text-transform: uppercase; color: var(--gp-text-3); display: flex; justify-content: space-between; align-items: center; }
    .ip-sk-intel a { display: block; font-size: 12px; line-height: 1.35; color: var(--gp-text-1); text-decoration: none; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer; padding: 2px 0; }
    .ip-sk-intel a:hover { color: var(--gp-accent-ink); }
    .ip-sk-intel a small { color: var(--gp-text-3); margin-left: 6px; }` });
  document.head.append(style);
  const box = el("div", { id: "sidekick", className: "ip-sk", hidden: true });
  game.append(box);
  const mins = (ms) => { const m = Math.floor(ms / 60000); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
  let sig = "";

  function render(d) {
    box.hidden = !d;
    if (!d) { sig = ""; return; }
    const s = JSON.stringify([d.game, Math.floor(d.played / 60000), d.options?.clips, d.options?.breakMinutes, d.clipping, d.intel, d.dismissed, d.loading, d.pat]);
    if (s === sig) return;
    sig = s;
    const o = d.options ?? {};
    const sw = (label, checked, onchange) => el("label", { className: "ip-switch" }, el("input", { type: "checkbox", checked, onchange }), el("span", { textContent: label }));
    const links = (title, list) => (list?.length ? el("div", {}, el("p", { textContent: title }),
      ...list.map((r) => el("a", { title: r.url, onclick: () => act("sk-open", r.url) }, r.title, el("small", { textContent: r.host })))) : null);
    let intel = null;
    if (d.game && !d.dismissed) {
      intel = d.intel
        ? el("div", { className: "ip-sk-intel" },
          el("p", {}, `Deals & patches · ${d.game}`, chip("×", () => act("sk-intel-dismiss"), { title: "Hide for today", "aria-label": "Hide deals and patches" })),
          links("Patch notes", d.intel.patches), links("Deals", d.intel.deals),
          !d.intel.patches?.length && !d.intel.deals?.length ? el("small", { textContent: "Nothing found today." }) : null)
        : el("div", { className: "ip-sk-row" },
          chip(d.loading ? "Looking…" : `Deals & patches for ${d.game}`, () => act("sk-intel"), { disabled: !!d.loading, title: "A quick web search, kept for today" }),
          chip(d.pat ? "Ask Patch Pat" : "Set up Patch Pat", () => act("sk-pat"), { title: "The companion that follows patch notes, events and sales" }),
          chip("×", () => act("sk-intel-dismiss"), { title: "Hide for today" }));
    }
    box.replaceChildren(
      el("div", { className: "ip-sk-row" }, el("span", { className: "ip-sk-time", textContent: `Sidekick · playing ${mins(d.played)}` }),
        chip("Ask", () => act("sk-ask"), { title: "Ask about what's on screen (Ctrl+Alt+H)" }),
        chip("Clip that", () => act("sk-clip"), { title: `Save the last ${o.clipSeconds ?? 30} s (Ctrl+Alt+C)` }),
        chip("Clips", () => act("sk-clips"), { title: "ghost://clips" })),
      el("div", { className: "ip-game-opts" },
        sw(`Replay buffer (last ${o.clipSeconds ?? 30} s)`, !!o.clips, (e) => act("sk-option", { key: "clips", value: e.target.checked })),
        sw("Break reminder every hour", !!o.breakMinutes, (e) => act("sk-option", { key: "breakMinutes", value: e.target.checked ? 60 : 0 }))),
      intel);
    window.ipSize?.();
  }
  ov.on("island:state", (s) => render(s?.sidekick ?? null));
})();
