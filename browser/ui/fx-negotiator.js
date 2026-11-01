// Negotiator cards in the sidebar (electron/negotiator.js): the setup (goal, opening, walk-away
// limit, tone, channel, rounds, auto-send), then each drafted message for approval with what the
// checks found, the offers so far, and how it ended. Sits above the conversation, so starting a
// new chat doesn't lose it. Uses app.js's globals: $, el, ipc.
(() => {
  const log = $("#log");
  if (!log) return;
  const box = el("div", { id: "neg-cards", className: "gp-neg-cards" });
  log.before(box);
  const style = el("style", { textContent: `
    .gp-neg-cards { display: flex; flex-direction: column; gap: 8px; padding: 0 12px; flex: none; max-height: 62%; overflow: auto; }
    .gp-neg-cards:empty { display: none; }
    .gp-neg { padding: 12px; border-radius: 14px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 12.5px/1.45 var(--gp-ui); color: var(--gp-text-1); }
    .gp-neg:first-child { margin-top: 8px; }
    .gp-neg-head { display: flex; gap: 8px; align-items: baseline; }
    .gp-neg-head b { flex: 1; font-size: 13px; font-weight: 600; min-width: 0; overflow-wrap: anywhere; }
    .gp-neg-st { font-size: 11px; color: var(--gp-text-3); white-space: nowrap; }
    .gp-neg-sub { color: var(--gp-text-3); font-size: 11.5px; margin: 2px 0 6px; }
    .gp-neg form { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: 6px; }
    .gp-neg label { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: var(--gp-text-2); min-width: 0; }
    .gp-neg label.wide { grid-column: 1 / -1; }
    .gp-neg label.chk { flex-direction: row; align-items: center; gap: 6px; }
    .gp-neg input:not([type=checkbox]), .gp-neg select, .gp-neg textarea { box-sizing: border-box; width: 100%; min-width: 0; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; color: var(--gp-text-1);
      background: var(--gp-hover); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 12.5px var(--gp-ui); outline: 0; }
    .gp-neg textarea { height: auto; min-height: 64px; padding: 6px 8px; resize: vertical; line-height: 1.45; }
    .gp-neg-btns { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; grid-column: 1 / -1; }
    .gp-neg-flags { margin: 6px 0 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 3px; }
    .gp-neg-flags li { font-size: 11.5px; padding: 4px 8px; border-radius: 8px; background: color-mix(in srgb, #ffc53d 16%, transparent); }
    .gp-neg-flags li.block { background: color-mix(in srgb, var(--gp-danger) 20%, transparent); }
    .gp-neg-track { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; margin: 4px 0; font-size: 11px; }
    .gp-neg-track span { padding: 2px 6px; border-radius: 6px; background: var(--gp-hover); } .gp-neg-track span.you { box-shadow: inset 0 0 0 1px var(--gp-accent); }
    .gp-neg-track .lim { background: none; color: var(--gp-text-3); }
    .gp-neg-last { margin: 4px 0; padding: 6px 8px; border-radius: 8px; background: var(--gp-hover); white-space: pre-wrap; max-height: 90px; overflow: auto; }
    .gp-neg-accept { margin: 6px 0 0; padding: 6px 8px; border-radius: 8px; background: color-mix(in srgb, #46a758 18%, transparent); font-weight: 600; }
    .gp-neg-err { color: var(--gp-danger); font-size: 11.5px; margin: 4px 0 0; }
    .gp-neg-note { color: var(--gp-text-3); font-size: 11px; margin: 4px 0 0; }` });
  document.head.append(style);

  let state = { list: [], choices: null };
  const sigs = new Map();
  const btn = (text, onclick, primary = false, extra = {}) => el("button", { type: "button", className: `gp-btn ${primary ? "gp-btn-primary" : "gp-btn-glass"} sm`, textContent: text, onclick, ...extra });
  const act = (id, action, text = "") => ipc.send("negotiator:act", { id, action, text });
  const field = (label, input, cls = "") => el("label", { className: cls }, label, input);
  const input = (name, value, props = {}) => el("input", { name, value: value ?? "", autocomplete: "off", ...props });

  function setupForm(c) {
    const s = c.setup, ch = state.choices ?? { tabs: [], messages: [], tones: [] };
    const sel = el("select", { name: "channel" });
    const cur = c.channel?.type === "tab" ? `tab:${c.channel.tabId}` : c.channel?.type === "message" ? `msg:${c.channel.messageId}` : c.channel?.type === "manual" ? "manual" : "";
    const opts = [...ch.tabs.map((t) => [`tab:${t.id}`, `Tab: ${t.title}`]), ...ch.messages.map((m) => [`msg:${m.id}`, m.label]), ["manual", "I'll send them myself (copy each one)"]];
    if (cur && !opts.some(([v]) => v === cur)) opts.unshift([cur, c.channel.label]);
    for (const [v, l] of opts) sel.append(el("option", { value: v, textContent: l, selected: v === cur }));
    const tone = el("select", { name: "tone" });
    for (const t of [...new Set([s.tone, ...(ch.tones ?? [])])]) tone.append(el("option", { value: t, textContent: t, selected: t === s.tone }));
    const better = el("select", { name: "better" }, el("option", { value: "lower", textContent: "I'm paying (lower is better)", selected: s.better === "lower" }),
      el("option", { value: "higher", textContent: "I'm receiving (higher is better)", selected: s.better === "higher" }));
    const form = el("form", { className: "gp-neg-form" },
      field("Goal", input("goal", s.goal, { required: true }), "wide"),
      field("Opening position", input("opening", s.opening, { placeholder: "e.g. $120" })),
      field("Walk-away limit (never past this)", input("limit", s.limit ?? "", { type: "number", step: "any", required: true, placeholder: "e.g. 160" })),
      field("Direction", better),
      field("Unit", input("unit", s.unit, { placeholder: "$, €, %, hours" })),
      field("Tone", tone),
      field("Max rounds", input("maxRounds", s.maxRounds, { type: "number", min: 1, max: 12 })),
      field("Channel", sel, "wide"),
      field("Facts I may use (real alternatives, loyalty)", el("textarea", { name: "facts", value: s.facts, placeholder: "e.g. Guest since 2019, 6 stays. The Ritz down the road offers late checkout free." }), "wide"),
      field(el("input", { type: "checkbox", name: "autoSend", checked: !!s.autoSend }), "Auto-send clean counter-offers inside my limit (acceptances still wait for me)", "wide chk"),
      el("div", { className: "gp-neg-btns" }, btn("Start", null, true, { type: "submit", className: "gp-btn gp-btn-primary sm gp-neg-start" }), btn("Cancel", () => act(c.id, "stop"))));
    form.onsubmit = (e) => {
      e.preventDefault();
      const f = new FormData(form);
      ipc.send("negotiator:start", { id: c.id, fields: { goal: f.get("goal"), opening: f.get("opening"), limit: f.get("limit"), better: f.get("better"), unit: f.get("unit"), tone: f.get("tone"),
        maxRounds: f.get("maxRounds"), channel: f.get("channel"), facts: f.get("facts"), autoSend: !!f.get("autoSend") } });
    };
    return form;
  }

  function card(c) {
    const s = c.setup;
    const node = el("div", { className: `gp-neg gp-neg-${c.status}`, id: `neg-${c.id}` });
    node.dataset.id = c.id;
    node.append(el("div", { className: "gp-neg-head" }, el("b", { textContent: `🤝 ${s.goal || "New negotiation"}` }),
      el("span", { className: "gp-neg-st", textContent: c.outcome ? c.outcome.label : c.status === "setup" ? "Set up" : `${c.statusText} · round ${c.round}/${s.maxRounds}` })));
    if (c.status === "setup") {
      node.append(el("p", { className: "gp-neg-sub", textContent: "Ghost-Prime drafts each message; you approve it. It never goes past your limit, and accepting always waits for you." }), setupForm(c));
      if (c.error) node.append(el("p", { className: "gp-neg-err", textContent: c.error }));
      return node;
    }
    node.append(el("p", { className: "gp-neg-sub", textContent: `${c.channel?.label ?? ""} · limit ${c.limitText}${s.autoSend ? " · auto-send on" : ""}` }));
    if (c.track.length) node.append(el("p", { className: "gp-neg-track" }, ...c.track.map((t) => el("span", { className: t.who, textContent: `${t.who === "you" ? "You" : "Them"} ${t.label}` })),
      el("span", { className: "lim", textContent: `limit ${c.limitText}` })));
    const lastTheirs = c.rounds.filter((r) => r.theirs).at(-1)?.theirs;
    if (lastTheirs && c.status !== "done") node.append(el("p", { className: "gp-neg-note", textContent: "Their last message" }), el("div", { className: "gp-neg-last", textContent: lastTheirs.text }));
    if (c.status === "review" && c.pending) {
      const p = c.pending;
      const ta = el("textarea", { className: "gp-neg-draft", value: p.message, ariaLabel: "Draft message" });
      if (p.action === "accept") node.append(el("p", { className: "gp-neg-accept", textContent: `Accept ${p.offerText}? This agrees to the deal. Ghost-Prime won't pay or book anything.` }));
      node.append(el("p", { className: "gp-neg-note", textContent: p.action === "accept" ? "Acceptance message" : p.action === "walk_away" ? "Closing message" : `Next message${p.offer != null ? ` · offers ${p.offerText}` : ""}` }), ta);
      if (p.note) node.append(el("p", { className: "gp-neg-note", textContent: `Why: ${p.note}` }));
      if (p.flags.length) node.append(el("ul", { className: "gp-neg-flags" }, ...p.flags.map((f) => el("li", { className: f.severity, textContent: `${f.severity === "block" ? "Can't send: " : "Check: "}${f.text}` }))));
      node.append(el("div", { className: "gp-neg-btns" },
        btn(p.action === "accept" ? "Accept deal" : "Approve & send", () => act(c.id, "approve", ta.value), true, { className: "gp-btn gp-btn-primary sm gp-neg-approve", disabled: p.blocked && ta.value === p.message }),
        btn("Redraft", () => act(c.id, "redraft")), btn("Walk away", () => act(c.id, "walk")), btn("Stop", () => act(c.id, "stop"))));
      ta.oninput = () => { node.querySelector(".gp-neg-approve").disabled = false; };
    } else if (c.status === "waiting" || c.status === "quiet") {
      const ta = el("textarea", { className: "gp-neg-paste", placeholder: c.channel?.type === "manual" ? "Paste their reply here" : "Or paste their reply here", style: "min-height:44px" });
      node.append(el("p", { className: "gp-neg-note", textContent: c.status === "quiet" ? "No reply yet." : c.channel?.type === "manual" ? "Message copied: send it yourself, then paste their reply." : "Watching the conversation for their reply…" }), ta,
        el("div", { className: "gp-neg-btns" }, btn("Add reply", () => act(c.id, "paste", ta.value), true),
          c.status === "quiet" && c.channel?.type !== "manual" ? btn("Check again", () => act(c.id, "check")) : null,
          c.channel?.type === "tab" ? btn("Open chat", () => act(c.id, "open-tab")) : null, btn("Stop", () => act(c.id, "stop"))));
    } else if (c.status === "drafting" || c.status === "sending") {
      node.append(el("p", { className: "gp-neg-note", textContent: c.status === "drafting" ? "Writing the next message and checking it…" : "Sending…" }));
    } else if (c.outcome) {
      node.append(el("p", { className: c.outcome.result === "agreed" ? "gp-neg-accept" : "gp-neg-note", textContent: c.outcome.summary }),
        el("div", { className: "gp-neg-btns" }, btn("Open log", () => act(c.id, "log")), btn("Dismiss", () => act(c.id, "dismiss"))));
    }
    if (c.error) node.append(el("p", { className: "gp-neg-err", textContent: c.error }));
    return node;
  }

  function render() {
    const keep = new Set();
    let prev = null;
    for (const c of state.list) {
      keep.add(c.id);
      const sig = JSON.stringify([c, c.status === "setup" ? state.choices : null]);
      let node = box.querySelector(`#neg-${CSS.escape(c.id)}`);
      // Don't redraw a card you're typing in unless what it shows changed.
      if (!node || sigs.get(c.id) !== sig) {
        const typing = node?.contains(document.activeElement) && sigs.get(c.id)?.includes(`"status":"${c.status}"`) && c.status === "setup";
        if (!typing) {
          // A draft you're editing keeps your text through a redraw of the same card.
          const was = node?.querySelector("textarea.gp-neg-draft");
          const keepText = was && document.activeElement === was && c.status === "review" ? was.value : null;
          const fresh = card(c); node ? node.replaceWith(fresh) : box.append(fresh); node = fresh; sigs.set(c.id, sig);
          const ta = keepText != null && fresh.querySelector("textarea.gp-neg-draft");
          if (ta && ta.value !== keepText) { ta.value = keepText; fresh.querySelector(".gp-neg-approve").disabled = false; ta.focus(); }
        }
      }
      if (prev ? prev.nextSibling !== node : box.firstChild !== node) prev ? prev.after(node) : box.prepend(node);
      prev = node;
    }
    for (const n of [...box.children]) if (!keep.has(n.dataset.id)) { sigs.delete(n.dataset.id); n.remove(); }
  }

  ipc.on("negotiator:state", (st) => { state = st ?? { list: [] }; render(); });
  ipc.on("negotiator:result", (r) => {
    if (r?.ok !== false || !r.error) return;
    const node = box.querySelector(`#neg-${CSS.escape(r.id)}`);
    if (!node) return;
    node.querySelector(".gp-neg-err.tmp")?.remove();
    node.append(el("p", { className: "gp-neg-err tmp", textContent: r.error }));
  });
  ipc.on("negotiator:focus", (id) => { const n = box.querySelector(`#neg-${CSS.escape(id)}`); n?.scrollIntoView({ block: "nearest" }); n?.querySelector("textarea, input")?.focus(); });
  ipc.send("negotiator:get");
})();
