// The ghost, drawn in 2D (SVG + CSS): Ghost-Prime's logo as a little character. One module for every
// place a ghost shows: the ghost buddy (ui/ghost-buddy.js), the companion ghosts (ui/ghost-crew.js), the
// wardrobe's preview (ui/wardrobe-page.js) and the memory palace's guide (ui/palace-page.js).
//
//   layers     every part is its own element with the same 52-unit box (viewBox -10 -10 52 52; the
//              body spans 5.5..26.5 × 2.5..29.3), stacked: back accessories · left arm · body (neck,
//              feet) · head (cheeks, mouth, eyes, face accessories, hat) · right arm · orbit effects.
//              Motion moves whole layers with CSS transforms, so the browser composites it on the GPU
//              and nothing is repainted per frame: the float, breathing, blink, arm swings, the eyes
//              following the pointer (the head shifts less than the eyes: a little parallax turn).
//   state      attributes on the root: data-mood (idle · working · waiting · wave · doze · sleep),
//              data-react (a one-shot: celebrate · cheer · peek · yawn · oops · wake · launch · spin ·
//              nod · shiver), data-expr (happy · proud · sleepy · focused · excited), data-voice
//              (listening · speaking · thinking); classes pointing / left / flying / dragging / minimal;
//              --lx/--ly (-1..1: where it looks), --lv (mic level 0..1), --s (size, px).
//   wardrobe   setOutfit(outfit, colors) draws the catalogue's items (ui/ghost-accessories-catalog.js)
//              in 2D on their layers, and the colour skins as the body's own gradient.
//   styles     FIGURE_CSS below, added to the page once (CSP: style-src 'unsafe-inline' or no CSP).
//
// No per-frame JavaScript: everything idle is CSS animation (paused with the page: .paused on the
// root or body). Add-on clips (ui/ghost-clips.js) are the one exception, and only while one plays.

import { ITEM_BY_ID, SKINS } from "./ghost-accessories-catalog.js";

let seq = 0;
const VB = "-10 -10 52 52";
const svg = (cls, inner = "") => `<svg class="${cls}" viewBox="${VB}" aria-hidden="true">${inner}</svg>`;
// Shade a #rrggbb colour (k < 0 darker, > 0 lighter).
function shade(hex, k) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? ""));
  if (!m) return hex;
  const n = parseInt(m[1], 16), t = k < 0 ? 0 : 255, a = Math.abs(k);
  const ch = (s) => Math.round(((n >> s) & 255) + (t - ((n >> s) & 255)) * a);
  return `#${((1 << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)).toString(16).slice(1)}`;
}
// Arms start at the body's edge (shoulders 5.8,17.8 and 26.2,17.8), so a raised arm shows beside it.
const ARM_L = "M5.8 17.8Q1.4 18.6 1 21.8", ARM_R = "M26.2 17.8Q30.6 18.6 31 21.8", REACH = "M26 17.6Q31.6 16.8 36.8 16";
const BODY = "M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z";

