// Drag to the ghost, the page side (electron/ghost-drop.js): a session preload for every frame that only
// says WHEN a drag is going on, so the ghost buddy can light up and take the drop. It never reads what's
// being dragged (the ghost's own window gets that from the drop itself) and never changes the page.
//   start  a drag began in this page: kind "link" | "image" | "text" | "other" (a hint for the ghost)
//   end    it ended (dropped anywhere, or cancelled)
//   external / over   a drag from another app (Explorer files) entered, and is still moving over the page
const { ipcRenderer } = require("electron");

if (/^(https?|file):/.test(location.protocol)) {
  let own = false, lastOver = 0;
  const send = (m) => { try { ipcRenderer.send("ghostdrop:page", m); } catch {} };
  addEventListener("dragstart", (e) => {
    own = true;
    const t = e.target instanceof Element ? e.target : e.target?.parentElement;
    const sel = String(getSelection?.() ?? "").trim();
    const kind = t?.closest?.("img, picture, svg") ? "image" : t?.closest?.("a[href]") ? "link" : sel ? "text" : "other";
    send({ phase: "start", kind });
  }, true);
  addEventListener("dragend", () => { own = false; send({ phase: "end" }); }, true);
  addEventListener("dragenter", (e) => {
    if (!own && [...(e.dataTransfer?.types ?? [])].includes("Files")) send({ phase: "external" });
  }, true);
  addEventListener("dragover", () => {
    const n = Date.now();
    if (n - lastOver > 300) { lastOver = n; send({ phase: "over" }); }
  }, true);
  addEventListener("drop", () => { if (!own) send({ phase: "end" }); }, true);
}
