const $ = (s) => document.querySelector(s);
const ipc = window.api; // the preload bridge; "api" itself is a non-configurable global
const body = document.body;

const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter((c) => c != null && c !== false));
  return node;
};
const svgEl = (cls, viewBox, inner) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("class", cls);
  s.setAttribute("viewBox", viewBox);
  s.setAttribute("aria-hidden", "true");
  s.innerHTML = inner;
  return s;
};
const MARK_PATHS = '<path class="gp-mark-body" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"></path><path class="gp-mark-eyes" d="M10 18H13L15 11H12ZM17 18H20L22 11H19Z"></path>';
const ICONS = {
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"></path>',
  update: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"></path><path d="M19.5 4.5v4h-4"></path><path d="M12 8.5v4l2.5 1.5"></path>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"></path>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"></rect><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5"></path>',
  search: '<circle cx="11" cy="11" r="6.5"></circle><path d="M20 20l-4.3-4.3"></path>',
  warn: '<path d="M12 4.2L21 19.5H3z"></path><path d="M12 10v4.2M12 17v.01"></path>',
  hand: '<path d="M8 13V6.5a1.5 1.5 0 0 1 3 0V12M11 11V4.5a1.5 1.5 0 0 1 3 0V11M14 11V5.5a1.5 1.5 0 0 1 3 0V12M17 9.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7l-2.7-3.6a1.6 1.6 0 0 1 2.5-2L8 14"></path>',
  play: '<path class="f" d="M8 5.8v12.4a.8.8 0 0 0 1.2.7l10-6.2a.8.8 0 0 0 0-1.4l-10-6.2A.8.8 0 0 0 8 5.8z"></path>',
  shield: '<path d="M12 3.2l7.5 2.9v5.6c0 4.4-3.1 8.2-7.5 9.4-4.4-1.2-7.5-5-7.5-9.4V6.1z"></path><path d="M12 8.2v4.6"></path><path d="M12 16.1v.01"></path>',
  key: '<circle cx="8" cy="15" r="4"></circle><path d="M10.9 12.1L19.5 3.5M16 7l2.5 2.5M13.8 9.2l1.8 1.8"></path>',
  enter: '<path d="M19 5v6a3 3 0 0 1-3 3H6M10 10l-4 4 4 4"></path>',
  sound: '<path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z"></path><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"></path>',
  muted: '<path d="M4.5 9.5h3l4-3.5v12l-4-3.5h-3z"></path><path d="M16 9.5l5 5M21 9.5l-5 5"></path>',
  camera: '<path d="M4 8.5h3l1.5-2h7L17 8.5h3v10H4z"></path><circle cx="12" cy="13.5" r="3.2"></circle>',
  chev: '<path d="M9 6l6 6-6 6"></path>',
  up: '<path d="M6 15l6-6 6 6"></path>',
  down: '<path d="M6 9l6 6 6-6"></path>',
  plus: '<path d="M12 5v14M5 12h14"></path>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14"></path>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"></path><path d="M10 20.5a2 2 0 0 0 4 0"></path>',
};
const icon = (name, cls = "gp-i") => svgEl(cls, "0 0 24 24", ICONS[name]);
const mark = (cls = "gp-mark") => svgEl(cls, "0 0 32 32", MARK_PATHS);
const now = () => new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

let tabList = [];
let newTabBase = "";
let agentTab = null;
let linkTab = null; // the tab the Ghost-Prime app is working in (main.js link:status)
let running = false; // the shown chat (the active tab's) is running or queued
let paused = false;
let queued = false; // the shown chat waits for a free place (electron/tab-chats.js MAX_RUNS)
let statusTab = null; // the tab the last agent:status was about
let tabChats = new Map(); // tab id -> { state: running | waiting | paused | queued, attention: approval | ask | done }: every tab's sidebar chat
let addressEditing = document.activeElement?.id === "address"; // someone can be typing before this script runs

const isNewTab = (url) => !!newTabBase && url.startsWith(newTabBase);
const activeTab = () => tabList.find((t) => t.active);

// ---------- Layout: tell main where to place the page view ----------

const pageRect = $("#page");
let lastRect = "";
function reportLayout() {
  const r = pageRect.getBoundingClientRect();
  const key = `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)},${Math.round(r.height)}`;
  if (key === lastRect) return; // only when the box really moved or resized
  lastRect = key;
  ipc.send("layout", { x: r.x, y: r.y, width: r.width, height: r.height });
}
// The page view follows #page. A ResizeObserver alone misses moves without a size change (the
// sidebar's slide-in animates #page sideways at full width), which left the page stuck off to
// the side, so: every frame while the layout is animating, at the end of any transition or
// animation, and a cheap check as a safety net.
new ResizeObserver(reportLayout).observe(pageRect);
let followUntil = 0;
const follow = (ms = 1600) => {
  const start = !followUntil || performance.now() > followUntil;
  followUntil = Math.max(followUntil, performance.now() + ms);
  if (start) (function tick() { reportLayout(); if (performance.now() < followUntil) requestAnimationFrame(tick); else followUntil = 0; })();
};
new MutationObserver(() => follow()).observe(body, { attributes: true, attributeFilter: ["class", "style"] });
const small = (t) => t instanceof Element && !!t.closest("button, a, svg, input, .gp-tab, .gp-island, .gp-chip, [data-lg]"); // hover effects and moving glass can't move #page
for (const ev of ["transitionstart", "animationstart"]) document.addEventListener(ev, (e) => { if (!small(e.target)) follow(); }, true);
for (const ev of ["transitionend", "transitioncancel", "animationend", "animationcancel"]) document.addEventListener(ev, reportLayout, true);
setInterval(reportLayout, 500);
window.addEventListener("resize", () => {
  body.classList.toggle("is-compact", innerWidth < 1100);
  reportLayout();
});
body.classList.toggle("is-compact", innerWidth < 1100);

function setSidebar(open) {
  body.classList.toggle("sb-closed", !open);
  const btn = $("#toggle-sidebar");
  btn.classList.toggle("is-on", open);
  btn.setAttribute("aria-pressed", String(open));
  // preventScroll: the sidebar slides in from off the right edge, and a plain focus() made Chromium
  // scroll the whole window sideways to reveal the box, leaving the page stuck off to the left.
  if (open) $("#prompt").focus({ preventScroll: true });
}
// The window itself never scrolls (its scrollbars are hidden, so a stray scroll couldn't be undone):
// anything that scrolls it (focus, scrollIntoView, find) is snapped straight back.
addEventListener("scroll", () => { if (scrollX || scrollY) scrollTo(0, 0); }, { passive: true });
$("#toggle-sidebar").onclick = () => setSidebar(body.classList.contains("sb-closed"));
// (Pressed with the keyboard, the focus goes on to the button that brings it back: what is closed can't keep it.)
$("#close-sidebar").onclick = (e) => { setSidebar(false); if (e.detail === 0) $("#toggle-sidebar").focus(); };
ipc.on("ui:toggle-sidebar", () => setSidebar(body.classList.contains("sb-closed")));
// The window opens with the sidebar closed; it slides in when asked (Ctrl+E, the ghost button) or
// when Ghost-Prime needs an answer. Closing it never stops a task: the agent keeps working and the
// mini-map / island show its progress.
body.classList.add("sb-closed");
ipc.on("ui:sidebar", (open) => setSidebar(!!open)); // GP_TEST_SIDEBAR=1: e2e tests start with it open (main.js)
$("#toggle-sidebar").classList.remove("is-on");
$("#toggle-sidebar").setAttribute("aria-pressed", "false");

// ---------- Tab layout: horizontal strip or vertical panel ----------

// The same #tabs list and #new-tab button move between the top strip and the
// side panel, so rendering doesn't care which layout is on.
function setTabLayout({ vertical, collapsed }) {
  const list = $("#tabs");
  const add = $("#new-tab");
  body.classList.toggle("tabs-vertical", vertical);
  body.classList.toggle("vt-collapsed", vertical && collapsed);
  if (vertical) $("#vtabs-slot").append(list, add);
  else $("#tray").append(list, add);
  const btn = $("#vt-collapse");
  btn.title = btn.ariaLabel = collapsed ? "Expand tabs" : "Collapse tabs";
  showActiveTab();
  reportLayout();
}
ipc.on("ui:tab-layout", setTabLayout);
$("#vt-collapse").onclick = () => ipc.send("tabs:collapse", !body.classList.contains("vt-collapsed"));

// ---------- Window chrome ----------

$("#win-min").onclick = () => ipc.send("win:min");
$("#win-max").onclick = () => ipc.send("win:max");
$("#win-close").onclick = () => ipc.send("win:close");
$(".gp-drag").ondblclick = () => ipc.send("win:max");
// Model picker: a native menu above the chip; main.js remembers the choice.
$("#model").onclick = () => {
  const r = $("#model").getBoundingClientRect();
  ipc.send("model:menu", { x: Math.round(r.left), y: Math.round(r.top) });
};
ipc.on("agent:model", ({ id, label }) => {
  $("#model-label").textContent = label;
  $("#model").title = `Model for the next task: ${label} (${id})`;
});
$("#app-menu").onclick = () => {
  const r = $("#app-menu").getBoundingClientRect();
  ipc.send("app:menu", { x: Math.round(r.left), y: Math.round(r.bottom + 4) });
};
// Profiles: the round chip at the top right shows this window's profile; click for the others.
$("#profile-btn").onclick = () => {
  const r = $("#profile-btn").getBoundingClientRect();
  ipc.send("profile:menu", { x: Math.round(r.left), y: Math.round(r.bottom + 4) });
};
ipc.on("ui:profile", ({ name, color, count, incognito, image }) => {
  const b = $("#profile-btn");
  // The profile's own picture (ghost://profiles → Upload picture), else its coloured letter.
  b.classList.toggle("has-image", !!image && !incognito);
  if (image && !incognito && /^data:image\/png;base64,[\w+/=]+$/.test(image)) b.style.setProperty("--pf-img", `url("${image}")`); else b.style.removeProperty("--pf-img");
  // An incognito window (electron/incognito.js): a badge instead of the profile, and the window's own tint.
  document.documentElement.classList.toggle("is-incognito", !!incognito);
  if (incognito) {
    b.dataset.color = "incognito";
    $("#profile-initial").textContent = "Incognito";
    b.title = b.ariaLabel = "Incognito: nothing you do in this window is kept. History, cookies and logins are gone when it closes.";
    document.title = "Ghost-Prime Browser (Incognito)";
    return;
  }
  b.dataset.color = color;
  $("#profile-initial").textContent = (name.trim()[0] || "P").toUpperCase();
  b.title = b.ariaLabel = `Profile: ${name}${count > 1 ? "" : " (add another for separate logins)"}`;
});
// Extensions: the puzzle button lists their popups (electron/extensions.js); shown while any is on.
$("#ext-btn").onclick = () => {
  const r = $("#ext-btn").getBoundingClientRect();
  ipc.send("ext:menu", { left: r.left, right: r.right, bottom: r.bottom });
};
ipc.on("ext:state", ({ count }) => {
  $("#ext-btn").hidden = !count;
  $("#ext-btn").title = `Extensions (${count} on)`;
});
ipc.on("win:state", ({ maximized }) => body.classList.toggle("is-maximized", maximized));
// fx-theme.js cross-fades the switch when it is loaded.
ipc.on("ui:theme", (theme) => window.gpFx ? window.gpFx.theme(theme) : body.classList.toggle("theme-day", theme === "day"));

// ---------- Tabs ----------

const tabEls = new Map(); // keyed by tab id so opening/closing animates

function tabTitle(t) {
  return isNewTab(t.url) ? "New tab" : t.title || t.url;
}

function hostOf(url) {
  try { return new URL(url).host; } catch { return ""; }
}

function favicon(t) {
  if (t.loading) return el("i", { className: "gp-spin" });
  if (isNewTab(t.url)) return mark();
  if (t.favicon) {
    const img = el("img", { src: t.favicon, alt: "" });
    img.onerror = () => img.replaceWith(letterFav(t));
    return img;
  }
  return letterFav(t);
}
function letterFav(t) {
  const h = hostOf(t.url).replace(/^www\./, "");
  if (!h) return el("span", { className: "fav fav-default", textContent: "·" });
  // A steady colour per site: the hostname hashed to a hue (fx-accent.css draws the tile).
  let hue = 0;
  for (const c of h) hue = (hue * 31 + c.charCodeAt(0)) % 360;
  const node = el("span", { className: "fav fav-letter", textContent: h[0].toUpperCase() });
  node.style.setProperty("--fav-h", hue);
  return node;
}

function createTab(t) {
  const hit = el("button", { className: "gp-tab-hit", type: "button" },
    el("span", { className: "gp-fav" }), el("span", { className: "gp-tab-title" }));
  const close = el("button", { className: "gp-tab-x", type: "button", ariaLabel: "Close tab" }, icon("x"));
  const audio = el("button", { className: "gp-tab-audio", type: "button", hidden: true });
  // A click opens the tab's volume slider (fx-volume.js); a modifier click mutes straight away.
  audio.onclick = (e) => { e.stopPropagation(); if (!window.gpVolume?.open(t.id, node, e)) ipc.send("tab:mute", t.id); };
  const node = el("div", { className: "gp-tab is-entering", role: "tab" }, hit, audio, close);
  node.onmousedown = (e) => { if (e.button === 1) ipc.send("tab:close", t.id); };
  hit.onclick = () => ipc.send("tab:activate", t.id);
  node.oncontextmenu = (e) => { e.preventDefault(); ipc.send("tab:menu", t.id); };
  close.onclick = (e) => { e.stopPropagation(); ipc.send("tab:close", t.id); };
  requestAnimationFrame(() => requestAnimationFrame(() => node.classList.remove("is-entering")));
  return node;
}

