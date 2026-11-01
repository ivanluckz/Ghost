// ghost://concepts (electron/knowledge.js): the study knowledge graph as a live mind map. Positions come
// from Ghost Render's layout engine (ui/ghost-render-core.js layoutGraph, "mind" layout: rings around the
// hub), drawn here as glowing nodes: size = sources, colour = mastery (green strong → amber → red weak),
// a pulsing halo when it needs review, dashed light threads for related concepts. One map per unit, per
// subject, or "All subjects". New nodes pop in as you study (the page polls ghost://concepts/state).
// Click a node: summary, mastery, sources, flashcards, Quiz me (the tutor if one is registered, else a
// quick quiz here), Explain with Show me, move / forget. Export as Markdown or a PNG.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const SVGNS = "http://www.w3.org/2000/svg";
const S = (tag, attrs = {}) => { const e = document.createElementNS(SVGNS, tag); for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, String(v)); return e; };
const boot = JSON.parse($("#km-boot").textContent);
const C = window.GhostRenderCore;
let ST = boot.state;
const T = window.__concepts = { ready: false, posts: 0, renders: 0, error: null, selected: null, quiz: null };
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

// ---------- Colour ----------
const STOPS = [[0.15, [255, 59, 92]], [0.5, [255, 176, 46]], [0.85, [46, 230, 160]]];
export function masteryColor(m) {
  const v = Math.max(0, Math.min(1, m));
  let a = STOPS[0], b = STOPS[1];
  if (v <= STOPS[0][0]) return rgb(STOPS[0][1]);
  if (v >= STOPS[2][0]) return rgb(STOPS[2][1]);
  if (v > STOPS[1][0]) { a = STOPS[1]; b = STOPS[2]; }
  const t = (v - a[0]) / (b[0] - a[0]);
  return rgb(a[1].map((x, i) => Math.round(x + (b[1][i] - x) * t)));
}
const rgb = (c) => `#${c.map((x) => x.toString(16).padStart(2, "0")).join("")}`;
const pct = (m) => `${Math.round(m * 100)}%`;
const ago = (t) => { if (!t) return "never"; const d = (Date.now() - t) / 86400_000; return d < 1 / 24 ? "just now" : d < 1 ? `${Math.round(d * 24)} h ago` : d < 30 ? `${Math.round(d)} day${Math.round(d) === 1 ? "" : "s"} ago` : new Date(t).toLocaleDateString(); };
const LEVEL = { strong: "Strong", ok: "Getting there", weak: "Weak" };
const KIND = { page: "Page", highlight: "Highlight", library: "Library", flashcard: "Cards", watchalong: "Video", quiz: "Quiz", note: "Note" };

// ---------- Server ----------
async function post(op, data = {}) {
  T.posts++;
  const r = await fetch("ghost://concepts/api", { method: "POST", body: new URLSearchParams({ t: boot.token, data: JSON.stringify({ op, ...data }) }) });
  const j = await r.json();
  if (j?.state) { ST = j.state; render(); }
  return j;
}
async function poll() {
  try {
    const r = await fetch(`ghost://concepts/state?t=${boot.token}&v=${ST.version}`);
    const j = await r.json();
    if (j?.state) { ST = j.state; render(); }
  } catch {}
  setTimeout(poll, document.hidden ? 4000 : 1500);
}

// ---------- View state ----------
const view = { unit: boot.unit || store.get("km.unit") || "all", subject: store.get("km.subject") || "", weak: store.get("km.weak") === "1" };
let zoom = { x: 0, y: 0, k: 1 }, fitted = "", known = null;

