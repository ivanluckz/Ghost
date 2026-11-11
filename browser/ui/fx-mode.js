// The agent's mode, PLAN / AUTO / FULL (electron/agent-mode.js), like the PC app's.
// A "Mode" row in the composer's options popover (click cycles it), Shift+Tab in the composer cycles
// it too, and a tag in the composer row while it isn't AUTO (click it to go back to AUTO).
// Uses app.js's globals: $, el, ipc, prompt.
(() => {
  const ORDER = ["plan", "auto", "full"];
  const NAME = { plan: "Plan", auto: "Auto", full: "Full" };
  const TITLE = {
    plan: "Plan: only looks and answers with a plan. Nothing is clicked, typed, sent or saved.",
    auto: "Auto: asks you before risky steps (buying, sending, posting, deleting).",
    full: "Full: does risky steps without asking. Saved logins, memory and anything a web page asked for still ask.",
  };
  let mode = "auto";

  const svg = (d) => {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    s.setAttribute("class", "gp-i"); s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true");
    for (const p of d) { const e = document.createElementNS("http://www.w3.org/2000/svg", "path"); e.setAttribute("d", p); s.append(e); }
    return s;
  };
  const row = el("button", { id: "mode-toggle", className: "gp-ctx gp-opt gp-mode-row", type: "button" },
    svg(["M12 3.5l7 3v5.5c0 4.2-3 7.4-7 8.5-4-1.1-7-4.3-7-8.5V6.5z", "M9 12l2 2 4-4"]),
    el("span", { className: "gp-opt-l", textContent: "Mode" }), el("span", { className: "gp-opt-v gp-mode-v" }), el("kbd", { className: "gp-opt-k", textContent: "Shift+Tab" }));
  $("#model")?.before(row);
  const tag = el("button", { id: "tag-mode", className: "gp-ctag is-clear gp-mode-tag", type: "button", hidden: true });
  $("#composer-tags")?.prepend(tag);

  function render() {
    row.querySelector(".gp-mode-v").textContent = NAME[mode];
    row.dataset.mode = mode;
    row.title = `${TITLE[mode]} Click or press Shift+Tab to switch.`;
    tag.textContent = NAME[mode].toUpperCase();
    tag.dataset.mode = mode;
    tag.title = `${TITLE[mode]} Click to go back to Auto.`;
    tag.hidden = mode === "auto";
    document.body.dataset.agentMode = mode;
  }
  const set = (m) => { if (!ORDER.includes(m)) return; mode = m; render(); ipc.send("agent-mode:set", m); };
  const next = () => set(ORDER[(ORDER.indexOf(mode) + 1) % ORDER.length]);

  row.onclick = next;
  tag.onclick = () => { set("auto"); prompt.focus(); };
  prompt.addEventListener("keydown", (e) => {
    if (e.key === "Tab" && e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) { e.preventDefault(); next(); }
  });
  ipc.invoke("agent-mode:get").then((m) => { if (ORDER.includes(m)) { mode = m; render(); } }).catch(() => {});
  ipc.on("agent:mode", (m) => { if (ORDER.includes(m)) { mode = m; render(); } }); // changed in Settings or another window
  render();
})();
