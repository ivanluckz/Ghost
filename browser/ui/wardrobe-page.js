// ghost://wardrobe (electron/ghost-wardrobe.js): the ghost buddy's wardrobe page. A live 3D preview (its
// own ghost from ui/ghost-buddy-3d.js createView, dressed by ui/ghost-accessories.js; drag to turn it),
// category tabs, click to wear / take off, colours, randomize, reset, saved outfits and the automatic
// outfits. Every change is applied to the preview at once and POSTed to ghost://wardrobe/api, which saves
// it and dresses the live buddy. Everything is free: there is nothing to unlock.

import { createView } from "./ghost-buddy-3d.js";
import { createWardrobe, loadAccessoryAddons } from "./ghost-accessories.js";
import { randomOutfit } from "./ghost-accessories-catalog.js";

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const boot = JSON.parse($("#wd-boot").textContent);
const C = boot.catalog;
let S = boot.state;
const test = window.__wardrobe = { ready: false, gl: false, posts: 0, error: null };
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch {} } };

// ---------- The preview ----------
let view = null, wd = null, dragging = false, yaw = 0.42, pitch = 0;
function noGl(why) { test.error = String(why); $(".wd-nogl").hidden = false; }
try {
  const T = { quality: "high", size: 220, hidden: false, off: false, gaming: false, mood: "idle" };
  view = createView({ T, test: (test.host = {}), reduced: () => document.body.classList.contains("gp-rm"), moving: () => dragging, peeking: () => false, fallback: noGl });
  view.state({ ...T });
  wd = createWardrobe(view.rig, { preview: true });
  // The camera orbits the ghost (drag), before the accessories face it.
  const cam = view.rig.camera, target = new view.rig.THREE.Vector3(0, 0.045, 0), base = cam.position.clone().sub(target), L = base.length(), e0 = Math.atan2(base.y, base.z);
  view.frameHooks.push(() => {
    const e = e0 + pitch;
    cam.position.set(target.x + Math.sin(yaw) * Math.cos(e) * L, target.y + Math.sin(e) * L, target.z + Math.cos(yaw) * Math.cos(e) * L);
    cam.lookAt(target);
  });
  view.frameHooks.push(wd.frame);
  wd.setOutfit(S.outfit, S.colors);
  test.gl = true; test.wardrobe = wd; test.view = view;
  test.pause = (on) => { T.hidden = !!on; view.kick(); }; // (tests: stop drawing the preview)
  loadAccessoryAddons(boot.addons, wd).then(() => { render(); test.addons = wd.addonReport; }).catch((err) => { test.addonError = String(err?.message ?? err); });
  view.kick();
} catch (err) { noGl(err?.message ?? err); }

const stage = $("#wd-view");
let last = null;
stage.addEventListener("pointerdown", (e) => { dragging = true; last = { x: e.clientX, y: e.clientY }; stage.setPointerCapture(e.pointerId); view?.kick(); });
stage.addEventListener("pointermove", (e) => {
  if (!dragging) return;
  yaw += (e.clientX - last.x) * 0.012; pitch = Math.max(-0.45, Math.min(0.6, pitch + (e.clientY - last.y) * 0.006));
  last = { x: e.clientX, y: e.clientY }; view?.kick();
});
const stop = () => { dragging = false; };
window.__wdYaw = (y) => { yaw = Number(y) || 0; view?.kick(); }; // (tests, screenshots)
stage.addEventListener("pointerup", stop); stage.addEventListener("pointercancel", stop);
for (const b of document.querySelectorAll("[data-play]")) b.addEventListener("click", () => {
  if (!view) return;
  const n = b.dataset.play;
  if (n === "point") { view.point({ side: "right" }); setTimeout(() => view.point(null), 2600); }
  else view.play(n, { seconds: 3 });
});

// ---------- Changes ----------
async function post(op, data = {}) {
  test.posts++;
  try {
    const r = await fetch("ghost://wardrobe/api", { method: "POST", body: new URLSearchParams({ t: boot.token, data: JSON.stringify({ op, ...data }) }) });
    const j = await r.json();
    if (j?.state) { S = j.state; if (op !== "set" || !data.keepLocal) wd?.setOutfit(S.outfit, S.colors); render(); }
    test.saved = Date.now();
  } catch (err) { test.error = String(err?.message ?? err); }
}
function setOutfit(outfit, colors = S.colors) {
  S = { ...S, outfit, colors };
  wd?.setOutfit(outfit, colors);
  render();
  post("set", { outfit, colors });
}
const items = () => (wd ? wd.catalog() : [...C.items, ...C.skins]);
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
        <b>${esc(it.name)}</b><small>${esc(it.note ?? (it.addon ? "Add-on" : ""))}</small>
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
  if (id) { S = { ...S, colors: { ...S.colors, [id]: e.target.value } }; wd?.setOutfit(S.outfit, S.colors); }
});
document.addEventListener("change", (e) => {
  if (e.target.dataset?.color) post("set", { outfit: S.outfit, colors: S.colors });
  else if (e.target.dataset?.auto) post("auto", { auto: { [e.target.dataset.auto]: e.target.checked } });
});
$("#wd-random").addEventListener("click", () => setOutfit(randomOutfit()));
$("#wd-reset").addEventListener("click", () => post("reset"));
$("#wd-save").addEventListener("submit", (e) => { e.preventDefault(); const f = e.target.elements.name; post("save-outfit", { name: f.value }); f.value = ""; });
render();
