// The ghost, drawn in 2D (SVG + CSS): Ghost-Prime's logo as a little character, for the ghost buddy
// (ui/ghost-buddy.js).
//
//   layers     every part is its own element with the same 52-unit box (viewBox -10 -10 52 52; the
//              body spans 5.5..26.5 × 2.5..29.3), stacked: left arm · body · head (cheeks, mouth,
//              eyes) · right arm.
//              Motion moves whole layers with CSS transforms, so the browser composites it on the GPU
//              and nothing is repainted per frame: the float, breathing, blink, arm swings, the eyes
//              following the pointer (the head shifts less than the eyes: a little parallax turn).
//   state      attributes on the root: data-mood (idle · working · waiting · wave · doze · sleep),
//              data-react (a one-shot: celebrate · cheer · peek · yawn · oops · wake · launch · spin ·
//              nod · shiver), data-voice (listening · speaking · thinking); classes pointing / left /
//              flying / dragging / minimal; --lx/--ly (-1..1: where it looks), --lv (mic level 0..1),
//              --s (size, px). Its colours follow the app's accent (the kit's --gp-mk-* variables).
//   styles     FIGURE_CSS below, added to the page once (CSP: style-src 'unsafe-inline' or no CSP).
//
// No per-frame JavaScript: everything idle is CSS animation (paused with the page: .paused on the
// root or body). Add-on clips (ui/ghost-clips.js) are the one exception, and only while one plays.

let seq = 0;
const VB = "-10 -10 52 52";
const svg = (cls, inner = "") => `<svg class="${cls}" viewBox="${VB}" aria-hidden="true">${inner}</svg>`;
// Arms start at the body's edge (shoulders 5.8,17.8 and 26.2,17.8), so a raised arm shows beside it.
const ARM_L = "M5.8 17.8Q1.4 18.6 1 21.8", ARM_R = "M26.2 17.8Q30.6 18.6 31 21.8", REACH = "M26 17.6Q31.6 16.8 36.8 16";
const BODY = "M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z";