// "Rename tab…" (electron/tab-names.js): a box over the tab's title; Enter keeps it, Escape cancels,
// an empty name puts the page's own title back.
ipc.on("tab:rename", ({ id, name }) => {
  const node = tabEls.get(id);
  if (!node) return;
  node.querySelector(".gp-tab-rename")?.remove();
  const box = el("input", { className: "gp-tab-rename", value: name ?? "", ariaLabel: "Tab name", spellcheck: false });
  let done = false;
  const finish = (save) => { if (done) return; done = true; if (save) ipc.send("tab:set-name", { id, name: box.value }); box.remove(); };
  box.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") finish(true); if (e.key === "Escape") finish(false); };
  box.onblur = () => finish(true);
  box.onmousedown = box.onclick = (e) => e.stopPropagation();
  node.append(box);
  box.focus();
  box.select();
});
// A group's header chip: its colour and name (or just a dot); click folds it, double-click
// renames it, right-click has the rest (main.js showGroupMenu).
const groupEls = new Map();
function groupHeader(g) {
  let node = groupEls.get(g.id);
  if (!node) {
    const name = el("span", { className: "gp-tgroup-name" });
    const count = el("span", { className: "gp-tgroup-count" });
    node = el("button", { className: "gp-tgroup", type: "button" }, el("i", { className: "gp-tgroup-dot", ariaHidden: "true" }), name, count);
    node.onclick = () => ipc.send("group:toggle", g.id);
    node.ondblclick = (e) => { e.preventDefault(); renameGroup(g.id); };
    node.oncontextmenu = (e) => { e.preventDefault(); ipc.send("group:menu", g.id); };
    groupEls.set(g.id, node);
  }
  node.dataset.color = g.color;
  node.classList.toggle("is-collapsed", g.collapsed);
  node.classList.toggle("is-unnamed", !g.name);
  node.querySelector(".gp-tgroup-name").textContent = g.name;
  node.querySelector(".gp-tgroup-count").textContent = g.collapsed ? String(g.count) : "";
  node.title = `${g.name || "Unnamed group"} · ${g.count} tab${g.count === 1 ? "" : "s"}\nClick to ${g.collapsed ? "expand" : "collapse"}, double-click to rename`;
  node.setAttribute("aria-expanded", String(!g.collapsed));
  return node;
}
// Renaming in place: the header's name becomes a field; Enter or leaving it saves.
function renameGroup(id) {
  const node = groupEls.get(id);
  const g = groupList.find((x) => x.id === id);
  if (!node || !g || node.querySelector("input")) return;
  const input = el("input", { className: "gp-tgroup-input", value: g.name, placeholder: "Name this group", maxLength: 40, spellcheck: false });
  let finished = false; // removing the field blurs it, which would finish it twice
  const done = (save) => { if (finished) return; finished = true; if (save) ipc.send("group:set", { id, name: input.value }); input.remove(); };
  input.onkeydown = (e) => { e.stopPropagation(); if (e.key === "Enter") done(true); if (e.key === "Escape") done(false); };
  input.onblur = () => done(true);
  input.onclick = (e) => e.stopPropagation();
  node.append(input);
  input.focus();
  input.select();
}
ipc.on("group:rename", (id) => requestAnimationFrame(() => renameGroup(id)));

function renderTabs() {
  const container = $("#tabs");
  readyToGlide();
  const flipped = window.gpFx?.flip(); // fx-theme.js: moved tabs glide to their new place
  const ids = new Set(tabList.map((t) => t.id));
  for (const [id, node] of tabEls) {
    if (ids.has(id)) continue;
    tabEls.delete(id);
    node.classList.add("is-leaving");
    // After the close animation (fx-motion.css --gp-d-tab-out); at once with reduced motion.
    setTimeout(() => node.remove(), window.gpMotion?.still() ? 0 : (window.gpMotion?.ms("--gp-d-tab-out") ?? 160) + 20);
  }
  const groups = new Map(groupList.map((g) => [g.id, g]));
  for (const [id, node] of groupEls) if (!groups.has(id)) { groupEls.delete(id); node.remove(); }
  let prev = null;
  let lastGroup = null;
  const place = (node) => {
    let want = prev ? prev.nextSibling : container.firstChild;
    while (want?.classList.contains("is-leaving")) want = want.nextSibling; // a closing tab shrinks where it was
    if (node !== want) container.insertBefore(node, want);
    prev = node;
  };
  for (const t of tabList) {
    const g = t.group && groups.get(t.group);
    if (g && g.id !== lastGroup) place(groupHeader(g)); // the header goes before the group's first tab
    lastGroup = g ? g.id : null;
    let node = tabEls.get(t.id);
    if (!node) tabEls.set(t.id, (node = createTab(t)));
    place(node);
    node.classList.toggle("is-pinned", !!t.pinned);
    node.classList.toggle("in-group", !!g);
    node.classList.toggle("is-folded", !!g?.collapsed && !t.active);
    if (g) node.dataset.color = g.color; else delete node.dataset.color;
    // Asleep: a faded icon; waking fades the tab back in.
    const wasAsleep = node.classList.contains("is-asleep");
    node.classList.toggle("is-asleep", !!t.asleep);
    if (wasAsleep && !t.asleep && !window.gpMotion?.still()) {
      node.classList.remove("is-waking"); void node.offsetWidth; node.classList.add("is-waking");
      setTimeout(() => node.classList.remove("is-waking"), 700);
    }

    // Each tab's sidebar chat: the orbit while its run works, a dot when it needs you (an approval or a
    // question waiting there), a quieter one while queued or when it finished while you were elsewhere.
    const chat = tabChats.get(t.id);
    const isAgent = (!!chat && ["running", "waiting", "paused"].includes(chat.state)) || (running && t.id === agentTab) || t.id === linkTab;
    node.classList.toggle("is-active", t.active);
    node.classList.toggle("is-agent", isAgent);
    node.classList.toggle("needs-you", chat?.attention === "approval" || chat?.attention === "ask" || chat?.state === "waiting");
    node.classList.toggle("chat-queued", chat?.state === "queued");
    node.classList.toggle("chat-done", chat?.attention === "done");
    node.dataset.chat = chat?.state ?? (chat?.attention === "done" ? "done" : "");
    node.classList.toggle("is-pinned", !!t.pinned); // fx-spaces.css
    const chatNote = { running: "Ghost-Prime is working here", waiting: "Ghost-Prime needs you here", paused: "Ghost-Prime is paused here", queued: "Ghost-Prime's request here is queued" }[chat?.state] ?? (chat?.attention === "done" ? "Ghost-Prime finished here" : "");
    node.title = `${t.fullTitle ?? tabTitle(t)}\n${t.url}${t.asleep ? "\nAsleep: wakes when you open it" : ""}${chatNote ? `\n${chatNote}` : ""}`; // a renamed tab keeps its own title here (tab-names.js)
    node.classList.toggle("is-asleep", !!t.asleep); // put to sleep by the resource limits (resource-limits.js)
    node.classList.toggle("is-notes", !!t.notes); // meeting notes listening to this tab (electron/meetings.js, fx-meetings.css)
    node.querySelector(".gp-tab-hit").setAttribute("aria-current", t.active ? "page" : "false");
    node.querySelector(".gp-tab-title").textContent = tabTitle(t);
    const audio = node.querySelector(".gp-tab-audio");
    audio.hidden = !(t.audible || t.muted);
    if (!audio.hidden && audio.dataset.state !== String(t.muted)) {
      audio.dataset.state = String(t.muted);
      audio.replaceChildren(icon(t.muted ? "muted" : "sound"));
      audio.title = audio.ariaLabel = t.muted ? "Unmute tab" : "Mute tab";
    }
    audio.classList.toggle("is-muted", !!t.muted);
    const key = `${t.loading ? "L" : ""}|${t.favicon ?? ""}|${hostOf(t.url)}|${isAgent}`;
    const fav = node.querySelector(".gp-fav");
    if (fav.dataset.key !== key) {
      fav.dataset.key = key;
      fav.replaceChildren(...(isAgent ? [el("span", { className: "gp-orbit", ariaHidden: "true" })] : []), favicon(t));
    }
  }
  flipped?.();
  showActiveTab();
}

// When another tab becomes active, or the active one is moved, its glass glides there (.gp-tab-glass, ui/fx-glass.css).
// Only then: while tabs grow or close around it, it just stays on its tab, and when the active tab itself closes, its
// neighbour slides over with the glass already on it. A transition that is switched on in the same moment as the glass
// gets its new anchor does not run, so this comes first, and reads a style to make it count.
let tabShown = { id: null, at: -1, count: 0, vertical: false };
let glideEnd = 0;
function readyToGlide() {
  const at = tabList.findIndex((t) => t.active), id = tabList[at]?.id ?? null;
  const list = $("#tabs");
  const other = id !== tabShown.id && tabList.some((t) => t.id === tabShown.id);
  const moved = id === tabShown.id && at !== tabShown.at && tabList.length === tabShown.count;
  if (!other && !moved) { if (id !== tabShown.id) list.removeAttribute("data-glide"); return; }
  list.toggleAttribute("data-glide", true);
  void getComputedStyle(list.querySelector(".gp-tab-glass")).left;
  clearTimeout(glideEnd);
  glideEnd = setTimeout(() => list.removeAttribute("data-glide"), 900);
}
// With more tabs than fit, the strip (or the vertical list) scrolls to the active one when that changes: a new title
// never moves what you scrolled to yourself. Tabs that open or close and a narrower window keep the active tab in sight
// if it was, but whoever scrolled away from it, to look at other tabs or to close them there one by one, stays there.
let stripFollows = true;
function showActiveTab() {
  const at = tabList.findIndex((t) => t.active);
  const now = { id: tabList[at]?.id ?? null, at, count: tabList.length, vertical: body.classList.contains("tabs-vertical") };
  const was = tabShown;
  if (Object.keys(now).every((k) => now[k] === was[k])) return;
  tabShown = now;
  if (now.id !== was.id || now.vertical !== was.vertical || now.count === was.count) stripFollows = true; // another one, or it was moved
  revealActiveTab();
  setTimeout(revealActiveTab, 320); // (for less motion, where a new tab has its width a moment later without growing)
}
// A tab that opens or closes changes everyone's place until it has its final size: look once more then.
$("#tabs").addEventListener("transitionend", (e) => { if (/^max-(width|height)$/.test(e.propertyName)) revealActiveTab(); });
for (const box of [$("#tabs"), $("#vtabs-slot")]) {
  box.addEventListener("scrollend", (e) => { if (e.target === box) stripFollows = !activeTabIsOff(); });
  new ResizeObserver(() => revealActiveTab(true)).observe(box);
}
function revealActiveTab(now) { // (scrollIntoView would scroll the window as well)
  const by = stripFollows ? activeTabIsOff() : 0;
  if (!by) return;
  const { vertical } = tabShown;
  (vertical ? $("#vtabs-slot") : $("#tabs")).scrollBy({ [vertical ? "top" : "left"]: by, behavior: now === true || window.gpMotion?.still() ? "instant" : "smooth" });
}
// How far to scroll until the active tab can be seen, with some of the next one beside it. 0: it can be seen.
function activeTabIsOff() {
  const node = tabEls.get(tabShown.id);
  if (!node?.isConnected) return 0;
  const { vertical } = tabShown;
  const box = vertical ? $("#vtabs-slot") : $("#tabs");
  // Where the tab belongs, not where it is seen: when tabs move over, each one starts from its old place (fx-theme.js).
  const [at, size, from, room, all] = vertical ? [node.offsetTop, node.offsetHeight, box.scrollTop, box.clientHeight, box.scrollHeight] : [node.offsetLeft, node.offsetWidth, box.scrollLeft, box.clientWidth, box.scrollWidth];
  const peek = Math.min(vertical ? 12 : 48, Math.max(0, (room - size) / 2));
  const by = Math.min(0, at - from - peek) || Math.max(0, at + size - from - room + peek);
  const to = Math.max(0, Math.min(all - room, from + by)) - from; // (the first and the last one have nothing beside them)
  return Math.abs(to) < 2 ? 0 : to;
}

// ---------- Toolbar ----------

const address = $("#address");
const pretty = $("#address-pretty");

function renderToolbar() {
  const t = activeTab();
  $("#back").disabled = !t?.canGoBack;
  $("#forward").disabled = !t?.canGoForward;
  const loading = !!t?.loading;
  $("#reload").classList.toggle("is-loading", loading);
  $("#reload").setAttribute("aria-label", loading ? "Stop loading" : "Reload");
  body.classList.toggle("is-loading", loading);

  const onAgentTab = running && t && t.id === agentTab;
  $("#agent-badge").hidden = !(onAgentTab && !paused);
  $("#paused-badge").hidden = !(onAgentTab && paused);
  body.classList.toggle("is-agent", !!onAgentTab && !paused);

  const url = !t || isNewTab(t.url) ? "" : t.url;
  if (!addressEditing) address.value = url;
  let parsed = null;
  try { parsed = url && new URL(url); } catch {}
  const web = !!parsed && /^https?:$/.test(parsed.protocol);
  address.classList.toggle("pretty", web);
  if (web) {
    const rest = url.slice(url.indexOf(parsed.host) + parsed.host.length);
    pretty.replaceChildren(el("span", { className: "dom", textContent: parsed.host.replace(/^www\./, "") }),
      el("span", { className: "path", textContent: rest === "/" ? "" : rest }));
  }
  const ic = parsed?.protocol === "https:" ? "lock" : parsed?.protocol === "http:" ? "warn" : "search";
  const omniIcon = $("#omni-icon");
  omniIcon.innerHTML = ICONS[ic];
  omniIcon.classList.toggle("warn", ic === "warn");

  const star = $("#star");
  star.hidden = !/^(https?|file):/.test(t?.url ?? "");
  star.classList.toggle("is-on", !!t?.bookmarked);
  star.setAttribute("aria-pressed", String(!!t?.bookmarked));
  star.title = t?.bookmarked ? "Remove bookmark (Ctrl+D)" : "Bookmark this page (Ctrl+D)";
  const zoomChip = $("#zoom");
  zoomChip.hidden = !t?.zoom || t.zoom === 100;
  zoomChip.textContent = `${t?.zoom ?? 100}%`;

  // The composer's context chip mirrors the agent's tab.
  const ctxTab = tabList.find((x) => x.id === (running ? agentTab : t?.id)) ?? t;
  // By position, not id: a failed favicon <img> swaps itself for a letter icon.
  if (ctxTab) $("#ctx").firstElementChild.replaceWith(favicon({ ...ctxTab, loading: false }));
}

let groupList = [];
// The composer keeps a draft per tab: what you typed in one tab's chat waits there while you look at another.
const drafts = new Map();
let draftTab = null;
function swapDraft() {
  const id = activeTab()?.id ?? null;
  if (id === draftTab) return;
  if (draftTab != null) { if (prompt.value) drafts.set(draftTab, prompt.value); else drafts.delete(draftTab); }
  if (draftTab != null || drafts.has(id)) { prompt.value = drafts.get(id) ?? ""; drafts.delete(id); autosize(); }
  draftTab = id;
}
ipc.on("tabs", ({ list, groups, newTabUrl }) => {
  tabList = list;
  for (const id of drafts.keys()) if (!list.some((t) => t.id === id)) drafts.delete(id);
  swapDraft();
  groupList = groups ?? [];
  newTabBase = newTabUrl;
  renderTabs();
  renderToolbar();
});

