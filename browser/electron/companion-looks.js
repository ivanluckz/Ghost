// Companion ghosts' looks and their activity bus (no Electron here).
//
// Every companion (src/companions.js) gets its own little ghost: a colour skin, an accessory or two
// and a name tag (electron/ghost-crew.js draws them next to the ghost buddy). The look lives in
// companion-looks.json next to companions.json, keyed by the companion's id; a companion without a
// saved look gets a default (Study Sam: ice blue + graduation cap, Debug Dex: neon + glasses, Deal Dan:
// gold + a price tag, Freebie Finn: neon + headphones…; anyone else: its own colour). The choices come
// from the ghost wardrobe's catalogue (ui/ghost-accessories-catalog.js) when it's there, else colours only.
//
//   look = { skin: "own" | <wardrobe skin id>, hat, face, held, neck, back: <item id> | null, voice: "" | <Kokoro voice id> }
//
// crewBus: what companions are doing, emitted by electron/companions.js and heard by electron/ghost-crew.js:
//   "start" { companion, via, runId?, jobId? } · "text" { id, text } · "done" { id, status, text, error }

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { VOICES, isVoice } from "./tts-engine.js";

export const crewBus = new EventEmitter();
crewBus.setMaxListeners(20);
/** Emits without ever throwing into the caller (a companion run must not fail because of its ghost). */
export const crewEmit = (type, data) => { try { crewBus.emit(type, data); } catch (err) { console.warn("[crew] a listener failed:", err?.message ?? err); } };

// ---------- The catalogue (the wardrobe's, when it's there) ----------
const FALLBACK = { ITEMS: [], SKINS: [
  { id: "neon", name: "Neon green", swatch: "#39ff88", top: "#b6ffd2", mid: "#22e07a", bot: "#037a3c", rim: "#7dffb0" },
  { id: "ice", name: "Ice blue", swatch: "#7fd8ff", top: "#e8fbff", mid: "#8fdcff", bot: "#2a7fc4", rim: "#bff0ff" },
  { id: "gold", name: "Gold", swatch: "#ffc53d", top: "#fff0b3", mid: "#ffc53d", bot: "#a66a00", rim: "#ffe08a" },
  { id: "pastel", name: "Pastel", swatch: "#ffc4e1", top: "#fff0f7", mid: "#ffc4e1", bot: "#b9a6ff", rim: "#ffe0f0" },
  { id: "mono", name: "Monochrome", swatch: "#bfc3cc", top: "#ffffff", mid: "#c3c6ce", bot: "#4a4d57", rim: "#f2f3f6" },
] };
let CAT = FALLBACK, wardrobe = false;
try { const m = await import("../ui/ghost-accessories-catalog.js"); if (Array.isArray(m.ITEMS) && Array.isArray(m.SKINS)) { CAT = m; wardrobe = true; } } catch {}
// One companion-only item the wardrobe doesn't have: Deal Dan's price tag (ui/ghost-crew.js draws it).
const EXTRA_ITEMS = [{ id: "price-tag", name: "Price tag", slot: "held", anchor: "right-hand", color: "#ffd84d" }];
export const LOOK_SLOTS = [["hat", "Hat"], ["face", "Face"], ["held", "Held"], ["neck", "Neck"], ["back", "Back"]];
export const crewCatalog = () => ({
  wardrobe,
  skins: CAT.SKINS.filter((s) => s.id !== "accent").map(({ id, name, swatch, top, mid, bot, rim, galaxy }) => ({ id, name, swatch, top, mid, bot, rim, galaxy: !!galaxy })),
  items: wardrobe ? [...CAT.ITEMS, ...EXTRA_ITEMS].map(({ id, name, slot, color }) => ({ id, name, slot, color: color ?? null })) : [],
});
const itemOk = (id, slot) => !!id && crewCatalog().items.some((i) => i.id === id && i.slot === slot);
const skinOk = (id) => id === "own" || CAT.SKINS.some((s) => s.id === id && s.id !== "accent");

// ---------- Defaults ----------
const DEFAULTS = {
  "study-sam": { skin: "ice", hat: "grad-cap" },
  "debug-dex": { skin: "neon", face: "nerd-glasses" },
  "deal-dan": { skin: "gold", held: "price-tag" },
  "free-games-finn": { skin: "neon", hat: "headphones" },
  "inbox-iris": { skin: "own", face: "headset-mic" },
  "haggle-hal": { skin: "own", neck: "bow-tie" },
  "research-remy": { skin: "galaxy", face: "monocle" },
  "social-sol": { skin: "pastel", face: "sunglasses" },
  "discord-dex": { skin: "own", hat: "headphones" },
  "job-jo": { skin: "own", held: "laptop" },
  "patch-pat": { skin: "own", held: "controller" },
};
const BY_NAME = { "study sam": "study-sam", "debug dex": "debug-dex", "deal dan": "deal-dan", "freebie finn": "free-games-finn", "inbox iris": "inbox-iris", "haggle hal": "haggle-hal",
  "research remy": "research-remy", "social sol": "social-sol", "discord dex": "discord-dex", "job jo": "job-jo", "patch pat": "patch-pat" };
const keyOf = (c) => (c?.key && DEFAULTS[c.key] ? c.key : BY_NAME[String(c?.name ?? "").toLowerCase().replace(/\s+\d+$/, "").trim()] ?? null);

