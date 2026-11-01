// A drafted ghost trick in the sidebar (electron/tricks.js "tricks:draft"): its name, trigger
// phrases and steps, with Save, Edit on ghost://tricks and Cancel. Uses app.js's globals: $, el, ipc, add.
(() => {
  if (!$("#log")) return;
  document.head.append(el("style", { textContent: `
    .gp-trick { margin: 6px 12px; padding: 12px; border-radius: 14px; background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 12.5px/1.45 var(--gp-ui); color: var(--gp-text-1); }
    .gp-trick-head { display: flex; gap: 8px; align-items: baseline; margin-bottom: 6px; } .gp-trick-head b { font-size: 13px; }
    .gp-trick-head span { color: var(--gp-text-3); font-size: 11px; }
    .gp-trick label { display: flex; flex-direction: column; gap: 2px; font-size: 11px; color: var(--gp-text-2); margin: 4px 0; }
    .gp-trick input { box-sizing: border-box; width: 100%; height: 28px; padding: 0 8px; border: 0; border-radius: 8px; color: var(--gp-text-1); background: var(--gp-hover); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 12.5px var(--gp-ui); outline: 0; }
    .gp-trick ol { margin: 6px 0; padding-left: 20px; } .gp-trick li { margin: 2px 0; }
    .gp-trick-btns { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
    .gp-trick-note { color: var(--gp-text-3); font-size: 11px; margin: 4px 0 0; } .gp-trick-err { color: var(--gp-danger); font-size: 11.5px; margin: 4px 0 0; white-space: pre-line; }
    .gp-trick.is-saved { box-shadow: inset 0 0 0 1px var(--gp-line-accent); } .gp-trick.is-saved .gp-trick-btns { display: none; }` }));
  const cards = new Map();
  const btn = (text, onclick, primary = false) => el("button", { type: "button", className: `gp-btn ${primary ? "gp-btn-primary" : "gp-btn-glass"} sm`, textContent: text, onclick });

  ipc.on("tricks:draft", (d) => {
    const name = el("input", { name: "name", value: d.name ?? "", maxLength: 40 });
    const phrases = el("input", { name: "phrases", value: (d.phrases ?? []).join(", "), placeholder: "grind mode" });
    const err = el("p", { className: "gp-trick-err", role: "alert" });
    const card = el("div", { className: "gp-trick", id: `trick-${d.id}` },
      el("div", { className: "gp-trick-head" }, el("b", { textContent: "New trick" }), el("span", { textContent: d.via === "ai" ? "drafted by the AI" : d.via === "rewind" ? "from your last run" : "from your words" })),
      el("label", {}, "Name", name), el("label", {}, "Say (comma-separated)", phrases),
      el("ol", { className: "gp-trick-steps" }, ...(d.steps ?? []).map((s) => el("li", { textContent: s.text }))),
      d.dropped?.length ? el("p", { className: "gp-trick-note", textContent: `Left out: ${d.dropped.join("; ")}` }) : null,
      err,
      el("div", { className: "gp-trick-btns" },
        btn("Save", () => { err.textContent = ""; ipc.send("tricks:save", { id: d.id, name: name.value, phrases: phrases.value }); }, true),
        btn("Edit on ghost://tricks", () => ipc.send("tricks:edit", d.id)),
        btn("Cancel", () => { ipc.send("tricks:dismiss", d.id); card.remove(); })));
    cards.set(d.id, card);
    add(card);
  });
  ipc.on("tricks:saved", (r) => {
    const card = cards.get(r.id);
    if (!card) return;
    if (r.ok) { card.classList.add("is-saved"); card.querySelector(".gp-trick-head b").textContent = `Saved: ${r.name}`; card.querySelectorAll("input").forEach((i) => { i.disabled = true; }); }
    else card.querySelector(".gp-trick-err").textContent = (r.errors ?? ["Couldn't save it."]).join("\n");
  });
})();