// ---------- The figure's markup ----------
function markup(P) {
  return `<div class="g-shadow"></div><div class="g-fly"><div class="g-bob"><div class="g-act"><div class="g-pose"><div class="g-clip">
  <div class="g-aura"></div><div class="g-ring"></div>
  <div class="g-l g-arm g-arm-l">${svg("g-f", `<path class="g-arme" d="${ARM_L}"/><path class="g-armp" d="${ARM_L}"/>`)}</div>
  ${svg("g-l g-body", `<defs>
      <linearGradient id="${P}-body" gradientUnits="userSpaceOnUse" x1="0" y1="2.5" x2="0" y2="31"><stop class="s1" offset="0"/><stop class="s2" offset=".38"/><stop class="s3" offset=".8"/><stop class="s4" offset="1"/></linearGradient>
      <radialGradient id="${P}-sheen" cx=".32" cy=".2" r=".62"><stop offset="0" stop-color="#fff" stop-opacity=".5"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient>
      <clipPath id="${P}-clip"><path d="${BODY}"/></clipPath>
    </defs>
    <path class="g-bodyp" d="${BODY}" fill="url(#${P}-body)" stroke="url(#${P}-body)"/>
    <g clip-path="url(#${P}-clip)"><path class="g-sheen" d="M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V20C9 17 13 14.6 26.5 12.6C26.2 7 22 2.5 16 2.5Z" fill="url(#${P}-sheen)"/>
      <path class="g-rim" d="${BODY}"/></g>
    <path class="g-spec" d="M9.2 9.6C10.5 6.7 13 5 16 5"/>`)}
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
  </div>
  <div class="g-l g-arm g-arm-r">${svg("g-f", `<g class="g-armr"><path class="g-arme" d="${ARM_R}"/><path class="g-armp" d="${ARM_R}"/></g><g class="g-reach"><path class="g-arme" d="${REACH}"/><path class="g-armp" d="${REACH}"/></g>`)}</div>
  <div class="g-think"><i class="g-o" style="--d:0s"><b></b></i><i class="g-o" style="--d:-.6s"><b></b></i><i class="g-o" style="--d:-1.2s"><b></b></i></div>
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
  let reactTimer = null;
  const DUR = { celebrate: 1500, cheer: 1700, peek: 2700, yawn: 2900, oops: 1100, wake: 1000, launch: 220, spin: 950, nod: 900, shiver: 1000 };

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
  return { el, react, look, point, voice, DUR };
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
.gfig .g-arm-l { z-index: 3; } .gfig .g-body { z-index: 4; } .gfig .g-head { z-index: 6; } .gfig .g-arm-r { z-index: 7; }
.gfig .g-aura { position: absolute; left: -32%; top: -34%; width: 164%; height: 164%; z-index: 0; border-radius: 50%; pointer-events: none;
  background: radial-gradient(closest-side, color-mix(in srgb, var(--gp-accent) 58%, transparent) 0%, color-mix(in srgb, var(--gp-accent) 18%, transparent) 55%, transparent 100%);
  opacity: .5; transition: opacity .4s ease, transform .4s ease; }
.theme-day .gfig .g-aura { opacity: .3; }
.gfig .g-shadow { position: absolute; left: 20%; right: 20%; bottom: -12%; height: 13%; border-radius: 50%; background: radial-gradient(closest-side, rgba(0,0,0,.42), rgba(0,0,0,.12) 60%, transparent);
  transform-origin: 50% 50%; animation: gf-shadow 3.8s ease-in-out infinite; transition: opacity .3s; }
.theme-day .gfig .g-shadow { background: radial-gradient(closest-side, rgba(70,10,20,.26), rgba(70,10,20,.08) 60%, transparent); }

/* The body */
.gfig .g-body .s1 { stop-color: var(--gp-mk-1); } .gfig .g-body .s2 { stop-color: var(--gp-mk-2); }
.gfig .g-body .s3 { stop-color: var(--gp-mk-3); } .gfig .g-body .s4 { stop-color: var(--gp-mk-4); }
.gfig .g-bodyp { stroke-width: 1.3; stroke-linejoin: round; }
.gfig .g-rim { fill: none; stroke: #fff; stroke-opacity: .2; stroke-width: 1.1; }
.gfig .g-spec { fill: none; stroke: rgba(255,255,255,.7); stroke-width: .85; stroke-linecap: round; }
.theme-day .gfig .g-bodyp { filter: drop-shadow(0 0 .35px rgba(60,0,10,.5)); }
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
.gfig[data-mood="doze"] .g-eo { opacity: 0; }
.gfig.happy .g-eo, .gfig.happy .g-glint { opacity: 0; } .gfig.happy .g-eh { opacity: 1; }

/* Arms: shoulder pivots, composited rotation */
.gfig .g-armp, .gfig .g-arme { fill: none; stroke-linecap: round; }
.gfig .g-armp { stroke: var(--gp-mk-2); stroke-width: 2.5; }
.gfig .g-arme { stroke: var(--gp-mk-3); stroke-width: 3.5; }
.gfig .g-reach { opacity: 0; }
.gfig .g-arm { transition: transform .35s cubic-bezier(.3,1.3,.5,1); }
.gfig .g-arm-l { transform-origin: 30.4% 53.5%; animation: gf-arm-l 3.8s ease-in-out infinite; }
.gfig .g-arm-r { transform-origin: 69.6% 53.5%; animation: gf-arm-r 3.8s ease-in-out infinite; }

/* Sparks that circle on an ellipse, passing behind the ghost (z-index) and in front */
.gfig .g-o { position: absolute; left: 50%; top: var(--y0, 48%); width: 0; height: 0; animation: gf-oy var(--T, 4s) ease-in-out infinite alternate var(--d, 0s); }
.gfig .g-o > b { position: absolute; display: block; width: calc(var(--s) * .3); height: calc(var(--s) * .3); margin: calc(var(--s) * -.15) 0 0 calc(var(--s) * -.15);
  animation: gf-ox var(--T, 4s) ease-in-out infinite alternate calc(var(--d, 0s) - var(--T, 4s) / 2); }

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
.gfig.pointing .g-arm-r .g-armr { opacity: 0; }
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
.gfig.minimal .g-shadow, .gfig.minimal .g-zzz, .gfig.minimal .g-think { display: none; }
.gfig.minimal .g-aura { opacity: .25; }
.gfig.paused *, .paused .gfig * { animation-play-state: paused !important; }
.gp-rm .gfig .g-bob, .gp-rm .gfig .g-act, .gp-rm .gfig .g-arm, .gp-rm .gfig .g-shadow, .gp-rm .gfig .g-head, .gp-rm .gfig .g-o, .gp-rm .gfig .g-o > b,
.gp-rm .gfig .g-ring, .gp-rm .gfig .g-zzz i, .gp-rm .gfig .g-fly, .gp-rm .gfig .g-aura, .gp-rm .gfig .g-mouthw, .gp-rm .gfig .g-eyes { animation: none !important; }
.gp-rm .gfig .g-blink { animation-duration: 9s; }
.gp-rm .gfig .g-o { transform: translateY(calc(var(--s) * -.1)); } .gp-rm .gfig .g-o > b { transform: translateX(calc(var(--s) * .45)); }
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
`;
