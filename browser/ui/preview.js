// The tab preview card (see electron/preview.js): title, host and a thumbnail,
// or the favicon/letter when the tab couldn't be captured.
const MARK = '<path class="gp-mark-body" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"></path><path class="gp-mark-eyes" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"></path>';
const $ = (s) => document.querySelector(s);
const card = $("#card");
let current = null;
let up = false; // the card is there, or on its way in

const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return ""; } };

function mark() {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", "gp-mark");
  s.setAttribute("viewBox", "0 0 32 32");
  s.innerHTML = MARK;
  return s;
}

function letter(url) {
  return Object.assign(document.createElement("span"), { className: "pv-letter", textContent: (hostOf(url)[0] || "·").toUpperCase() });
}

function icon(d) {
  if (d.newTab) return mark();
  if (!d.favicon) return letter(d.url);
  const img = Object.assign(document.createElement("img"), { src: d.favicon, alt: "" });
  img.onerror = () => img.replaceWith(letter(d.url));
  return img;
}

function setThumb(thumb) {
  const shot = $("#shot");
  if (thumb) shot.replaceChildren(Object.assign(document.createElement("img"), { src: thumb, alt: "" }));
  else shot.replaceChildren(Object.assign(document.createElement("div"), { className: "pv-ph" }, {}));
  if (!thumb) shot.firstChild.append(icon(current));
}

window.overlay.on("preview:card", (d) => {
  if (!d) { // back into its tab; main hides the view once that is over (electron/preview.js)
    card.classList.remove("is-next");
    if (up) window.GpOverlay.shut(card);
    up = false;
    current = null;
    return;
  }
  const same = up && current?.id === d.id, next = up && !same;
  current = d;
  window.applyLook(d.look);
  $("#fav").replaceChildren(icon(d));
  $("#title").textContent = d.newTab ? "New tab" : d.title;
  $("#host").textContent = d.newTab ? "Ghost-Prime" : hostOf(d.url) || d.url;
  setThumb(d.thumb);
  card.hidden = false;
  up = true;
  // Out of the tab: above the card, or left of it when the tabs are a list at the side.
  if (!same && !next) window.GpOverlay.open(card, { from: d.side === "right" ? { x: -6, y: 28 } : { x: 70, y: -4 } });
  card.classList.remove("is-next");
  if (next) { void card.offsetWidth; card.classList.add("is-next"); }
});

window.overlay.on("preview:thumb", ({ id, thumb }) => {
  if (current?.id === id) setThumb(thumb);
});
