// Shadow agent's chip (electron/shadow.js): a small offer beside the island ("I can fill this
// form", "Cheaper on your other tab: €12 less"…) and a soft glow on the island while it shows.
// Tap → "shadow:tap" (a task with the normal approvals); × → "shadow:dismiss". It hooks in from
// outside: it adds its own element to the title bar and never changes fx-island.js's state.
(() => {
  const ipc = window.api;
  const header = document.querySelector("header.gp-tabs");
  if (!ipc || !header) return;
  const island = document.getElementById("island");
  const css = document.createElement("link");
  css.rel = "stylesheet";
  css.href = "fx-shadow.css";
  document.head.append(css);

  const chip = document.createElement("div");
  chip.id = "shadow-chip";
  chip.className = "gp-shadow-chip is-center";
  chip.hidden = true;
  chip.setAttribute("role", "status");
  chip.innerHTML = `<button class="gp-shadow-go" type="button"><i class="gp-shadow-dot" aria-hidden="true"></i><span class="gp-shadow-text"></span></button>`
    + `<button class="gp-shadow-x" type="button" aria-label="Not now" title="Not now"><svg class="gp-i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 7.5l9 9M16.5 7.5l-9 9"></path></svg></button>`;
  header.insertBefore(chip, header.querySelector(".gp-winctl"));
  const text = chip.querySelector(".gp-shadow-text");
  let cur = null;

  // Beside the island when it shows, else in the middle of the title bar where it would be.
  function place() {
    if (chip.hidden) return;
    const on = island && !island.hidden;
    chip.classList.toggle("is-center", !on);
    if (on) {
      const h = header.getBoundingClientRect(), r = island.getBoundingClientRect();
      chip.style.left = `${Math.round(r.right - h.left + 8)}px`;
    } else chip.style.left = "";
  }
  if (island) {
    new MutationObserver(place).observe(island, { attributes: true, attributeFilter: ["hidden", "class"] });
    island.addEventListener("transitionend", place);
    if (window.ResizeObserver) new ResizeObserver(place).observe(island);
  }
  addEventListener("resize", place);

  function show(c) {
    cur = c;
    chip.hidden = !c;
    document.body.classList.toggle("has-shadow-chip", !!c);
    island?.classList.toggle("has-shadow", !!c);
    if (!c) return;
    text.textContent = c.text;
    chip.dataset.detector = c.detector;
    chip.querySelector(".gp-shadow-go").title = c.sub ? `${c.text} · ${c.sub}` : c.text;
    chip.classList.remove("is-new");
    void chip.offsetWidth;
    chip.classList.add("is-new");
    place();
  }
  chip.querySelector(".gp-shadow-go").onclick = () => { if (cur) { ipc.send("shadow:tap", { id: cur.id }); show(null); } };
  chip.querySelector(".gp-shadow-x").onclick = () => { if (cur) { ipc.send("shadow:dismiss", { id: cur.id }); show(null); } };
  ipc.on("shadow:chip", show);
})();
