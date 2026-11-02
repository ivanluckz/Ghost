// Renders the address bar's suggestion dropdown (see electron/suggest.js).
const ICONS = {
  search: '<circle cx="11" cy="11" r="6.5"></circle><path d="M20 20l-4.3-4.3"></path>',
  url: '<circle cx="12" cy="12" r="8.5"></circle><path d="M3.5 12h17M12 3.5c2.4 2.6 3.6 5.4 3.6 8.5s-1.2 5.9-3.6 8.5c-2.4-2.6-3.6-5.4-3.6-8.5s1.2-5.9 3.6-8.5z"></path>',
  history: '<circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2"></path>',
  bookmark: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"></path>',
  tab: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"></rect><path d="M3.5 9.5h17M13 5.5v4"></path>',
};
const list = document.getElementById("list");
let items = [];
let typed = "";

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
  list.replaceChildren(...items.map((it, i) => {
    const row = document.createElement("div");
    row.className = `row ${it.kind}${i === selected ? " sel" : ""}`;
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(i === selected));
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
    row.addEventListener("mouseenter", () => render(i));
    return row;
  }));
}

window.api.on("suggest:items", (data) => {
  items = data.items;
  typed = data.typed ?? "";
  document.body.classList.toggle("theme-day", data.theme === "day");
  // Accent classes match ui/fx-accent.css; hiding the popup sends no accent, so keep the last one.
  if (data.accent) {
    const b = document.body;
    for (const c of [...b.classList]) if (c.startsWith("accent-")) b.classList.remove(c);
    if (data.accent !== "crimson") b.classList.add(`accent-${data.accent}`);
    // A colour from the wallpaper ("custom"): its --gpa-* tokens (ui/accent-palette.js).
    for (const k of [...b.style]) if (k.startsWith("--gpa-")) b.style.removeProperty(k);
    for (const [k, v] of Object.entries(data.accentVars ?? {})) if (k.startsWith("--gpa-")) b.style.setProperty(k, v);
    b.classList.toggle("gp-rm", !!data.reduced || matchMedia("(prefers-reduced-motion: reduce)").matches);
    // Glass style: soap-bubble films on the list (ui/gp-bubble.js, loaded on first use).
    b.classList.toggle("glass-bubble", data.glass !== "liquid");
    if (data.glass !== "liquid" && !document.querySelector("script[data-gp-bubble]")) {
      const s = document.createElement("script");
      s.src = "gp-bubble.js";
      s.dataset.gpBubble = "";
      document.head.append(s);
    }
  }
  render(data.selected);
});
window.api.on("suggest:select", (i) => render(i));
