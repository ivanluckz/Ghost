// Drag a tab from the tab strip onto the ghost buddy (electron/ghost-drop.js): makes the strip's tabs
// draggable and says when such a drag starts and ends, so the ghost lights up and believes the drop is
// that tab. It hooks in from outside (app.js's tabEls / tabList, a MutationObserver on the strip).
(() => {
  const ipc = window.api;
  const strip = document.getElementById("tabs");
  if (!ipc || !strip || typeof tabEls === "undefined") return;
  const style = document.createElement("style");
  style.textContent = ".gp-tab[draggable=true] { -webkit-app-region: no-drag; } .gp-tab.is-ghost-drag { opacity: .55; background: var(--lg-tile-hot); }";
  document.head.append(style);
  const idOf = (node) => { for (const [id, n] of tabEls) if (n === node) return id; return null; };
  const arm = () => { for (const n of strip.querySelectorAll(".gp-tab:not([draggable])")) n.draggable = true; };
  new MutationObserver(arm).observe(strip, { childList: true });
  arm();
  let dragging = null;
  strip.addEventListener("dragstart", (e) => {
    const node = e.target instanceof Element ? e.target.closest(".gp-tab") : null;
    const id = node && idOf(node);
    const t = id && tabList.find((x) => x.id === id);
    if (!t || !e.dataTransfer) return;
    dragging = id;
    node.classList.add("is-ghost-drag");
    e.dataTransfer.effectAllowed = "copyLink";
    if (/^https?:/i.test(t.url ?? "")) { e.dataTransfer.setData("text/uri-list", t.url); e.dataTransfer.setData("text/plain", t.url); }
    e.dataTransfer.setData("application/x-ghost-tab", String(id));
    ipc.send("ghostdrop:tab", { phase: "start", id });
  });
  // A tab dropped back on the browser's own UI does nothing (it must not navigate the UI to the tab's address).
  document.addEventListener("dragover", (e) => { if (dragging) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = "none"; } });
  document.addEventListener("drop", (e) => { if (dragging) e.preventDefault(); });
  strip.addEventListener("dragend", (e) => {
    e.target?.closest?.(".gp-tab")?.classList.remove("is-ghost-drag");
    if (dragging) ipc.send("ghostdrop:tab", { phase: "end", id: dragging });
    dragging = null;
  });
})();