// ---------- The wardrobe in 2D: id → { layer, draw(colour, P) } ----------
// Layers: hat · face (over the eyes) · back (behind the body) · body (neck, feet) · held-l / held-r
// (in a hand: they move with the arm) · orbit (around the ghost: { glyph, n, ... }).
const ART = {
  // Hats
  "grad-cap": { layer: "hat", draw: (c) => `<g transform="translate(0 .8)"><path d="M8.6 7.6Q16 3.6 23.4 7.6V5.4Q16 2 8.6 5.4Z" fill="${shade(c, -0.25)}"/>
    <path d="M16 -1.6L28.4 2.6L16 6.4L3.6 2.6Z" fill="${c}"/><path d="M16 -1.6L28.4 2.6L16 3.4L3.6 2.6Z" fill="${shade(c, 0.18)}"/>
    <path class="g-tassel" d="M16 2.6Q22 2.2 25.6 3.4V8.6" fill="none" stroke="#ffcf4d" stroke-width=".7" stroke-linecap="round"/><rect x="24.7" y="8" width="1.8" height="2.6" rx=".6" fill="#ffcf4d"/><circle cx="16" cy="2.6" r=".9" fill="#ffcf4d"/></g>` },
  beanie: { layer: "hat", draw: (c) => `<path d="M5.7 10.4Q5.2 1.6 16 1.2Q26.8 1.6 26.3 10.4Z" fill="${c}"/>
    <path d="M9 4.8Q16 1.6 23 4.8" fill="none" stroke="${shade(c, 0.25)}" stroke-width=".7" stroke-linecap="round" opacity=".7"/>
    <path d="M5.2 8.4Q16 5.6 26.8 8.4L27 11.4Q16 8.6 5 11.4Z" fill="${shade(c, -0.22)}"/>
    <path d="M8 8.4V10.6M11 7.6V9.8M14 7.2V9.4M17 7.2V9.4M20 7.4V9.6M23 7.9V10.1" stroke="${shade(c, -0.4)}" stroke-width=".45" opacity=".55"/>
    <circle cx="16" cy="0.6" r="2.4" fill="${shade(c, 0.35)}"/>` },
  "cap-forward": { layer: "hat", draw: (c) => `<path d="M6.2 9.6Q5.9 1.8 16 1.6Q26.1 1.8 25.8 9.6Z" fill="${c}"/>
    <path d="M16 1.8V9M10.6 3.2Q12.4 6 12.6 9.2M21.4 3.2Q19.6 6 19.4 9.2" fill="none" stroke="${shade(c, -0.3)}" stroke-width=".4" opacity=".7"/><circle cx="16" cy="1.9" r=".9" fill="${shade(c, -0.3)}"/>
    <path d="M5.6 9.2Q16 7.2 26.4 9.2Q28.6 9.8 28.2 11.2Q16 9.2 3.8 11.2Q3.4 9.8 5.6 9.2Z" fill="${shade(c, -0.25)}"/>` },
  "cap-backward": { layer: "hat", draw: (c) => `<path d="M9.4 3.6Q16 -1.6 22.6 3.6" fill="none" stroke="${shade(c, -0.3)}" stroke-width="2.4" stroke-linecap="round"/>
    <path d="M6.2 9.6Q5.9 1.8 16 1.6Q26.1 1.8 25.8 9.6Z" fill="${c}"/><circle cx="16" cy="1.9" r=".9" fill="${shade(c, -0.3)}"/>
    <path d="M13.2 9.6Q13.4 6.6 16 6.6Q18.6 6.6 18.8 9.6Z" fill="url(#P-body)"/><path d="M13.6 9Q16 8 18.4 9" stroke="${shade(c, -0.35)}" stroke-width=".6" fill="none"/>` },
  "wizard-hat": { layer: "hat", draw: (c) => `<path d="M8.4 6.2Q12.8 -1.6 15.6 -9.4Q18.4 -7 22.6 -7.8Q19.6 -2.6 23.6 6.2Z" fill="${c}"/>
    <path d="M9.2 4.6Q16 2.6 22.8 4.6L23.4 6.4Q16 4.6 8.6 6.4Z" fill="#ffcf4d"/>
    <ellipse cx="16" cy="6.6" rx="13.4" ry="2.4" fill="${shade(c, -0.2)}"/>
    <path d="M14.6 -1.4l.5 1.1 1.2.1-.9.8.3 1.2-1.1-.6-1 .6.3-1.2-.9-.8 1.2-.1z M18.8 1.4l.35.75.8.07-.6.5.2.8-.75-.4-.7.4.2-.8-.6-.5.8-.07z" fill="#ffe27a"/>` },
  crown: { layer: "hat", draw: (c) => `<path d="M8 7.6V0.4L11.2 3.6L14 -1L16 2.8L18 -1L20.8 3.6L24 0.4V7.6Q16 6 8 7.6Z" fill="${c}" stroke="${shade(c, -0.35)}" stroke-width=".5" stroke-linejoin="round"/>
    <path d="M8.2 6.2Q16 4.8 23.8 6.2" stroke="${shade(c, -0.3)}" stroke-width=".5" fill="none"/>
    <circle cx="12" cy="5.2" r=".9" fill="#ff3d6e"/><circle cx="16" cy="4.8" r="1.1" fill="#3da5ff"/><circle cx="20" cy="5.2" r=".9" fill="#2ee6a6"/>
    <circle cx="11.2" cy="3.6" r=".55" fill="#fff8d6"/><circle cx="16" cy="2.6" r=".55" fill="#fff8d6"/><circle cx="20.8" cy="3.6" r=".55" fill="#fff8d6"/>` },
  halo: { layer: "hat", draw: (c) => `<ellipse cx="16" cy="-1.6" rx="7.6" ry="2.1" fill="none" stroke="${c}" stroke-width="2.6" opacity=".28"/>
    <ellipse cx="16" cy="-1.6" rx="7.6" ry="2.1" fill="none" stroke="${c}" stroke-width="1.2"/><ellipse cx="16" cy="-1.9" rx="7" ry="1.6" fill="none" stroke="#fff" stroke-width=".35" opacity=".8"/>` },
  headphones: { layer: "hat", draw: (c) => `<path d="M4.6 13Q4 0.4 16 0.4Q28 0.4 27.4 13" fill="none" stroke="#23262f" stroke-width="2" stroke-linecap="round"/>
    <path d="M6 5Q10 1.8 16 1.6" fill="none" stroke="#3a3f4c" stroke-width=".6" stroke-linecap="round"/>
    <rect x="1.8" y="9.6" width="5" height="7.4" rx="2.2" fill="#23262f"/><rect x="25.2" y="9.6" width="5" height="7.4" rx="2.2" fill="#23262f"/>
    <rect x="2.6" y="10.6" width="1.4" height="5.4" rx=".7" fill="${c}"/><rect x="28" y="10.6" width="1.4" height="5.4" rx=".7" fill="${c}"/>` },
  "cat-ears": { layer: "hat", draw: (c) => `<path d="M6.2 8.2L6.6 -1.2L13 4.2Z M25.8 8.2L25.4 -1.2L19 4.2Z" fill="${c}" stroke="${c}" stroke-width=".8" stroke-linejoin="round"/>
    <path d="M7.6 5.4L7.8 1.4L11 4.2Z M24.4 5.4L24.2 1.4L21 4.2Z" fill="#ff9fbf"/>` },
  "devil-horns": { layer: "hat", draw: (c) => `<path d="M8.8 5.2Q6 1.2 7.4 -2.2Q8.8 1.4 12 3.4Z M23.2 5.2Q26 1.2 24.6 -2.2Q23.2 1.4 20 3.4Z" fill="${c}" stroke="rgba(255,255,255,.55)" stroke-width=".5" stroke-linejoin="round"/>
    <path d="M8.2 2.2Q8 0 8.2 -1M23.8 2.2Q24 0 23.8 -1" stroke="#fff" stroke-width=".35" opacity=".35" fill="none"/>` },
  "party-hat": { layer: "hat", draw: (c) => `<g transform="rotate(10 16 4.6)"><path d="M10.6 4.8L16 -8.6L21.4 4.8Q16 6.2 10.6 4.8Z" fill="${c}"/>
    <path d="M12.4 0.4L19.4 -0.8M11.2 3.4L20.8 2.2M14.2 -4.2L17.8 -4.8" stroke="${shade(c, 0.45)}" stroke-width="1.1"/>
    <circle cx="16" cy="-8.8" r="1.7" fill="#ffcf4d"/><path d="M10.6 4.8Q16 6.2 21.4 4.8" stroke="#ffcf4d" stroke-width=".9" fill="none"/></g>` },
  "pirate-hat": { layer: "hat", draw: (c) => `<path d="M3 6.8Q7.4 -2.8 16 0.4Q24.6 -2.8 29 6.8Q16 3.2 3 6.8Z" fill="${c}"/>
    <path d="M3 6.8Q16 3.2 29 6.8" stroke="#d9b24c" stroke-width=".8" fill="none"/>
    <circle cx="16" cy="2.6" r="1.3" fill="#f3f0e6"/><path d="M13.6 4.2L18.4 1M13.6 1L18.4 4.2" stroke="#f3f0e6" stroke-width=".55" stroke-linecap="round"/>` },
  "propeller-cap": { layer: "hat", draw: () => `<path d="M5.8 9.4Q5.4 2 16 1.6V9.4Z" fill="#ff3d5a"/><path d="M26.2 9.4Q26.6 2 16 1.6V9.4Z" fill="#2f6fed"/>
    <path d="M10.2 3.2Q11.6 6 11.6 9.4H16V1.6Q12.4 1.8 10.2 3.2Z" fill="#ffcf4d"/><path d="M21.8 3.2Q20.4 6 20.4 9.4H16V1.6Q19.6 1.8 21.8 3.2Z" fill="#16a37f"/>
    <path d="M5.4 9.2Q16 7.6 26.6 9.2" stroke="#1d2030" stroke-width=".9" fill="none"/><path d="M16 1.6V-1.4" stroke="#1d2030" stroke-width=".8"/>
    <g class="g-prop"><ellipse cx="12.6" cy="-1.6" rx="3.4" ry=".75" fill="#ff3d5a"/><ellipse cx="19.4" cy="-1.6" rx="3.4" ry=".75" fill="#2f6fed"/></g><circle cx="16" cy="-1.6" r=".75" fill="#1d2030"/>` },
  // Face (over the eyes)
  "round-glasses": { layer: "face", draw: (c) => `<g fill="rgba(255,255,255,.14)" stroke="${c}" stroke-width=".9"><circle cx="12.4" cy="14.6" r="3.3"/><circle cx="19.6" cy="14.6" r="3.3"/></g>
    <path d="M15.6 14.2Q16 13.4 16.4 14.2M9.1 14.2L5.8 13.2M22.9 14.2L26.2 13.2" stroke="${c}" stroke-width=".8" fill="none" stroke-linecap="round"/>
    <path d="M10.4 13Q11.4 12 12.6 11.9M17.6 13Q18.6 12 19.8 11.9" stroke="#fff" stroke-width=".45" opacity=".7" fill="none" stroke-linecap="round"/>` },
  "nerd-glasses": { layer: "face", draw: (c) => `<g fill="rgba(255,255,255,.12)" stroke="${c}" stroke-width="1.5" stroke-linejoin="round"><rect x="8.4" y="11.4" width="6.8" height="6.2" rx="1.6"/><rect x="16.8" y="11.4" width="6.8" height="6.2" rx="1.6"/></g>
    <path d="M15.2 13.4H16.8M8.4 13.2L5.6 12.6M23.6 13.2L26.4 12.6" stroke="${c}" stroke-width="1.3" stroke-linecap="round"/>
    <path d="M9.8 12.9L11.4 12.6M18.2 12.9L19.8 12.6" stroke="#fff" stroke-width=".5" opacity=".7" stroke-linecap="round"/>` },
  sunglasses: { layer: "face", draw: (c) => `<path d="M8 11.6H15.4Q15.6 17.8 11.8 17.9Q8.1 17.8 8 11.6Z M24 11.6H16.6Q16.4 17.8 20.2 17.9Q23.9 17.8 24 11.6Z" fill="${c}" stroke="#0b0d14" stroke-width=".5"/>
    <path d="M7.4 11.6H24.6" stroke="#0b0d14" stroke-width="1" stroke-linecap="round"/><path d="M7.6 11.8L5.4 11.2M24.4 11.8L26.6 11.2" stroke="#0b0d14" stroke-width=".8" stroke-linecap="round"/>
    <path d="M9.6 12.8L11.4 15.6M18.2 12.8L20 15.6" stroke="#fff" stroke-width=".55" opacity=".55" stroke-linecap="round"/>` },
  "vr-visor": { layer: "face", draw: (c) => `<rect x="6.2" y="10.2" width="19.6" height="7.6" rx="3.2" fill="#12141c" stroke="${c}" stroke-width=".7"/>
    <rect x="8" y="12.6" width="16" height="2.6" rx="1.3" fill="${c}" opacity=".85" class="g-glowbar"/><path d="M5.6 13.6L4 12.8M26.4 13.6L28 12.8" stroke="#12141c" stroke-width="1.2" stroke-linecap="round"/>
    <path d="M8.6 11.4H14" stroke="#fff" stroke-width=".4" opacity=".4" stroke-linecap="round"/>` },
  monocle: { layer: "face", draw: () => `<circle cx="19.6" cy="14.6" r="3.5" fill="rgba(255,255,255,.14)" stroke="#d8b25a" stroke-width=".9"/>
    <path d="M22.4 16.8Q24.6 20 23.6 24.4" fill="none" stroke="#d8b25a" stroke-width=".45" stroke-dasharray=".6 .5"/><path d="M17.8 12.8Q18.8 11.8 20 11.7" stroke="#fff" stroke-width=".45" opacity=".75" fill="none" stroke-linecap="round"/>` },
  mustache: { layer: "face", draw: (c) => `<path d="M16 19.6Q13.6 18.2 11.6 19.2Q10 20.2 8.6 19Q9.2 21.8 12.4 21.2Q14.8 20.8 16 19.9Q17.2 20.8 19.6 21.2Q22.8 21.8 23.4 19Q22 20.2 20.4 19.2Q18.4 18.2 16 19.6Z" fill="${c}"/>` },
  "headset-mic": { layer: "face", draw: (c) => `<path d="M25.6 4.6Q28.6 10 27 16" fill="none" stroke="#23262f" stroke-width="1.4" stroke-linecap="round"/><rect x="25.2" y="11.2" width="3.6" height="5.4" rx="1.6" fill="#23262f" stroke="${c}" stroke-width=".5"/>
    <path d="M26.6 15.8Q26 21.2 19.8 21.2" fill="none" stroke="#23262f" stroke-width="1" stroke-linecap="round"/><circle cx="19.3" cy="21.2" r="1.3" fill="${c}"/>` },
  // Held (in a hand; the hand is at the end of the arm: left 2.5,21.2 · right 29.5,21.2)
  book: { layer: "held-l", draw: (c) => `<g transform="rotate(-12 2.5 21.2)"><rect x="-2.4" y="17.2" width="6.6" height="8.2" rx=".8" fill="${c}"/><rect x="-2.4" y="17.2" width="1.2" height="8.2" fill="${shade(c, -0.3)}"/>
    <path d="M4.2 18V24.8" stroke="#f3efe6" stroke-width=".7"/><rect x="0.2" y="19.2" width="2.8" height="1" rx=".3" fill="${shade(c, 0.5)}"/></g>` },
  pencil: { layer: "held-r", draw: () => `<g transform="translate(29.6 21.4) rotate(-58)"><rect x="-1.6" y="-1" width="11" height="2" fill="#ffc533"/><rect x="-1.6" y="-1" width="11" height=".7" fill="#ffd970"/>
    <path d="M9.4 -1L12.4 0L9.4 1Z" fill="#f2c79a"/><path d="M11.4 -.35L12.4 0L11.4 .35Z" fill="#333"/><rect x="-3.4" y="-1" width="1.8" height="2" rx=".4" fill="#ff8fa3"/><rect x="-1.9" y="-1" width=".6" height="2" fill="#c9ced8"/></g>` },
  laptop: { layer: "held-r", draw: () => `<g transform="translate(26.6 15.4)"><rect x="0" y="0" width="10" height="6.6" rx=".7" fill="#c9ced8"/><rect x=".7" y=".7" width="8.6" height="5.2" rx=".3" fill="#0d1b2a"/>
    <path d="M1.6 2H5.2M2.4 3.2H7.4M2.4 4.4H5.8" stroke="#2ee6a6" stroke-width=".55" stroke-linecap="round" class="g-code"/><path d="M-1 6.6H11L10 7.8H0Z" fill="#a6adba"/></g>` },
  controller: { layer: "held-r", draw: (c) => `<g transform="translate(32 21.8) rotate(-10) scale(1.3)"><path d="M-4.6 -1.8Q-5.8 -2.2 -6 0Q-6.4 3 -4.6 3Q-3.4 3 -2.4 1.4H2.4Q3.4 3 4.6 3Q6.4 3 6 0Q5.8 -2.2 4.6 -1.8Z" fill="${c}"/>
    <path d="M-3.8 -.4V1.2M-4.6 .4H-3" stroke="#e8e9ef" stroke-width=".55" stroke-linecap="round"/><circle cx="3.4" cy="-.1" r=".5" fill="#ff3d6e"/><circle cx="4.5" cy=".8" r=".5" fill="#3da5ff"/><circle cx="2.4" cy=".8" r=".5" fill="#2ee6a6"/></g>` },
  mug: { layer: "held-r", draw: (c) => `<path d="M28.2 18.8H34.2V24.4Q34.2 25.8 32.8 25.8H29.6Q28.2 25.8 28.2 24.4Z" fill="${c}"/><path d="M34.2 20Q36.4 20 36.4 22Q36.4 24 34.2 24" fill="none" stroke="${c}" stroke-width=".9"/>
    <ellipse cx="31.2" cy="18.8" rx="3" ry=".6" fill="#5a3418"/><path d="M28.6 21H33.8" stroke="${shade(c, -0.2)}" stroke-width=".5"/>
    <path class="g-steam" d="M30.2 17Q29.4 15.6 30.4 14.4Q31.2 13.2 30.4 12M32.4 17Q31.6 15.8 32.6 14.6" fill="none" stroke="#fff" stroke-width=".55" stroke-linecap="round" opacity=".55"/>` },
  "glow-stick": { layer: "held-r", draw: (c) => `<path d="M30 20.2L36.4 6.6" stroke="${c}" stroke-width="3.4" stroke-linecap="round" opacity=".3"/><path d="M30 20.2L36.4 6.6" stroke="${c}" stroke-width="1.5" stroke-linecap="round"/>
    <path d="M30.4 19.4L36 7.4" stroke="#fff" stroke-width=".5" stroke-linecap="round" opacity=".9"/><path d="M28.6 23.4L30.2 19.8" stroke="#3a3f4c" stroke-width="1.6" stroke-linecap="round"/><path d="M28.4 20.2L31.6 21.6" stroke="#8a90a0" stroke-width=".8" stroke-linecap="round"/>` },
  flag: { layer: "held-r", draw: (c) => `<path d="M30.2 25.6V6.8" stroke="#8a6a4a" stroke-width=".8" stroke-linecap="round"/><circle cx="30.2" cy="6.6" r=".7" fill="#ffcf4d"/>
    <path class="g-flag" d="M30.6 7.4Q34 6.2 37.6 8Q36.4 10 37.8 12.4Q34.2 11 30.6 12.4Z" fill="${c}"/>` },
  // Companion-only (electron/companion-looks.js EXTRA_ITEMS): Deal Dan's price tag
  "price-tag": { layer: "held-r", extra: "held", draw: (c) => `<path d="M30 17.4L34.6 16.2L37.6 20.6L33.4 24.4L29 21.4Z" fill="${c}" stroke="${shade(c, -0.35)}" stroke-width=".4" stroke-linejoin="round"/>
    <circle cx="31.4" cy="18.6" r=".7" fill="#16131a"/><path d="M30.4 17.6Q28.6 16.2 29.6 14.6" fill="none" stroke="#d8dce4" stroke-width=".4"/><text x="33.6" y="22.2" font-size="3.6" font-weight="800" fill="${shade(c, -0.6)}" text-anchor="middle" font-family="system-ui,sans-serif" transform="rotate(-38 33.6 21)">$</text>` },
  trophy: { layer: "held-r", draw: () => `<path d="M28.6 14.4H35.4Q35.4 19.8 32 20.4Q28.6 19.8 28.6 14.4Z" fill="#ffc53d"/><path d="M28.8 15.4Q26.8 15.6 27.4 17.4Q28 18.6 29.4 18.4M35.2 15.4Q37.2 15.6 36.6 17.4Q36 18.6 34.6 18.4" fill="none" stroke="#e0a21e" stroke-width=".6"/>
    <rect x="31.3" y="20.2" width="1.4" height="2.2" fill="#e0a21e"/><rect x="29.8" y="22.2" width="4.4" height="1.6" rx=".4" fill="#a66a00"/><path d="M29.8 15.2Q30 17.6 31.4 18.8" stroke="#fff3c4" stroke-width=".5" fill="none" opacity=".8"/>` },
  // Neck (on the body, under the mouth)
  scarf: { layer: "body", draw: (c) => `<path d="M5.6 21.6Q16 25.6 26.4 21.6L26.5 24.6Q16 28.6 5.5 24.6Z" fill="${c}"/>
    <path d="M7.4 22.6Q16 26.2 24.6 22.6" stroke="${shade(c, 0.35)}" stroke-width=".5" fill="none" opacity=".7"/>
    <path class="g-scarf" d="M19.6 25.4L22.6 32.2L20 32.8L17.6 25.8Z" fill="${shade(c, -0.12)}"/><path d="M20.2 32.6L20 33.8M21.2 32.4L21.2 33.6M22.2 32.2L22.4 33.4" stroke="${shade(c, -0.12)}" stroke-width=".5" stroke-linecap="round"/>` },
  "bow-tie": { layer: "body", draw: (c) => `<path d="M16 23.4L11.8 21.2Q11.1 23.4 11.8 25.6Z M16 23.4L20.2 21.2Q20.9 23.4 20.2 25.6Z" fill="${c}" stroke="rgba(255,255,255,.45)" stroke-width=".4" stroke-linejoin="round"/>
    <rect x="15" y="22.4" width="2" height="2" rx=".6" fill="${shade(c, 0.2)}"/>` },
  // Back (behind the body)
  cape: { layer: "back", draw: (c) => `<path class="g-cape" d="M6.4 14Q2.2 23 0.4 33Q8 30.2 16 32.4Q24 30.2 31.6 33Q29.8 23 25.6 14Z" fill="${c}"/>
    <path d="M6.4 14Q3.6 23 2.6 31.6" stroke="${shade(c, 0.3)}" stroke-width=".6" fill="none" opacity=".6"/>` },
  backpack: { layer: "back", draw: (c) => `<rect x="4.2" y="11" width="23.6" height="15" rx="4" fill="${shade(c, -0.15)}"/><rect x="3.4" y="16" width="3" height="7" rx="1.2" fill="${c}"/><rect x="25.6" y="16" width="3" height="7" rx="1.2" fill="${c}"/>`,
    front: (c) => `<path d="M8.4 16.4Q8.6 21 9.6 25.6M23.6 16.4Q23.4 21 22.4 25.6" fill="none" stroke="${c}" stroke-width="1.5" stroke-linecap="round"/><rect x="8.1" y="20.4" width="1.8" height="1.2" rx=".3" fill="#d8dce4"/><rect x="22.1" y="20.4" width="1.8" height="1.2" rx=".3" fill="#d8dce4"/>` },
  wings: { layer: "back", draw: (c) => `<g class="g-wing g-wing-l"><path d="M7.4 15.6Q-0.6 6.6 -6.4 9.8Q-3.6 12 -6 14.4Q-2.4 15.4 -4.4 18.4Q0.6 19.8 7.4 19.6Z" fill="${c}" stroke="${shade(c, -0.25)}" stroke-width=".4"/></g>
    <g class="g-wing g-wing-r"><path d="M24.6 15.6Q32.6 6.6 38.4 9.8Q35.6 12 38 14.4Q34.4 15.4 36.4 18.4Q31.4 19.8 24.6 19.6Z" fill="${c}" stroke="${shade(c, -0.25)}" stroke-width=".4"/></g>` },
  // Feet (under the hem)
  "hover-ring": { layer: "body", draw: (c) => `<ellipse cx="16" cy="31.2" rx="10" ry="2.2" fill="none" stroke="${c}" stroke-width="2.6" opacity=".25"/><ellipse cx="16" cy="31.2" rx="10" ry="2.2" fill="none" stroke="${c}" stroke-width="1"/>
    <ellipse cx="16" cy="31" rx="9" ry="1.6" fill="none" stroke="#fff" stroke-width=".3" opacity=".7"/>` },
  skateboard: { layer: "body", draw: (c) => `<path d="M3.6 30.2Q16 31.6 28.4 30.2Q30.4 30.2 30 31.8Q16 33.6 2 31.8Q1.6 30.2 3.6 30.2Z" fill="${c}"/><path d="M4 31.4Q16 32.8 28 31.4" stroke="${shade(c, -0.3)}" stroke-width=".4" fill="none"/>
    <circle cx="8.4" cy="33.6" r="1.2" fill="#2a2d36"/><circle cx="23.6" cy="33.6" r="1.2" fill="#2a2d36"/><circle cx="8.4" cy="33.6" r=".45" fill="#c9ced8"/><circle cx="23.6" cy="33.6" r=".45" fill="#c9ced8"/>` },
  // Orbit & effects (several at once): glyphs that circle the ghost (ui: .g-o)
  "code-brackets": { layer: "orbit", glyphs: (c) => [`<text x="0" y="5" font-size="13" font-weight="700" fill="${c}" font-family="ui-monospace,monospace" text-anchor="middle">{</text>`, `<text x="0" y="5" font-size="13" font-weight="700" fill="${c}" font-family="ui-monospace,monospace" text-anchor="middle">}</text>`, `<text x="0" y="4" font-size="9" font-weight="700" fill="${c}" font-family="ui-monospace,monospace" text-anchor="middle">&lt;/&gt;</text>`], T: 3.6 },
  planets: { layer: "orbit", glyphs: () => [`<circle r="4" fill="#ffb347"/><ellipse rx="7" ry="1.6" fill="none" stroke="#ffe0a3" stroke-width="1" transform="rotate(-18)"/>`, `<circle r="2.8" fill="#5ab8ff"/><circle cx="-.8" cy="-.8" r=".9" fill="#c9ecff"/>`, `<circle r="2.2" fill="#c86bff"/>`], T: 4.8 },
  "sparkle-aura": { layer: "orbit", glyphs: (c) => Array(4).fill(`<path d="M0 -5Q.6 -.6 5 0Q.6 .6 0 5Q-.6 .6 -5 0Q-.6 -.6 0 -5Z" fill="${c}"/>`), T: 3, twinkle: true },
  "music-notes": { layer: "orbit", music: true, glyphs: (c) => [`<path d="M1.6 -5V2.2A2 1.6 0 1 1 0 .6V-5Z" fill="${c}"/>`, `<path d="M-2 -4.6L3.4 -5.8V1.6A1.8 1.4 0 1 1 2 .2V-3.4L-.6 -2.8V2.6A1.8 1.4 0 1 1 -2 1.2Z" fill="${c}"/>`, `<path d="M1.6 -5V2.2A2 1.6 0 1 1 0 .6V-5Z" fill="${c}"/>`], T: 2.8 },
  "zzz-cloud": { layer: "orbit", top: true, glyphs: () => [`<path d="M-7 3Q-9.6 3 -9.4 .4Q-9 -2.2 -6.2 -1.6Q-5.4 -5.4 -1.2 -4.8Q1.6 -7.4 4.6 -4.6Q8.6 -5 8.6 -1.2Q10.4 .6 8.6 2.4Q7.6 3.4 6 3Z" fill="#eef1f8" opacity=".95"/><text x="0" y="1.6" font-size="5.6" font-weight="800" fill="#6b7387" text-anchor="middle" font-family="system-ui,sans-serif">Zzz</text>`] },
  "pixel-hearts": { layer: "orbit", glyphs: (c) => Array(3).fill(`<path d="M-3 -3H-1V-2H1V-3H3V-2H4V1H3V2H2V3H1V4H-1V3H-2V2H-3V1H-4V-2H-3Z" fill="${c}" shape-rendering="crispEdges"/>`), T: 4.2 },
};

