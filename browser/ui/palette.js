// The command palette's page (see electron/palette.js). Main does the matching;
// this draws the rows and owns the keyboard while the palette is open.
const ICONS = {
  tab: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"></rect><path d="M3.5 9.5h17M13 5.5v4"></path>',
  history: '<circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2"></path>',
  bookmark: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"></path>',
  search: '<circle cx="11" cy="11" r="6.5"></circle><path d="M20 20l-4.3-4.3"></path>',
  command: '<path d="M13 3.5L5.5 13.5H12l-1 7 7.5-10H12z"></path>',
  plus: '<path d="M12 5v14M5 12h14"></path>',
  reopen: '<path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3"></path><path d="M4.5 4.5v4h4"></path>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"></path>',
  key: '<circle cx="8" cy="15" r="4"></circle><path d="M10.9 12.1L19.5 3.5M16 7l2.5 2.5M13.8 9.2l1.8 1.8"></path>',
  moon: '<path d="M19.5 14.5A8 8 0 0 1 9.5 4.5a8 8 0 1 0 10 10z"></path>',
  sun: '<circle cx="12" cy="12" r="4"></circle><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"></path>',
  vtabs: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"></rect><path d="M9.5 4.5v15M5.8 8.5h1.8M5.8 11.5h1.8"></path>',
  split: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"></rect><path d="M12 4.5v15"></path>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12.5h8L17 7"></path>',
  shield: '<path d="M12 3.5l7 2.6v5.4c0 4.4-3 7.9-7 9-4-1.1-7-4.6-7-9V6.1z"></path><path d="M9 12l2 2 4-4"></path>',
  find: '<circle cx="11" cy="11" r="6.5"></circle><path d="M20 20l-4.3-4.3M8.5 11h5"></path>',
  camera: '<path d="M4 8.5h3l1.5-2h7L17 8.5h3v10H4z"></path><circle cx="12" cy="13.5" r="3.2"></circle>',
  print: '<path d="M7 9V4h10v5M7 17H4.5V9h15v8H17M7 14h10v6H7z"></path>',
  zoom: '<circle cx="11" cy="11" r="6.5"></circle><path d="M20 20l-4.3-4.3M8.5 11h5M11 8.5v5"></path>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"></path>',
  code: '<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5"></path>',
  brain: '<path d="M12 5a3 3 0 0 0-5.6 1.5A3 3 0 0 0 5 12a3 3 0 0 0 2 4.8A3 3 0 0 0 12 18zM12 5a3 3 0 0 1 5.6 1.5A3 3 0 0 1 19 12a3 3 0 0 1-2 4.8A3 3 0 0 1 12 18z"></path>',
  reload: '<path d="M20 12a8 8 0 1 1-2.34-5.66"></path><path d="M20 4v5h-5"></path>',
  record: '<circle cx="12" cy="12" r="8"></circle><circle cx="12" cy="12" r="3.5" fill="currentColor" stroke="none"></circle>',
  skill: '<path d="M7 4.5h10M7 9.5h10M7 14.5h6"></path><path d="M15 15.5l2 2 3.5-3.5"></path><path d="M4 4.5h.01M4 9.5h.01M4 14.5h.01"></path>',
  tabs: '<rect x="3.5" y="7.5" width="13" height="12" rx="2"></rect><path d="M7.5 4.5h11a2 2 0 0 1 2 2v9"></path>',
  clock: '<circle cx="12" cy="12" r="8"></circle><path d="M12 7.5V12l3 2"></path>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"></path><circle cx="12" cy="12" r="3"></circle>',
  note: '<path d="M5 4.5h10l4 4v11H5z"></path><path d="M15 4.5v4h4M8.5 12.5h7M8.5 16h5"></path>',
};
const MARK = '<path class="gp-mark-body" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"></path><path class="gp-mark-eyes" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"></path>';
const KIND_LABEL = { tab: "Tab", history: "History", bookmark: "Bookmark", command: "Command", search: "Google", ask: "Ghost-Prime" };