$("#new-tab").onclick = () => ipc.send("tab:new");
$("#back").onclick = () => ipc.send("nav", { action: "back" });
$("#forward").onclick = () => ipc.send("nav", { action: "forward" });
$("#reload").onclick = () => ipc.send("nav", { action: activeTab()?.loading ? "stop" : "reload" });

// Select everything when the address bar is focused, like Chrome, without
// eating keys typed right after focusing (no deferred select).
let focusByMouse = false;
address.onmousedown = () => { focusByMouse = document.activeElement !== address; };
address.onmouseup = (e) => {
  if (focusByMouse && address.selectionStart === address.selectionEnd) { e.preventDefault(); address.select(); }
  focusByMouse = false;
};
address.onfocus = () => { addressEditing = true; if (!focusByMouse) address.select(); };
address.onblur = () => { addressEditing = false; ipc.send("omni:blur"); renderToolbar(); };
address.onkeydown = (e) => {
  // Arrow keys walk the suggestion dropdown (drawn by main above the page).
  if ((e.key === "ArrowDown" || e.key === "ArrowUp") && omniItems.length) {
    e.preventDefault();
    const n = omniItems.length;
    omniSel = e.key === "ArrowDown" ? (omniSel + 1) % n : (omniSel <= 0 ? n - 1 : omniSel - 1);
    address.value = omniItems[omniSel].text;
    ipc.send("omni:select", omniSel);
    return;
  }
  if (e.key === "Escape") { ipc.send("omni:close"); address.blur(); }
  // Ctrl+Enter: "example" -> www.example.com, like Chrome.
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && /^[\w-]+$/.test(address.value.trim())) address.value = `www.${address.value.trim()}.com`;
};
// Inline autocomplete from history and bookmarks: the completion is selected, so
// typing on replaces it and Enter accepts it.
const stripScheme = (u) => u.replace(/^https?:\/\/(www\.)?/i, "");
let omniItems = [];
let omniSel = -1;
const omniRect = () => { const r = $("#omni").getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height }; };
address.addEventListener("input", () => {
  omniSel = -1;
  ipc.send("omni:input", { text: address.value, rect: omniRect() });
});
ipc.on("omni:items", (items) => { omniItems = items; omniSel = -1; });
ipc.on("ui:omni-done", () => { omniItems = []; address.blur(); });
address.addEventListener("input", async (e) => {
  if (!e.inputType?.startsWith("insert") || address.selectionStart !== address.value.length || !ipc.invoke) return;
  const typed = address.value;
  const completion = await ipc.invoke("history:suggest", typed).catch(() => null);
  if (!completion || address.value !== typed) return;
  const rest = completion.slice(stripScheme(typed).length);
  if (!rest || !completion.startsWith(stripScheme(typed).toLowerCase())) return;
  address.value = typed + rest;
  address.setSelectionRange(typed.length, address.value.length);
});
$("#omni").onsubmit = (e) => {
  e.preventDefault();
  if (omniSel >= 0 && omniItems[omniSel]?.kind === "tab") { ipc.send("suggest:pick", omniSel); omniItems = []; address.blur(); return; }
  ipc.send("omni:close");
  omniItems = [];
  if (!address.value.trim()) return;
  ipc.send("nav", { action: "go", value: address.value });
  address.blur();
};
ipc.on("ui:focus-address", (when) => {
  if (when === "start" && addressEditing) return; // typing already: marked, it would all be replaced by the next letter
  address.focus();
  address.select();
});

// ---------- Chat ----------

const log = $("#log");
let steps = null; // the current step group
const stepRows = new Map();
let runningSteps = 0;
let pendingCards = 0;
let runSteps = 0; // steps in the current run, for the status line
let currentStep = "";
let needByline = true; // first agent message after the user's gets the "Ghost-Prime" byline

const thinking = el("div", { className: "gp-thinking", role: "status" },
  mark("gp-mark is-thinking"),
  el("span", { className: "gp-shimmer", textContent: "Thinking" }),
  el("span", { className: "gp-think-dots", ariaHidden: "true" }, el("i"), el("i"), el("i")));

// The chat follows what is new while you are at its end. Scroll up to read, and it stays where you are: a small
// button above the message box leads back down (and lights up when something came in meanwhile).
const logEnd = $("#log-end");
let following = true;
let lastTop = 0;
function setFollowing(on) {
  following = on;
  if (on) logEnd.classList.remove("has-news");
  logEnd.hidden = on;
}
// The chat also moves up by itself: when a finished group of steps folds up while the chat glides to its end, Chromium
// takes the lost height off twice. Then it goes back to the end in the same frame, or what comes in next (an approval,
// say) would stay behind the message box. So while something is coming in, only a hand ends the following: the wheel, a
// finger, a key, the scroll bar, or a selection that pulls the chat along. In a quiet chat everything that moves it up
// does, also a screen reader, which uses none of these.
function lately(ms, frames) { // for this long, and for this many frames: on a very slow computer one takes longer than that
  let at = -Infinity, left = 0;
  const count = () => { if (--left > 0) requestAnimationFrame(count); };
  return {
    note() { at = performance.now(); if (left <= 0) requestAnimationFrame(count); left = frames; },
    get is() { return left > 0 || performance.now() - at < ms; },
  };
}
const arriving = lately(1500, 5); // something came in
const hand = lately(1000, 5); // a hand asked for "up"
let held = false; // a mouse button is down in the chat
const byHand = () => hand.note();
log.addEventListener("wheel", (e) => { if (e.deltaY < 0) byHand(); }, { passive: true });
log.addEventListener("touchmove", byHand, { passive: true });
// (What is typed into a field outside the chat moves the text there, not the chat. Its spaces counted once, and then
// whoever wrote the next message while the agent worked lost the end of the chat. Tab may lead to a button further up.)
const elsewhere = (e) => !log.contains(e.target) && e.target.closest?.("input, textarea, [contenteditable]");
addEventListener("keydown", (e) => { if (e.key === "Tab" || (["ArrowUp", "PageUp", "Home", " "].includes(e.key) && !elsewhere(e))) byHand(); }, true);
log.addEventListener("pointerdown", () => { held = true; });
for (const ev of ["pointerup", "pointermove"]) addEventListener(ev, (e) => { if (!e.buttons) held = false; }, { capture: true, passive: true });
log.addEventListener("scroll", () => {
  const top = log.scrollTop;
  if (log.scrollHeight - log.clientHeight - top < 24) { if (!following) setFollowing(true); }
  else if (top < lastTop - 1 && following) {
    if (held || hand.is || !arriving.is) setFollowing(false);
    else log.scrollTop = log.scrollHeight;
  }
  lastTop = log.scrollTop;
}, { passive: true });
logEnd.onclick = () => scrollDown(true);

function scrollDown(force = false) {
  if (force) setFollowing(true);
  if (!following) return;
  arriving.note();
  // A chat that was just loaded is shown from its end at once; only what is new glides in. (Asked again in the frame: a
  // hand that scrolls up right now is heard before it, and not pulled back.)
  requestAnimationFrame(() => { if (following) log.scrollTo({ top: log.scrollHeight, behavior: log.classList.contains("replaying") || window.gpMotion?.still() ? "instant" : "smooth" }); });
}

// The dock (run bar, message box, footer) floats over the end of the chat. Its height is the chat's bottom margin
// (--dock-h, ui/fx-glass.css); when it grows, whoever was reading the last line keeps reading it.
new ResizeObserver(([entry]) => {
  const boxes = [...document.querySelectorAll(".gp-sb-scroll")].filter((n) => n.clientHeight);
  const ends = boxes.map((n) => (n === log ? following : n.scrollHeight - n.scrollTop - n.clientHeight < 24));
  $("#sb").style.setProperty("--dock-h", `${Math.round(entry.borderBoxSize[0].blockSize)}px`);
  boxes.forEach((n, i) => { if (ends[i]) n.scrollTop = n.scrollHeight; });
}).observe($("#dock"));

function updateThinking() {
  const show = running && !paused && runningSteps === 0 && pendingCards === 0;
  if (show) {
    if (thinking.parentNode !== log || log.lastChild !== thinking) log.append(thinking);
  } else thinking.remove();
  scrollDown();
}

function add(node) {
  $("#empty")?.remove();
  log.insertBefore(node, thinking.parentNode === log ? thinking : null);
  if (!following) logEnd.classList.add("has-news");
  scrollDown();
  return node;
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// Just enough Markdown for agent replies: paragraphs, lists, bold, code, links.
function markdown(src) {
  const inline = (s) => escapeHtml(s)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    // One pass for both kinds of link, so a bare URL is never found again inside a link it made.
    .replace(/\[([^\]]+)\]\((https?:[^)\s"]+)\)|(^|[\s(])(https?:\/\/[^\s<)"]+)/g, (m, label, url, pre, bare) =>
      (label ? `<a href="${url}" data-href="${url}">${label}</a>` : `${pre}<a href="${bare}" data-href="${bare}">${bare}</a>`));
  return src.trim().split(/\n{2,}/).map((block) => {
    const lines = block.split("\n");
    if (lines.every((l) => /^\s*([-*]|\d+\.)\s/.test(l))) {
      return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*([-*]|\d+\.)\s/, ""))}</li>`).join("")}</ul>`;
    }
    return `<p>${lines.map(inline).join("<br>")}</p>`;
  }).join("");
}

// Links in replies open in a new browser tab, not inside the UI.
log.addEventListener("click", (e) => {
  const a = e.target.closest("a[href]");
  if (!a) return;
  e.preventDefault();
  const href = a.dataset.href ?? a.getAttribute("href");
  if (!/^https?:/i.test(href ?? "")) return;
  ipc.send("tab:new"); // IPC is ordered, so the nav lands in the new tab
  ipc.send("nav", { action: "go", value: href });
});

const host = (u) => { try { return new URL(/^[a-z]+:/i.test(u) ? u : `https://${u}`).host.replace(/^www\./, ""); } catch { return u; } };
const clip = (s, n = 36) => (s.length > n ? `${s.slice(0, n)}…` : s);
const b = (text) => el("b", { textContent: text });
const code = (text) => el("span", { className: "gp-code", textContent: text });
const k = (text) => el("span", { className: "gp-k", textContent: text });

// A step's label as rich nodes, in the design's voice ("Opening <b>site</b>").
function stepLabel(name, i = {}) {
  const where = i.ref ? code(i.ref) : i.x != null ? code(`${Math.round(i.x)}, ${Math.round(i.y)}`) : "";
  switch (name) {
    case "navigate": return ["Opening ", b(host(i.url))];
    case "history": return [{ back: "Going back", forward: "Going forward", reload: "Reloading" }[i.action] ?? "Navigating"];
    case "snapshot": return ["Reading the page"];
    case "screenshot": return ["Looking at the page"];
    case "get_text": return ["Reading text"];
    case "click": return [`${i.double ? "Double-clicking" : i.button === "right" ? "Right-clicking" : "Clicking"} `, where];
    case "type": return ["Typing ", k(clip(i.text ?? "", 28)), i.submit ? " " : "", i.submit ? el("kbd", { className: "gp-kbd" }, icon("enter")) : ""];
    case "press_key": return ["Pressing ", k(`${i.key}${i.times > 1 ? ` ×${i.times}` : ""}`)];
    case "hover": return ["Hovering ", where];
    case "select_text": return ["Selecting ", b(clip(String(i.text ?? "")))];
    case "select_option": return ["Selecting ", b(clip((i.values ?? []).join(", ")))];
    case "scroll": return [`Scrolling ${i.deltaY < 0 ? "up" : "down"}`];
    case "drag": return ["Dragging"];
    case "upload_file": return ["Uploading ", b((i.paths ?? []).map((p) => p.split("/").pop()).join(", "))];
    case "clipboard": return i.action === "read" ? ["Reading the clipboard"] : i.action === "write" ? ["Copying to the clipboard"] : [{ cut: "Cutting", copy: "Copying", paste: "Pasting" }[i.action] ?? "Clipboard"];
    case "list_local_files": return i.pattern ? ["Looking for ", b(i.pattern)] : ["Looking in ", b(String(i.folder ?? "your folders"))];
    case "resize_image": return ["Resizing ", b(String(i.path ?? "").split("/").pop())];
    case "drop_file": return ["Dropping ", b((i.paths ?? []).map((p) => p.split("/").pop()).join(", ")), " onto the page"];
    case "wait": return i.text ? ["Waiting for ", b(clip(i.text))] : [`Waiting ${i.seconds ?? 2}s`];
    case "evaluate": return ["Running a script"];
    case "tabs": return [{ list: "Checking tabs", new: "Opening a new tab", switch: `Switching to tab ${i.index}`, close: "Closing a tab" }[i.action] ?? "Tabs"];
    case "remember": return ["Remembering ", b(clip(i.fact ?? "", 40))];
    case "forget": return ["Forgetting ", b(clip(i.text ?? "", 40))];
    case "read_tabs": return [i.indexes?.length ? `Reading ${i.indexes.length} tab${i.indexes.length === 1 ? "" : "s"}` : "Reading all your tabs"];
    case "remember_site": return ["Noting how ", b(i.site ?? "this site"), " works"];
    case "get_skill": return ["Opening the skill ", b(clip(i.name ?? "", 30))];
    case "save_skill": return ["Saving the skill ", b(clip(i.name ?? "", 30))];
    case "run_in_background": return ["Starting in the background: ", b(clip(i.title ?? i.task ?? "", 34))];
    case "plan_progress": return ["Finished step ", b(String(i.step ?? "")), " of the plan"];
    case "schedule_task": return ["Scheduling ", b(clip(i.title ?? "", 34))];
    case "watch_page": return ["Watching ", b(clip(i.label ?? "", 34))];
    case "list_tasks": return ["Checking your tasks"];
    case "cancel_task": return ["Cancelling ", b(clip(i.name ?? "", 34))];
    case "search_history": return ["Searching your history for ", b(clip(i.query ?? "", 30))];
    default: return [name];
  }
}
const labelText = (nodes) => nodes.map((n) => (typeof n === "string" ? n : n.textContent)).join("").trim();

function newStepGroup() {
  const head = el("div", { className: "gp-steps-head" },
    el("i", { className: "gp-spin", style: "width:12px;height:12px" }), "Working", el("span", { className: "gp-meta" }));
  return add(el("div", { className: "gp-steps" }, head, el("ol", { className: "gp-steps-list" })));
}