/** A clean look (unknown ids dropped; without the wardrobe only the skin and voice count). */
export function cleanLook(l = {}) {
  const out = { skin: skinOk(l.skin) ? l.skin : "own", voice: isVoice(l.voice) ? l.voice : "" };
  for (const [slot] of LOOK_SLOTS) out[slot] = itemOk(l[slot], slot) ? l[slot] : null;
  return out;
}
export const defaultLook = (c) => cleanLook({ skin: "own", ...(DEFAULTS[keyOf(c)] ?? {}) });

// ---------- Colours ----------
const hex = (h) => { const n = parseInt(String(h).slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
const toHex = (rgb) => `#${rgb.map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0")).join("")}`;
const mix = (a, b, t) => toHex(hex(a).map((v, i) => v + (hex(b)[i] - v) * t));
/** The colours a look's skin paints: { top, mid, bot, rim, galaxy }. */
export function skinColors(look, c) {
  const s = look?.skin !== "own" && CAT.SKINS.find((x) => x.id === look?.skin && x.mid);
  if (s) return { top: s.top, mid: s.mid, bot: s.bot, rim: s.rim ?? s.top, galaxy: !!s.galaxy, swatch: s.swatch ?? s.mid };
  const base = /^#[0-9a-f]{6}$/i.test(c?.color ?? "") ? c.color : "#e5484d";
  return { top: mix(base, "#ffffff", 0.45), mid: base, bot: mix(base, "#000000", 0.5), rim: mix(base, "#ffffff", 0.3), galaxy: false, swatch: base };
}

// ---------- The store ----------
export class CompanionLooks {
  constructor(dir) {
    this.file = path.join(dir, "companion-looks.json");
    try { this.map = JSON.parse(fs.readFileSync(this.file, "utf8")); if (!this.map || typeof this.map !== "object" || Array.isArray(this.map)) this.map = {}; } catch { this.map = {}; }
    this.onChange = null;
  }
  get(c) { return c?.id && this.map[c.id] ? cleanLook({ ...defaultLook(c), ...this.map[c.id] }) : defaultLook(c); }
  set(id, look) {
    if (!id) return null;
    this.map[id] = cleanLook(look);
    this.save();
    this.onChange?.(id);
    return this.map[id];
  }
  remove(id) { if (this.map[id]) { delete this.map[id]; this.save(); } }
  save() { try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(this.map, null, 2)); } catch (err) { console.warn("[crew] couldn't save companion looks:", err?.message ?? err); } }
  /** What ui/ghost-crew.js needs to draw a companion. */
  render(c) {
    const look = this.get(c);
    return { id: c.id, name: c.name, emoji: c.emoji, color: c.color, look, colors: skinColors(look, c),
      items: LOOK_SLOTS.map(([s]) => look[s]).filter(Boolean).map((id) => ({ id, color: crewCatalog().items.find((i) => i.id === id)?.color ?? null })) };
  }
}

let shared = null;
/** The one store (made by electron/companions.js, which knows the directory). */
export const companionLooks = (dir) => (shared ??= dir ? new CompanionLooks(dir) : null);

// ---------- ghost://companions: the "Ghost look" fields in the companion form ----------
export function lookFields(c, store, esc) {
  const look = c?.id ? store.get(c) : c?.look ? cleanLook(c.look) : defaultLook(c ?? {}); // c.look: a draft the ghost designed (electron/ghost-builds.js)
  const cat = crewCatalog(), colors = skinColors(look, c ?? {});
  const opt = (v, label, cur) => `<option value="${esc(v)}"${cur === v ? " selected" : ""}>${esc(label)}</option>`;
  const sel = (name, label, list, cur) => `<label class="cp-f"><span>${label}</span><select name="${name}">${list.map(([v, l]) => opt(v, l, cur)).join("")}</select></label>`;
  const slots = cat.wardrobe ? LOOK_SLOTS.map(([slot, label]) => sel(`look-${slot}`, label, [["", "Nothing"], ...cat.items.filter((i) => i.slot === slot).map((i) => [i.id, i.name])], look[slot] ?? "")).join("") : "";
  return `<fieldset class="cp-f cp-look"><span>Ghost look (its own little ghost pops up next to yours while it works)</span>
    <p class="cp-row"><span class="cp-swatch" style="--sw:${esc(colors.swatch)}" aria-hidden="true"></span>
      ${sel("look-skin", "Colour", [["own", "Its own colour"], ...cat.skins.map((s) => [s.id, s.name])], look.skin)}
      ${slots}
      ${sel("look-voice", "Voice", [["", "No voice (bubble only)"], ...VOICES.map((v) => [v.id, v.label])], look.voice)}</p>
    ${cat.wardrobe ? "" : "<small>Accessories come with the ghost wardrobe; for now it's colours only.</small>"}</fieldset>`;
}
/** The look from the form's fields (lookFields), or null when the form had none. */
export function lookFromForm(form) {
  if (form?.get?.("look-skin") == null) return null;
  const l = { skin: form.get("look-skin"), voice: form.get("look-voice") ?? "" };
  for (const [slot] of LOOK_SLOTS) l[slot] = form.get(`look-${slot}`) || null;
  return l;
}
export const LOOK_STYLE = `
  .cp-look .cp-row { align-items: flex-end; }
  .cp-look select { height: 32px; border-radius: 10px; border: 0; padding: 0 8px; color: var(--gp-text-1); background: var(--gp-glass-1); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 13px var(--gp-ui); }
  .cp-swatch { width: 26px; height: 32px; border-radius: 45% 45% 30% 30%; background: var(--sw); box-shadow: 0 0 12px color-mix(in srgb, var(--sw) 50%, transparent); flex: none; }`;
