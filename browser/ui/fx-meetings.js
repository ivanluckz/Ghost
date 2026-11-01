// The red "Notes on" light on the island pill while meeting notes listen to a tab (electron/meetings.js
// sends it in "island:activity" as notes: { app, since }). It stays whatever the pill shows; a click
// opens the island, where Stop is. The tab gets its own light from ui/app.js (is-notes).
(() => {
  const island = document.getElementById("island");
  if (!island) return;
  const chip = Object.assign(document.createElement("button"), { id: "isl-notes", className: "gp-isl-notes", type: "button", hidden: true,
    title: "Ghost-Prime is taking notes on this call. Click to stop or see the transcript." });
  chip.innerHTML = '<i aria-hidden="true"></i><span>Notes on</span>';
  chip.onclick = (e) => { e.stopPropagation(); document.getElementById("isl-text")?.click(); };
  island.insertBefore(chip, document.getElementById("isl-text"));
  window.api.on("island:activity", (a) => {
    const on = !!a?.notes;
    chip.hidden = !on;
    island.classList.toggle("is-notes", on);
    if (on) chip.setAttribute("aria-label", `Notes on: Ghost-Prime is taking notes on this ${a.notes.app} call`);
  });
})();