function stepStats(group) {
  const all = group.querySelectorAll(".gp-step").length;
  const failed = group.querySelectorAll(".gp-step.is-fail").length;
  return { all, failed, text: `${all} step${all === 1 ? "" : "s"}${failed ? ` · ${failed} retried` : ""}` };
}

function updateGroupMeta() {
  if (steps) steps.querySelector(".gp-meta").textContent = stepStats(steps).text;
}

// Folds a finished group into an expandable "9 steps · 1 retried" summary.
function closeStepGroup() {
  if (!steps) return;
  const group = steps;
  steps = null;
  const head = group.querySelector(".gp-steps-head");
  const list = group.querySelector(".gp-steps-list");
  const { all, text } = stepStats(group);
  if (all < 3) return head.remove();
  const dots = el("span", { className: "gp-sum-dots", ariaHidden: "true" },
    ...[...list.children].slice(-8).map((li) => el("i", { className: li.classList.contains("is-fail") ? "f" : "" })));
  const sum = el("button", { className: "gp-steps-sum", type: "button", ariaExpanded: "false" },
    dots, el("span", { textContent: text }), icon("chev", "gp-i gp-sum-chev"));
  sum.onclick = () => {
    const open = sum.classList.toggle("is-open");
    sum.setAttribute("aria-expanded", String(open));
    if (window.gpMotion) window.gpMotion.toggleHeight(list, open);
    else list.hidden = !open;
  };
  head.replaceWith(sum);
  // The finished group folds into its summary (fx-motion.js; instant with reduced motion).
  if (window.gpMotion) window.gpMotion.toggleHeight(list, false);
  else list.hidden = true;
}

function noteLine(text, iconName) {
  return add(el("div", { className: "gp-note-line" }, iconName ? icon(iconName) : el("i", { className: "sq" }), text));
}
function noteError(text, sub) {
  return add(el("div", { className: "gp-note-err", role: "alert" }, icon("warn"),
    el("p", {}, text, sub ? el("span", { textContent: sub }) : null)));
}

/** The run is over: a step that never heard back didn't work out. */
function endSteps() {
  for (const row of document.querySelectorAll(".gp-step.is-run")) {
    row.className = "gp-step is-fail";
    row.querySelector(".gp-st").replaceChildren(icon("x"));
    row.querySelector(".gp-step-txt").classList.remove("gp-shimmer");
  }
  runningSteps = 0;
}

function onAgentEvent(e) {
  if (e.type === "user") { // a request that didn't come from the composer: one spoken to Ghost-Prime (electron/voice-input.js)
    closeStepGroup();
    add(el("div", { className: "gp-msg-user", textContent: String(e.text ?? "").trim() }));
    needByline = true;
    runSteps = 0;
    currentStep = "";
    scrollDown(true); // your own words, like those you write: the chat goes to them
    return;
  }
  if (e.type === "text") {
    closeStepGroup();
    const msg = el("div", { className: "gp-msg-agent" });
    if (needByline) msg.append(el("div", { className: "gp-by" }, mark(), "Ghost-Prime"));
    needByline = false;
    msg.insertAdjacentHTML("beforeend", markdown(e.text));
    msg.dataset.md = e.text; // for "Save to library" (fx-library.js)
    add(msg);
  } else if (e.type === "tool_start") {
    if (e.name === "ask_user" || e.name === "request_approval") return; // their card says it all
    if (!steps) steps = newStepGroup();
    const label = stepLabel(e.name, e.input);
    currentStep = labelText(label);
    const row = el("li", { className: "gp-step is-run", title: JSON.stringify(e.input) },
      el("span", { className: "gp-st" }, el("i", { className: "gp-spin" })),
      el("span", { className: "gp-step-txt gp-shimmer" }, ...label));
    steps.querySelector(".gp-steps-list").append(row);
    stepRows.set(e.id, row);
    runningSteps++;
    runSteps++;
    updateGroupMeta();
  } else if (e.type === "tool_end") {
    const row = stepRows.get(e.id);
    if (row?.classList.contains("is-run")) {
      row.className = `gp-step ${e.isError ? "is-fail" : "is-done"}`;
      row.querySelector(".gp-st").replaceChildren(icon(e.isError ? "x" : "check"));
      row.querySelector(".gp-step-txt").classList.remove("gp-shimmer");
      runningSteps = Math.max(0, runningSteps - 1);
      updateGroupMeta();
    }
  } else if (e.type === "ask" || e.type === "approval") {
    closeStepGroup();
    pendingCards++;
    add(e.type === "ask" ? askCard(e) : approvalCard(e));
    scrollDown(true); // it waits for an answer: it must be seen, also by someone reading further up
  } else if (e.type === "timer") {
    closeStepGroup();
    add(timerCard(e));
  } else if (e.type === "answered") {
    const card = document.querySelector(`[data-qid="${e.id}"]`);
    if (card?.classList.contains("gp-timer")) endTimerCard(card, e.value);
    else if (card && !card.dataset.resolved) resolveCard(card, e.value);
  } else if (e.type === "result") {
    endSteps();
    closeStepGroup();
    const secs = e.durationMs != null ? ` · ${fmtDuration(e.durationMs)}` : "";
    if (e.subtype === "stopped") noteLine(`Stopped by you · ${runSteps} step${runSteps === 1 ? "" : "s"}`);
    else if (e.subtype !== "success") noteError("Ghost-Prime stopped early.", e.subtype.replace(/_/g, " "));
    if (e.turns != null) {
      const cost = e.cost != null ? ` · $${e.cost.toFixed(2)}` : "";
      const t = (e.input ?? 0) + (e.output ?? 0);
      const toks = t ? ` · ${t >= 1e6 ? `${(t / 1e6).toFixed(1)}M` : t >= 1e3 ? `${(t / 1e3).toFixed(t >= 1e4 ? 0 : 1)}k` : t} tokens` : "";
      $("#foot-l").textContent = `${e.turns} turns${secs}${cost}${toks}`;
    }
  } else if (e.type === "injection") {
    // A page tried to instruct the AI (src/untrusted.js): say so, quietly.
    closeStepGroup();
    const n = noteError(e.text || "This page contains instructions aimed at AI; Ghost-Prime is ignoring them.", e.source);
    n.classList.add("gp-note-inject");
    n.setAttribute("role", "status");
  } else if (e.type === "error") {
    endSteps();
    closeStepGroup();
    noteError(e.message);
  } else if (e.type === "fallback") {
    closeStepGroup();
    add(el("div", { className: "gp-note-fallback", role: "status" }, icon("update"),
      el("p", {}, el("b", { textContent: `Continuing on ${e.to}` }), el("span", { textContent: `${e.from} stopped: ${e.reason}` }))));
  } else if (e.type === "queued") { // too many tabs' chats running at once (electron/tab-chats.js MAX_RUNS)
    closeStepGroup();
    noteLine(`Queued: ${e.max ?? 3} chats are already running in other tabs. This starts when one of them finishes (Esc cancels).`, "update");
  } else if (e.type === "queued-cancelled") {
    noteLine("Cancelled before it started", "x");
  } else if (e.type === "auto-approved") { // FULL mode said yes by itself (electron/agent-mode.js)
    noteLine(`Full mode approved: ${clip(e.action, 90)}${e.details ? ` · ${clip(e.details, 50)}` : ""}`, "check");
  } else if (e.type === "provider-switched") {
    noteLine(`Now running on ${e.label}. This starts a new conversation.`, "check");
  } else if (e.type === "setup") {
    closeStepGroup();
    log.querySelector(".gp-setup:not([data-resolved])")?.remove();
    add(setupCard(e.prompt));
  } else if (e.type === "setup-error") {
    const card = log.querySelector(".gp-setup:not([data-resolved])");
    if (card) {
      card.querySelector(".gp-setup-err").textContent = e.message;
      card.querySelector(".gp-setup-err").hidden = false;
      card.querySelector("button[type=submit]").disabled = false;
      card.querySelector("button[type=submit]").lastChild.textContent = "Save";
      if (e.kind === "key") card.querySelector("#setup-key").value = "";
      if (e.host) { // an address that isn't Microsoft's: only when the user says so
        card.querySelector(".gp-setup-trust").hidden = false;
        Object.assign(card.querySelector(".gp-setup-trust input"), { checked: false, value: e.host });
      }
    }
  } else if (e.type === "setup-done") {
    const card = log.querySelector(".gp-setup:not([data-resolved])");
    if (card) {
      const row = e.mode === "login"
        ? resolvedRow("ok", "check", "Using your Claude Code login", "no API key needed")
        : e.mode === "provider"
          ? resolvedRow("key", "lock", `${e.label} connected`, e.model ? `running on ${e.model}` : "saved on this device")
        : e.mode === "token"
          ? resolvedRow("key", "lock", "Claude login connected", "isolated from Claude Code")
          : resolvedRow("key", "lock", "API key saved", "Ghost-Prime now runs on its own account");
      row.dataset.resolved = "1";
      card.replaceWith(row);
      if (e.note) noteLine(e.note);
    }
  }
  updateThinking();
  renderStatus();
}
ipc.on("agent:event", onAgentEvent);

function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}

// ---------- Cards ----------

function resolvedRow(kind, iconName, label, detail, strike) {
  return el("div", { className: `gp-resolved ${kind}`, role: "status" },
    el("span", { className: "gp-resolved-ic" }, icon(iconName)),
    el("span", { className: "what" }, el("b", { textContent: label }), " · ", strike ? el("s", { textContent: detail }) : detail),
    el("time", { textContent: now() }));
}

function resolveCard(card, value) {
  card.dataset.resolved = "1";
  pendingCards = Math.max(0, pendingCards - 1);
  let row;
  if (card.classList.contains("gp-approve")) {
    const what = card.dataset.what;
    row = value ? resolvedRow("ok", "check", "Approved", what) : resolvedRow("no", "x", "Denied", what, true);
  } else {
    const secret = card.dataset.secret === "1";
    row = secret
      ? resolvedRow("key", "lock", "Sent", el("span", { className: "gp-mask", textContent: "••••••" }))
      : resolvedRow("ok", "check", "You replied", String(value));
  }
  row.dataset.qid = card.dataset.qid;
  row.dataset.resolved = "1";
  card.replaceWith(row);
  if (value === false) noteLine("Nothing was done");
  updateThinking();
  renderStatus();
  $("#prompt").focus();
}

// The agent pausing itself (pause_for, electron/agent-run.js pauseRun): a countdown, then it carries on.
const mmss = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; };
function timerCard(e) {
  const left = el("span", { className: "gp-timer-left", textContent: mmss(e.until - Date.now()) });
  const bar = el("i");
  const skip = el("button", { className: "gp-btn gp-btn-ghost gp-timer-skip", type: "button", textContent: "Continue now" });
  const card = el("section", { className: "gp-timer", role: "timer", "aria-live": "off" },
    el("div", { className: "gp-timer-head" }, icon("update"), el("p", { className: "gp-kicker", textContent: "Ghost-Prime is waiting" }), left),
    el("p", { className: "gp-timer-why", textContent: e.reason || `Waiting ${mmss(e.ms)}` }),
    e.then ? el("p", { className: "gp-timer-then", textContent: `Then: ${e.then}` }) : null,
    el("div", { className: "gp-timer-bar" }, bar), skip);
  card.dataset.qid = e.id;
  const tick = () => {
    if (card.dataset.resolved || !card.isConnected) return clearInterval(card._t);
    const rest = e.until - Date.now();
    left.textContent = mmss(rest);
    bar.style.width = `${Math.min(100, Math.max(0, 100 - (rest / e.ms) * 100))}%`;
  };
  tick();
  card._t = setInterval(tick, 1000);
  skip.onclick = () => { ipc.send("agent:answer", { id: e.id, value: "skip" }); endTimerCard(card, "skip"); };
  return card;
}
function endTimerCard(card, value) {
  if (card.dataset.resolved) return;
  card.dataset.resolved = "1";
  clearInterval(card._t);
  card.classList.add("is-done");
  card.querySelector(".gp-timer-skip")?.remove();
  card.querySelector(".gp-kicker").textContent = value === "done" ? "Waited · carrying on" : value === "skip" ? "Ended early · carrying on" : "Stopped";
  card.querySelector(".gp-timer-left").textContent = "";
  card.querySelector(".gp-timer-bar i").style.width = value === "done" ? "100%" : card.querySelector(".gp-timer-bar i").style.width;
}

function askCard(e) {
  const secret = /password|passcode|\bpin\b|\bcode\b|otp|2fa/i.test(e.question);
  const input = el("input", { className: `gp-field${/\bcode\b|otp|2fa/i.test(e.question) ? " code" : ""}`, id: `ask-${e.id}`, autocomplete: "off",
    type: /password|passcode|\bpin\b/i.test(e.question) ? "password" : "text",
    placeholder: /\bcode\b/i.test(e.question) ? "000000" : "Your answer…" });
  const row = el("form", { className: "gp-ask-row" },
    el("label", { className: "gp-sr", htmlFor: input.id, textContent: "Your answer" }), input,
    el("button", { className: "gp-btn gp-btn-primary", type: "submit", style: "height:38px", textContent: "Send" }));
  const card = el("section", { className: "gp-ask" },
    el("div", { className: "gp-ask-head" }, icon("key"), el("p", { className: "gp-kicker", textContent: "Ghost-Prime needs your input" })),
    el("p", { className: "gp-ask-q", textContent: e.question }), row,
    secret ? el("p", { className: "gp-ask-help" }, icon("lock"), "Only typed into the page. Never shown here again.") : null);
  card.dataset.qid = e.id;
  card.dataset.secret = secret ? "1" : "0";
  row.onsubmit = (ev) => {
    ev.preventDefault();
    if (!input.value.trim()) return;
    ipc.send("agent:answer", { id: e.id, value: input.value });
    resolveCard(card, input.value);
  };
  setTimeout(() => input.focus(), 60);
  return card;
}

