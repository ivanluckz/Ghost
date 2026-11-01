// Habit autopilot in the expanded island (electron/habits.js islandState): the one-time offer
// "You do this every Monday: want Ghost-Prime to do it?", a preview of the inferred steps, and
// Review steps (ghost://habits?review=…, where they're editable) · Not now · Never suggest this.
// Runs beside island-panel.js.
(() => {
  const ov = window.overlay;
  const box = document.getElementById("habit");
  if (!box) return;
  const act = (action, arg) => ov.send("island:act", { action, arg });
  const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids.filter((k) => k != null && k !== false)); return e; };
  const chip = (text, onclick, extra = {}) => el("button", { className: "ip-chip", type: "button", textContent: text, onclick, ...extra });
  let sig = "";
  function render(h) {
    const s = JSON.stringify(h ?? null);
    if (s === sig) return;
    sig = s;
    box.hidden = !h;
    if (!h) { box.replaceChildren(); window.ipSize?.(); return; }
    box.replaceChildren(
      el("div", { className: "ip-meet-head" }, el("p", { className: "ip-head", textContent: h.line })),
      el("p", { className: "ip-meet-sub", textContent: `${h.when} · ${Math.round(h.confidence * 100)}% sure` }),
      el("ol", { className: "ip-habit-steps", style: "margin:6px 0 0 18px;padding:0;font-size:12px;line-height:1.5;color:var(--gp-text-2)" },
        ...h.steps.map((t) => el("li", { textContent: t }))),
      el("div", { className: "ip-meet-btns" },
        chip("Review steps", () => act("habit-review", h.id), { id: "habit-review", className: "ip-chip ip-meet-go" }),
        chip("Not now", () => act("habit-later", h.id), { id: "habit-later" }),
        chip("Never suggest this", () => act("habit-never", h.id), { id: "habit-never" })));
    window.ipSize?.();
  }
  ov.on("island:state", (s) => { render(s?.habits); if (s?.habits) document.getElementById("quiet").hidden = true; });
})();