function bar() {
  const el = $("#km-bar");
  const subjects = ST.subjects.filter((s) => ST.units.some((u) => u.subject === s.id));
  const units = ST.units.filter((u) => !view.subject || u.subject === view.subject);
  if (view.unit !== "all" && view.unit !== "subject" && !ST.units.some((u) => u.id === view.unit)) view.unit = "all";
  el.innerHTML = `
    <label>Subject <select id="km-subject" aria-label="Subject"><option value="">All subjects</option>${subjects.map((s) => `<option value="${s.id}"${s.id === view.subject ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
    <label><input type="checkbox" id="km-weak"${view.weak ? " checked" : ""}> Weak only</label>
    <span class="sp"></span>
    <span class="km-status">${ST.enabled ? `Learning from study pages, highlights and Library saves · ${ST.concepts.length} concepts` : "The study graph is off"}</span>
    <button class="gp-btn gp-btn-glass sm" id="km-md">Export Markdown</button>
    <button class="gp-btn gp-btn-glass sm" id="km-png">Export image</button>
    <a class="gp-btn gp-btn-glass sm" href="ghost://palace">Memory palace</a>
    ${ST.enabled ? '<button class="gp-btn gp-btn-ghost sm" id="km-off">Turn off</button>' : ""}
    <div class="km-tabs" role="tablist" aria-label="Units">
      <button class="km-tab" role="tab" data-unit="all" aria-selected="${view.unit === "all"}">${view.subject ? esc(ST.subjects.find((s) => s.id === view.subject)?.name ?? "Subject") : "All subjects"}</button>
      ${units.map((u) => `<button class="km-tab" role="tab" data-unit="${u.id}" aria-selected="${view.unit === u.id}">${esc(u.label)}<small>${u.count}</small></button>`).join("")}
    </div>`;
  $("#km-subject").onchange = (e) => { view.subject = e.target.value; view.unit = "all"; store.set("km.subject", view.subject); store.set("km.unit", "all"); render(); };
  $("#km-weak").onchange = (e) => { view.weak = e.target.checked; store.set("km.weak", view.weak ? "1" : "0"); render(); };
  $("#km-md").onclick = exportMd;
  $("#km-png").onclick = exportPng;
  if ($("#km-off")) $("#km-off").onclick = () => post("enable", { on: false });
  for (const b of el.querySelectorAll(".km-tab")) b.onclick = () => { view.unit = b.dataset.unit; store.set("km.unit", view.unit); render(); };
}

function optin() {
  const el = $("#km-optin");
  el.hidden = ST.enabled;
  if (ST.enabled) return;
  el.innerHTML = `<h2>Turn on the study graph?</h2>
    <p>Ghost-Prime can quietly build a map of what you study: the ideas (concepts) in what you read, grouped into your MYP subjects and units, with how well you know each one.</p>
    <ul>
      <li><b>What it looks at:</b> pages you keep open for ${ST.dwellS} seconds on school and education sites (you choose which below), pages you mark "study" (Ctrl+K), your highlights, Library saves and Watch-along notes.</li>
      <li><b>Private:</b> it's kept only on this PC. The AI that reads the material is the one you set up; with private mode on (ghost://local-ai) it's your local model, so nothing leaves the computer.</li>
      <li><b>Yours to change:</b> rename or make units, forget a concept, a unit or everything, any time.</li>
    </ul>
    <div class="row"><button class="gp-btn gp-btn-primary sm" id="km-on">Turn on the study graph</button><span class="km-why">Off by default.</span></div>`;
  $("#km-on").onclick = () => post("enable", { on: true });
}

// ---------- The graph ----------
function visibleConcepts() {
  let cs = ST.concepts;
  if (view.subject) cs = cs.filter((c) => c.subject === view.subject);
  if (view.unit !== "all") cs = cs.filter((c) => c.unitId === view.unit);
  if (view.weak) cs = cs.filter((c) => c.level === "weak" || c.due);
  return cs;
}
function buildGraph() {
  const cs = visibleConcepts();
  const nodes = [], edges = [], meta = new Map();
  const add = (id, l, m) => { nodes.push({ id, l }); meta.set(id, m); };
  if (view.unit !== "all") {
    const u = ST.units.find((x) => x.id === view.unit);
    add("hub", u?.label ?? "Unit", { hub: true, label: u?.label ?? "Unit", hue: u?.hue });
    for (const c of cs) { add(c.id, c.name, { c }); edges.push({ a: "hub", b: c.id }); }
  } else {
    const subj = view.subject ? ST.subjects.filter((s) => s.id === view.subject) : ST.subjects;
    add("root", view.subject ? subj[0]?.name : "All subjects", { hub: true, root: true, label: view.subject ? subj[0]?.name : "All subjects" });
    for (const s of subj) {
      const units = ST.units.filter((u) => u.subject === s.id && cs.some((c) => c.unitId === u.id));
      if (!units.length) continue;
      let parent = "root";
      if (!view.subject) { add(`s:${s.id}`, s.name, { hub: true, subj: true, label: s.short, hue: s.hue }); edges.push({ a: "root", b: `s:${s.id}` }); parent = `s:${s.id}`; }
      for (const u of units) {
        add(`u:${u.id}`, u.name, { hub: true, unit: u.id, label: u.name, hue: u.hue });
        edges.push({ a: parent, b: `u:${u.id}` });
        for (const c of cs.filter((c) => c.unitId === u.id)) { add(c.id, c.name, { c }); edges.push({ a: `u:${u.id}`, b: c.id }); }
      }
    }
  }
  return { nodes, edges, meta, cs };
}
const radius = (c) => Math.min(30, 11 + 4.2 * Math.sqrt(c.sourceCount || 1));

function render() {
  try {
    bar(); optin(); settings();
    const host = $("#km-view");
    const g = buildGraph();
    T.renders++;
    host.querySelector(".km-empty")?.remove();
    if (!g.cs.length) {
      host.querySelector("svg")?.remove();
      const e = document.createElement("div");
      e.className = "km-empty";
      e.innerHTML = ST.concepts.length ? "<div><b>Nothing to show</b>No concepts match these filters.</div>"
        : `<div><b>Your map starts here</b>${ST.enabled ? "Study a page on a school or education site for a little while, highlight something, or save a note to the Library: the ideas show up here as glowing nodes." : "Turn on the study graph above, then study as usual: the ideas you meet show up here."}</div>`;
      host.append(e);
      T.nodes = [];
      panel();
      T.ready = true;
      return;
    }
    const L = C.layoutGraph(g.nodes, g.edges, { layout: "mind" });
    // Mind layout spreads boxes; glowing circles need a bit more room than labels' boxes.
    const pos = new Map(L.nodes.map((n) => [n.id, { x: n.x * 1.08, y: n.y * 1.18 }]));
    let svg = host.querySelector("svg");
    if (!svg) {
      svg = S("svg", { class: "km-svg", role: "img", "aria-label": "Concept map" });
      const defs = S("defs");
      const f = S("filter", { id: "km-glow", x: "-80%", y: "-80%", width: "260%", height: "260%" });
      f.append(S("feGaussianBlur", { stdDeviation: "7" }));
      defs.append(f);
      svg.append(defs, S("g", { class: "km-root" }));
      host.append(svg);
      const z = document.createElement("div"); z.className = "km-zoom";
      z.innerHTML = '<button data-z="1.25" aria-label="Zoom in">+</button><button data-z="0.8" aria-label="Zoom out">−</button><button data-z="fit" aria-label="Fit">⤢</button>';
      host.append(z);
      z.onclick = (e) => { const b = e.target.closest("button"); if (!b) return; if (b.dataset.z === "fit") fit(L); else zoomBy(Number(b.dataset.z)); };
      pan(host, svg);
    }
    const rootG = svg.querySelector(".km-root");
    // Edges (from the hubs) and links (between related concepts), under the nodes.
    rootG.querySelector(".km-edges")?.remove(); rootG.querySelector(".km-links")?.remove();
    const eg = S("g", { class: "km-edges" }), lg = S("g", { class: "km-links" });
    for (const e of g.edges) { const a = pos.get(e.a), b = pos.get(e.b); if (a && b) eg.append(S("path", { class: "km-edge", d: `M${a.x} ${a.y} L${b.x} ${b.y}` })); }
    const shown = new Set(g.cs.map((c) => c.id));
    for (const l of ST.links) {
      if (!shown.has(l.a) || !shown.has(l.b)) continue;
      const a = pos.get(l.a), b = pos.get(l.b);
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, dx = b.x - a.x, dy = b.y - a.y;
      lg.append(S("path", { class: "km-link", d: `M${a.x} ${a.y} Q${mx - dy * 0.25} ${my + dx * 0.25} ${b.x} ${b.y}`, "data-a": l.a, "data-b": l.b }));
    }
    rootG.prepend(lg); rootG.prepend(eg);
    // Nodes: keep the same element per id so it glides to its new place.
    const els = new Map([...rootG.querySelectorAll(".km-node")].map((n) => [n.dataset.id, n]));
    const first = known == null;
    known ??= new Set();
    const out = [];
    for (const n of g.nodes) {
      const p = pos.get(n.id), m = g.meta.get(n.id);
      let el = els.get(n.id);
      els.delete(n.id);
      if (!el) { el = S("g", { class: "km-node", "data-id": n.id, tabindex: m.c ? "0" : null, role: m.c ? "button" : null }); rootG.append(el); }
      el.replaceChildren();
      const box = S("g", { class: "in" }); el.append(box);
      el.style.transform = `translate(${p.x}px, ${p.y}px)`;
      if (m.c) {
        const c = m.c, r = radius(c), fill = masteryColor(c.mastery);
        el.setAttribute("class", `km-node c ${c.level}${c.due ? " due" : ""}${T.selected === c.id ? " sel" : ""}${!first && !known.has(c.id) ? " new" : ""}`);
        el.setAttribute("aria-label", `${c.name}: ${LEVEL[c.level]}, ${pct(c.mastery)}${c.due ? ", needs review" : ""}`);
        box.append(S("circle", { class: "halo", r: r * 1.5, fill, filter: "url(#km-glow)" }),
          S("circle", { class: "core", r, fill, "fill-opacity": 0.92 }),
          S("circle", { class: "ring", r, fill: "none", stroke: "rgba(255,255,255,.55)", "stroke-width": 1 }),
          S("circle", { r: r * 0.42, cx: -r * 0.28, cy: -r * 0.32, fill: "rgba(255,255,255,.35)" }));
        const t = S("text", { y: r + 16, "text-anchor": "middle" }); t.textContent = c.name; box.append(t);
        el.onclick = (e) => { e.stopPropagation(); open(c.id); };
        el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(c.id); } };
        out.push({ id: c.id, name: c.name, fill, level: c.level, due: c.due, mastery: c.mastery, r, x: p.x, y: p.y });
        known.add(c.id);
      } else {
        const w = Math.max(70, C.textW(m.label, m.subj ? 16 : 13.5) + 30), h = m.subj ? 40 : 34;
        el.setAttribute("class", `km-node hub${m.subj ? " subj" : ""}${m.root ? " root" : ""}`);
        const hue = m.hue ?? 345;
        box.append(S("rect", { x: -w / 2, y: -h / 2, width: w, height: h, rx: h / 2, fill: `hsla(${hue}, 70%, 45%, .16)`, stroke: `hsla(${hue}, 85%, 65%, .65)`, "stroke-width": 1.2 }));
        const t = S("text", { y: 4.5, "text-anchor": "middle" }); t.textContent = m.label; box.append(t);
        if (m.unit) { el.style.cursor = "pointer"; el.onclick = () => { view.unit = m.unit; store.set("km.unit", view.unit); render(); }; }
      }
    }
    for (const el of els.values()) el.remove();
    T.nodes = out;
    T.layout = L.layout;
    const sig = `${view.unit}|${view.subject}|${view.weak}`;
    if (fitted !== sig) { fitted = sig; fit(L); }
    panel();
    T.ready = true;
  } catch (err) { T.error = String(err?.stack ?? err); console.error(err); }
}

function apply() { $("#km-view svg .km-root")?.setAttribute("transform", `translate(${zoom.x} ${zoom.y}) scale(${zoom.k})`); }
function fit() {
  const host = $("#km-view"), svg = host.querySelector("svg");
  if (!svg) return;
  const xs = (T.nodes ?? []).concat([...svg.querySelectorAll(".km-node.hub")].map((n) => { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(n.style.transform); return m ? { x: +m[1], y: +m[2], r: 60 } : null; }).filter(Boolean));
  if (!xs.length) return;
  const x0 = Math.min(...xs.map((n) => n.x - (n.r ?? 30) - 40)), x1 = Math.max(...xs.map((n) => n.x + (n.r ?? 30) + 40));
  const y0 = Math.min(...xs.map((n) => n.y - (n.r ?? 30) - 20)), y1 = Math.max(...xs.map((n) => n.y + (n.r ?? 30) + 34));
  const W = host.clientWidth, H = host.clientHeight;
  const k = Math.min(1.6, Math.max(0.25, Math.min(W / (x1 - x0), H / (y1 - y0))));
  zoom = { k, x: W / 2 - ((x0 + x1) / 2) * k, y: H / 2 - ((y0 + y1) / 2) * k };
  apply();
}
function zoomBy(f, cx, cy) {
  const host = $("#km-view");
  cx ??= host.clientWidth / 2; cy ??= host.clientHeight / 2;
  const k = Math.max(0.2, Math.min(3, zoom.k * f));
  zoom = { k, x: cx - ((cx - zoom.x) * k) / zoom.k, y: cy - ((cy - zoom.y) * k) / zoom.k };
  apply();
}
function pan(host) {
  let d = null;
  host.addEventListener("pointerdown", (e) => { if (e.target.closest(".km-node.c, .km-zoom")) return; d = { x: e.clientX, y: e.clientY, zx: zoom.x, zy: zoom.y }; host.classList.add("drag"); host.setPointerCapture(e.pointerId); });
  host.addEventListener("pointermove", (e) => { if (!d) return; zoom.x = d.zx + e.clientX - d.x; zoom.y = d.zy + e.clientY - d.y; apply(); });
  const end = () => { d = null; host.classList.remove("drag"); };
  host.addEventListener("pointerup", end); host.addEventListener("pointercancel", end);
  host.addEventListener("wheel", (e) => { e.preventDefault(); const r = host.getBoundingClientRect(); zoomBy(e.deltaY < 0 ? 1.12 : 0.89, e.clientX - r.left, e.clientY - r.top); }, { passive: false });
}

// ---------- The side panel ----------
function open(id) { T.selected = id; T.quiz = null; render(); $("#km-panel").scrollTop = 0; }
T.open = open;
function panel() {
  const el = $("#km-panel");
  const c = ST.concepts.find((x) => x.id === T.selected);
  for (const n of document.querySelectorAll(".km-node.c")) n.classList.toggle("sel", n.dataset.id === T.selected);
  if (!c) {
    const weak = ST.concepts.filter((x) => x.level === "weak" || x.due).sort((a, b) => a.mastery - b.mastery).slice(0, 6);
    el.innerHTML = `<h2>${ST.concepts.length ? "Pick a concept" : "No concepts yet"}</h2><p>${ST.concepts.length ? "Click a glowing node for its summary, sources and flashcards, or to quiz yourself." : "They appear as you study."}</p>
      ${weak.length ? `<h3>Needs review</h3>${weak.map((w) => `<button class="km-src" data-open="${w.id}"><i class="k" style="background:${masteryColor(w.mastery)};color:#000">${pct(w.mastery)}</i><span>${esc(w.name)} <small style="color:var(--gp-text-3)">${esc(w.subjectShort)} – ${esc(w.unit ?? "")}</small></span></button>`).join("")}` : ""}`;
    for (const b of el.querySelectorAll("[data-open]")) b.onclick = () => open(b.dataset.open);
    T.panelOpen = false;
    return;
  }
  const links = ST.links.filter((l) => l.a === c.id || l.b === c.id).map((l) => ST.concepts.find((x) => x.id === (l.a === c.id ? l.b : l.a))).filter(Boolean);
  el.innerHTML = `
    <h2>${esc(c.name)}</h2><div class="unit">${esc(c.subjectName)} – ${esc(c.unit ?? "")}</div>
    <div class="km-meter" aria-hidden="true"><i style="width:${Math.max(4, c.mastery * 100)}%;background:${masteryColor(c.mastery)};box-shadow:0 0 12px ${masteryColor(c.mastery)}"></i></div>
    <div class="unit" id="km-mastery">${LEVEL[c.level]} · ${pct(c.mastery)}${c.due ? " · needs review" : ""} · last reviewed ${ago(c.lastReviewed)}</div>
    ${c.summary ? `<p>${esc(c.summary)}</p>` : ""}
    <div class="km-acts">
      <button class="gp-btn gp-btn-primary sm" id="km-quiz">Quiz me on this</button>
      <button class="gp-btn gp-btn-glass sm" id="km-explain">Explain with Show me</button>
    </div>
    <div class="km-quiz" id="km-quizbox"></div>
    ${links.length ? `<h3>Related</h3>${links.map((l) => `<button class="km-src" data-open="${l.id}"><i class="k" style="background:${masteryColor(l.mastery)};color:#000">${pct(l.mastery)}</i><span>${esc(l.name)}</span></button>`).join("")}` : ""}
    <h3>Sources (${c.sources.length})</h3>
    <div id="km-sources">${c.sources.map((s) => `<button class="km-src" data-src="${s.id}" title="${esc(s.url || s.title)}"><i class="k">${KIND[s.kind] ?? s.kind}</i><span>${esc(s.title || s.url || s.text || KIND[s.kind])}</span></button>`).join("") || '<p class="km-why">None yet.</p>'}</div>
    ${c.flashcards.length ? `<h3>Flashcards (${c.flashcards.length})</h3><div class="km-cards">${c.flashcards.map((f, i) => `<div class="km-flip" data-card="${i}" tabindex="0" role="button" aria-label="Flashcard: ${esc(f.q)}"><div><b>${esc(f.q)}</b><em>${esc(f.a)}</em></div></div>`).join("")}</div>
      <p class="km-why">Click a card to flip it. Knew it? <button class="gp-btn gp-btn-ghost sm" id="km-knew">I knew these</button> <button class="gp-btn gp-btn-ghost sm" id="km-didnt">Not yet</button></p>` : ""}
    <h3>Organise</h3>
    <div class="km-unit"><select class="km-in" id="km-move" aria-label="Move to unit">${ST.units.map((u) => `<option value="${u.id}"${u.id === c.unitId ? " selected" : ""}>${esc(u.label)}</option>`).join("")}</select>
      <button class="gp-btn gp-btn-ghost sm" id="km-forget">Forget this concept</button></div>`;
  T.panelOpen = c.id;
  for (const b of el.querySelectorAll("[data-open]")) b.onclick = () => open(b.dataset.open);
  for (const b of el.querySelectorAll("[data-src]")) b.onclick = () => post("open", { id: c.id, source: b.dataset.src });
  for (const f of el.querySelectorAll(".km-flip")) { const flip = () => f.classList.toggle("on"); f.onclick = flip; f.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } }; }
  if ($("#km-knew")) { $("#km-knew").onclick = () => post("card-review", { id: c.id, knew: true }); $("#km-didnt").onclick = () => post("card-review", { id: c.id, knew: false }); }
  $("#km-move").onchange = (e) => post("move", { id: c.id, unitId: e.target.value });
  const fg = $("#km-forget");
  fg.onclick = () => { if (fg.dataset.sure) { T.selected = null; post("forget", { id: c.id }); } else { fg.dataset.sure = "1"; fg.textContent = "Click again to forget it"; } };
  $("#km-explain").onclick = () => post("explain", { id: c.id });
  $("#km-quiz").onclick = () => quiz(c);
  if (T.quiz?.id === c.id) drawQuiz(c);
}

async function quiz(c, inPlace = false) {
  const box = $("#km-quizbox");
  box.innerHTML = '<p class="km-why">Writing a quick quiz…</p>';
  const j = await post("quiz", { id: c.id, inPlace }).catch((err) => ({ error: String(err) }));
  if (j.handedOff) { box.innerHTML = '<p class="km-why">The tutor took it from here. <button class="gp-btn gp-btn-ghost sm" id="km-here">Quiz me here instead</button></p>'; $("#km-here").onclick = () => quiz(c, true); return; }
  if (!j.questions) { box.innerHTML = `<p class="km-why">${esc(j.error ?? "Couldn't make a quiz.")}</p>`; return; }
  T.quiz = { id: c.id, questions: j.questions, answers: [] };
  drawQuiz(c);
}
function drawQuiz(c) {
  const box = $("#km-quizbox"), q = T.quiz;
  if (!box || !q) return;
  box.innerHTML = q.questions.map((x, i) => `<div class="km-q"><b>${i + 1}. ${esc(x.q)}</b>${x.options.map((o, k) => {
    const a = q.answers[i]; const cls = a == null ? "" : k === x.answer ? " right" : k === a ? " wrong" : "";
    return `<button class="km-opt${cls}" data-q="${i}" data-o="${k}"${a != null ? " disabled" : ""}>${esc(o)}</button>`; }).join("")}${q.answers[i] != null && x.why ? `<div class="km-why">${esc(x.why)}</div>` : ""}</div>`).join("")
    + (q.done ? `<p class="km-why"><b>${q.right} of ${q.questions.length} right.</b> Mastery updated.</p>` : "");
  for (const b of box.querySelectorAll(".km-opt")) b.onclick = () => {
    const i = +b.dataset.q; if (q.answers[i] != null) return;
    q.answers[i] = +b.dataset.o;
    if (q.answers.filter((x) => x != null).length === q.questions.length && !q.done) {
      q.done = true; q.right = q.questions.filter((x, k) => q.answers[k] === x.answer).length;
      post("result", { id: c.id, score: q.right / q.questions.length, kind: "quiz" });
    }
    drawQuiz(c);
  };
}

// ---------- Settings: allow list, units, forget ----------
let settingsSig = "";
function settings() {
  const el = $("#km-settings-body");
  const sig = JSON.stringify([ST.opts.allow, ST.opts.dwellS, ST.units.map((u) => [u.id, u.name, u.subject, u.count]), ST.enabled]);
  if (sig === settingsSig) return;
  settingsSig = sig;
  el.innerHTML = `<div class="grid">
    <div><label for="km-allow">Study sites (one per line; <code>*.edu</code> and <code>*.ac.*</code> patterns work). Pages elsewhere only count when you mark them "study" (Ctrl+K).</label>
      <textarea id="km-allow" spellcheck="false">${esc(ST.opts.allow.join("\n"))}</textarea>
      <label>Count a page after <input class="km-in" id="km-dwell" type="number" min="3" max="900" value="${ST.opts.dwellS}" style="width:70px"> seconds</label>
      <button class="gp-btn gp-btn-glass sm" id="km-save">Save</button></div>
    <div><label>Units</label><div class="km-units">${ST.units.map((u) => `<div class="km-unit" data-u="${u.id}"><select class="km-in" data-subj aria-label="Subject">${ST.subjects.map((s) => `<option value="${s.id}"${s.id === u.subject ? " selected" : ""}>${esc(s.short)}</option>`).join("")}</select>
        <input class="km-in" data-name value="${esc(u.name)}" aria-label="Unit name"><small class="km-why">${u.count}</small><button class="gp-btn gp-btn-ghost sm" data-rename>Rename</button><button class="gp-btn gp-btn-ghost sm" data-forget>Forget unit</button></div>`).join("") || '<p class="km-why">No units yet.</p>'}</div>
      <form class="km-unit" id="km-newunit" style="margin-top:8px"><select class="km-in" name="subject" aria-label="Subject">${ST.subjects.map((s) => `<option value="${s.id}">${esc(s.short)}</option>`).join("")}</select>
        <input class="km-in" name="name" placeholder="New unit, e.g. Electricity" aria-label="New unit name"><button class="gp-btn gp-btn-glass sm" type="submit">Add unit</button></form></div>
    <div><button class="gp-btn gp-btn-ghost sm" id="km-forget-all">Forget everything</button> <span class="km-why">Removes every concept and unit. Your switch and study sites stay.</span></div></div>`;
  $("#km-save").onclick = () => post("options", { allow: $("#km-allow").value.split(/\n+/), dwellS: Number($("#km-dwell").value) });
  for (const row of el.querySelectorAll("[data-u]")) {
    row.querySelector("[data-rename]").onclick = () => post("unit-rename", { id: row.dataset.u, name: row.querySelector("[data-name]").value, subject: row.querySelector("[data-subj]").value });
    const f = row.querySelector("[data-forget]");
    f.onclick = () => { if (f.dataset.sure) post("forget", { unitId: row.dataset.u }); else { f.dataset.sure = "1"; f.textContent = "Click again"; } };
  }
  $("#km-newunit").onsubmit = (e) => { e.preventDefault(); const fd = new FormData(e.target); if (String(fd.get("name")).trim()) post("unit-create", { subject: fd.get("subject"), name: fd.get("name") }); };
  const fa = $("#km-forget-all");
  fa.onclick = () => { if (fa.dataset.sure) { T.selected = null; post("forget", { all: true }); } else { fa.dataset.sure = "1"; fa.textContent = "Click again to forget everything"; } };
}

// ---------- Export ----------
function download(name, blob) { const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.append(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000); }
async function exportMd() {
  const j = await post("markdown", view.unit !== "all" ? { unitId: view.unit } : view.subject ? { subject: view.subject } : {});
  T.markdown = j.markdown;
  try { await navigator.clipboard.writeText(j.markdown); } catch {}
  download("study-map.md", new Blob([j.markdown], { type: "text/markdown" }));
}
async function exportPng() {
  const svg = $("#km-view svg");
  if (!svg) return;
  const host = $("#km-view"), W = host.clientWidth * 2, H = host.clientHeight * 2;
  const clone = svg.cloneNode(true);
  clone.setAttribute("width", W); clone.setAttribute("height", H); clone.setAttribute("viewBox", `0 0 ${host.clientWidth} ${host.clientHeight}`); clone.setAttribute("xmlns", SVGNS);
  const style = document.createElementNS(SVGNS, "style");
  style.textContent = `text{font:500 12px Geist,Segoe UI,sans-serif;fill:#fff;paint-order:stroke;stroke:#0b0608;stroke-width:3.5px}.km-edge{fill:none;stroke:rgba(255,255,255,.18);stroke-width:1.3}.km-link{fill:none;stroke:#ff6b8a;stroke-dasharray:3 5;opacity:.6}.halo{opacity:.55}`;
  clone.prepend(style);
  clone.insertBefore(Object.assign(document.createElementNS(SVGNS, "rect"), {}), clone.firstChild).setAttribute("fill", "#0b0608");
  clone.firstChild.setAttribute("width", "100%"); clone.firstChild.setAttribute("height", "100%");
  for (const n of clone.querySelectorAll(".km-node")) { const m = /translate\(([-\d.]+)px, ([-\d.]+)px\)/.exec(n.style.transform); if (m) { n.setAttribute("transform", `translate(${m[1]} ${m[2]})`); n.style.transform = ""; } }
  const data = new XMLSerializer().serializeToString(clone);
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(data)}`;
  await img.decode();
  const cv = Object.assign(document.createElement("canvas"), { width: W, height: H });
  cv.getContext("2d").drawImage(img, 0, 0, W, H);
  T.png = cv.toDataURL("image/png").length;
  cv.toBlob((b) => download("study-map.png", b), "image/png");
}

if (boot.focus) T.selected = boot.focus;
render();
setTimeout(poll, 1500);
addEventListener("resize", () => fit());
