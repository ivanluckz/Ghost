// Spaces: the switcher at the start of the tab strip (the bottom of vertical tabs), the
// current space's colour tinting the window, and a two-finger horizontal swipe on the tabs
// to go to the next or previous space. Main owns the spaces (electron/spaces.js) and
// only sends the current space's tabs. Hidden while there is just one space.
// Uses app.js's $, el, body and icon(): classic scripts share the global scope.
(() => {
  const ipc = window.api;
  let state = { list: [], current: "home" };
  const bar = el("div", { id: "spaces", className: "gp-spaces", role: "tablist", ariaLabel: "Spaces", hidden: true });
  const add = el("button", { className: "gp-space gp-space-add", type: "button", title: "New space", ariaLabel: "New space" }, icon("plus"));
  add.onclick = () => ipc.send("spaces:new");

  function place() {
    if (body.classList.contains("tabs-vertical")) $("#vtabs").append(bar);
    else $("#tabs").before(bar);
  }

  function render() {
    const { list, current } = state;
    bar.hidden = list.length < 2;
    bar.replaceChildren(...list.map((s, i) => {
      const on = s.id === current;
      const b = el("button", { className: `gp-space${on ? " is-on" : ""}`, type: "button", role: "tab", textContent: s.emoji,
        title: `${s.name}${i < 9 ? ` (Ctrl+Alt+${i + 1})` : ""} · ${s.tabs} tab${s.tabs === 1 ? "" : "s"}`, ariaLabel: s.name });
      b.dataset.id = s.id;
      b.setAttribute("aria-selected", String(on));
      if (s.color) b.style.setProperty("--sc", s.color);
      b.onclick = () => ipc.send("spaces:switch", s.id);
      b.oncontextmenu = (e) => { e.preventDefault(); ipc.send("spaces:menu", s.id); };
      return b;
    }), add);
    const cur = list.find((s) => s.id === current);
    body.dataset.space = current;
    body.classList.toggle("has-space-tint", !!cur?.color);
    if (cur?.color) body.style.setProperty("--gp-space", cur.color);
    else body.style.removeProperty("--gp-space");
  }

  ipc.on("spaces:state", (s) => { state = s; render(); });
  ipc.on("ui:tab-layout", place); // after app.js has moved the tab list
  place();

  // Two fingers sideways on the tabs: the next or previous space (once per swipe).
  let acc = 0, last = 0, idle = 0;
  const onWheel = (e) => {
    if (bar.hidden || e.ctrlKey || Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5) return;
    acc += e.deltaX;
    clearTimeout(idle);
    idle = setTimeout(() => { acc = 0; }, 220);
    if (Math.abs(acc) < 120 || Date.now() - last < 650) return;
    ipc.send("spaces:step", acc > 0 ? 1 : -1);
    acc = 0;
    last = Date.now();
  };
  for (const node of [$(".gp-tabs"), $("#vtabs")]) node?.addEventListener("wheel", onWheel, { passive: true });
})();
