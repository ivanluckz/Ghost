// How the views over the page open, close and change size (the looks are in ui/overlay-glass.css). A piece is an
// element whose first child is its glass, <i class="lg-plate" data-lg="…">, and whose other children are the words.
(() => {
  "use strict";
  const rests = new WeakMap(); // piece -> the timer that ends its opening
  const still = () => !!document.querySelector(".gp.gp-rm") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  const spring = () => getComputedStyle(document.body).getPropertyValue("--ov-fall").trim() || "ease-out";
  const plateOf = (el) => el.querySelector(":scope > .lg-plate");
  // On a machine that draws slowly an opening can be over before its first frame. Whatever else began to change in
  // that frame (a colour, a light) would then wait for ever for a start that was called off, so it gets one now.
  const free = () => { for (const a of document.getAnimations()) if (a.pending && a.playState === "running" && a.timeline === document.timeline) a.startTime = document.timeline.currentTime; };

  // A piece that grows in one step keeps its old lens until the new one is cut (ui/liquid-glass.js): a frame or two, and
  // more on a slow machine. Below the end of that lens the page would show without any frost, so a piece that is larger
  // than its lens has plain frost all over (.ov-grown).
  const lens = (g) => g.style.getPropertyValue("--lg-lens");
  const sizeOf = (g) => { const f = document.getElementById(/#(lg\d+)/.exec(lens(g))?.[1]); return f && { w: +f.getAttribute("width"), h: +f.getAttribute("height") }; };
  const frost = (g) => { const l = sizeOf(g); g.classList.toggle("ov-grown", !!l && (g.offsetWidth > l.w || g.offsetHeight > l.h)); };
  const grows = new ResizeObserver((all) => { for (const { target } of all) frost(target); });
  const had = new WeakMap(); // plate -> its lens
  const swaps = new MutationObserver((all) => {
    for (const { target: g } of all) {
      if (lens(g) === had.get(g)) continue; // (only the light on its rim moved)
      had.set(g, lens(g));
      frost(g);
      const l = sizeOf(g); // One that comes so late that the piece has another size again would stay: cut it anew.
      if (l && g.offsetWidth && (l.w !== g.offsetWidth || l.h !== g.offsetHeight)) g.setAttribute("data-lg", g.dataset.lg);
    }
  });
  const mind = (g) => { grows.observe(g); swaps.observe(g, { attributes: true, attributeFilter: ["style"] }); };
  const watch = () => document.querySelectorAll(".lg-plate[data-lg]").forEach(mind);
  if (document.readyState === "loading") addEventListener("DOMContentLoaded", watch); else watch();

  // Where a piece's glass comes from and goes back to: a spot in this page.
  const aim = (el, from) => { const at = el.getBoundingClientRect(); plateOf(el).style.setProperty("--lg-from", `${Math.round(from.x - at.left)}px ${Math.round(from.y - at.top)}px`); };

  window.GpOverlay = {
    still, aim,
    mind, // for a plate made after the page has loaded: its lens is looked after like the others' (above)

    // The glass comes out of a spot (from: { x, y } in this page) and the rows of `list` appear as it reaches them.
    open(el, { from = null, list = null, ms = 640 } = {}) {
      clearTimeout(rests.get(el));
      el.classList.remove("ov-away", "ov-open", "ov-shut");
      const at = el.getBoundingClientRect(); // (reading it also lets an entrance that already played start again)
      if (from) aim(el, from);
      if (list) {
        list.classList.remove("is-set");
        list.classList.add("is-still"); // the bright piece starts under the first row, it doesn't travel there
        for (const row of [...list.children].slice(0, 16)) row.style.setProperty("--i", Math.min(13, (13 * (row.getBoundingClientRect().bottom - at.top)) / at.height).toFixed(1));
        requestAnimationFrame(() => list.classList.remove("is-still"));
      }
      el.classList.add("ov-open");
      rests.set(el, setTimeout(() => { el.classList.remove("ov-open"); free(); }, ms));
    },

    // …and goes back into it. Main hides the view once that is over.
    shut(el) {
      clearTimeout(rests.get(el));
      el.classList.remove("ov-open");
      el.classList.add("ov-shut");
    },

    // The field of a piece that a key opens. Letters and main's "open" message reach a page by different roads, and in a
    // slow moment the letters are here first. So the first key after its piece has gone starts a new text, and what is
    // in the field when "open" comes stays, if it was typed since. (Its class .ov-field lets it have the keyboard before
    // the first opening.)
    field(input) {
      let away = true, early = false;
      input.focus();
      input.addEventListener("keydown", () => { if (away && !early) { early = true; input.value = ""; } });
      return { open() { if (!early) input.value = ""; away = early = false; }, shut() { away = true; } };
    },

    // One piece takes the place of another: its glass starts where the other one was and flows into its own shape.
    // was: { x, y, w, h } as seen from this piece's own corner.
    turn(el, was, ms = 440) {
      clearTimeout(rests.get(el));
      el.classList.remove("ov-away", "ov-open", "ov-shut");
      if (still()) return;
      plateOf(el).animate([{ transformOrigin: "0 0", transform: `translate(${was.x}px, ${was.y}px) scale(${was.w / el.offsetWidth}, ${was.h / el.offsetHeight})` }, { transformOrigin: "0 0", transform: "none" }], { duration: ms, easing: spring() });
      for (const n of el.children) if (!n.matches(".lg-plate")) n.animate([{ opacity: 0 }, { opacity: 0, offset: 0.3 }, { opacity: 1 }], { duration: 260 });
    },

    // Where the glass ends right now, also halfway through a change.
    height: (el) => plateOf(el).getBoundingClientRect().height,

    // More or fewer rows: the glass flows from the height it had to the one it has, instead of jumping. Its lens
    // is cut once, for the new size; only the plate is stretched on the way. `foot` rides on its lower edge.
    // up: its lower edge stays where it is and the upper one moves.
    flow(el, was, { list = null, foot = null, ms = 340, up = false } = {}) {
      if (list) list.classList.add("is-set"); // rows that come now just appear
      const now = el.offsetHeight, by = was - now;
      if (Math.abs(by) < 2 || !now || el.classList.contains("ov-open") || still()) return;
      const how = { duration: ms, easing: spring() }, pin = { transformOrigin: up ? "50% 100%" : "50% 0" };
      plateOf(el).animate([{ ...pin, transform: `scaleY(${was / now})` }, { ...pin, transform: "none" }], how);
      foot?.animate([{ transform: `translateY(${by}px)` }, { transform: "none" }], how);
      if (list && by < 0) list.animate([{ clipPath: up ? `inset(${-by}px 0 0)` : `inset(0 0 ${-by}px)` }, { clipPath: "inset(0)" }], how); // new rows show as the glass reaches them
    },

    // A window of its own over other apps can't see what is behind it. Its pieces have the solid body (liquid-glass.css
    // without the engine, which it has no use for); this keeps the one thing the engine would still do for it, the
    // light on the rim that follows the pointer.
    light(el) {
      const glass = plateOf(el).style;
      addEventListener("pointermove", (e) => {
        const at = el.getBoundingClientRect();
        glass.setProperty("--lg-x", `${Math.round(e.clientX - at.left)}px`);
        glass.setProperty("--lg-y", `${Math.round(e.clientY - at.top)}px`);
        glass.setProperty("--lg-lit", "1");
      }, { passive: true });
      document.documentElement.addEventListener("pointerleave", () => glass.setProperty("--lg-lit", "0"));
    },
  };
})();
