// ghost://wardrobe (electron/ghost-wardrobe.js): the ghost buddy's wardrobe page. A live preview (its own
// ghost from ui/ghost-figure.js, the buddy's 2D figure; its eyes follow the pointer), category tabs, click
// to wear / take off, colours, randomize, reset, saved outfits and the automatic outfits. Every change is
// applied to the preview at once and POSTed to ghost://wardrobe/api, which saves it and dresses the live
// buddy. Everything is free: there is nothing to unlock.

import { createFigure } from "./ghost-figure.js";
import { randomOutfit } from "./ghost-accessories-catalog.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const boot = JSON.parse($("#wd-boot").textContent);
const C = boot.catalog;
let S = boot.state;
const test = window.__wardrobe = { ready: false, posts: 0, error: null };
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

// ---------- The preview ----------
const fig = createFigure($("#ghost"));
const wear = () => fig.setOutfit(S.outfit, S.colors, { music: true });
wear();
test.fig = fig;
test.info = () => fig.info();
const stage = $("#wd-view");
stage.addEventListener("pointermove", (e) => { const r = $("#ghost").getBoundingClientRect(); fig.look(e.clientX - (r.left + r.width / 2), e.clientY - (r.top + r.height / 2)); });
stage.addEventListener("pointerleave", () => fig.look(null));
let tempT = null;
for (const b of document.querySelectorAll("[data-play]")) b.addEventListener("click", () => {
  const n = b.dataset.play;
  clearTimeout(tempT);
  if (n === "point") { fig.point({ side: "right" }); tempT = setTimeout(() => fig.point(null), 2600); }
  else if (n === "wave") { fig.mood("wave"); tempT = setTimeout(() => fig.mood("idle"), 2600); }
  else fig.react(n);
});

// ---------- Changes ----------
async function post(op, data = {}) {
  test.posts++;
  try {
    const r = await fetch("ghost://wardrobe/api", { method: "POST", body: new URLSearchParams({ t: boot.token, data: JSON.stringify({ op, ...data }) }) });
    const j = await r.json();
    if (j?.state) { S = j.state; if (op !== "set" || !data.keepLocal) wear(); render(); }
    test.saved = Date.now();
  } catch (err) { test.error = String(err?.message ?? err); }
}
function setOutfit(outfit, colors = S.colors) {
  S = { ...S, outfit, colors };
  wear();
  render();
  post("set", { outfit, colors });
}
const items = () => [...C.items, ...C.skins];
function isOn(it) { const o = S.outfit; return it.slot === "orbit" ? o.orbit.includes(it.id) : o[it.slot] === it.id; }
function toggle(id) {
  const it = items().find((i) => i.id === id);
  if (!it) return;
  const o = { ...S.outfit, orbit: [...S.outfit.orbit] };
  if (it.slot === "orbit") o.orbit = o.orbit.includes(id) ? o.orbit.filter((x) => x !== id) : [...o.orbit, id];
  else if (it.slot === "skin") o.skin = o.skin === id && id !== "accent" ? "accent" : id;
  else o[it.slot] = o[it.slot] === id ? null : id;
  setOutfit(o);
}

