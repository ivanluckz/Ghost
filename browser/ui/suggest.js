// Renders the address bar's suggestion dropdown (see electron/suggest.js).
const ICONS = {
  search: '<circle cx="11" cy="11" r="6.5"></circle><path d="M20 20l-4.3-4.3"></path>',
  url: '<circle cx="12" cy="12" r="8.5"></circle><path d="M3.5 12h17M12 3.5c2.4 2.6 3.6 5.4 3.6 8.5s-1.2 5.9-3.6 8.5c-2.4-2.6-3.6-5.4-3.6-8.5s1.2-5.9 3.6-8.5z"></path>',
  history: '<circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2"></path>',
  bookmark: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"></path>',
  tab: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"></rect><path d="M3.5 9.5h17M13 5.5v4"></path>',
};
const list = document.getElementById("list");
const pop = document.getElementById("pop");
let items = [];
let rows = []; // one element per item
let sel = -1;
let typed = "";
let open = false;
let gone = 0;

// Bold the part of the title that matches what was typed.
function titleNode(text) {
  const span = document.createElement("span");
  span.className = "title";
  const i = typed ? text.toLowerCase().indexOf(typed.toLowerCase()) : -1;
  if (i < 0) span.textContent = text;
  else {
    const b = document.createElement("b");
    b.textContent = text.slice(i, i + typed.length);
    span.append(text.slice(0, i), b, text.slice(i + typed.length));
  }
  return span;
}

function render(selected) {
  rows = items.map((it, i) => {
    const row = document.createElement("div");
    row.className = `row ${it.kind}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", "false");
    const ic = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    ic.setAttribute("class", "gp-i");
    ic.setAttribute("viewBox", "0 0 24 24");
    ic.innerHTML = ICONS[it.kind] ?? ICONS.search;
    const txt = document.createElement("span");
    txt.className = "txt";
    txt.append(titleNode(it.title));
    if (it.sub) txt.append(Object.assign(document.createElement("span"), { className: "sub", textContent: it.sub }));
    row.append(ic, txt);
    // mousedown, not click: picking must win the race with the address bar's blur.
    row.addEventListener("mousedown", (e) => { e.preventDefault(); window.api.send("suggest:pick", i); });
    row.addEventListener("mouseenter", () => choose(i));
    return row;
  });
  list.replaceChildren(...rows);
  sel = -1;
  choose(selected ?? -1);
}

// Only the class moves; the bright piece under the chosen row glides after it (ui/overlay-glass.css).
function choose(i) {
  list.classList.toggle("goes-up", i < sel);
  for (const [at, on] of [[sel, false], [i, true]]) {
    rows[at]?.classList.toggle("sel", on);
    rows[at]?.setAttribute("aria-selected", String(on));
  }
  sel = i;
}

window.api.on("suggest:items", (data) => {
  clearTimeout(gone);
  if (!data.items.length) {
    // The list goes back into the address bar; its rows leave with it, so stale ones never flash when it reopens.
    items = [];
    if (open) window.GpOverlay.shut(pop);
    open = false;
    gone = setTimeout(() => render(-1), window.GpOverlay.still() ? 0 : 180);
    return;
  }
  const was = open ? window.GpOverlay.height(pop) : 0;
  items = data.items;
  typed = data.typed ?? "";
  if (data.look) window.applyLook(data.look);
  render(data.selected);
  if (open) window.GpOverlay.flow(pop, was, { list });
  else window.GpOverlay.open(pop, { list });
  open = true;
});
window.api.on("suggest:select", (i) => choose(i));