// ---------- The figure's markup ----------
function markup(P) {
  return `<div class="g-shadow"></div><div class="g-fly"><div class="g-bob"><div class="g-act"><div class="g-pose"><div class="g-clip">
  <div class="g-aura"></div><div class="g-ring"></div>
  ${svg("g-l g-back")}
  <div class="g-l g-arm g-arm-l">${svg("g-f", `<path class="g-arme" d="${ARM_L}"/><path class="g-armp" d="${ARM_L}"/><g class="g-held" transform="translate(-1.5 .6)"></g>`)}</div>
  ${svg("g-l g-body", `<defs>
      <linearGradient id="${P}-body" gradientUnits="userSpaceOnUse" x1="0" y1="2.5" x2="0" y2="31"><stop class="s1" offset="0"/><stop class="s2" offset=".38"/><stop class="s3" offset=".8"/><stop class="s4" offset="1"/></linearGradient>
      <radialGradient id="${P}-sheen" cx=".32" cy=".2" r=".62"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <clipPath id="${P}-clip"><path d="${BODY}"/></clipPath>
    </defs>
    <path class="g-bodyp" d="${BODY}" fill="url(#${P}-body)" stroke="url(#${P}-body)"/>
    <g clip-path="url(#${P}-clip)"><g class="g-galaxy"></g><path class="g-sheen" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V20C9 17 13 14.6 26.5 12.6C26.2 7 22 2.5 16 2.5Z" fill="url(#${P}-sheen)"/>
      <path class="g-rim" d="${BODY}"/></g>
    <path class="g-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/><g class="g-acc-body"></g>`)}
  <div class="g-l g-head">
    ${svg("g-f g-cheeks", `<ellipse cx="9.4" cy="19.4" rx="1.8" ry="1"/><ellipse cx="22.6" cy="19.4" rx="1.8" ry="1"/>`)}
    ${svg("g-f g-smile", `<path d="M13.4 20.4Q16 23.2 18.6 20.4"/>`)}
    <div class="g-f g-mouthw">${svg("g-f g-mouth", `<ellipse cx="16" cy="21.4" rx="1.7" ry="1.9"/><ellipse cx="16" cy="22.3" rx="1" ry=".7" class="g-tongue"/>`)}</div>
    <div class="g-f g-look"><div class="g-f g-lid"><div class="g-f g-blink">${svg("g-f g-eyes", `
      <g class="g-eo"><path d="M10 18H13L15 11H12Z"/><path d="M17 18H20L22 11H19Z"/></g>
      <g class="g-glint"><circle cx="13.2" cy="12.7" r=".62"/><circle cx="20.2" cy="12.7" r=".62"/><circle cx="11.6" cy="16.6" r=".3"/><circle cx="18.6" cy="16.6" r=".3"/></g>
      <path class="g-eh" d="M9.8 16.2Q12.1 12.4 14.6 16.2M17.4 16.2Q19.7 12.4 22.2 16.2"/>
      <path class="g-es" d="M9.8 15.2Q12.2 17.2 14.6 15.2M17.4 15.2Q19.8 17.2 22.2 15.2"/>
      <g class="g-lids"><path d="M10 18H13L13.97 14.6H10.97Z M17 18H20L20.97 14.6H17.97Z"/><path class="g-lidline" d="M10.3 14.5Q12.6 13.8 14.7 14.5M17.3 14.5Q19.6 13.8 21.7 14.5"/></g>`)}</div></div></div>
    ${svg("g-f g-face")}
    ${svg("g-f g-hat")}
  </div>
  <div class="g-l g-arm g-arm-r">${svg("g-f", `<g class="g-armr"><path class="g-arme" d="${ARM_R}"/><path class="g-armp" d="${ARM_R}"/></g><g class="g-reach"><path class="g-arme" d="${REACH}"/><path class="g-armp" d="${REACH}"/></g><g class="g-held" transform="translate(1.5 .6)"></g>`)}</div>
  <div class="g-think"><i class="g-o" style="--d:0s"><b></b></i><i class="g-o" style="--d:-.6s"><b></b></i><i class="g-o" style="--d:-1.2s"><b></b></i></div>
  <div class="g-orbits"></div>
  <div class="g-badge">!</div>
  <div class="g-zzz"><i>z</i><i>z</i><i>Z</i></div>
</div></div></div></div></div>`;
}

/**
 * Builds the ghost in `host` (which becomes its root, class "gfig"). Returns the handle the pages use.
 * opts.size: px (sets --s; the page may set --s itself instead).
 */
export function createFigure(host, opts = {}) {
  ensureStyles(host.ownerDocument);
  const P = `gf${++seq}`;
  const el = host;
  el.classList.add("gfig");
  el.innerHTML = markup(P);
  if (opts.size) el.style.setProperty("--s", `${opts.size}px`);
  el.style.setProperty("--blink", `${(5.4 + Math.random() * 2.6).toFixed(2)}s`); // its own rhythm
  const q = (s) => el.querySelector(s);
  const L = { hat: q(".g-hat"), face: q(".g-face"), back: q(".g-back"), body: q(".g-acc-body"), "held-l": q(".g-arm-l .g-held"), "held-r": q(".g-arm-r .g-held"), orbit: q(".g-orbits") };
  let worn = [], skin = "accent", reactTimer = null, lastSig = "";
  const DUR = { celebrate: 1500, cheer: 1700, peek: 2700, yawn: 2900, oops: 1100, wake: 1000, launch: 220, spin: 950, nod: 900, shiver: 1000 };

  function setOutfit(outfit = {}, colors = {}, ctx = {}) {
    const sig = JSON.stringify([outfit, colors, !!ctx.music, ctx.skin ?? null]);
    if (sig === lastSig) return;
    lastSig = sig;
    for (const k of Object.keys(L)) L[k].innerHTML = "";
    worn = [];
    const ids = [outfit.hat, outfit.face, outfit.held, outfit.neck, outfit.back, outfit.feet, ...(Array.isArray(outfit.orbit) ? outfit.orbit : [])].filter((x) => typeof x === "string");
    let orbitN = 0;
    for (const id of ids) {
      const a = ART[id], it = ITEM_BY_ID[id] ?? (a?.extra ? { id, slot: a.extra } : null);
      if (!a || !it) continue; // (an unknown id, e.g. a 3D-only add-on from an older build: skipped)
      const c = /^#[0-9a-f]{6}$/i.test(colors?.[id] ?? "") ? colors[id] : (it.color ?? "#cccccc");
      if (a.layer === "orbit") {
        if (a.music && !ctx.music) { worn.push({ id, slot: it.slot, layer: "orbit", idle: true }); continue; }
        const g = a.glyphs(c), T = a.T ?? 4, ring = document.createElement("div");
        ring.className = `g-ring-o${a.top ? " top" : ""}${a.twinkle ? " twinkle" : ""}`;
        ring.dataset.id = id;
        ring.style.setProperty("--T", `${T}s`);
        ring.style.setProperty("--R2", (1.2 + orbitN * 0.18).toFixed(2)); // each ring a little wider
        ring.style.setProperty("--y0", `${[48, 38, 58][orbitN % 3]}%`);
        ring.innerHTML = g.map((glyph, i) => `<i class="g-o" style="--d:${(-(i / g.length) * 2 * T).toFixed(2)}s"><b><svg viewBox="-10 -10 20 20">${glyph}</svg></b></i>`).join("");
        L.orbit.append(ring);
        orbitN++;
      } else {
        const host = L[a.layer];
        host.insertAdjacentHTML("beforeend", `<g data-id="${id}">${a.draw(c, P).replace(/#P-body/g, `#${P}-body`)}</g>`);
        if (a.front) L.body.insertAdjacentHTML("beforeend", `<g data-id="${id}-front">${a.front(c)}</g>`);
      }
      worn.push({ id, slot: it.slot, layer: a.layer });
    }
    // The colour skin: the body's gradient (and arms) in its colours; "accent" follows the app.
    // ctx.skin: explicit colours instead ({ top, mid, bot, rim, galaxy }: a companion's own colour).
    const s = ctx.skin?.mid ? { id: outfit.skin || "own", ...ctx.skin } : SKINS.find((x) => x.id === outfit.skin && x.top) ?? null;
    skin = s ? s.id : "accent";
    for (const [k, v] of [["--c1", s?.top], ["--c2", s?.mid], ["--c3", s?.bot], ["--c4", s?.bot && shade(s.bot, -0.45)], ["--rimc", s?.rim]]) {
      if (v) el.style.setProperty(k, v); else el.style.removeProperty(k);
    }
    el.dataset.skin = skin;
    const gal = q(".g-galaxy");
    gal.innerHTML = s?.galaxy ? Array.from({ length: 18 }, (_, i) => {
      const x = 6 + ((i * 7.3) % 20), y = 3 + ((i * 11.7) % 25), r = i % 5 === 0 ? 0.55 : 0.28;
      return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${r}" style="--tw:${(1.6 + (i % 4) * 0.7).toFixed(1)}s;--td:${(-(i % 6) * 0.4).toFixed(1)}s"/>`;
    }).join("") + `<ellipse cx="20" cy="9" rx="7" ry="3" fill="#ff7ad9" opacity=".18" transform="rotate(-24 20 9)"/>` : "";
    el.classList.toggle("has-held-r", worn.some((w) => w.layer === "held-r"));
  }

  /** A one-shot reaction (CSS): plays for its duration, then the attribute goes. */
  function react(type, ms) {
    clearTimeout(reactTimer);
    el.removeAttribute("data-react");
    void el.offsetWidth; // restart the animation
    el.dataset.react = type;
    reactTimer = setTimeout(() => el.removeAttribute("data-react"), ms ?? DUR[type] ?? 1500);
  }
  /** Where it looks: dx/dy in px from the ghost's centre (or null: straight ahead). */
  function look(dx, dy) {
    if (dx == null) { el.style.setProperty("--lx", "0"); el.style.setProperty("--ly", "0"); return; }
    const d = Math.hypot(dx, dy) || 1, k = Math.min(1, d / 260);
    el.style.setProperty("--lx", ((dx / d) * k).toFixed(3));
    el.style.setProperty("--ly", ((dy / d) * k).toFixed(3));
  }
  function point(p) {
    el.classList.toggle("pointing", !!p);
    el.classList.toggle("left", p?.side === "left");
  }
  function voice(state, level = 0) {
    if (state) el.dataset.voice = state; else el.removeAttribute("data-voice");
    el.style.setProperty("--lv", String(Math.max(0, Math.min(1, Number(level) || 0)).toFixed(2)));
  }
  function expr(m) { if (m) el.dataset.expr = m; else el.removeAttribute("data-expr"); }
  function mood(m) { el.dataset.mood = m || "idle"; }
  const info = () => ({ worn: worn.map((w) => ({ ...w })), skin, prefix: P, colors: { top: el.style.getPropertyValue("--c1") || null, mid: el.style.getPropertyValue("--c2") || null } });
  return { el, P, setOutfit, react, look, point, voice, expr, mood, info, DUR };
}

