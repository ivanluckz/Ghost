// The mini window's toolbar (see electron/mini-window.js): back, reload, the address, keep on
// top, "Open in Ghost-Prime" and close. The address shows the host until it's focused.
const $ = (s) => document.querySelector(s);
const ipc = window.overlay;
const addr = $("#addr");
let url = "";

const hostOf = (u) => { try { return new URL(u).host.replace(/^www\./, ""); } catch { return u; } };
const act = (action, value) => ipc.send("mini:act", { action, value });
const show = () => { if (document.activeElement !== addr) addr.value = url ? hostOf(url) : ""; };

ipc.on("mini:state", (d = {}) => {
  if (d.focusAddress) { addr.focus(); addr.select(); return; }
  window.applyLook(d.look);
  url = d.url;
  addr.title = d.title ? `${d.title}\n${url}` : url;
  document.body.classList.toggle("loading", !!d.loading);
  $("#back").disabled = !d.canBack;
  $("#pin").setAttribute("aria-pressed", String(!!d.pinned));
  show();
});

addr.addEventListener("focus", () => { addr.value = url; addr.select(); });
addr.addEventListener("blur", show);
addr.addEventListener("keydown", (e) => {
  if (e.key === "Enter") { act("go", addr.value); addr.blur(); }
  else if (e.key === "Escape") addr.blur();
});
for (const id of ["back", "reload", "pin", "promote", "close"]) $(`#${id}`).addEventListener("click", () => act(id));
addEventListener("keydown", (e) => {
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.key.toLowerCase() === "w") act("close");
  else if (ctrl && e.key.toLowerCase() === "l") { addr.focus(); }
});