// Splits "Place order: Anker hub" into a verb and an item, pulls out a price, and
// turns "Key: value · Key: value" details into rows.
function approvalCard(e) {
  // The ghost's proposals (a connector): ui/gp-build-card.js, electron/ghost-builds.js.
  if (e.card && window.gpBuildCard) {
    const bc = window.gpBuildCard(e, (choice, value) => {
      ipc.send("agent:answer", { id: e.id, value });
      resolveCard(bc, value);
    });
    if (bc) {
      bc.classList.add("gp-approve");
      bc.dataset.qid = e.id;
      bc.dataset.what = String(e.action ?? "");
      focusDecision(bc, bc.querySelector("button.pri"));
      return bc;
    }
  }
  const action = String(e.action ?? "");
  const details = String(e.details ?? "");
  const [verb, item] = /^([^:]{2,32}):\s*(.+)$/.test(action) ? action.match(/^([^:]{2,32}):\s*(.+)$/).slice(1) : ["Ghost-Prime wants to", action];
  const amt = (action.match(/\$\s?\d[\d,]*(\.\d{2})?/) ?? details.match(/\$\s?\d[\d,]*(\.\d{2})?/) ?? [""])[0];
  const parts = details.split(/\s·\s|\n|;\s/).map((s) => s.trim()).filter(Boolean);
  const rows = [];
  const loose = [];
  for (const p of parts) {
    const m = p.match(/^([^:]{1,24}):\s*(.+)$/);
    if (m) rows.push(el("div", {}, el("dt", { textContent: m[1] }), el("dd", { textContent: m[2] })));
    else if (rows.length) rows.at(-1).lastChild.textContent += ` · ${p}`; // "Ship to: Home · 221 Ember Lane"
    else loose.push(p);
  }

  const answer = (value) => { ipc.send("agent:answer", { id: e.id, value }); resolveCard(card, value); };
  const deny = el("button", { className: "gp-btn gp-btn-glass", type: "button", onclick: () => answer(false) },
    icon("x"), "Deny", el("kbd", { className: "gp-kbd", textContent: "Esc" }));
  const approve = el("button", { className: "gp-btn gp-btn-primary", type: "button", onclick: () => answer(true) },
    icon("check"), "Approve", el("kbd", { className: "gp-kbd on-accent" }, icon("enter")));

  const card = el("section", { className: "gp-approve" },
    el("span", { className: "gp-approve-ring", ariaHidden: "true" }),
    el("div", { className: "gp-approve-head" },
      el("span", { className: "gp-approve-icon" }, icon("shield")),
      el("div", {}, el("p", { className: "gp-kicker", textContent: "Needs your approval" }),
        el("h3", { className: "gp-approve-title", textContent: "Approve this action?" }))),
    el("div", { className: `gp-approve-what${amt ? "" : " no-amt"}` },
      el("span", { className: "gp-approve-verb", textContent: verb }),
      el("span", { className: "gp-approve-item", textContent: item.replace(amt, "").replace(/[,·\s]+$/, "") || item }),
      amt ? el("span", { className: "gp-approve-amt", textContent: amt.replace(/\s/g, "") }) : null),
    loose.length ? el("p", { className: "gp-approve-desc", textContent: loose.join(" · ") }) : null,
    el("dl", { className: "gp-approve-dl" }, ...rows),
    el("div", { className: "gp-approve-actions" }, deny, approve),
    // Raised by a permission rule (electron/permissions.js): approve and remember the choice for the site.
    // Secondary choices sit under the main pair as quiet links, the stronger one on the right.
    e.perm?.site ? el("div", { className: "gp-approve-always" },
      el("button", { className: "gp-btn gp-btn-ghost sm", type: "button",
        onclick: () => { ipc.send("permissions:always", { site: e.perm.site, category: e.perm.category, policy: "ask" }); answer(true); } }, "Approve · always ask"),
      e.perm.offerAlways ? el("button", { className: "gp-btn gp-btn-ghost sm", type: "button",
        onclick: () => { ipc.send("permissions:always", { site: e.perm.site, category: e.perm.category, policy: "allow" }); answer(true); } }, "Always allow on this site") : null) : null,
    e.perm?.site ? null : el("p", { className: "gp-approve-note", textContent: "Nothing happens until you choose." }));
  card.dataset.qid = e.id;
  card.dataset.what = action;
  card.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") { ev.stopPropagation(); answer(false); }
  });
  focusDecision(card, approve);
  return card;
}

