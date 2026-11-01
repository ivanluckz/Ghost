// Negotiations in the expanded island's Live section (electron/negotiator.js islandState): each
// running negotiation with its round, their last offer and your limit; Review opens its card in
// the sidebar, Approve sends a clean counter-offer. An acceptance is only approved on the card.
// Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const box = document.getElementById("neg");
  if (!box) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const chip = (text, onclick, extra = {}) => el("button", { className: "ip-chip", type: "button", textContent: text, onclick, ...extra });
  let sig = "";
  function render(list) {
    const s = JSON.stringify(list ?? null);
    if (s === sig) return;
    sig = s;
    if (!list?.length) { box.hidden = true; box.replaceChildren(); window.ipSize?.(); return; }
    box.hidden = false;
    box.replaceChildren(...list.map((n) => el("div", { className: "ip-neg-row", style: "padding:8px 10px;border-radius:12px;background:var(--gp-hover);margin:4px 0" },
      el("p", { className: "ip-head", style: "margin:0;text-transform:none;letter-spacing:0;font:600 12.5px/1.3 var(--gp-ui);color:var(--gp-text-1)", textContent: `🤝 ${n.goal}` }),
      el("p", { style: "margin:2px 0 0;font-size:11.5px;color:var(--gp-text-3)", textContent: [n.pending ? (n.accept ? "Acceptance waiting for you" : n.blocked ? "Draft needs a fix" : "Draft waiting for you") : n.statusText,
        `round ${n.round}/${n.max}`, n.theirs ? `their offer ${n.theirs}` : null, `limit ${n.limit}`].filter(Boolean).join(" · ") }),
      el("div", { style: "display:flex;gap:6px;margin-top:6px" }, chip("Review", () => act("neg-open", n.id), { className: "ip-chip ip-neg-review" }),
        n.pending && !n.accept && !n.blocked ? chip("Approve", () => act("neg-approve", n.id), { className: "ip-chip ip-neg-approve" }) : null))));
    window.ipSize?.();
  }
  ov.on("island:state", (s) => { render(s?.negotiations); if (s?.negotiations?.length) document.getElementById("quiet").hidden = true; });
})();
