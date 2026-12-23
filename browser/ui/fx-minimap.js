// Renders the Ghost mode mini-map (see electron/fx-minimap.js and ui/fx-agent.js).
const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"></path>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"></path>',
  globe: '<circle cx="12" cy="12" r="8.5"></circle><path d="M3.5 12h17M12 3.5c2.4 2.6 3.6 5.4 3.6 8.5s-1.2 5.9-3.6 8.5c-2.4-2.6-3.6-5.4-3.6-8.5s1.2-5.9 3.6-8.5z"></path>',
  pointer: '<path d="M6 4l12.5 6.6-5.4 1.4-2.2 5.6z"></path>',
  keys: '<rect x="3.5" y="6.5" width="17" height="11" rx="2.5"></rect><path d="M7 10h.01M10 10h.01M13 10h.01M16 10h.01M8 14h8"></path>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"></path><circle cx="12" cy="12" r="2.8"></circle>',
  scroll: '<path d="M12 4v16M8 8l4-4 4 4M8 16l4 4 4-4"></path>',
  clock: '<circle cx="12" cy="12" r="8.5"></circle><path d="M12 7.5V12l3 2"></path>',
  tabs: '<rect x="3.5" y="5.5" width="17" height="13" rx="2.5"></rect><path d="M3.5 9.5h17M13 5.5v4"></path>',
  brain: '<path d="M12 4.5v15M8.5 5a3 3 0 0 0-3 3 3 3 0 0 0-1 5.5A3 3 0 0 0 8.5 19H12M15.5 5a3 3 0 0 1 3 3 3 3 0 0 1 1 5.5 3 3 0 0 1-4 5.5H12"></path>',
  dot: '<circle cx="12" cy="12" r="3"></circle>',
  back: '<path d="M19 12H5M11 5l-7 7 7 7"></path>',
  code: '<path d="M8.5 7.5L4 12l4.5 4.5M15.5 7.5L20 12l-4.5 4.5"></path>',
};
const ICON_FOR = {
  navigate: "globe", history: "back", snapshot: "eye", screenshot: "eye", get_text: "eye",
  click: "pointer", hover: "pointer", drag: "pointer", type: "keys", press_key: "keys", select_option: "pointer", select_text: "pointer",
  scroll: "scroll", wait: "clock", tabs: "tabs", remember: "brain", forget: "brain", evaluate: "code",
  upload_file: "tabs", drop_file: "tabs", clipboard: "tabs", resize_image: "tabs", list_local_files: "tabs", use_saved_login: "keys",
};
const STATE = {
  working: "Working", thinking: "Thinking…", waiting: "Needs you · open to answer", paused: "Paused · you're driving",
  done: "Done", stopped: "Stopped", error: "Stopped early",
};

const $ = (id) => document.getElementById(id);
const svg = (name, cls = "gp-i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ICONS.dot}</svg>`;
const card = $("card");
let shownIds = "", up = false;

function render(d) {
  if (d.visible) {
    // d.look: the browser's accent and glass, when main sends them (electron/main.js); the theme comes from the window.
    window.applyLook({ glass: d.glass, ...d.look, theme: d.theme });
    document.body.classList.toggle("is-paused", d.state === "paused");
    document.body.classList.toggle("gp-rm", !!d.reduced);
  }
  // Out of the corner of the page it sits in, and back into it (main hides the view 260 ms after).
  if (d.visible !== up) {
    up = d.visible;
    if (up) window.GpOverlay.open(card, { from: { x: innerWidth, y: innerHeight } });
    else window.GpOverlay.shut(card);
  }
  if (!d.visible) return;
  const ended = ["done", "stopped", "error"].includes(d.state);
  card.classList.toggle("is-ended", ended);
  card.classList.toggle("is-waiting", d.state === "waiting");
  $("mark").setAttribute("class", `gp-mark is-${d.state === "thinking" ? "thinking" : d.state === "paused" ? "paused" : ended ? "idle" : "working"}`);
  const doing = d.steps.findLast((s) => s.state === "run");
  $("state").textContent = d.state === "working" && doing ? doing.label : STATE[d.state] ?? "";
  const count = `${d.total} step${d.total === 1 ? "" : "s"}${d.failed ? ` · ${d.failed} retried` : ""}`;
  $("count").textContent = d.total;
  $("count").title = count;

  const list = $("steps");
  // Only the step that has just begun comes in; the others are redrawn as they were.
  const ids = d.steps.map((s) => `${s.name}:${s.label}`).join("|");
  const rows = d.steps.length ? d.steps.map((s, i) => {
    const li = document.createElement("li");
    li.className = `${s.state}${i < d.steps.length - 3 && s.state !== "run" ? " old" : ""}`;
    li.innerHTML = `<span class="ic">${svg(ICON_FOR[s.name] ?? "dot")}</span><span class="t"></span><span class="st">${
      s.state === "run" ? '<i class="gp-spin"></i>' : svg(s.state === "fail" ? "x" : "check")}</span>`;
    li.querySelector(".t").textContent = s.label;
    if (ids === shownIds || i < d.steps.length - 1) li.style.animation = "none";
    return li;
  }) : [Object.assign(document.createElement("li"), { className: "empty", textContent: "Getting ready…" })];
  list.replaceChildren(...rows);
  shownIds = ids;

  const p = ended ? 100 : Math.round((1 - 0.88 ** d.total) * 92);
  $("fill").style.setProperty("--p", `${p}%`);
  $("dots").innerHTML = d.steps.map((s) => `<i class="${s.state}"></i>`).join("");
}

window.api.on("fx:minimap-data", render);
card.addEventListener("click", () => window.api.send("fx:minimap-click"));