// A card that needs a decision takes focus only when the user isn't typing somewhere else, and for its
// first moment ignores Enter and Space: a key meant for the composer or the address bar must never
// approve a purchase, a send or a delete the user hasn't read. Clicks work at once.
let lastKeyAt = 0; // the last key pressed anywhere in this window (focusDecision)
document.addEventListener("keydown", () => { lastKeyAt = Date.now(); }, true);
function focusDecision(card, button) {
  const shown = Date.now();
  const early = (ev) => (ev.key === "Enter" || ev.key === " ") && Date.now() - shown < 700;
  card.addEventListener("keydown", (ev) => { if (early(ev)) { ev.preventDefault(); ev.stopPropagation(); } }, true);
  card.addEventListener("keyup", (ev) => { if (early(ev)) { ev.preventDefault(); ev.stopPropagation(); } }, true);
  setTimeout(() => {
    const a = document.activeElement;
    // Typing: a text field that has something in it, or a key pressed in the last moment. An empty composer
    // (where focus sits after sending) doesn't count, so the card's Enter / Esc keys still work there.
    const field = a && a !== document.body && a.matches?.("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
    const typing = field && (String(a.value ?? a.textContent ?? "").trim() !== "" || Date.now() - lastKeyAt < 1200);
    if (!typing && button?.isConnected) button.focus({ preventScroll: true });
  }, 60);
}

// Connecting Ghost-Prime: Claude (isolated login token or API key) or another provider.
function setupCard(prompt) {
  // Two isolated Claude ways in come first, then the other providers (src/providers.js),
  // chosen with the chips; the less common ones sit behind "More". Using the Claude Code
  // login directly is offered last, as it shares Claude Code's config folder.
  const provider = (id, chip, text, placeholder, help, extra = {}) => ({ chip, text, placeholder, help, ...extra,
    send: (value, base, model, trust) => ipc.send("agent:provider", { id, key: value, base, model, trust, prompt }) });
  const MODES = {
    token: {
      chip: "Claude login (isolated)",
      text: "Runs on your Claude plan, but separate from Claude Code: it never sees your Claude Code settings, CLAUDE.md, history or other projects. In a terminal, run claude setup-token, sign in, and paste the token it prints.",
      placeholder: "sk-ant-oat…",
      help: "Stored encrypted on this device. The token only lets Ghost-Prime make requests on your plan.",
      send: (value) => ipc.send("agent:token", { token: value, prompt }),
    },
    key: {
      chip: "Anthropic key",
      text: "Runs on its own Anthropic API key, fully separate from Claude Code and your claude.ai account. Usage is billed to the key.",
      placeholder: "sk-ant-api…",
      help: "Checked with Anthropic, then encrypted on this device. Get a key at console.anthropic.com.",
      send: (value) => ipc.send("agent:key", { key: value, prompt }),
    },
    gemini: provider("gemini", "Gemini", "Runs on Google's Gemini with a free AI Studio key.", "AIza…",
      "Checked with Google, then encrypted on this device. Get a free key at aistudio.google.com/apikey."),
    openai: provider("openai", "OpenAI", "Runs on OpenAI's GPT models. Usage is billed to the key.", "sk-…",
      "Checked with OpenAI, then encrypted on this device. Get a key at platform.openai.com/api-keys."),
    openrouter: provider("openrouter", "OpenRouter", "One key for models from Anthropic, OpenAI, Google, Meta, DeepSeek, Qwen and more. Pick the model from the chip after.", "sk-or-…",
      "Checked with OpenRouter, then encrypted on this device. Get a key at openrouter.ai/keys."),
    groq: provider("groq", "Groq", "Very fast open models (Llama, GPT-OSS) with a generous free tier.", "gsk_…",
      "Checked with Groq, then encrypted on this device. Get a key at console.groq.com/keys.", { more: true }),
    mistral: provider("mistral", "Mistral", "Mistral's models, made in Europe.", "Mistral API key",
      "Checked with Mistral, then encrypted on this device. Get a key at console.mistral.ai.", { more: true }),
    xai: provider("xai", "Grok", "xAI's Grok models. Usage is billed to the key.", "xai-…",
      "Checked with xAI, then encrypted on this device. Get a key at console.x.ai.", { more: true }),
    deepseek: provider("deepseek", "DeepSeek", "Low-cost DeepSeek models. They can't see screenshots, so Ghost-Prime works from the page's text.", "sk-…",
      "Checked with DeepSeek, then encrypted on this device. Get a key at platform.deepseek.com.", { more: true }),
    azure: provider("azure", "Azure", "Models in your own Azure OpenAI or AI Foundry resource, billed by Azure. Enter its address, the name you gave the deployment, and one of the resource's two keys.", "Key 1 or Key 2",
      "Address and keys are on your project's page at ai.azure.com. Saving sends one tiny test message (a fraction of a cent); the key is encrypted on this device.",
      { more: true, base: "", needsBase: true, keepKey: true, baseHint: "https://my-resource.openai.azure.com", modelHint: "Deployment name, e.g. gpt-6-luna" }),
    custom: provider("custom", "Custom server", "Any OpenAI-compatible server: vLLM, Together, LM Studio… Enter its address, a key if it needs one, and the model.", "API key (optional)",
      "The key is encrypted on this device.", { more: true, optionalKey: true, base: "", needsBase: true, baseHint: "http://localhost:1234/v1", modelHint: "Model name" }),
  };
  let mode = "token";
  const input = el("input", { className: "gp-field", id: "setup-key", type: "password", autocomplete: "off", spellcheck: false });
  const baseIn = el("input", { className: "gp-field", type: "url", spellcheck: false, hidden: true, ariaLabel: "Server address" });
  const modelIn = el("input", { className: "gp-field", spellcheck: false, hidden: true, ariaLabel: "Model" });
  const trustIn = el("input", { type: "checkbox", style: "margin:0;accent-color:var(--gp-accent)" });
  const trust = el("label", { className: "gp-ask-help gp-setup-trust", hidden: true, style: "color:var(--gp-text-2)" }, trustIn, "Use this address anyway");
  const submit = el("button", { className: "gp-btn gp-btn-primary", type: "submit", style: "height:38px" }, "Save");
  const err = el("p", { className: "gp-ask-help gp-setup-err", hidden: true });
  const form = el("form", { className: "gp-ask-row" }, el("label", { className: "gp-sr", htmlFor: "setup-key", textContent: "Token or API key" }), input, submit);
  const text = el("p", { className: "gp-ask-q" });
  const help = el("p", { className: "gp-ask-help" });
  const chip = (id, m) => {
    const c = el("button", { className: "gp-chip", type: "button", textContent: m.chip, onclick: () => setMode(id) });
    c.dataset.mode = id;
    return c;
  };
  const moreRow = el("div", { className: "gp-setup-modes gp-setup-more", hidden: true },
    ...Object.entries(MODES).filter(([, m]) => m.more).map(([id, m]) => chip(id, m)));
  const moreBtn = el("button", { className: "gp-chip", type: "button", textContent: "More…",
    onclick: () => { moreRow.hidden = !moreRow.hidden; moreBtn.classList.toggle("is-open", !moreRow.hidden); } });
  const chips = el("div", { className: "gp-setup-modes" },
    ...Object.entries(MODES).filter(([, m]) => !m.more).map(([id, m]) => chip(id, m)), moreBtn);
  function setMode(id) {
    const was = MODES[mode], m = MODES[id];
    if (was.needsBase) Object.assign(was, { base: baseIn.value, model: modelIn.value }); // each keeps what was typed for it
    mode = id;
    text.textContent = m.text;
    help.replaceChildren(icon("lock"), m.help);
    input.placeholder = m.placeholder;
    baseIn.hidden = modelIn.hidden = !m.needsBase;
    Object.assign(baseIn, { value: m.base ?? "", placeholder: m.baseHint ?? "" });
    Object.assign(modelIn, { value: m.model ?? "", placeholder: m.modelHint ?? "" });
    if (was.keepKey && was !== m) input.value = "";
    trust.hidden = true; trustIn.checked = false;
    submit.lastChild.textContent = "Save";
    err.hidden = true;
    for (const c of card.querySelectorAll(".gp-chip[data-mode]")) c.classList.toggle("is-selected", c.dataset.mode === id);
    (m.needsBase ? baseIn : input).focus();
  }
  const card = el("section", { className: "gp-ask gp-setup" },
    el("div", { className: "gp-ask-head" }, icon("key"), el("p", { className: "gp-kicker", textContent: "Connect Ghost-Prime" })),
    chips, moreRow, text, baseIn, modelIn, form, err, trust, help,
    el("div", { className: "gp-note-line", textContent: "or" }),
    el("button", { className: "gp-btn gp-btn-ghost sm gp-setup-login", type: "button", onclick: () => ipc.send("agent:use-login", { prompt }) },
      "Use my Claude Code login directly"),
    el("p", { className: "gp-ask-help", textContent: "No setup, but it shares Claude Code's config folder. Ghost-Prime still keeps its own memory." }));
  form.onsubmit = (ev) => {
    ev.preventDefault();
    const m = MODES[mode];
    if (!input.value.trim() && !m.optionalKey) return;
    if (m.needsBase && !baseIn.value.trim()) { baseIn.focus(); return; }
    err.hidden = true;
    submit.disabled = true;
    submit.lastChild.textContent = "Checking…";
    m.send(input.value, baseIn.hidden ? undefined : baseIn.value, modelIn.hidden ? undefined : modelIn.value, trustIn.checked ? trustIn.value : undefined);
    if (!m.keepKey) input.value = "";
  };
  setMode("token");
  setTimeout(() => input.focus(), 60);
  return card;
}

// ---------- Chat history ----------

const chatsPanel = $("#chats");
let currentChatId = null;
let chatList = [];

function chatDay(ts) {
  const d = new Date(ts), today = new Date(), y = new Date(Date.now() - 86400000);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString([], { month: "long", day: "numeric", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

// Each chat shows the last page its agent was on; chats whose page is open in a tab come first, under
// "Your open tabs", with "Continue in this tab" (it goes to that tab and opens the chat there).
const chatHost = (u) => { try { const x = new URL(u); return x.protocol === "file:" ? "file" : x.hostname.replace(/^www\./, ""); } catch { return ""; } };
function chatRow(c, i) {
  const time = new Date(c.updated).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const page = c.page ? el("span", { className: "gp-chat-page", title: c.page.url },
    el("span", { className: "gp-chat-fav", textContent: (chatHost(c.page.url)[0] ?? "·").toUpperCase() }),
    el("span", { className: "gp-chat-host", textContent: chatHost(c.page.url) }),
    c.page.title ? el("span", { className: "gp-chat-ptitle", textContent: ` · ${c.page.title}` }) : null) : null;
  const open = el("button", { className: "gp-chat-open", type: "button", title: c.title },
    el("b", { textContent: c.title }), el("small", { textContent: `${time} · ${c.turns} message${c.turns === 1 ? "" : "s"}` }), page);
  open.onclick = () => { ipc.send(c.openTab != null ? "chats:continue" : "chats:open", c.openTab != null ? { id: c.id, tab: c.openTab } : c.id); showChats(false); };
  const cont = c.openTab != null ? el("button", { className: "gp-btn gp-btn-glass sm gp-chat-cont", type: "button", textContent: "Continue in this tab", title: `Go to ${c.openTitle || chatHost(c.page.url)} and carry on this chat there` }) : null;
  if (cont) cont.onclick = () => { ipc.send("chats:continue", { id: c.id, tab: c.openTab }); showChats(false); };
  const del = el("button", { className: "gp-ibtn sm", type: "button", ariaLabel: "Delete chat", title: "Delete chat" }, icon("x"));
  del.onclick = () => {
    ipc.send("chats:delete", c.id);
    chatList = chatList.filter((x) => x.id !== c.id);
    if (c.id === currentChatId) currentChatId = null;
    renderChatList();
  };
  const row = el("div", { className: `gp-chat-row${c.id === currentChatId ? " is-current" : ""}${c.openTab != null ? " is-open-tab" : ""}`, role: "listitem" }, open, cont, del);
  row.style.animationDelay = `${Math.min(i, 12) * 25}ms`;
  return row;
}
function renderChatList() {
  const q = $("#chats-q").value.trim().toLowerCase();
  const items = chatList.filter((c) => !q || c.title.toLowerCase().includes(q) || (c.page && `${c.page.url} ${c.page.title}`.toLowerCase().includes(q)));
  const list = $("#chats-list");
  if (!items.length) {
    list.replaceChildren(el("p", { className: "gp-chats-empty", textContent: q ? "No chats match." : "Conversations you have with Ghost-Prime show up here." }));
    return;
  }
  const nodes = [];
  let i = 0;
  const inTabs = items.filter((c) => c.openTab != null);
  if (inTabs.length) { nodes.push(el("p", { className: "gp-chat-day", textContent: "Your open tabs" })); for (const c of inTabs) nodes.push(chatRow(c, i++)); }
  let lastDay = "";
  for (const c of items.filter((c) => c.openTab == null)) {
    const day = chatDay(c.updated);
    if (day !== lastDay) nodes.push(el("p", { className: "gp-chat-day", textContent: (lastDay = day) }));
    nodes.push(chatRow(c, i++));
  }
  list.replaceChildren(...nodes);
}

async function showChats(show = chatsPanel.hidden) {
  if (show && running) return; // can't switch conversations mid-task
  chatsPanel.hidden = !show;
  if (show) { $("#tasks").hidden = true; $("#tasks-btn").setAttribute("aria-expanded", "false"); }
  $("#chat-history").setAttribute("aria-expanded", String(show));
  if (!show) return;
  chatList = await ipc.invoke?.("chats:list").catch(() => []) ?? [];
  $("#chats-q").value = "";
  renderChatList();
  $("#chats-q").focus();
}
$("#chat-history").onclick = () => showChats();
$("#chats-q").addEventListener("input", renderChatList);

// Redraw a saved chat exactly, without entrance animations, then settle anything
// that was still in progress when it was saved.
// live: another tab's chat as it stands now (main.js shows it when you switch tabs, agent-run.js
// showChat): its open cards stay answerable (pending), its running steps keep running.
const emptyTpl = $("#empty")?.cloneNode(true);
function showEmpty() {
  if (!emptyTpl || $("#empty")) return;
  const empty = emptyTpl.cloneNode(true);
  for (const chip of empty.querySelectorAll(".gp-chip")) chip.onclick = () => sendPrompt(chip.dataset.prompt);
  log.append(empty);
}
ipc.on("chat:load", ({ id, events, resumable, live = false, running: isRunning = false, pending: open = [] }) => {
  currentChatId = id;
  setFollowing(true);
  log.replaceChildren();
  steps = null;
  stepRows.clear();
  runningSteps = 0;
  pendingCards = 0;
  needByline = true;
  runSteps = 0;
  currentStep = "";
  window.gpPlan?.reset?.();
  if (live) $("#foot-l").textContent = "Ctrl+E to show or hide";
  if (live && !events.length) { // a tab without a chat: the sidebar as it starts
    showEmpty();
    updateThinking();
    renderStatus();
    return;
  }
  log.classList.add("replaying");
  const lastPlan = events.findLastIndex((e) => e.type === "plan-run");
  const lastUser = events.findLastIndex((e) => e.type === "user");
  events.forEach((e, i) => {
    if (e.type === "user") {
      closeStepGroup();
      add(el("div", { className: "gp-msg-user", textContent: e.text }));
      needByline = true;
      runSteps = 0;
      currentStep = "";
    } else if (e.type === "plan-run") { // the approved plan of a run (ui/fx-plan.js); the last one stays live while it runs
      const card = window.gpPlan?.replay?.(e.steps ?? [], { live: live && isRunning && i === lastPlan && i > lastUser });
      if (card) add(card);
    } else onAgentEvent(e);
  });
  const stillOpen = new Set(live ? open : []);
  for (const card of log.querySelectorAll(".gp-approve:not([data-resolved]), .gp-ask:not(.gp-plan):not([data-resolved])")) {
    if (stillOpen.has(card.dataset.qid)) continue;
    const row = resolvedRow("no", "x", "Not answered", card.dataset.what || card.querySelector(".gp-ask-q")?.textContent || "");
    row.dataset.resolved = "1";
    card.replaceWith(row);
  }
  if (!(live && isRunning)) {
    for (const row of log.querySelectorAll(".gp-step.is-run")) {
      row.className = "gp-step is-fail";
      row.querySelector(".gp-st").replaceChildren(icon("x"));
      row.querySelector(".gp-step-txt").classList.remove("gp-shimmer");
    }
    closeStepGroup();
  }
  pendingCards = log.querySelectorAll(".gp-approve:not([data-resolved]), .gp-ask:not(.gp-plan):not([data-resolved])").length;
  runningSteps = log.querySelectorAll(".gp-step.is-run").length;
  if (!live) noteLine(resumable ? "Ghost-Prime remembers this conversation; keep going" : "Ghost-Prime starts fresh from here (this chat ran on a different account)", resumable ? "play" : null);
  requestAnimationFrame(() => requestAnimationFrame(() => log.classList.remove("replaying")));
  updateThinking();
  renderStatus();
  if (!live) prompt.focus(); // not when switching tabs: focus stays where it was (the address bar on a new tab)
});

// ---------- Status: header, run bar, composer, footer ----------

function renderStatus() {
  const waiting = running && !paused && !queued && pendingCards > 0;
  const working = running && !paused && !waiting && !queued;
  const isThinking = working && runningSteps === 0;
  const state = paused ? "paused" : waiting ? "waiting" : working ? "working" : queued ? "waiting" : "idle";

  $("#sb").className = `gp-sb is-${state}`;
  body.classList.toggle("agent-waits", state === "waiting"); // for what lies outside the sidebar (fx-agent.css, fx-glass.css)
  $("#sb-mark").setAttribute("class", `gp-mark is-${isThinking ? "thinking" : state}`);
  const approval = !!log.querySelector(".gp-approve:not([data-resolved])");
  // In "PC app" chat mode (ui/fx-appchat.js) the status line is the app connection's.
  if (!body.classList.contains("is-appchat")) $("#sb-status").textContent = paused ? "Paused · you have control"
    : queued ? "Queued · waits for another tab's chat"
    : waiting ? (approval ? "Waiting for your approval" : "Waiting for your answer")
    : isThinking ? "Thinking…"
    : working ? `Working · step ${runSteps}`
    : "Ready";

  const runbar = $("#runbar");
  runbar.hidden = !running;
  $("#run-live").hidden = paused;
  $("#run-live").className = `gp-live${waiting ? " wait" : ""}`;
  $("#run-hand").hidden = !paused;
  $("#run-title").textContent = paused ? "You have control." : queued ? "Queued" : waiting ? "Waiting for you" : isThinking ? "Thinking…" : "Working…";
  $("#run-sub").textContent = paused ? "Ghost-Prime is paused."
    : queued ? "Starts when a chat in another tab finishes"
    : waiting ? (approval ? "Approve or deny to continue" : "Answer to continue")
    : isThinking ? "Deciding the next step" : currentStep;
  const take = $("#takeover");
  take.className = `gp-btn ${paused ? "gp-btn-primary" : "gp-btn-glass"} sm`;
  take.replaceChildren(icon(paused ? "play" : "hand"), paused ? "Resume" : "Take over");

  const send = $("#send");
  send.classList.toggle("is-stop", running && !$("#prompt").value.trim()); // with text typed, it queues instead (renderQueue)
  send.setAttribute("aria-label", running ? "Stop Ghost-Prime (Esc)" : "Send");
  send.title = running ? "Stop (Esc)" : "Send (Enter)";
  $("#prompt").placeholder = paused ? "Paused. Resume when you're ready…"
    : running ? "Working… type to queue a message, Esc to stop" : "Ask Ghost-Prime to do anything…";
  $("#new-chat").disabled = running;
  $("#foot-r").textContent = running ? "Esc to stop" : "Shift+Enter for a new line";
}

// ---------- Composer & controls ----------

const prompt = $("#prompt");
function autosize() {
  prompt.style.height = "auto";
  prompt.style.height = `${Math.min(prompt.scrollHeight, 168)}px`;
}
prompt.addEventListener("input", autosize);
prompt.addEventListener("input", () => { if (running) renderStatus(); }); // the send button: Stop when empty, queue when there's text
prompt.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    $("#composer").requestSubmit();
  }
});

function sendPrompt(text) {
  if (running || !text.trim()) return;
  closeStepGroup();
  add(el("div", { className: "gp-msg-user", textContent: text.trim() }));
  scrollDown(true);
  needByline = true;
  runSteps = 0;
  currentStep = "";
  if (!text.trim().startsWith("/") && window.gpPlan?.send(text.trim())) return; // its plan shows first (ui/fx-plan.js); "/" commands go straight on (electron/slash.js)
  ipc.send("agent:send", text.trim());
}

// The send button doubles as Stop while a task runs.
// Background tasks (electron/jobs.js): the Background chip or Alt+Enter sends the request there.
const bgToggle = $("#bg-toggle");
bgToggle.onclick = () => bgToggle.setAttribute("aria-pressed", String(bgToggle.getAttribute("aria-pressed") !== "true"));
function startBackground(text) {
  text = text.trim();
  if (!text) return;
  if (window.gpPlan?.background(text)) { prompt.value = ""; autosize(); return; } // its plan waits in Tasks (ui/fx-plan.js)
  ipc.send("jobs:start", { prompt: text });
  prompt.value = "";
  autosize();
  noteLine(`Started in the background: ${clip(text, 60)}. Follow it in Tasks.`, "play");
}
prompt.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.altKey && !e.isComposing) { e.preventDefault(); e.stopImmediatePropagation(); startBackground(prompt.value); }
}, true);

// The options popover (#composer-opts): Background, Plan (ui/fx-plan.js), Model.
// Toggles keep it open; Model closes it. Arrow keys move, Escape closes.
const optsBtn = $("#composer-opts");
const optsPop = $("#composer-pop");
const optItems = () => [...optsPop.querySelectorAll("button:not([hidden])")];
function showOpts(open, focusFirst = false) {
  optsPop.hidden = !open;
  optsBtn.setAttribute("aria-expanded", String(open));
  optsBtn.classList.toggle("is-on", open);
  if (open && focusFirst) optItems()[0]?.focus();
}
optsBtn.onclick = (e) => showOpts(optsPop.hidden, e.detail === 0); // keyboard: focus the first row
optsBtn.addEventListener("keydown", (e) => {
  if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); showOpts(true, true); }
  if (e.key === "Escape" && !optsPop.hidden) { e.preventDefault(); e.stopPropagation(); showOpts(false); }
});
optsPop.addEventListener("keydown", (e) => {
  const items = optItems();
  const i = items.indexOf(document.activeElement);
  if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus(); }
  else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); showOpts(false); optsBtn.focus(); }
});
optsPop.addEventListener("focusout", (e) => { if (!optsPop.contains(e.relatedTarget) && e.relatedTarget !== optsBtn && e.relatedTarget) showOpts(false); });
document.addEventListener("pointerdown", (e) => { if (!optsPop.hidden && !optsPop.contains(e.target) && !optsBtn.contains(e.target)) showOpts(false); }, true);
$("#model").addEventListener("click", () => showOpts(false));

// Composer tags: what differs from the defaults shows as a small tag in the row (Background on,
// a plan setting for this message); clicking Background or Plan puts it back.
function syncTags() {
  const box = $("#composer-tags");
  const bgOn = bgToggle.getAttribute("aria-pressed") === "true";
  const plan = $("#plan-toggle");
  const planOver = plan?.getAttribute("aria-pressed") === "true";
  const tag = (id, text, title, onclick) => {
    let t = document.getElementById(id);
    if (!t) { t = el("button", { id, className: "gp-ctag is-clear", type: "button" }); box.append(t); }
    t.textContent = text; t.title = title; t.onclick = onclick;
    return t;
  };
  tag("tag-bg", "Background", "Runs in the background (Alt+Enter does this once). Click to turn off.", () => { bgToggle.click(); prompt.focus(); }).hidden = !bgOn;
  tag("tag-plan", `Plan: ${plan?.dataset.mode === "always" ? "on" : plan?.dataset.mode === "never" ? "off" : "auto"}`, "This message's plan setting. Click to go back to the default.", () => {
    for (let n = 0; n < 3 && plan.getAttribute("aria-pressed") === "true"; n++) plan.click();
    prompt.focus();
  }).hidden = !planOver;
  optsBtn.classList.toggle("has-set", bgOn || planOver);
}
new MutationObserver(syncTags).observe(optsPop, { subtree: true, childList: true, attributes: true, attributeFilter: ["aria-pressed", "data-mode"] });
syncTags();

