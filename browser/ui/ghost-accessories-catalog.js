// The ghost buddy's wardrobe: what there is to wear (README "Ghost wardrobe"). Pure data, no imports:
// electron/ghost-wardrobe.js (validation, settings) and the pages (ghost://wardrobe, the buddy) share it.
// The 3D models are in ui/ghost-accessories.js, keyed by these ids. Everything here is free and there
// from the start: no streaks, levels or purchases.
//
//   slot    one item per slot (orbit allows several); skin is the ghost's own colours
//   anchor  where it's attached on the rig: head (the dome's centre), head-top, face, left-hand,
//           right-hand, neck, back, hem, orbit
//   color   the default colour, for the ones with a colour picker

export const SLOTS = [
  { id: "hat", title: "Hats" },
  { id: "face", title: "Face" },
  { id: "held", title: "Held items" },
  { id: "neck", title: "Neck" },
  { id: "back", title: "Back" },
  { id: "feet", title: "Feet" },
  { id: "orbit", title: "Orbit & effects", multi: true },
  { id: "skin", title: "Colours" },
];
export const SLOT_IDS = SLOTS.map((s) => s.id);

// The wardrobe page's tabs: which slots each one shows.
export const CATEGORIES = [
  { id: "hats", title: "Hats", slots: ["hat"] },
  { id: "face", title: "Face", slots: ["face"] },
  { id: "held", title: "Held items", slots: ["held"] },
  { id: "neck-back", title: "Neck & back", slots: ["neck", "back"] },
  { id: "orbit", title: "Orbit & effects", slots: ["orbit", "feet"] },
  { id: "skins", title: "Colours", slots: ["skin"] },
];

export const ITEMS = [
  // Hats
  { id: "grad-cap", name: "Graduation cap", slot: "hat", anchor: "head", color: "#1d2030", note: "The tassel swings" },
  { id: "beanie", name: "Beanie", slot: "hat", anchor: "head", color: "#2d4fa3" },
  { id: "cap-forward", name: "Baseball cap", slot: "hat", anchor: "head", color: "#2f6fed" },
  { id: "cap-backward", name: "Baseball cap (backwards)", slot: "hat", anchor: "head", color: "#16a37f" },
  { id: "wizard-hat", name: "Wizard hat", slot: "hat", anchor: "head", color: "#3b2a8c" },
  { id: "crown", name: "Crown", slot: "hat", anchor: "head", color: "#ffc94d" },
  { id: "halo", name: "Halo", slot: "hat", anchor: "head-top", color: "#ffe39a" },
  { id: "headphones", name: "Gaming headphones", slot: "hat", anchor: "head", color: "#29f0ff" },
  { id: "cat-ears", name: "Cat ears", slot: "hat", anchor: "head", color: "#2a2633" },
  { id: "devil-horns", name: "Devil horns", slot: "hat", anchor: "head", color: "#2b0b12" },
  { id: "party-hat", name: "Party hat", slot: "hat", anchor: "head-top", color: "#7a5cff" },
  { id: "pirate-hat", name: "Pirate hat", slot: "hat", anchor: "head", color: "#1b1b22" },
  { id: "propeller-cap", name: "Propeller cap", slot: "hat", anchor: "head", note: "The propeller spins" },
  // Face
  { id: "round-glasses", name: "Round glasses", slot: "face", anchor: "face", color: "#c9a25a" },
  { id: "nerd-glasses", name: "Nerd glasses", slot: "face", anchor: "face", color: "#15151b" },
  { id: "sunglasses", name: "Cool sunglasses", slot: "face", anchor: "face", color: "#1b2236" },
  { id: "vr-visor", name: "VR visor", slot: "face", anchor: "face", color: "#3cf2ff" },
  { id: "monocle", name: "Monocle", slot: "face", anchor: "face" },
  { id: "mustache", name: "Mustache", slot: "face", anchor: "face", color: "#3a2418" },
  { id: "headset-mic", name: "Headset mic", slot: "face", anchor: "face", color: "#ff3d6e" },
  // Held
  { id: "book", name: "Book", slot: "held", anchor: "left-hand", color: "#2a6df4", scale: 1.1 },
  { id: "pencil", name: "Pencil", slot: "held", anchor: "right-hand", scale: 1.25 },
  { id: "laptop", name: "Laptop", slot: "held", anchor: "right-hand", note: "Tiny glowing code", scale: 1.15 },
  { id: "controller", name: "Game controller", slot: "held", anchor: "right-hand", color: "#222536", scale: 1.3 },
  { id: "mug", name: "Coffee mug", slot: "held", anchor: "right-hand", color: "#f3efe6", note: "Steaming", scale: 1.5 },
  { id: "glow-stick", name: "Glow sword", slot: "held", anchor: "right-hand", color: "#36c3ff", scale: 1.15 },
  { id: "flag", name: "Flag", slot: "held", anchor: "right-hand", color: "#ff3d5a" },
  { id: "trophy", name: "Trophy", slot: "held", anchor: "right-hand", scale: 1.25 },
  // Neck & back
  { id: "scarf", name: "Scarf", slot: "neck", anchor: "neck", color: "#ffc233", note: "Flutters as it moves" },
  { id: "bow-tie", name: "Bow tie", slot: "neck", anchor: "neck", color: "#1c1c26" },
  { id: "cape", name: "Cape", slot: "back", anchor: "back", color: "#3a1f8f", note: "Sways like cloth" },
  { id: "backpack", name: "Backpack", slot: "back", anchor: "back", color: "#159a8c" },
  { id: "wings", name: "Wings", slot: "back", anchor: "back", color: "#f4f1ff", note: "Flap gently" },
  // Feet
  { id: "hover-ring", name: "Hover ring", slot: "feet", anchor: "hem", color: "#38f9ff" },
  { id: "skateboard", name: "Skateboard", slot: "feet", anchor: "hem", color: "#ff7a1a" },
  // Orbit & effects (several at once)
  { id: "code-brackets", name: "Code brackets { }", slot: "orbit", anchor: "orbit", color: "#7cff6b" },
  { id: "planets", name: "Little planets", slot: "orbit", anchor: "orbit" },
  { id: "sparkle-aura", name: "Sparkle aura", slot: "orbit", anchor: "orbit", color: "#ffe9a8" },
  { id: "music-notes", name: "Music notes", slot: "orbit", anchor: "orbit", color: "#ff7ad9", note: "While music plays" },
  { id: "zzz-cloud", name: "Zzz cloud", slot: "orbit", anchor: "orbit" },
  { id: "pixel-hearts", name: "Pixel hearts", slot: "orbit", anchor: "orbit", color: "#ff4d7a" },
];