// ---------- Rendering ----------
let tab = store.get("gp-wardrobe-tab") || C.categories[0].id;
if (!C.categories.some((c) => c.id === tab)) tab = C.categories[0].id;
function render() {
  $("#wd-tabs").innerHTML = C.categories.map((c) => `<button class="wd-tab" role="tab" data-tab="${c.id}" aria-selected="${c.id === tab}">${esc(c.title)}</button>`).join("");
  const cat = C.categories.find((c) => c.id === tab);
  $("#wd-panel").innerHTML = cat.slots.map((slot) => {
    const list = items().filter((i) => i.slot === slot), sl = C.slots.find((s) => s.id === slot);
    return `<h3>${esc(sl?.title ?? slot)}${sl?.multi ? " · wear several" : ""}</h3><div class="wd-grid">${list.map((it) => {
      const on = isOn(it), col = S.colors[it.id] ?? it.color;
      return `<div class="wd-item${on ? " on" : ""}" data-id="${esc(it.id)}">
        ${it.swatch ? `<div class="wd-swatch" style="background:${it.galaxy ? "radial-gradient(circle at 30% 30%,#fff 0 1px,transparent 2px),radial-gradient(circle at 70% 60%,#fff 0 1px,transparent 2px),linear-gradient(135deg,#120a3a,#5b3bd6,#c04fd0)" : `linear-gradient(135deg,${esc(it.top)},${esc(it.mid)} 55%,${esc(it.bot)})`}"></div>` : ""}
        <b>${esc(it.name)}</b><small>${esc(it.note ?? "")}</small>
        <div class="row2"><button class="wd-equip" data-equip="${esc(it.id)}" aria-pressed="${on}">${on ? "Take off" : "Wear"}</button>
        ${col && !it.swatch ? `<input class="wd-color" type="color" value="${esc(col)}" data-color="${esc(it.id)}" title="Colour" aria-label="${esc(it.name)} colour">` : ""}</div></div>`;
    }).join("") || '<p class="wd-empty">Nothing here yet.</p>'}</div>`;
  }).join("");
  $("#wd-saved").innerHTML = S.saved.length ? S.saved.map((s) => `<div class="wd-outfit"><span>${esc(s.name)} <small>${esc(describe(s.outfit))}</small></span>
    <button class="gp-btn gp-btn-glass sm" data-wear="${esc(s.name)}">Wear</button><button class="gp-btn gp-btn-ghost sm" data-del="${esc(s.name)}" title="Delete">Delete</button></div>`).join("")
    : '<p class="wd-empty">No saved outfits yet: dress the ghost, name it and save it here to switch back in one click.</p>';
  for (const b of document.querySelectorAll("[data-auto]")) b.checked = !!S.auto[b.dataset.auto];
  const extra = (S.effective?.applied ?? []).map((k) => ({ media: "headphones (music is playing)", gaming: "the controller (gaming mode)", focus: "the graduation cap (focus session)" })[k]);
  $("#wd-wearing").textContent = `Wearing: ${describe(S.outfit) || "nothing, just the ghost"}${extra.length ? ` · right now also ${extra.join(", ")}` : ""}`;
  test.ready = true;
}
const nameOf = (id) => items().find((i) => i.id === id)?.name ?? id;
function describe(o) {
  const ids = [o.hat, o.face, o.held, o.neck, o.back, o.feet, ...(o.orbit ?? [])].filter(Boolean);
  if (o.skin && o.skin !== "accent") ids.push(o.skin);
  return ids.map(nameOf).join(", ");
}

document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-tab],[data-equip],[data-wear],[data-del]");
  if (!t) return;
  if (t.dataset.tab) { tab = t.dataset.tab; store.set("gp-wardrobe-tab", tab); render(); }
  else if (t.dataset.equip) toggle(t.dataset.equip);
  else if (t.dataset.wear) post("wear-outfit", { name: t.dataset.wear });
  else if (t.dataset.del) post("delete-outfit", { name: t.dataset.del });
});
document.addEventListener("input", (e) => {
  const id = e.target.dataset?.color;
  if (id) { S = { ...S, colors: { ...S.colors, [id]: e.target.value } }; wear(); }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset?.color) post("set", { outfit: S.outfit, colors: S.colors });
  else if (e.target.dataset?.auto) post("auto", { auto: { [e.target.dataset.auto]: e.target.checked } });
});
$("#wd-random").addEventListener("click", () => setOutfit(randomOutfit()));
$("#wd-reset").addEventListener("click", () => post("reset"));
$("#wd-save").addEventListener("submit", (e) => { e.preventDefault(); const f = e.target.elements.name; post("save-outfit", { name: f.value }); f.value = ""; });
render();