const $ = (s) => document.querySelector(s);
const input = $("#q");
const list = $("#list");
const pal = $("#pal");
let items = [];
let rows = []; // one element per item
let sel = 0;
let query = "";
let lastPt = null; // Chromium sends mousemove when rows change under a still pointer

const svg = (cls, viewBox, inner) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", cls);
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = inner;
  return s;
};

// Bold every query word inside the text.
function highlighted(text, cls) {
  const span = document.createElement("span");
  span.className = cls;
  const words = query.toLowerCase().split(/\s+/).filter((w) => w.length > 0);
  const marks = new Array(text.length).fill(false);
  const lower = text.toLowerCase();
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i >= 0) { marks.fill(true, i, i + w.length); i = lower.indexOf(w, i + w.length); }
  }
  let i = 0;
  while (i < text.length) {
    let j = i;
    while (j < text.length && marks[j] === marks[i]) j++;
    const part = text.slice(i, j);
    span.append(marks[i] ? Object.assign(document.createElement("b"), { textContent: part }) : part);
    i = j;
  }
  return span;
}

function iconFor(it) {
  const tile = document.createElement("span");
  tile.className = "pal-ic";
  if (it.kind === "ask") { tile.append(svg("gp-mark", "0 0 32 32", MARK)); return tile; }
  if (it.favicon && (it.kind === "tab" || it.kind === "history" || it.kind === "bookmark")) {
    const img = Object.assign(document.createElement("img"), { src: it.favicon, alt: "" });
    img.onerror = () => img.replaceWith(svg("gp-i", "0 0 24 24", ICONS[it.kind]));
    tile.append(img);
    return tile;
  }
  tile.append(svg("gp-i", "0 0 24 24", ICONS[it.icon] ?? ICONS[it.kind] ?? ICONS.command));
  return tile;
}

// A shortcut as one key cap per key ("Ctrl+Shift+T" → Ctrl Shift T; "Ctrl+=" keeps its "=").
function keyCaps(keys) {
  const wrap = document.createElement("span");
  wrap.className = "pal-keys";
  for (const k of String(keys).split(/\+(?=.)/)) wrap.append(Object.assign(document.createElement("kbd"), { textContent: k === "Del" ? "Delete" : k }));
  return wrap;
}

function render() {
  const all = [];
  let section = null;
  rows = items.map((it, i) => {
    // The empty palette comes in sections (Recent, Open tabs, then each group); headers aren't options.
    if (it.section && it.section !== section) {
      section = it.section;
      all.push(Object.assign(document.createElement("div"), { className: "pal-head", textContent: section, role: "presentation" }));
    }
    const row = rowFor(it, i);
    all.push(row);
    return row;
  });
  list.replaceChildren(...all);
  if (!items.length) list.append(Object.assign(document.createElement("div"), { className: "pal-empty", textContent: "No matches" }));
  if (items.length) mark(sel, true);
  settle();
}

// The chosen row: only these few things change, and the bright piece under it glides there by itself
// (.ov-list in ui/overlay-glass.css).
function mark(i, on) {
  const it = items[i], row = rows[i];
  row.classList.toggle("sel", on);
  row.setAttribute("aria-selected", String(on));
  // Under a group's header "Command" says nothing new, so only the selected row names its action.
  const kind = it.section && it.kind === "command" ? "" : KIND_LABEL[it.kind];
  row.querySelector(".pal-kind").textContent = on ? (it.hint ?? KIND_LABEL[it.kind]) : kind;
}

function choose(i) {
  if (i === sel || !rows[i]) return;
  list.classList.toggle("goes-up", i < sel); // the edge that points where it goes leaves first
  mark(sel, false);
  sel = i;
  mark(sel, true);
  settle();
}

function settle() {
  input.setAttribute("aria-activedescendant", items.length ? `opt${sel}` : "");
  if (sel === 0) list.scrollTop = 0; // keeps the first section's header in view
  else rows[sel]?.scrollIntoView({ block: "nearest" });
}