// The ghost's own colours. "accent" follows the app's accent colour (the default).
export const SKINS = [
  { id: "accent", name: "Accent (default)", slot: "skin" },
  { id: "neon", name: "Neon green", slot: "skin", swatch: "#39ff88", top: "#b6ffd2", mid: "#22e07a", bot: "#037a3c", rim: "#7dffb0", sheen: "#9dffcf" },
  { id: "ice", name: "Ice blue", slot: "skin", swatch: "#7fd8ff", top: "#e8fbff", mid: "#8fdcff", bot: "#2a7fc4", rim: "#bff0ff", sheen: "#e0f7ff" },
  { id: "gold", name: "Gold", slot: "skin", swatch: "#ffc53d", top: "#fff0b3", mid: "#ffc53d", bot: "#a66a00", rim: "#ffe08a", sheen: "#fff3c4" },
  { id: "galaxy", name: "Galaxy", slot: "skin", swatch: "#5b3bd6", top: "#8a5cff", mid: "#3a1f9e", bot: "#0e0a3a", rim: "#b48cff", sheen: "#c8b0ff", galaxy: true, note: "An animated starfield" },
  { id: "pastel", name: "Pastel", slot: "skin", swatch: "#ffc4e1", top: "#fff0f7", mid: "#ffc4e1", bot: "#b9a6ff", rim: "#ffe0f0", sheen: "#ffffff" },
  { id: "mono", name: "Monochrome", slot: "skin", swatch: "#bfc3cc", top: "#ffffff", mid: "#c3c6ce", bot: "#4a4d57", rim: "#f2f3f6", sheen: "#ffffff" },
];

export const ITEM_BY_ID = Object.fromEntries([...ITEMS, ...SKINS].map((i) => [i.id, i]));
export const ADDON_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** An empty outfit (the plain ghost). */
export const emptyOutfit = () => ({ hat: null, face: null, held: null, neck: null, back: null, feet: null, orbit: [], skin: "accent" });

/**
 * A clean outfit from anything: known slots only, ids that are built in (in their own slot) or look like an
 * add-on's (extra: { id: slot } for add-ons that are loaded, else any add-on-looking id is kept).
 */
export function normalizeOutfit(o, extra = null) {
  const out = emptyOutfit();
  if (!o || typeof o !== "object") return out;
  const ok = (id, slot) => {
    if (typeof id !== "string" || !id) return false;
    const it = ITEM_BY_ID[id];
    if (it) return it.slot === slot;
    if (!ADDON_ID.test(id)) return false;
    return extra ? extra[id] === slot : slot !== "skin";
  };
  for (const s of SLOT_IDS) {
    if (s === "orbit") out.orbit = [...new Set(Array.isArray(o.orbit) ? o.orbit : [])].filter((id) => ok(id, "orbit")).slice(0, 8);
    else if (s === "skin") out.skin = ok(o.skin, "skin") ? o.skin : "accent";
    else out[s] = ok(o[s], s) ? o[s] : null;
  }
  return out;
}

/** Colours per item id: "#rrggbb" only. */
export function normalizeColors(c) {
  const out = {};
  if (!c || typeof c !== "object") return out;
  for (const [k, v] of Object.entries(c)) if ((ITEM_BY_ID[k] || ADDON_ID.test(k)) && typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v)) out[k] = v.toLowerCase();
  return out;
}

/** A random outfit: a hat, maybe a face item, a held item, one neck or back item, an orbit effect, a skin. */
export function randomOutfit(rnd = Math.random) {
  const pick = (slot, p = 1) => { const l = ITEMS.filter((i) => i.slot === slot); return rnd() < p ? l[Math.floor(rnd() * l.length)].id : null; };
  const o = emptyOutfit();
  o.hat = pick("hat"); o.face = pick("face", 0.55); o.held = pick("held", 0.8);
  if (rnd() < 0.5) o.neck = pick("neck"); else o.back = pick("back", 0.8);
  o.feet = pick("feet", 0.25);
  o.orbit = rnd() < 0.6 ? [pick("orbit")] : [];
  o.skin = rnd() < 0.5 ? "accent" : SKINS[Math.floor(rnd() * SKINS.length)].id;
  return o;
}