/** The reactions a figure plays by name (CSS); anything else is an add-on clip (ui/ghost-clips.js). */
export const CSS_CLIPS = ["celebrate", "cheer", "peek", "yawn", "oops", "wake", "spin", "nod", "shiver"];
/** Moods a trick or the agent can ask for by name for a few seconds. */
export const TEMP_MOODS = { wave: "wave", think: "working", doze: "doze", sleep: "sleep" };

export function ensureStyles(doc = document) {
  if (doc.getElementById("gfig-css")) return;
  const st = doc.createElement("style");
  st.id = "gfig-css";
  st.textContent = FIGURE_CSS;
  doc.head.append(st);
}

// Percentages of the 52-unit layer box: (x + 10) / 52, (y + 10) / 52.
// Shoulders 5.8,17.8 → 30.4% 53.5% · 26.2,17.8 → 69.6% 53.5% · eyes 16,14.5 → 50% 47.1% · mouth 16,21.4 → 50% 60.4%
// · head pivot 16,20 → 50% 57.7% · hem 16,29 → 50% 75%.
export const FIGURE_CSS = `
.gfig { --s: 62px; --lx: 0; --ly: 0; --lv: 0; --dir: 1; position: relative; width: var(--s); height: var(--s); isolation: isolate; }
.gfig .g-fly, .gfig .g-bob, .gfig .g-act, .gfig .g-pose, .gfig .g-clip { position: absolute; inset: 0; transform-origin: 50% 80%; }
.gfig .g-bob { perspective: calc(var(--s) * 5); }
.gfig .g-l { position: absolute; left: -31%; top: -31%; width: 162%; height: 162%; overflow: visible; }
.gfig .g-f { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
.gfig svg { overflow: visible; }
.gfig .g-back { z-index: 1; } .gfig .g-arm-l { z-index: 3; } .gfig .g-body { z-index: 4; } .gfig .g-head { z-index: 6; } .gfig .g-arm-r { z-index: 7; }
.gfig .g-aura { position: absolute; left: -32%; top: -34%; width: 164%; height: 164%; z-index: 0; border-radius: 50%; pointer-events: none;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--rimc, var(--gp-accent)) 58%, transparent) 0%, color-mix(in srgb, var(--rimc, var(--gp-accent)) 18%, transparent) 55%, transparent 100%);
  opacity: .5; transition: opacity .4s ease, transform .4s ease; }
.theme-day .gfig .g-aura { opacity: .3; }
.gfig .g-shadow { position: absolute; left: 20%; right: 20%; bottom: -12%; height: 13%; border-radius: 50%; background: radial-gradient(closest-side, rgba(0,0,0,.42), rgba(0,0,0,.12) 60%, transparent);
  transform-origin: 50% 50%; animation: gf-shadow 3.8s ease-in-out infinite; transition: opacity .3s; }
.theme-day .gfig .g-shadow { background: radial-gradient(closest-side, rgba(70,10,20,.26), rgba(70,10,20,.08) 60%, transparent); }

/* The body */
.gfig .g-body .s1 { stop-color: var(--c1, var(--gp-mk-1)); } .gfig .g-body .s2 { stop-color: var(--c2, var(--gp-mk-2)); }
.gfig .g-body .s3 { stop-color: var(--c3, var(--gp-mk-3)); } .gfig .g-body .s4 { stop-color: var(--c4, var(--gp-mk-4)); }
.gfig .g-bodyp { stroke-width: 1.3; stroke-linejoin: round; }
.gfig .g-rim { fill: none; stroke: #fff; stroke-opacity: .2; stroke-width: 1.1; }
.gfig .g-spec { fill: none; stroke: rgba(255,255,255,.7); stroke-width: .85; stroke-linecap: round; }
.theme-day .gfig .g-bodyp { filter: drop-shadow(0 0 .35px rgba(60,0,10,.5)); }
.gfig .g-galaxy circle { fill: #fff; animation: gf-twinkle var(--tw, 2s) ease-in-out infinite var(--td, 0s); }
.gfig .g-cheeks ellipse { fill: #ff8fa3; }
.gfig .g-cheeks { opacity: 0; transition: opacity .3s; }
.gfig .g-smile path { fill: none; stroke: var(--gp-mk-eye); stroke-width: 1.2; stroke-linecap: round; }
.gfig .g-smile { opacity: 0; transition: opacity .2s; }
.gfig .g-mouth ellipse { fill: var(--gp-mk-eye); } .gfig .g-mouth .g-tongue { fill: #ff6b81; opacity: .9; }
.gfig .g-mouthw { transform-origin: 50% 60.4%; transform: scale(0); transition: transform .25s cubic-bezier(.3,1.4,.5,1); }

/* Eyes: the head turns a little towards where it looks, the eyes more (parallax); blink is its own layer */
.gfig .g-head { transform-origin: 50% 57.7%; transform: translate(calc(var(--lx) * 1.4%), calc(var(--ly) * 1.1%)) rotate(calc(var(--lx) * 3deg)); transition: transform .45s cubic-bezier(.25,.8,.3,1); }
.gfig .g-look { transform: translate(calc(var(--lx) * 3.2%), calc(var(--ly) * 2.6%)); transition: transform .3s cubic-bezier(.25,.8,.3,1); }
.gfig .g-lid { transform-origin: 50% 47.1%; transform: scale(var(--es, 1)); transition: transform .25s cubic-bezier(.3,1.5,.5,1); }
.gfig .g-blink { transform-origin: 50% 47.1%; animation: gf-blink var(--blink, 6.2s) infinite; }
.gfig .g-eo { fill: var(--gp-mk-eye); transition: opacity .15s; }
.gfig .g-glint { fill: #fff; opacity: .85; transition: opacity .15s; }
.theme-day .gfig .g-glint { opacity: 0; }
.gfig .g-eh, .gfig .g-es { fill: none; stroke: var(--gp-mk-eye); stroke-width: 1.5; stroke-linecap: round; opacity: 0; transition: opacity .15s; }
.gfig .g-lids { opacity: 0; fill: var(--gp-mk-eye); transition: opacity .2s; } .gfig .g-lidline { fill: none; stroke: var(--gp-mk-eye); stroke-width: .8; stroke-linecap: round; }
.gfig[data-mood="doze"] .g-eo, .gfig[data-expr="sleepy"] .g-eo { opacity: 0; }
.gfig.happy .g-eo, .gfig.happy .g-glint { opacity: 0; } .gfig.happy .g-eh { opacity: 1; }
.gfig[data-skin="galaxy"] { --gp-mk-eye: #f6efff; } .gfig[data-skin="galaxy"] .g-glint { opacity: 0; }

/* Arms: shoulder pivots, composited rotation */
.gfig .g-armp, .gfig .g-arme { fill: none; stroke-linecap: round; }
.gfig .g-armp { stroke: var(--c2, var(--gp-mk-2)); stroke-width: 2.5; }
.gfig .g-arme { stroke: var(--c3, var(--gp-mk-3)); stroke-width: 3.5; }
.gfig .g-reach { opacity: 0; }
.gfig .g-arm { transition: transform .35s cubic-bezier(.3,1.3,.5,1); }
.gfig .g-arm-l { transform-origin: 30.4% 53.5%; animation: gf-arm-l 3.8s ease-in-out infinite; }
.gfig .g-arm-r { transform-origin: 69.6% 53.5%; animation: gf-arm-r 3.8s ease-in-out infinite; }

/* Accessories that move */
.gfig .g-prop { transform-box: fill-box; transform-origin: 50% 50%; animation: gf-prop .5s linear infinite; }
.gfig .g-wing-l { transform-box: view-box; transform-origin: 33.5% 52.7%; animation: gf-wing-l 1.6s ease-in-out infinite; }
.gfig .g-wing-r { transform-box: view-box; transform-origin: 66.5% 52.7%; animation: gf-wing-r 1.6s ease-in-out infinite; }
.gfig .g-steam { animation: gf-steam 2.4s ease-in-out infinite; }
.gfig .g-glowbar { animation: gf-glow 2.2s ease-in-out infinite; }

/* Orbits: each glyph circles on an ellipse, passing behind the ghost (z-index) and in front */
.gfig .g-orbits { position: absolute; inset: 0; z-index: auto; pointer-events: none; }
.gfig .g-ring-o { position: absolute; inset: 0; }
.gfig .g-o { position: absolute; left: 50%; top: var(--y0, 48%); width: 0; height: 0; animation: gf-oy var(--T, 4s) ease-in-out infinite alternate var(--d, 0s); }
.gfig .g-o > b { position: absolute; display: block; width: calc(var(--s) * .3); height: calc(var(--s) * .3); margin: calc(var(--s) * -.15) 0 0 calc(var(--s) * -.15);
  animation: gf-ox var(--T, 4s) ease-in-out infinite alternate calc(var(--d, 0s) - var(--T, 4s) / 2); }
.gfig .g-o svg { width: 100%; height: 100%; overflow: visible; filter: drop-shadow(0 0 2px rgba(0,0,0,.25)); }
.gfig .g-ring-o.top .g-o { --y0: -10%; animation: gf-float-cloud 3.2s ease-in-out infinite alternate; }
.gfig .g-ring-o.top .g-o > b { animation: none; width: calc(var(--s) * .5); height: calc(var(--s) * .5); margin: calc(var(--s) * -.25) 0 0 calc(var(--s) * .05); }
.gfig .g-ring-o.twinkle .g-o svg { animation: gf-twinkle 1.4s ease-in-out infinite var(--d, 0s); }

/* The thinking swirl: three sparks circling above its head */
.gfig .g-think { position: absolute; inset: 0; opacity: 0; transition: opacity .3s; pointer-events: none; --T: .9s; }
.gfig .g-think .g-o { --y0: -6%; }
.gfig .g-think .g-o > b { width: calc(var(--s) * .1); height: calc(var(--s) * .1); margin: calc(var(--s) * -.05) 0 0 calc(var(--s) * -.05); border-radius: 50%;
  background: radial-gradient(circle, #fff 0 30%, var(--gp-ember, var(--gp-accent)) 60%, transparent 72%); box-shadow: 0 0 calc(var(--s) * .08) var(--gp-accent); }

/* The approval ring, badge, Zzz */
.gfig .g-ring { position: absolute; inset: -14%; z-index: 0; border-radius: 50%; box-shadow: 0 0 0 2px var(--gp-accent), 0 0 18px var(--gp-accent); opacity: 0; }
.gfig .g-badge { position: absolute; right: -8%; top: -10%; z-index: 9; width: 34%; height: 34%; border-radius: 50%; display: grid; place-items: center; font: 800 calc(var(--s) * .22)/1 var(--gp-ui, system-ui);
  color: #fff; background: var(--gp-ember-grad, var(--gp-accent)); box-shadow: 0 2px 8px rgba(0,0,0,.4), inset 0 0 0 1px rgba(255,255,255,.25); transform: scale(0); transition: transform .3s cubic-bezier(.3, 1.6, .5, 1); }
.gfig .g-zzz { position: absolute; right: -16%; top: -22%; z-index: 9; width: 40%; height: 60%; pointer-events: none; opacity: 0; transition: opacity .4s; }
.gfig .g-zzz i { position: absolute; left: 0; bottom: 0; font: italic 800 calc(var(--s) * .2)/1 var(--gp-ui, system-ui); color: var(--gp-text-1, #fff); opacity: 0; text-shadow: 0 0 6px var(--gp-accent); animation: gf-z 3.2s ease-out infinite; }
.gfig .g-zzz i:nth-child(2) { animation-delay: 1.07s; } .gfig .g-zzz i:nth-child(3) { animation-delay: 2.13s; font-size: calc(var(--s) * .27); }

/* ---------- idle: float and breathe, sway, swing the arms, blink ---------- */
.gfig .g-bob { animation: gf-float 3.8s ease-in-out infinite; }
.gfig .g-act { animation: gf-sway 5.3s ease-in-out infinite; }

/* working: thinking — scratches its head, eyes up and scanning, sparks swirl above */
.gfig[data-mood="working"] .g-act { animation: gf-ponder 2.6s ease-in-out infinite; }
.gfig[data-mood="working"] .g-bob { animation-duration: 2.6s; }
.gfig[data-mood="working"] .g-arm-r { animation: gf-chin 1.6s ease-in-out infinite; }
.gfig[data-mood="working"] .g-head, .gfig[data-mood="working"] .g-look { --lx: .35; --ly: -.95; }
.gfig[data-mood="working"] .g-eyes { animation: gf-scan 2.6s ease-in-out infinite; }
.gfig[data-mood="working"] .g-think, .gfig[data-voice="thinking"] .g-think, .gfig.clip-think .g-think { opacity: 1; }
/* (the sparks and the Zzz only animate while they show: nothing runs for something invisible) */
.gfig .g-think .g-o, .gfig .g-think .g-o > b, .gfig .g-zzz i { animation-name: none; }
.gfig[data-mood="working"] .g-think .g-o, .gfig[data-voice="thinking"] .g-think .g-o, .gfig.clip-think .g-think .g-o { animation-name: gf-oy-s; }
.gfig[data-mood="working"] .g-think .g-o > b, .gfig[data-voice="thinking"] .g-think .g-o > b, .gfig.clip-think .g-think .g-o > b { animation-name: gf-ox; }
.gfig[data-mood="sleep"] .g-zzz i, .gfig[data-mood="doze"] .g-zzz i { animation-name: gf-z; }
.gfig[data-mood="working"] .g-aura { animation: gf-aura 1.3s ease-in-out infinite alternate; }

/* waiting (needs your OK) and wave: hops and waves, eyes wide; waiting adds a pulsing ring and a badge */
.gfig[data-mood="waiting"] .g-act, .gfig[data-mood="wave"] .g-act { animation: gf-hop .9s ease-in-out infinite; }
.gfig[data-mood="waiting"] .g-arm-r, .gfig[data-mood="wave"] .g-arm-r { animation: gf-wave .38s ease-in-out infinite alternate; }
.gfig[data-mood="waiting"] .g-lid, .gfig[data-mood="wave"] .g-lid { --es: 1.14; }
.gfig[data-mood="waiting"] .g-head, .gfig[data-mood="waiting"] .g-look, .gfig[data-mood="wave"] .g-head, .gfig[data-mood="wave"] .g-look { --lx: -.2; --ly: .2; }
.gfig[data-mood="waiting"] .g-smile, .gfig[data-mood="wave"] .g-smile { opacity: .9; }
.gfig[data-mood="waiting"] .g-badge { transform: scale(1); }
.gfig[data-mood="waiting"] .g-ring { animation: gf-ring 1.4s ease-out infinite; }
.gfig[data-mood="waiting"] .g-aura { animation: gf-aura .7s ease-in-out infinite alternate; }

/* doze (focus timer): heavy lids, nods off and catches itself · sleep: eyes shut, slow breaths, Zzz */
.gfig[data-mood="doze"] .g-lids, .gfig[data-mood="doze"] .g-glint { opacity: 1; } .gfig[data-mood="doze"] .g-glint { opacity: 0; }
.gfig[data-mood="doze"] .g-head { animation: gf-nodoff 6s ease-in-out infinite; }
.gfig[data-mood="doze"] .g-bob { animation-duration: 6s; }
.gfig[data-mood="doze"] .g-blink { animation: none; }
.gfig[data-mood="sleep"] .g-eo, .gfig[data-mood="sleep"] .g-glint { opacity: 0; } .gfig[data-mood="sleep"] .g-es { opacity: 1; }
.gfig[data-mood="sleep"] .g-blink { animation: none; }
.gfig[data-mood="sleep"] .g-bob { animation: gf-breathe 4.6s ease-in-out infinite; }
.gfig[data-mood="sleep"] .g-act { animation: none; }
.gfig[data-mood="sleep"] .g-pose { transform: translateY(5%) rotate(-5deg); }
.gfig[data-mood="sleep"] .g-head { transform: translate(-1%, 1.6%) rotate(-7deg); }
.gfig[data-mood="sleep"] .g-arm-l { animation: none; transform: rotate(-14deg); } .gfig[data-mood="sleep"] .g-arm-r { animation: none; transform: rotate(14deg); }
.gfig[data-mood="sleep"] .g-cheeks { opacity: .5; }
.gfig[data-mood="sleep"] .g-aura, .gfig[data-mood="doze"] .g-aura { opacity: .22; }
.gfig[data-mood="sleep"] .g-clip, .gfig[data-mood="doze"] .g-clip { opacity: .9; }
.gfig[data-mood="sleep"] .g-zzz, .gfig[data-mood="doze"] .g-zzz { opacity: 1; }
.gfig[data-mood="doze"] .g-zzz i:nth-child(n+2) { display: none; }
.gfig[data-mood="sleep"] .g-shadow { animation-duration: 4.6s; }

/* Moods (electron/ghost-events.js) on the idle pose */
.gfig[data-expr="happy"] .g-smile { opacity: .9; } .gfig[data-expr="happy"] .g-cheeks { opacity: .45; }
.gfig[data-expr="proud"] .g-pose { transform: scale(.98, 1.04); } .gfig[data-expr="proud"] .g-smile { opacity: .75; }
.gfig[data-expr="proud"] .g-head, .gfig[data-expr="proud"] .g-look { --ly: -.35; }
.gfig[data-expr="sleepy"] .g-lids { opacity: .85; } .gfig[data-expr="sleepy"] .g-glint { opacity: 0; } .gfig[data-expr="sleepy"] .g-bob { animation-duration: 5.4s; }
.gfig[data-expr="focused"] .g-lid { --es: .9; transform: scale(1, .82); }
.gfig[data-expr="excited"] .g-lid { --es: 1.14; } .gfig[data-expr="excited"] .g-bob { animation: gf-bounce .55s ease-in-out infinite; }
.gfig[data-expr="excited"] .g-arm-l { animation: gf-arms-up-l .55s ease-in-out infinite alternate; } .gfig[data-expr="excited"] .g-arm-r { animation: gf-arms-up-r .55s ease-in-out infinite alternate; }

/* Voice (electron/voice-events.js): listening perks up and glows with the mic; speaking moves its mouth */
.gfig[data-voice="listening"] .g-lid { --es: 1.16; }
.gfig[data-voice="listening"] .g-arm-l { animation: none; transform: rotate(38deg); } .gfig[data-voice="listening"] .g-arm-r { animation: none; transform: rotate(-38deg); }
.gfig[data-voice="listening"] .g-aura { opacity: calc(.5 + var(--lv) * .5); transform: scale(calc(1 + var(--lv) * .2)); transition: opacity .1s, transform .1s; }
.gfig[data-voice="speaking"] .g-mouthw { animation: gf-talk .9s linear infinite; }
.gfig[data-voice="speaking"] .g-smile { opacity: 0 !important; }
.gfig[data-voice="speaking"] .g-aura { animation: gf-aura .45s ease-in-out infinite alternate; }
.gfig[data-voice="thinking"] .g-head, .gfig[data-voice="thinking"] .g-look { --lx: -.3; --ly: -.95; }

/* ---------- Reactions (data-react, a second or two each) ---------- */
.gfig[data-react="celebrate"] .g-act { animation: gf-celebrate 1.5s cubic-bezier(.3, .1, .3, 1); }
.gfig[data-react="celebrate"] .g-arm-l, .gfig[data-react="cheer"] .g-arm-l { animation: gf-arms-up-l .3s ease-in-out infinite alternate; }
.gfig[data-react="celebrate"] .g-arm-r, .gfig[data-react="cheer"] .g-arm-r { animation: gf-arms-up-r .3s ease-in-out infinite alternate; }
.gfig[data-react="celebrate"] .g-eo, .gfig[data-react="cheer"] .g-eo, .gfig[data-react="celebrate"] .g-glint, .gfig[data-react="cheer"] .g-glint { opacity: 0; }
.gfig[data-react="celebrate"] .g-eh, .gfig[data-react="cheer"] .g-eh { opacity: 1; }
.gfig[data-react="celebrate"] .g-smile, .gfig[data-react="cheer"] .g-smile { opacity: 1; }
.gfig[data-react="celebrate"] .g-cheeks, .gfig[data-react="cheer"] .g-cheeks, .gfig[data-react="peek"] .g-cheeks { opacity: .75; }
.gfig[data-react="celebrate"] .g-aura { animation: gf-flash 1.5s ease-out; }
.gfig[data-react="cheer"] .g-act { animation: gf-jump .55s ease-in-out 3; }
.gfig[data-react="peek"] .g-act { animation: gf-peek 2.6s cubic-bezier(.3, 1.3, .5, 1); }
.gfig[data-react="peek"] .g-lid { --es: 1.2; }
.gfig[data-react="peek"] .g-head, .gfig[data-react="peek"] .g-look { --lx: .9; --ly: -.1; }
.gfig[data-react="peek"] .g-arm-r { animation: none; transform: rotate(-70deg); }
.gfig[data-react="yawn"] .g-act { animation: gf-yawn 2.8s ease-in-out; }
.gfig[data-react="yawn"] .g-mouthw { transform: scale(1.15); transition-duration: .6s; }
.gfig[data-react="yawn"] .g-eo, .gfig[data-react="yawn"] .g-glint { opacity: 0; } .gfig[data-react="yawn"] .g-es { opacity: 1; }
.gfig[data-react="yawn"] .g-arm-l { animation: none; transform: rotate(98deg); } .gfig[data-react="yawn"] .g-arm-r { animation: none; transform: rotate(-98deg); }
.gfig[data-react="oops"] .g-act { animation: gf-shake .5s ease-in-out 2; }
.gfig[data-react="oops"] .g-mouthw { transform: scale(.45); }
.gfig[data-react="oops"] .g-lid { --es: 1.12; }
.gfig[data-react="wake"] .g-act { animation: gf-stretch .9s ease-in-out; }
.gfig[data-react="wake"] .g-arm-l { animation: none; transform: rotate(70deg); } .gfig[data-react="wake"] .g-arm-r { animation: none; transform: rotate(-70deg); }
.gfig[data-react="launch"] .g-act { animation: gf-crouch .22s ease-in forwards; }
.gfig[data-react="spin"] .g-act { animation: gf-spin .95s ease-in-out; }
.gfig[data-react="nod"] .g-head { animation: gf-nod .9s ease-in-out; }
.gfig[data-react="nod"] .g-smile { opacity: .7; }
.gfig[data-react="shiver"] .g-act { animation: gf-shiver 1s linear; }
.gfig[data-react="shiver"] .g-lid { --es: 1.15; }

/* ---------- Pointing, flying, being dragged ---------- */
.gfig.pointing .g-pose { transform: rotate(4deg); }
.gfig.pointing.left .g-pose { transform: scaleX(-1) rotate(4deg); }
.gfig.pointing .g-arm-r { animation: gf-poke .7s ease-in-out infinite alternate; }
.gfig.pointing .g-arm-r .g-armr, .gfig.pointing .g-arm-r .g-held { opacity: 0; }
.gfig.pointing .g-arm-r .g-reach { opacity: 1; }
.gfig.pointing .g-head, .gfig.pointing .g-look { --lx: 1; --ly: -.1; }
.gfig.pointing .g-bob { animation-duration: 2.2s; }
.gfig.flying .g-fly { animation: gf-flight var(--fd, 900ms) cubic-bezier(.45, 0, .4, 1); }
.gfig.flying .g-bob, .gfig.flying .g-act { animation: none; }
.gfig.flying .g-shadow { opacity: 0; }
.gfig.flying .g-arm-l { animation: none; transform: rotate(calc(28deg + var(--dir) * 18deg)); }
.gfig.flying .g-arm-r { animation: none; transform: rotate(calc(-28deg + var(--dir) * 18deg)); }
.gfig.flying .g-head, .gfig.flying .g-look { --lx: var(--dir); --ly: 0; }
.gfig.dragging .g-pose { transform: scale(.95, 1.07); }
.gfig.dragging .g-bob { animation: gf-dangle 1.1s ease-in-out infinite; transform-origin: 50% 0; }
.gfig.dragging .g-arm-l { animation: none; transform: rotate(60deg); } .gfig.dragging .g-arm-r { animation: none; transform: rotate(-60deg); }
.gfig.dragging .g-lid { --es: 1.15; } .gfig.dragging .g-mouthw { transform: scale(.5); }

/* An add-on clip is playing (ui/ghost-clips.js drives .g-clip, the head and the arms) */
.gfig.clipping .g-arm, .gfig.clipping .g-head { animation: none !important; transition: none; }
.gfig.clipping .g-arm-l { transform: rotate(var(--ra-l, 0deg)) scale(var(--rs-l, 1)); }
.gfig.clipping .g-arm-r { transform: rotate(var(--ra-r, 0deg)) scale(var(--rs-r, 1)); }
.gfig.clipping .g-head { transform: translate(calc(var(--lx) * 1.4% + var(--hx, 0%)), calc(var(--ly) * 1.1% + var(--hy, 0%))) rotate(calc(var(--lx) * 3deg + var(--hr, 0deg))); }
.gfig.clipping .g-smile { opacity: var(--smile, 0); } .gfig.clipping .g-cheeks { opacity: var(--blush, 0); }
.gfig.clipping .g-mouthw { transform: scale(var(--mo, 0)); transition: none; }
.gfig.clipping .g-lid { transform: scale(var(--es, 1), calc(var(--es, 1) * (1 - var(--close, 0) * .92))); transition: none; }
.gfig.clipping .g-aura { opacity: calc(.5 * var(--glow, 1)); }

/* Gaming (tiny, still), hidden, reduced motion */
.gfig.minimal *, .gfig.minimal { animation: none !important; }
.gfig.minimal .g-shadow, .gfig.minimal .g-orbits, .gfig.minimal .g-zzz, .gfig.minimal .g-think { display: none; }
.gfig.minimal .g-aura { opacity: .25; }
.gfig.paused *, .paused .gfig * { animation-play-state: paused !important; }
.gp-rm .gfig .g-bob, .gp-rm .gfig .g-act, .gp-rm .gfig .g-arm, .gp-rm .gfig .g-shadow, .gp-rm .gfig .g-head, .gp-rm .gfig .g-o, .gp-rm .gfig .g-o > b,
.gp-rm .gfig .g-ring, .gp-rm .gfig .g-zzz i, .gp-rm .gfig .g-fly, .gp-rm .gfig .g-aura, .gp-rm .gfig .g-mouthw, .gp-rm .gfig .g-eyes, .gp-rm .gfig .g-wing, .gp-rm .gfig .g-prop, .gp-rm .gfig .g-galaxy circle { animation: none !important; }
.gp-rm .gfig .g-blink { animation-duration: 9s; }
.gp-rm .gfig .g-o { transform: translateY(calc(var(--s) * -.1)); } .gp-rm .gfig .g-o > b { transform: translateX(calc(var(--s) * .45)); }
.gp-rm .gfig .g-ring-o .g-o:nth-child(2) > b { transform: translateX(calc(var(--s) * -.45)); } .gp-rm .gfig .g-ring-o .g-o:nth-child(n+3) { display: none; }
.gp-rm .gfig[data-mood="waiting"] .g-arm-r, .gp-rm .gfig[data-mood="wave"] .g-arm-r { transform: rotate(-100deg); }
.gp-rm .gfig[data-mood="waiting"] .g-ring { opacity: .8; transform: scale(1.06); }
.gp-rm .gfig[data-mood="working"] .g-arm-r { transform: rotate(114deg); }
.gp-rm .gfig[data-react="celebrate"] .g-arm-l, .gp-rm .gfig[data-react="cheer"] .g-arm-l { transform: rotate(94deg); }
.gp-rm .gfig[data-react="celebrate"] .g-arm-r, .gp-rm .gfig[data-react="cheer"] .g-arm-r { transform: rotate(-94deg); }
.gp-rm .gfig .g-zzz i:nth-child(1) { opacity: .9; transform: translate(40%, -60%); }
.gp-rm .gfig[data-voice="speaking"] .g-mouthw { transform: scale(.6); }
.gp-rm .gfig .g-head, .gp-rm .gfig .g-look { transition-duration: .8s; }

@keyframes gf-float { 0%, 100% { transform: translateY(-2.6%) scale(1, 1); } 50% { transform: translateY(3.6%) scale(1.012, .988); } }
@keyframes gf-shadow { 0%, 100% { transform: scale(.8); opacity: .65; } 50% { transform: scale(1); opacity: 1; } }
@keyframes gf-sway { 0%, 100% { transform: rotate(-1.6deg); } 50% { transform: rotate(1.6deg); } }
@keyframes gf-arm-l { 0%, 100% { transform: rotate(-4deg); } 50% { transform: rotate(9deg); } }
@keyframes gf-arm-r { 0%, 100% { transform: rotate(5deg); } 50% { transform: rotate(-8deg); } }
@keyframes gf-blink { 0%, 44%, 47.4%, 89%, 91.6%, 93.6%, 96.2%, 100% { transform: scaleY(1); } 45.7% { transform: scaleY(.08); } 90.3%, 94.9% { transform: scaleY(.08); } }
@keyframes gf-breathe { 0%, 100% { transform: translateY(1%) scale(1.02, .975); } 50% { transform: translateY(3.5%) scale(.985, 1.025); } }
@keyframes gf-bounce { 0%, 100% { transform: translateY(0) scale(1.03, .97); } 50% { transform: translateY(-9%) scale(.98, 1.03); } }
@keyframes gf-ponder { 0%, 100% { transform: rotate(-5deg) translateX(-1.5%); } 50% { transform: rotate(4deg) translateX(1.5%); } }
@keyframes gf-chin { 0%, 100% { transform: rotate(118deg); } 50% { transform: rotate(108deg); } }
@keyframes gf-scan { 0%, 100% { transform: translateX(-2.2%); } 50% { transform: translateX(2.2%); } }
@keyframes gf-aura { from { opacity: .4; transform: scale(.96); } to { opacity: .75; transform: scale(1.06); } }
@keyframes gf-flash { 0% { opacity: .5; transform: scale(1); } 30% { opacity: 1; transform: scale(1.25); } 100% { opacity: .5; transform: scale(1); } }
@keyframes gf-hop { 0%, 100% { transform: translateY(0) scale(1.05, .95); } 18% { transform: translateY(-4%) scale(.97, 1.04); } 45% { transform: translateY(-14%) rotate(-3deg); } 62% { transform: translateY(-13%) rotate(3deg); } 88% { transform: translateY(0) scale(1.04, .96); } }
@keyframes gf-wave { from { transform: rotate(-78deg); } to { transform: rotate(-118deg); } }
@keyframes gf-ring { 0% { transform: scale(.86); opacity: .9; } 100% { transform: scale(1.45); opacity: 0; } }
@keyframes gf-nodoff { 0%, 55%, 100% { transform: translateY(0) rotate(0); } 75% { transform: translateY(2.4%) rotate(-4deg); } 82% { transform: translateY(2.8%) rotate(-5deg); } 86% { transform: translateY(-.6%) rotate(1deg); } }
@keyframes gf-z { 0% { transform: translate(0, 0) scale(.6); opacity: 0; } 20% { opacity: .9; } 100% { transform: translate(120%, -160%) scale(1.15); opacity: 0; } }
@keyframes gf-celebrate { 0% { transform: none; } 14% { transform: translateY(4%) scale(1.1, .9); } 30% { transform: translateY(-26%) scale(.94, 1.08) rotateY(120deg); } 62% { transform: translateY(-30%) rotateY(360deg); }
  80% { transform: translateY(3%) scale(1.12, .88) rotateY(360deg); } 90% { transform: translateY(-3%) scale(.97, 1.03) rotateY(360deg); } 100% { transform: rotateY(360deg); } }
@keyframes gf-arms-up-l { from { transform: rotate(82deg); } to { transform: rotate(104deg); } }
@keyframes gf-arms-up-r { from { transform: rotate(-82deg); } to { transform: rotate(-104deg); } }
@keyframes gf-jump { 0%, 100% { transform: scale(1.06, .94); } 40% { transform: translateY(-24%) scale(.95, 1.06); } 80% { transform: translateY(1%) scale(1.08, .92); } }
@keyframes gf-peek { 0% { transform: translate(40%, 20%) rotate(28deg) scale(.7); } 20%, 80% { transform: translate(-6%, 0) rotate(-12deg); } 100% { transform: none; } }
@keyframes gf-yawn { 0%, 100% { transform: none; } 30%, 65% { transform: scale(.95, 1.1) rotate(-4deg); } }
@keyframes gf-shake { 0%, 100% { transform: none; } 25% { transform: translateX(-7%) rotate(-5deg); } 75% { transform: translateX(7%) rotate(5deg); } }
@keyframes gf-stretch { 0%, 100% { transform: none; } 45% { transform: scale(.93, 1.12); } 75% { transform: scale(1.04, .97); } }
@keyframes gf-crouch { to { transform: translateY(6%) scale(1.12, .86); } }
@keyframes gf-spin { 0% { transform: none; } 20% { transform: translateY(-6%) scale(.96, 1.05); } 75% { transform: translateY(-10%) rotateY(360deg); } 90% { transform: translateY(2%) scale(1.06, .94) rotateY(360deg); } 100% { transform: rotateY(360deg); } }
@keyframes gf-nod { 0%, 100% { transform: none; } 25%, 65% { transform: translateY(3%) rotate(2deg); } 45%, 85% { transform: translateY(-.5%); } }
@keyframes gf-shiver { 0%, 20%, 40%, 60%, 80% { transform: translateX(-2.5%) scale(.97, 1); } 10%, 30%, 50%, 70%, 90% { transform: translateX(2.5%) scale(.97, 1); } 100% { transform: none; } }
@keyframes gf-poke { from { transform: translateX(0); } to { transform: translateX(5%); } }
@keyframes gf-dangle { 0%, 100% { transform: rotate(-4deg); } 50% { transform: rotate(4deg); } }
@keyframes gf-flight { 0% { transform: none; } 12% { transform: scale(.88, 1.16) rotate(calc(var(--dir) * 6deg)); } 45% { transform: scale(1.3, 1.36) rotate(calc(var(--dir) * 11deg)); }
  80% { transform: scale(1.06) rotate(calc(var(--dir) * -4deg)); } 92% { transform: scale(1.1, .9); } 100% { transform: none; } }
@keyframes gf-talk { 0% { transform: scale(.35); } 12% { transform: scale(.85, .95); } 24% { transform: scale(.5); } 38% { transform: scale(.95, 1); } 50% { transform: scale(.3); } 62% { transform: scale(.7); } 74% { transform: scale(.45); } 88% { transform: scale(.9, .85); } 100% { transform: scale(.35); } }
@keyframes gf-oy { from { transform: translateY(calc(var(--s) * -.12)) scale(.72); opacity: .55; z-index: 2; } to { transform: translateY(calc(var(--s) * .12)) scale(1.08); opacity: 1; z-index: 9; } }
@keyframes gf-oy-s { from { transform: translateY(calc(var(--s) * -.05)) scale(.6); opacity: .5; z-index: 5; } to { transform: translateY(calc(var(--s) * .05)) scale(1.1); opacity: 1; z-index: 9; } }
@keyframes gf-ox { from { transform: translateX(calc(var(--s) * var(--Rk, 1) * -.5 * var(--R2, 1.25))); } to { transform: translateX(calc(var(--s) * var(--Rk, 1) * .5 * var(--R2, 1.25))); } }
.gfig .g-think { --R2: .62; }
@keyframes gf-float-cloud { from { transform: translateY(0); } to { transform: translateY(calc(var(--s) * -.06)); } }
@keyframes gf-twinkle { 0%, 100% { opacity: .35; transform: scale(.7); } 50% { opacity: 1; transform: scale(1.1); } }
@keyframes gf-prop { 0%, 100% { transform: scaleX(1); } 50% { transform: scaleX(-1); } }
@keyframes gf-wing-l { 0%, 100% { transform: rotate(0); } 50% { transform: rotate(-12deg); } }
@keyframes gf-wing-r { 0%, 100% { transform: rotate(0); } 50% { transform: rotate(12deg); } }
@keyframes gf-steam { 0%, 100% { opacity: .2; transform: translateY(0); } 50% { opacity: .65; transform: translateY(-1px); } }
@keyframes gf-glow { 0%, 100% { opacity: .65; } 50% { opacity: 1; } }
`;