function rowFor(it, i) {
  const row = document.createElement("div");
  row.className = `pal-row k-${it.kind}`;
  row.id = `opt${i}`;
  row.setAttribute("role", "option");
  row.setAttribute("aria-selected", "false");
  const txt = document.createElement("span");
  txt.className = "pal-txt";
  txt.append(highlighted(String(it.title ?? ""), "pal-title"));
  if (it.sub) txt.append(highlighted(String(it.sub), "pal-sub"));
  const right = document.createElement("span");
  right.className = "pal-right";
  // Search results are ranked across groups, so a command says which group it's from.
  if (!it.section && it.kind === "command" && it.group) right.append(Object.assign(document.createElement("span"), { className: "pal-tag", textContent: it.group }));
  if (it.keys) right.append(keyCaps(it.keys));
  right.append(Object.assign(document.createElement("span"), { className: "pal-kind", textContent: it.section && it.kind === "command" ? "" : KIND_LABEL[it.kind] }));
  row.append(iconFor(it), txt, right);
  row.addEventListener("mousedown", (e) => { e.preventDefault(); pick(i); });
  // Only real pointer movement selects, so typing never fights a resting mouse.
  row.addEventListener("mousemove", (e) => {
    const moved = lastPt && (e.screenX !== lastPt.x || e.screenY !== lastPt.y);
    lastPt = { x: e.screenX, y: e.screenY };
    if (moved) choose(i);
  });
  return row;
}

function pick(i) {
  const it = items[i];
  if (it) window.overlay.send("palette:pick", it.key);
}

function close() {
  window.overlay.send("palette:close");
}

const field = window.GpOverlay.field(input);
window.overlay.on("palette:open", (data) => {
  window.applyLook(data.look);
  field.open();
  query = "";
  early = false;
  lastPt = null;
  items = data.items;
  sel = 0;
  render();
  // Out of the address bar (data.from: its middle, in the window, which this page covers).
  window.GpOverlay.open(pal, { from: data.from, list });
  document.body.classList.add("is-open");
  input.focus();
  if (input.value) window.overlay.send("palette:query", input.value);
});

// main.js hides the view a moment after sending this, once the sheet has gone back into the bar.
window.overlay.on("palette:hide", () => {
  window.GpOverlay.shut(pal);
  field.shut();
  document.body.classList.remove("is-open");
});

window.overlay.on("palette:items", (data) => {
  if (data.q !== input.value) return; // an older answer; a newer one is on its way
  const was = window.GpOverlay.height(pal);
  query = data.q.trim();
  items = data.items;
  sel = 0;
  render();
  window.GpOverlay.flow(pal, was, { list, foot: $("#foot") });
  if (early) { early = false; pick(0); }
});

let early = false; // Enter was pressed before the answer to what is typed had come: it means that answer, not the old list
input.addEventListener("input", () => { early = false; window.overlay.send("palette:query", input.value); });
input.addEventListener("keydown", (e) => {
  const n = items.length;
  if (e.key === "ArrowDown" || (e.key === "Tab" && !e.shiftKey)) {
    e.preventDefault();
    if (n) choose((sel + 1) % n);
  } else if (e.key === "ArrowUp" || (e.key === "Tab" && e.shiftKey)) {
    e.preventDefault();
    if (n) choose((sel - 1 + n) % n);
  } else if (e.key === "PageDown" || e.key === "PageUp") {
    e.preventDefault();
    if (n) choose(Math.max(0, Math.min(n - 1, sel + (e.key === "PageDown" ? 6 : -6))));
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (query === input.value.trim()) pick(sel); else early = true;
  } else if (e.key === "Escape") {
    e.preventDefault();
    close();
  }
});
$("#dim").addEventListener("mousedown", close);
// Clicks on the card's chrome keep the focus in the search box.
pal.addEventListener("mousedown", (e) => { if (e.target !== input) e.preventDefault(); });