// ---------- Message queue: type while Ghost-Prime works; each message goes when the run before it ends ----------
// Per tab (each tab has its own chat). Stopping the run yourself holds the queue: click a message to send it.
const queues = new Map(); // tab id → [text]
let stopAsked = false;
const queueOf = () => { const k = statusTab ?? "none"; if (!queues.has(k)) queues.set(k, []); return queues.get(k); };
function renderQueue() {
  let box = $("#msg-queue");
  if (!box) { box = el("div", { id: "msg-queue", className: "gp-queue" }); $("#composer").prepend(box); }
  const q = queueOf();
  box.hidden = !q.length;
  box.replaceChildren(...q.map((text, i) => {
    const send = el("button", { type: "button", className: "gp-queue-text", textContent: text, title: running ? "Sends when Ghost-Prime finishes" : "Send now" });
    send.onclick = () => { if (!running) { q.splice(i, 1); renderQueue(); sendPrompt(text); } };
    const x = el("button", { type: "button", className: "gp-queue-x", textContent: "×", title: "Remove from the queue" });
    x.setAttribute("aria-label", "Remove from the queue");
    x.onclick = () => { q.splice(i, 1); renderQueue(); };
    return el("div", { className: "gp-queue-item" }, el("span", { className: "gp-queue-n", textContent: `${i + 1}` }), send, x);
  }));
}
function queueMessage(text) {
  if (!text.trim()) return;
  queueOf().push(text.trim());
  prompt.value = "";
  autosize();
  renderQueue();
  renderStatus(); // the box is empty again: the button is Stop again
}
// A run in this tab just ended: send the next queued message, unless the user stopped it.
function runEnded() {
  const q = queueOf();
  if (stopAsked) { stopAsked = false; if (q.length) noteLine(`Stopped. ${q.length} queued message${q.length > 1 ? "s wait" : " waits"}: click one to send it.`, "hand"); return; }
  if (q.length) setTimeout(() => { if (!running && q.length) { const next = q.shift(); renderQueue(); sendPrompt(next); } }, 400);
}

$("#composer").onsubmit = (e) => {
  e.preventDefault();
  if (bgToggle.getAttribute("aria-pressed") === "true" && prompt.value.trim()) return startBackground(prompt.value);
  if (running && prompt.value.trim()) return queueMessage(prompt.value); // typed while it works: queue it
  if (running) { stopAsked = true; return ipc.send("agent:stop"); }
  sendPrompt(prompt.value);
  prompt.value = "";
  autosize();
};
for (const chip of document.querySelectorAll(".gp-chip")) chip.onclick = () => sendPrompt(chip.dataset.prompt);

document.addEventListener("keydown", (e) => {
  // Escape stops a task only from inside the open sidebar (the composer); elsewhere it just closes
  // things, so dismissing a popup, a drawer or the sidebar never interrupts Ghost-Prime's work.
  if (e.key === "Escape" && !body.classList.contains("sb-closed") && document.activeElement?.closest(".gp-sbslot")) {
    const opener = !chatsPanel.hidden ? $("#chat-history") : !tasksPanel.hidden ? $("#tasks-btn") : null;
    if (opener) { closeDrawers(); opener.focus({ preventScroll: true }); }
    else if (running) { stopAsked = true; ipc.send("agent:stop"); }
  }
  // Forward shortcut candidates to main, which owns the key table. Real keypresses
  // are normally caught in main before they reach the page; this covers the rest.
  if (e.ctrlKey || e.metaKey || e.altKey || /^F\d+$/.test(e.key)) {
    ipc.send("shortcut", { key: e.key, control: e.ctrlKey, meta: e.metaKey, shift: e.shiftKey, alt: e.altKey });
    // Keep Ctrl+P/S/R/F5… from acting on the UI page itself; leave editing keys alone.
    if (((e.ctrlKey || e.metaKey) && e.key.length === 1 && !/^[cvxazy]$/i.test(e.key)) || /^F\d+$/.test(e.key) || (e.altKey && e.key.length === 1)) e.preventDefault();
  }
});

$("#takeover").onclick = () => ipc.send(paused ? "agent:resume" : "agent:pause");
$("#new-chat").onclick = () => {
  if (running) return;
  currentChatId = null;
  showChats(false);
  ipc.send("agent:new");
  log.replaceChildren();
  steps = null;
  stepRows.clear();
  pendingCards = 0;
  $("#foot-l").textContent = "Ctrl+E to show or hide";
  noteLine("New conversation");
  prompt.focus();
};

ipc.on("link:status", (s) => {
  linkTab = s.tab;
  renderTabs();
});

ipc.on("agent:status", (s) => {
  const wasPaused = paused;
  // A status about another tab than the last one: the sidebar switched chats, nobody took over or resumed.
  const sameTab = s.tab == null || s.tab === statusTab;
  statusTab = s.tab ?? statusTab;
  const wasRunning = running;
  running = s.running;
  paused = s.paused;
  queued = !!s.queued;
  agentTab = s.agentTab;
  tabChats = new Map((s.chats ?? []).map((c) => [c.tab, c]));
  body.classList.toggle("is-running", running);
  body.classList.toggle("is-paused", paused);
  body.classList.toggle("is-queued", queued);
  if (sameTab && paused && !wasPaused) noteLine(`You took over at ${now()}`, "hand");
  if (sameTab && !paused && wasPaused && running) noteLine("Ghost-Prime resumed", "play");
  renderTabs();
  renderToolbar();
  updateThinking();
  renderStatus();
  renderQueue(); // the shown tab's queue (it changes when the sidebar switches chats)
  if (sameTab && wasRunning && !running) runEnded();
});

// ---------- Info bars: find, permissions, downloads, saving passwords ----------

const bars = $("#bars");
new ResizeObserver(() => {
  const h = bars.offsetHeight;
  body.style.setProperty("--gp-bars-h", h ? `${h + 6}px` : "0px");
}).observe(bars);

function addBar(cls, ...children) {
  const bar = el("div", { className: `gp-bar ${cls}` }, ...children);
  bar.dataset.lg = "bar"; // a piece of glass (ui/liquid-glass.css)
  return bars.appendChild(bar);
}
const barBtn = (label, cls, onclick, extra = {}) => el("button", { className: `gp-btn ${cls} sm`, type: "button", textContent: label, onclick, ...extra });
const barIcon = (name, label, onclick) => el("button", { className: "gp-ibtn sm", type: "button", ariaLabel: label, title: label, onclick }, icon(name));

// Find in page (Ctrl+F, Enter/F3 next, Shift+Enter/Shift+F3 previous, Esc closes).
let findBar = null;
function findBarParts() {
  return { input: findBar.querySelector("input"), count: findBar.querySelector(".gp-find-count") };
}
function findStep(forward) {
  const { input } = findBarParts();
  if (input.value) ipc.send("find", { text: input.value, forward, findNext: false });
}
function closeFind() {
  if (!findBar) return;
  findBar.remove();
  findBar = null;
  ipc.send("find:stop");
}
function openFind() {
  if (!findBar) {
    const input = el("input", { className: "gp-field gp-find-input", placeholder: "Find in page", ariaLabel: "Find in page", spellcheck: false });
    findBar = addBar("gp-find", icon("search"), input, el("span", { className: "gp-find-count" }),
      barIcon("up", "Previous (Shift+Enter)", () => findStep(false)),
      barIcon("down", "Next (Enter)", () => findStep(true)),
      barIcon("x", "Close (Esc)", closeFind));
    input.addEventListener("input", () => ipc.send("find", { text: input.value, findNext: true }));
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); findStep(!e.shiftKey); }
      if (e.key === "Escape") { e.stopPropagation(); closeFind(); }
    });
  }
  const { input } = findBarParts();
  input.focus();
  input.select();
}
ipc.on("ui:find", (what) => {
  if (what === "open" || !findBar) return openFind();
  findStep(what === "next");
});
ipc.on("find:result", ({ active, matches }) => {
  if (!findBar) return;
  const { input, count } = findBarParts();
  count.textContent = input.value ? (matches ? `${active} of ${matches}` : "No results") : "";
  count.classList.toggle("none", !!input.value && !matches);
});

// Site permission prompts: camera, microphone, location, notifications…
const permBars = new Map();
ipc.on("permission:ask", ({ id, site, label }) => {
  const answer = (allow) => ipc.send("permission:answer", { id, allow });
  const b = addBar("is-alert", icon("bell"),
    el("span", { className: "gp-bar-text" }, el("b", { textContent: site }), ` wants to ${label}`),
    barBtn("Block", "gp-btn-glass", () => answer(false)),
    barBtn("Allow", "gp-btn-primary", () => answer(true)));
  permBars.set(id, b);
});
ipc.on("permission:done", (id) => { permBars.get(id)?.remove(); permBars.delete(id); });

// Downloads: toolbar indicator with a progress ring, and a bar when one finishes.
const dlBtn = $("#dl");
dlBtn.onclick = () => ipc.send("internal:open", "downloads");
let dlWasActive = false;
ipc.on("downloads", ({ count, active, progress }) => {
  dlBtn.hidden = count === 0;
  dlBtn.classList.toggle("is-active", active > 0);
  dlBtn.classList.toggle("is-indeterminate", active > 0 && progress == null);
  dlBtn.style.setProperty("--p", String(progress ?? 0));
  if (dlWasActive && !active) {
    dlBtn.classList.add("is-done");
    setTimeout(() => dlBtn.classList.remove("is-done"), 900);
  }
  dlWasActive = active > 0;
});
ipc.on("download:done", (d) => {
  const ok = d.state === "completed";
  const b = addBar(ok ? "" : "is-alert", icon(ok ? "download" : "warn"),
    el("span", { className: "gp-bar-text" }, ok ? el("b", { textContent: d.name }) : "Download failed: ", ok ? " downloaded" : el("b", { textContent: d.name })),
    ok ? barBtn("Open", "gp-btn-primary", () => { ipc.send("download:open", d.id); b.remove(); }) : null,
    ok ? barBtn("Show in folder", "gp-btn-glass", () => ipc.send("download:show", d.id)) : barBtn("Downloads", "gp-btn-glass", () => ipc.send("internal:open", "downloads")),
    barIcon("x", "Dismiss", () => b.remove()));
  setTimeout(() => b.remove(), 12000);
});

// Page screenshots: saved to Downloads and copied to the clipboard.
ipc.on("screenshot:done", ({ file, name, copied }) => {
  const b = addBar("", icon("camera"),
    el("span", { className: "gp-bar-text" }, copied ? "Screenshot saved and copied: " : "Screenshot saved: ", el("b", { textContent: name })),
    barBtn("Open", "gp-btn-primary", () => { ipc.send("file:open", file); b.remove(); }),
    barBtn("Show in folder", "gp-btn-glass", () => ipc.send("file:show", file)),
    barIcon("x", "Dismiss", () => b.remove()));
  setTimeout(() => b.remove(), 10000);
});

// Vault: after you sign in, offer to save (or update) the password.
const vaultBars = new Map();
ipc.on("vault:offer", ({ id, site, username, update }) => {
  const answer = (action) => ipc.send("vault:answer", { id, action });
  const b = addBar("gp-vault-offer", icon("key"),
    el("span", { className: "gp-bar-text" }, update ? "Update the saved password for " : "Save password for ",
      el("b", { textContent: username || site }), username ? ` on ${site}?` : "?"),
    update ? null : barBtn("Never for this site", "gp-btn-ghost", () => answer("never")),
    barBtn(update ? "Update" : "Save to Vault", "gp-btn-primary", () => answer("save")),
    barIcon("x", "Not now", () => answer("dismiss")));
  vaultBars.set(id, b);
});
// A newer build was installed by `npm run build` (main.js updater): offer to switch to it.
let updateBar = null;
ipc.on("update:ready", () => {
  if (updateBar?.isConnected) return;
  updateBar = addBar("gp-update", icon("update"),
    el("span", { className: "gp-bar-text" }, el("b", { textContent: "Ghost-Prime Browser was updated." }), " Restart to use the new version; your tabs come back."),
    barBtn("Restart", "gp-btn-primary", () => ipc.send("update:restart")),
    barIcon("x", "Later", () => updateBar.remove()));
});
ipc.on("vault:offer-done", (id) => { vaultBars.get(id)?.remove(); vaultBars.delete(id); });

// Gaming mode (electron/gaming.js): the lighter, neon look, and the offer on game sites.
ipc.on("gaming:state", ({ on }) => document.body.classList.toggle("gaming", !!on));
let gamingBar = null;
ipc.on("gaming:offer", ({ host }) => {
  gamingBar?.remove();
  const b2 = gamingBar = addBar("", icon("play"), el("span", { className: "gp-bar-text" }, "Playing on ", el("b", { textContent: host }), "? Gaming mode freezes background tabs and holds background work."),
    barBtn("Turn on", "gp-btn-primary", () => { ipc.send("gaming:set", { on: true }); b2.remove(); }),
    barBtn(`Always on ${host}`, "gp-btn-ghost", () => { ipc.send("gaming:set", { on: true, always: true }); b2.remove(); }),
    barIcon("x", "Not now", () => b2.remove()));
  setTimeout(() => b2.remove(), 15000);
});

// The window went to the background (or came back): what moves for ever holds still, so the graphics chip can rest. Only
// that. The window may still be in sight beside the other app, and an answer, a question or a bar that arrives now comes
// in as always: an entrance that is stopped at its first frame would leave it invisible until you come back.
// (So the window doesn't take the kit's .is-asleep, which stops everything; ui/fx-glass.css has the rule for data-still.)
let restLook = 0;
function restEndless() {
  restLook = 0;
  const still = new Map(); // element: does everything that is animated on it run for ever?
  if (window.__gpAsleep) for (const a of document.getAnimations()) {
    const e = a instanceof CSSAnimation && a.effect?.target;
    if (e) still.set(e, (still.get(e) ?? true) && a.effect.getComputedTiming().endTime === Infinity);
  }
  for (const e of document.querySelectorAll("[data-still]")) if (!still.get(e)) e.removeAttribute("data-still");
  for (const [e, endless] of still) if (endless) e.setAttribute("data-still", "");
}
ipc.on("ui:asleep", (on) => { window.__gpAsleep = !!on; restEndless(); });
for (const ev of ["animationstart", "animationend", "animationcancel"]) {
  document.addEventListener(ev, () => { if (window.__gpAsleep) restLook ||= requestAnimationFrame(restEndless); }, true);
}

