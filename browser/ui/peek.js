// Link peek's frame (see electron/peek.js): the backdrop, the card's header and the AI summary
// strip. The page itself is a separate view laid over the card, below the height reported here.
const $ = (s) => document.querySelector(s);
const ipc = window.overlay;
const card = $("#card"), sum = $("#sum");
let summaryOpen = true, gone = 0;

const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; } };
const reportInset = () => {
  const h = $("#top").offsetHeight; // (as laid out: the card may be halfway through its opening)
  card.style.setProperty("--pk-inset", `${h}px`);
  ipc.send("peek:inset", h);
};
new ResizeObserver(reportInset).observe($("#top"));

function state(d) {
  window.applyLook(d.look);
  const c = d.card;
  Object.assign(card.style, { left: `${c.x}px`, top: `${c.y}px`, width: `${c.width}px`, height: `${c.height}px` });
  $("#title").textContent = d.loading && !d.title ? "Loading…" : d.title;
  $("#host").textContent = hostOf(d.url) || d.url;
}

ipc.on("peek:open", (d) => {
  state(d);
  clearTimeout(gone);
  card.hidden = false;
  // Out of the link (d.from: where the pointer is); the page joins once the glass is there (electron/peek.js).
  window.GpOverlay.open(card, { from: d.from ?? { x: d.card.x + d.card.width / 2, y: d.card.y } });
  document.body.classList.add("is-open");
  reportInset();
});
ipc.on("peek:state", state);
// Back to where it came from; main hides this view right after. now: its page has become a tab, so just go.
ipc.on("peek:close", ({ now } = {}) => {
  const away = () => { card.hidden = true; sum.hidden = true; };
  document.body.classList.remove("is-open");
  if (now) return away();
  window.GpOverlay.shut(card);
  gone = setTimeout(away, 180);
});
// state: "none" (no AI, or it failed: no strip) | "wait" | "done" with text.
ipc.on("peek:summary", ({ state: s, text } = {}) => {
  sum.hidden = s === "none";
  sum.classList.toggle("wait", s === "wait");
  sum.classList.toggle("closed", !summaryOpen);
  $("#sum-text").textContent = s === "done" ? text : "Summarizing…";
  reportInset();
});

$("#sum-toggle").addEventListener("click", () => {
  summaryOpen = !summaryOpen;
  sum.classList.toggle("closed", !summaryOpen);
  $("#sum-toggle").setAttribute("aria-expanded", String(summaryOpen));
  reportInset();
});
$("#backdrop").addEventListener("click", () => ipc.send("peek:close"));
$("#x").addEventListener("click", () => ipc.send("peek:close"));
$("#tab").addEventListener("click", () => ipc.send("peek:promote", "tab"));
$("#split").addEventListener("click", () => ipc.send("peek:promote", "split"));
addEventListener("keydown", (e) => {
  if (e.key === "Escape") ipc.send("peek:close");
  else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) ipc.send("peek:promote", "tab");
});