// ---------- Tasks: background agents, schedules, page watchers ----------
const tasksPanel = $("#tasks");
let tasks = { jobs: [], schedules: [], watchers: [] };
const since = (ts) => {
  const m = Math.round((Date.now() - ts) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : new Date(ts).toLocaleDateString([], { day: "numeric", month: "short" });
};
const at = (ts) => new Date(ts).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" });
const tbtn = (label, cls, onclick, title = "") => el("button", { className: `gp-btn ${cls} sm`, type: "button", textContent: label, title, onclick });

// A tiny line chart of a watcher's readings.
function spark(history) {
  const pts = history.filter((h) => h.value != null).slice(-24);
  if (pts.length < 2) return null;
  const vals = pts.map((p) => p.value), lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
  const d = pts.map((p, i) => `${i ? "L" : "M"}${(i / (pts.length - 1)) * 96 + 2},${26 - ((p.value - lo) / span) * 22}`).join(" ");
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 100 28"); svg.classList.add("gp-spark");
  svg.innerHTML = `<path d="${d}"></path>`;
  return svg;
}

function jobCard(j) {
  const st = { queued: "Waiting to start", running: "Working…", waiting: "Needs you", done: "Done", error: "Couldn't finish", stopped: "Stopped" }[j.status];
  const last = j.steps.filter((x) => x.kind === "tool").at(-1);
  const head = el("div", { className: "gp-task-head" },
    el("i", { className: `gp-task-dot is-${j.status}` }),
    el("b", { textContent: j.title }),
    el("small", { textContent: j.status === "running" && last ? labelText(stepLabel(last.name, last.input ?? {})) : `${st} · ${since(j.finished ?? j.started ?? j.created)}${j.source === "schedule" ? " · scheduled" : ""}` }));
  const body = [];
  if (j.status === "waiting" && j.pending) {
    if (j.pending.kind === "approval") {
      body.push(el("div", { className: "gp-task-ask" }, el("p", {}, el("b", { textContent: "Approve? " }), j.pending.action ?? ""),
        j.pending.details ? el("small", { textContent: j.pending.details }) : null,
        el("div", { className: "gp-task-btns" },
          j.pending.perm?.site && j.pending.perm.offerAlways ? tbtn("Always allow on this site", "gp-btn-ghost", () => { // a permission rule's card
            ipc.send("permissions:always", { site: j.pending.perm.site, category: j.pending.perm.category, policy: "allow" }); ipc.send("jobs:answer", { id: j.pending.id, value: true }); }) : null,
          tbtn("Deny", "gp-btn-glass", () => ipc.send("jobs:answer", { id: j.pending.id, value: false })),
          tbtn("Approve", "gp-btn-primary", () => ipc.send("jobs:answer", { id: j.pending.id, value: true })))));
    } else {
      const input = el("input", { className: "gp-field", placeholder: "Your answer", autocomplete: "off" });
      const answer = () => { if (input.value.trim()) ipc.send("jobs:answer", { id: j.pending.id, value: input.value }); };
      input.onkeydown = (e) => { if (e.key === "Enter") answer(); };
      body.push(el("div", { className: "gp-task-ask" }, el("p", { textContent: j.pending.question ?? "" }), el("div", { className: "gp-task-btns" }, input, tbtn("Send", "gp-btn-primary", answer))));
    }
  }
  if (j.plan?.length && window.gpPlan) body.push(window.gpPlan.jobPlan(j)); // its plan's progress (ui/fx-plan.js)
  if (j.status === "done" && j.text) {
    const out = el("div", { className: "gp-task-out gp-msg-agent" });
    out.innerHTML = markdown(j.text);
    body.push(out);
  }
  if (j.status === "error" && j.error) body.push(el("p", { className: "gp-task-err", textContent: j.error }));
  const live = ["running", "waiting", "queued"].includes(j.status);
  body.push(el("div", { className: "gp-task-btns" },
    live ? tbtn("Stop", "gp-btn-glass", () => ipc.send("jobs:stop", j.id)) : tbtn("Remove", "gp-btn-ghost", () => ipc.send("jobs:remove", j.id)),
    j.tabId ? tbtn("Show tab", "gp-btn-glass", () => ipc.send("jobs:open", j.id)) : null));
  return el("div", { className: `gp-task is-${j.status}`, role: "listitem" }, head, ...body);
}

function scheduleCard(x) {
  return el("div", { className: `gp-task${x.enabled ? "" : " is-paused"}`, role: "listitem" },
    el("div", { className: "gp-task-head" }, el("i", { className: `gp-task-dot is-${x.enabled ? "scheduled" : "stopped"}` }), el("b", { textContent: x.title }),
      el("small", { textContent: `${x.whenText}${x.enabled ? ` · next ${at(x.nextRun)}` : " · paused"}${x.lastRun ? ` · last ${since(x.lastRun)}` : ""}` })),
    el("div", { className: "gp-task-btns" },
      tbtn("Delete", "gp-btn-ghost", () => ipc.send("schedules:remove", x.id)),
      tbtn(x.enabled ? "Pause" : "Resume", "gp-btn-glass", () => ipc.send("schedules:toggle", { id: x.id, on: !x.enabled })),
      tbtn("Run now", "gp-btn-glass", () => ipc.send("schedules:run", x.id))));
}

function watcherCard(w) {
  const now = w.last ? (w.last.error ? w.last.error : w.kind === "number" ? String(w.last.value ?? "—") : `“${clip(w.last.text, 50)}”`) : "Not checked yet";
  return el("div", { className: `gp-task${w.triggered ? " is-hit" : ""}`, role: "listitem" },
    el("div", { className: "gp-task-head" }, el("i", { className: `gp-task-dot is-${w.triggered ? "done" : "watching"}` }), el("b", { textContent: w.label }),
      el("small", { textContent: `Tells you when it ${w.conditionText} · every ${w.everyMinutes} min${w.last ? ` · checked ${since(w.last.at)}` : ""}` })),
    el("div", { className: "gp-task-watch" }, el("span", { className: "gp-task-now", textContent: now }), spark(w.history ?? [])),
    el("div", { className: "gp-task-btns" },
      tbtn("Delete", "gp-btn-ghost", () => ipc.send("watchers:remove", w.id)),
      tbtn("Open", "gp-btn-glass", () => ipc.send("watchers:open", w.id)),
      tbtn("Check now", "gp-btn-glass", () => ipc.send("watchers:check", w.id))));
}

function renderTasks() {
  const busy = tasks.jobs.filter((j) => ["running", "waiting", "queued"].includes(j.status));
  const waiting = tasks.jobs.filter((j) => j.status === "waiting").length;
  const badge = $("#tasks-badge");
  badge.hidden = !busy.length;
  badge.textContent = waiting ? "!" : String(busy.length);
  badge.classList.toggle("is-alert", !!waiting);
  if (tasksPanel.hidden) return;
  const section = (title, nodes) => (nodes.length ? [el("p", { className: "gp-chat-day", textContent: title }), ...nodes] : []);
  const recent = tasks.jobs.filter((j) => !busy.includes(j)).slice(0, 12);
  const nodes = [
    ...section("Now", busy.map(jobCard)),
    ...section("Scheduled", tasks.schedules.map(scheduleCard)),
    ...section("Watching", tasks.watchers.map(watcherCard)),
    ...section("Recent", recent.map(jobCard)),
  ];
  $("#tasks-list").replaceChildren(...(nodes.length ? nodes : [el("p", { className: "gp-chats-empty",
    textContent: "Nothing here yet. Ask Ghost-Prime to do something in the background (Alt+Enter), on a schedule (\"every Monday at 9…\"), or to watch a page (\"tell me when this drops under $200\")." })]));
}
// Links in a task's answer or chat open in a new tab, not inside the UI.
$("#tasks-list").addEventListener("click", (e) => {
  const a = e.target.closest("a[href]");
  if (!a) return;
  e.preventDefault();
  const href = a.dataset.href ?? a.getAttribute("href");
  if (!/^https?:/i.test(href ?? "")) return;
  ipc.send("tab:new");
  ipc.send("nav", { action: "go", value: href });
});
function showTasks(show = tasksPanel.hidden) {
  tasksPanel.hidden = !show;
  $("#tasks-btn").setAttribute("aria-expanded", String(show));
  if (show) { chatsPanel.hidden = true; $("#chat-history").setAttribute("aria-expanded", "false"); ipc.send("tasks:get"); renderTasks(); }
  if (show && $("#dock").contains(document.activeElement)) tasksPanel.focus({ preventScroll: true }); // opened from elsewhere: not into a box under it
}
$("#tasks-btn").onclick = () => showTasks();
// The chats and the tasks lie over the chat and the message box. They make room for whatever gets the focus under them:
// Tab leads on from their last row, and a question or a menu elsewhere can put the cursor there.
function closeDrawers() {
  if (!chatsPanel.hidden) showChats(false);
  if (!tasksPanel.hidden) showTasks(false);
}
for (const part of [log, $("#dock")]) part.addEventListener("focusin", closeDrawers);
for (const b2 of tasksPanel.querySelectorAll("[data-prefill]")) {
  b2.onclick = () => { showTasks(false); prompt.value = b2.dataset.prefill; autosize(); prompt.focus(); prompt.setSelectionRange(prompt.value.length, prompt.value.length); };
}
ipc.on("tasks:state", (st) => { tasks = st; renderTasks(); });
ipc.on("tasks:open", () => { setSidebar(true); showTasks(true); });
ipc.on("tasks:attention", ({ kind }) => {
  if (kind === "ask" || kind === "approval") { const b2 = $("#tasks-btn"); b2.classList.remove("is-ping"); void b2.offsetWidth; b2.classList.add("is-ping"); }
});
setInterval(() => { if (!tasksPanel.hidden) renderTasks(); }, 30000); // keep "5 min ago" fresh
ipc.send("tasks:get");

// A skill with inputs: a small form in the chat, then the run.
ipc.on("skill:form", ({ name, params }) => {
  setSidebar(true);
  const fields = params.map((p) => {
    const input = el("input", { className: "gp-field", value: p.example ?? "", placeholder: p.example ?? "", autocomplete: "off" });
    return { p, input, row: el("label", { className: "gp-skill-field" }, el("span", { textContent: p.question }), input) };
  });
  const run = () => {
    const filled = fields.map(({ p, input }) => `${p.name} = ${input.value.trim() || p.example || "(ask me)"}`).join("; ");
    card.remove();
    sendPrompt(`Run my skill "${name}" with ${filled}.`);
  };
  const card = add(el("section", { className: "gp-skill-form" },
    el("p", { className: "gp-kicker", textContent: "Run skill" }), el("h3", { textContent: name }),
    ...fields.map((x) => x.row),
    el("div", { className: "gp-task-btns" }, tbtn("Cancel", "gp-btn-glass", () => card.remove()), tbtn("Run", "gp-btn-primary", run))));
  fields.forEach(({ input }) => { input.onkeydown = (e) => { if (e.key === "Enter") run(); }; });
  setTimeout(() => fields[0]?.input.select(), 60);
});

// Ghost-Prime turned a recording's typed values into inputs.
ipc.on("recorder:inputs", ({ name, params }) => {
  const b2 = addBar("", icon("check"), el("span", { className: "gp-bar-text" }, el("b", { textContent: name }), ` will ask for: ${params.map((p) => p.question).join(" · ")}`),
    barIcon("x", "Dismiss", () => b2.remove()));
  setTimeout(() => b2.remove(), 9000);
});

// Teach by showing (electron/recorder.js): while a recording is on, a bar shows what it has
// caught so far and saves it as a skill.
let recBar = null;
ipc.on("recorder:ui", ({ recording, count, last }) => {
  $("#teach").setAttribute("aria-pressed", String(recording));
  if (!recording) { recBar?.remove(); recBar = null; return; }
  if (!recBar?.isConnected) {
    const name = el("input", { className: "gp-field gp-rec-name", placeholder: "Name it, e.g. Download my phone bill", ariaLabel: "Skill name", spellcheck: false });
    const save = () => ipc.send("recorder:save", name.value.trim());
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); save(); } });
    recBar = addBar("gp-rec is-alert", el("span", { className: "gp-rec-dot", ariaHidden: "true" }),
      el("span", { className: "gp-bar-text" }, el("b", { textContent: "Teaching Ghost-Prime. " }), el("span", { className: "gp-rec-status" })),
      name,
      barBtn("Save skill", "gp-btn-primary", save),
      barBtn("Discard", "gp-btn-ghost", () => ipc.send("recorder:discard")));
  }
  recBar.querySelector(".gp-rec-status").textContent = count
    ? `${count} step${count === 1 ? "" : "s"} · ${last ?? ""}`
    : "Do the task once, in any tab. Passwords and card numbers are never recorded.";
});
ipc.on("recorder:saved", ({ error, name, steps }) => {
  if (error) {
    const b = addBar("", icon("warn"), el("span", { className: "gp-bar-text", textContent: error }), barIcon("x", "Dismiss", () => b.remove()));
    setTimeout(() => b.remove(), 10000);
    return;
  }
  const b = addBar("", icon("check"),
    el("span", { className: "gp-bar-text" }, "Saved the skill ", el("b", { textContent: name }), ` (${steps} steps). Run it from Ctrl+K, or just ask for it.`),
    barBtn("Run it now", "gp-btn-primary", () => { b.remove(); setSidebar(true); sendPrompt(`Run my skill "${name}".`); }),
    barBtn("See skills", "gp-btn-glass", () => { b.remove(); ipc.send("internal:open", "skills"); }),
    barIcon("x", "Dismiss", () => b.remove()));
  setTimeout(() => b.remove(), 15000);
});
$("#teach").onclick = () => {
  if ($("#teach").getAttribute("aria-pressed") === "true") recBar?.querySelector("input")?.focus();
  else ipc.send("recorder:start");
};

// Star and zoom chip in the address bar.
$("#star").onclick = () => ipc.send("bookmark:toggle");
$("#zoom").onclick = () => ipc.send("zoom:reset");
// A short message from main.js in the bar area, gone after a few seconds.
ipc.on("ui:toast", (text) => {
  const b = addBar("", icon("warn"), el("span", { className: "gp-bar-text", textContent: String(text) }));
  setTimeout(() => b.remove(), 3500);
});

// "Ask Ghost-Prime about this" from the page's right-click menu.
ipc.on("ui:ask", ({ text, url, run, prefill }) => {
  setSidebar(true);
  // "Ask about all open tabs": a start of a request for the user to finish.
  if (prefill) {
    prompt.value = text;
    autosize();
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
    return;
  }
  // From the command palette: the text is the request itself (kept in the composer if a task is running).
  if (run) {
    if (!running) { sendPrompt(text); return; }
    prompt.value = text;
    autosize();
    return;
  }
  prompt.value = `About this text on ${host(url)}:\n"${text}"\n\n`;
  autosize();
  prompt.focus();
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
});

// The find bar follows the tab it was opened in.
let lastActiveId = null;
ipc.on("tabs", ({ list }) => {
  const id = list.find((t) => t.active)?.id ?? null;
  if (lastActiveId && id !== lastActiveId) closeFind();
  lastActiveId = id;
});

renderStatus();
