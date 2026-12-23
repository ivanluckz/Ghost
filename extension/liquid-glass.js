/* =====================================================================
   GHOST-PRIME · LIQUID GLASS v2 · engine
   One file, no dependencies, works as a plain script or an import. Pairs with liquid-glass.css.

     GpGlass.start({ quality: "auto" })     once, before the first paint if you can; drift: 0 keeps
                                            the wallpaper still at the start
     GpGlass.setQuality("full")             auto | full | frosted | solid
     GpGlass.flow(true)                     keep the wallpaper moving while the agent works (it rests
                                            whenever the window isn't the one being used)
     GpGlass.tier                           what is drawn right now
     document "gp-glass" event              the tier changed (detail.tier)

   How a lens works: every piece of glass gets an SVG filter whose first input is a small picture.
   Its red and green say how far to look sideways at each spot (nothing in the middle, a lot at the
   rounded rim), its blue says how frosted the spot is. Chromium runs that filter on whatever is
   behind the element, so text scrolling under a bar really bends at the edge.

   Glass also adapts to what is behind it: a white page under Night glass, or a black picture under
   Day glass, is pulled toward the middle until the words on the glass can be read (--lg-calm). The
   rim, where no words are, keeps its full light.

   Things that would quietly break it, worth knowing before touching a layout:
   - An ancestor with opacity, filter, mask, clip-path, mix-blend-mode, a backdrop filter or
     will-change on one of those is as far back as the glass can see. A fade-in that keeps its last
     frame ("both") counts: let it end.
   - A piece that scrolls itself takes its rim along. Scroll a child instead.
   - The page needs img-src data: in its content security policy; without it glass stays frosted.
   ===================================================================== */
(() => {
  "use strict";
  if (window.GpGlass) return;

  const root = document.documentElement;
  const NS = "http://www.w3.org/2000/svg";
  const STORE = "gp-glass-auto";
  const TIERS = ["solid", "frosted", "full"];

  // How each kind of glass is cut, in CSS px. data-lg-cut='{"bend":10}' on a piece changes one number.
  //   bezel  how far the curved rim reaches in (never more than half the short side)
  //   bend   how far the rim pulls the picture
  //   frost  blur in the flat middle, so what lies under text stays quiet
  //   clear  blur at the rim: a little, or fine text turns into streaks where it is stretched
  //   split  colour fringe at the rim, 0 to 1; 0 costs one pass instead of three
  const KINDS = {
    bar: { bezel: 24, bend: 18, frost: 8, clear: 1.8, split: 0.06 },
    panel: { bezel: 34, bend: 36, frost: 13, clear: 1.6, split: 0 },
    sheet: { bezel: 28, bend: 24, frost: 20, clear: 2.4, split: 0.05 },
    chip: { bezel: 13, bend: 10, frost: 5, clear: 1.2, split: 0.08 },
    lens: { bezel: 20, bend: 18, frost: 0, clear: 0, split: 0.07 },
  };

  // ---------- The picture that tells a filter where to look ----------
  const RAMP = Array.from({ length: 256 }, (_, i) => {
    const u = 1 - (i + 0.5) / 256;
    return 0.8 * u * u + 0.2 * u ** 5; // strongest at the very edge, gone where the bezel ends
  });
  const ease = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

  // RGBA bytes for a w x h rounded rectangle, sampled on a W x H grid. Pure, so it can be tested.
  function lensPixels(w, h, r, bezel, W = w, H = h) {
    const D = new Uint8ClampedArray(W * H * 4), hw = w / 2, hh = h / 2;
    for (let j = 0; j < Math.ceil(H / 2); j++) {
      for (let i = 0; i < Math.ceil(W / 2); i++) { // one quarter; the other three are its mirrors
        const qx = r - ((i + 0.5) * w) / W, qy = r - ((j + 0.5) * h) / H; // > 0 inside the corner square
        let nx = 0, ny = 0, depth;
        if (qx > 0 && qy > 0) { const l = Math.hypot(qx, qy) || 1; depth = r - l; nx = qx / l; ny = qy / l; }
        else if (qx > qy) { depth = r - qx; nx = 1; } else { depth = r - qy; ny = 1; }
        const t = Math.min(1, Math.max(0, depth / bezel));
        const m = t >= 1 ? 0 : RAMP[(t * 256) | 0] * 127, frost = ease(0.12, 0.8, t) * 255;
        for (const [x, y, sx, sy] of [[i, j, 1, 1], [W - 1 - i, j, -1, 1], [i, H - 1 - j, 1, -1], [W - 1 - i, H - 1 - j, -1, -1]]) {
          const k = (y * W + x) * 4;
          D[k] = 128 + nx * m * sx; D[k + 1] = 128 + ny * m * sy; D[k + 2] = frost; D[k + 3] = 255;
        }
      }
    }
    return D;
  }

  const maps = new Map(); // key -> data URL, oldest first
  function lensMap(w, h, r, bezel) {
    const key = `${w}x${h}r${r}b${bezel}`, hit = maps.get(key);
    if (hit) { maps.delete(key); maps.set(key, hit); return hit; }
    const q = Math.max(w, h) > 420 ? 0.5 : 1; // big panes: half size is plenty, the ramp is smooth
    const c = document.createElement("canvas");
    c.width = Math.max(2, Math.round(w * q)); c.height = Math.max(2, Math.round(h * q));
    c.getContext("2d", { willReadFrequently: true }).putImageData(new ImageData(lensPixels(w, h, r, bezel, c.width, c.height), c.width, c.height), 0, 0);
    const url = c.toDataURL();
    maps.set(key, url);
    if (maps.size > 60) maps.delete(maps.keys().next().value);
    return url;
  }

  // ---------- Filters, shared by every piece of the same size and cut ----------
  let holder = null, seq = 0;
  const filters = new Map(); // key -> { id, key, node, url, users }

  // The calm pass lays shade (Night) or light (Day) over a spot by how bright (Night) or dark (Day) it
  // is, in tenths: nothing up to a quarter, then enough that no spot passes 0.38. A lens calms its
  // frosted middle itself; the two filters below do it for plain frost, and liquid-glass.css names them.
  const CALM = "0 0 0 .04 .16 .29 .39 .47 .53 .58 .62";
  const VEIL = { night: "0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 .3 .59 .11 0 0", day: "0 0 0 0 1 0 0 0 0 1 0 0 0 0 1 -.3 -.59 -.11 0 1" };
  const calmed = (src, by, out) => `<feColorMatrix in="${src}" values="${VEIL[by]}"/><feComponentTransfer result="veil"><feFuncA type="table" tableValues="${CALM}"/></feComponentTransfer><feMerge result="${out}"><feMergeNode in="${src}"/><feMergeNode in="veil"/></feMerge>`;
  const moodOf = (el) => /night|day/.exec(getComputedStyle(el).getPropertyValue("--lg-calm"))?.[0] ?? "";

  // One hidden <svg> holds every filter.
  function shelf() {
    if (!holder) {
      holder = document.createElementNS(NS, "svg");
      holder.setAttribute("aria-hidden", "true"); holder.setAttribute("width", "0"); holder.setAttribute("height", "0");
      holder.style.cssText = "position:absolute;width:0;height:0;pointer-events:none";
      holder.innerHTML = Object.keys(VEIL).map((by) => `<filter id="lg-calm-${by}" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">${calmed("SourceGraphic", by, "all")}</filter>`).join("");
    }
    if (!holder.isConnected) (document.body ?? root).append(holder);
    return holder;
  }

  function filterFor(w, h, r, k, by) {
    const bezel = Math.max(2, Math.min(k.bezel, Math.min(w, h) / 2));
    const key = [w, h, r, bezel, k.bend, k.frost, k.clear, k.split, by].join("_"), old = filters.get(key);
    if (old) return old;
    const scale = Math.min(k.bend, bezel * 1.5) * 2; // feDisplacementMap moves by at most half its scale
    const url = lensMap(w, h, r, bezel), from = k.clear ? "near" : "SourceGraphic";
    const pull = (s, out) => `<feDisplacementMap in="${from}" in2="map" scale="${(scale * s).toFixed(2)}" xChannelSelector="R" yChannelSelector="G" result="${out}"/>`;
    const only = (src, rows, out) => `<feColorMatrix in="${src}" values="${rows} 0 0 0 1 0" result="${out}"/>`;
    const R = "1 0 0 0 0 0 0 0 0 0 0 0 0 0 0", G = "0 0 0 0 0 0 1 0 0 0 0 0 0 0 0", B = "0 0 0 0 0 0 0 0 0 0 0 0 1 0 0";
    const node = document.createElementNS(NS, "filter");
    node.id = `lg${++seq}`;
    for (const [a, v] of Object.entries({ x: 0, y: 0, width: w, height: h, filterUnits: "userSpaceOnUse", primitiveUnits: "userSpaceOnUse", "color-interpolation-filters": "sRGB" })) node.setAttribute(a, v);
    node.innerHTML = `<feImage href="${url}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="none" result="map"/>`
      + (k.clear ? `<feGaussianBlur in="SourceGraphic" stdDeviation="${k.clear}" result="near"/>` : "")
      + (k.split // red bends a little more than green, blue a little less, as in real glass
        ? pull(1 + k.split, "r") + only("r", R, "r1") + pull(1, "g") + only("g", G, "g1") + pull(1 - k.split, "b") + only("b", B, "b1")
          + `<feBlend in="r1" in2="g1" mode="screen" result="rg"/><feBlend in="rg" in2="b1" mode="screen" result="bent"/>`
        : pull(1, "bent"))
      + (k.frost // the frosted middle goes over the bent rim, faded in by the map's blue
        ? `<feGaussianBlur in="SourceGraphic" stdDeviation="${k.frost}" result="fog"/>` + (by ? calmed("fog", by, "mild") : "")
          + `<feColorMatrix in="map" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0" result="where"/>`
          + `<feComposite in="${by ? "mild" : "fog"}" in2="where" operator="in" result="core"/><feMerge><feMergeNode in="bent"/><feMergeNode in="core"/></feMerge>`
        : "");
    shelf().append(node);
    const made = { id: node.id, key, node, url, users: 0 };
    filters.set(key, made);
    return made;
  }
  function release(f) { if (f && --f.users <= 0) { f.node.remove(); filters.delete(f.key); } }

  // ---------- The pieces on the page ----------
  const pieces = new Map(); // element -> { w, h, filter, next, at, timer }
  let tier = "solid", asked = "auto";

  function kindOf(el) {
    const base = KINDS[el.dataset.lg] || KINDS.bar;
    if (!el.dataset.lgCut) return base;
    try { return { ...base, ...JSON.parse(el.dataset.lgCut) }; } catch { return base; }
  }
  function radiusOf(el, w, h) {
    const v = getComputedStyle(el).borderTopLeftRadius || "0", n = parseFloat(v) || 0;
    return Math.round(Math.min(v.includes("%") ? (n / 100) * Math.min(w, h) : n, w / 2, h / 2));
  }
  function bare(el, p) {
    clearTimeout(p.timer);
    release(p.filter); p.filter = p.next = null;
    el.style.removeProperty("--lg-lens");
  }

  function cut(el) {
    const p = pieces.get(el);
    if (!p) return;
    if (tier !== "full") return bare(el, p);
    const w = el.offsetWidth, h = el.offsetHeight;
    if (w < 8 || h < 8) return;
    const next = filterFor(w, h, radiusOf(el, w, h), kindOf(el), moodOf(el));
    p.w = w; p.h = h;
    if (next === p.filter) { p.next = null; return; } // back to the size it had: a lens still on its way is for another one
    if (next === p.next) return;
    p.next = next; next.users++;
    // The picture has to be decoded first: used too early, the filter shows one frame shifted sideways.
    const im = new Image();
    im.src = next.url;
    im.decode().then(() => {
      if (pieces.get(el) !== p || p.next !== next) return release(next);
      const old = p.filter;
      p.filter = next; p.next = null;
      el.style.setProperty("--lg-lens", `url(#${next.id})`);
      release(old);
    }, () => { if (p.next === next) p.next = null; release(next); }); // images refused here: stay frosted
  }

  const sizes = new ResizeObserver((all) => {
    for (const { target } of all) {
      const p = pieces.get(target);
      if (!p || tier !== "full" || (p.w === target.offsetWidth && p.h === target.offsetHeight)) continue;
      // While a size changes every frame plain frost stands in; the lens is cut once it settles.
      const now = performance.now(), busy = now - (p.at || -1e3) < 160;
      p.at = now;
      clearTimeout(p.timer);
      if (busy) { bare(target, p); p.timer = setTimeout(() => cut(target), 170); } else cut(target);
    }
  });
  function add(el) { if (!pieces.has(el)) { pieces.set(el, {}); sizes.observe(el); cut(el); if (pieces.size === 1) stir(); } }
  function drop(el) { const p = pieces.get(el); if (p) { sizes.unobserve(el); bare(el, p); pieces.delete(el); lit.delete(el); } }

  let written = 0; // frames in which the page was rewritten; pace() leaves them out
  const watch = new MutationObserver((all) => {
    let gone = false;
    written = 2; // this one, and the next, which draws it
    for (const m of all) {
      if (m.type === "attributes") { drop(m.target); if (m.target.hasAttribute("data-lg")) add(m.target); continue; }
      for (const n of m.addedNodes) if (n.nodeType === 1) { if (n.hasAttribute("data-lg")) add(n); if (n.firstElementChild) n.querySelectorAll("[data-lg]").forEach(add); }
      gone ||= m.removedNodes.length > 0;
    }
    if (gone) for (const el of [...pieces.keys()]) if (!el.isConnected) drop(el);
  });

  // Night and Day calm different things, so a new theme means new lenses. (The class is on <html> in
  // some apps and on <body> in others.) Asked once, right before the next frame: asked at every change of
  // a class, each question would have the browser work out all styles on the spot.
  let mood = "", due = 0;
  const themes = new MutationObserver(() => { if (tier === "full") due ||= requestAnimationFrame(remood); });
  function remood() {
    due = 0;
    const now = moodOf(document.body ?? root);
    if (now === mood) return;
    mood = now;
    for (const el of [...pieces.keys()]) cut(el);
  }

  // ---------- Light that follows the pointer ----------
  const REACH = 170; // px from a piece at which its rim starts to catch the light
  const lit = new Set();
  let px = -9999, py = -9999, raf = 0;
  function light() {
    raf = 0;
    if (tier === "solid") return;
    for (const el of pieces.keys()) {
      const b = el.getBoundingClientRect();
      const near = 1 - Math.hypot(Math.max(b.left - px, 0, px - b.right), Math.max(b.top - py, 0, py - b.bottom)) / REACH;
      if (near > 0) {
        el.style.setProperty("--lg-x", `${Math.round(px - b.left)}px`);
        el.style.setProperty("--lg-y", `${Math.round(py - b.top)}px`);
        el.style.setProperty("--lg-lit", near.toFixed(2));
        lit.add(el);
      } else if (lit.delete(el)) el.style.setProperty("--lg-lit", "0");
    }
  }

  // ---------- The wallpaper drifts only while something is happening ----------
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let held = false, rest = 0, low = false;
  let hello = 0; // ms of movement owed since the start: it waits for the first glass and for the window to be in use
  function wake(ms) {
    if (tier === "solid" || low || still.matches || document.hidden || !document.hasFocus() || root.classList.contains("gp-rm")) return;
    if (!root.hasAttribute("data-lg-flow")) { root.setAttribute("data-lg-flow", ""); pace(); }
    clearTimeout(rest);
    if (!held) rest = setTimeout(tire, ms);
  }
  function stir() { if (held || (hello && pieces.size)) wake(hello); }
  function sleep() { clearTimeout(rest); root.removeAttribute("data-lg-flow"); }
  // To sleep, but pace() gets up to 20 s more for its answer.
  function tire(tries = 50) { if (pacing && tries) rest = setTimeout(tire, 400, tries - 1); else { hello = 0; sleep(); } }

  // ---------- How much this machine can draw ----------
  const less = matchMedia("(prefers-reduced-transparency: reduce), (prefers-contrast: more), (forced-colors: active)");
  const WEEK = 6048e5;
  let chip = null, slow = 0, pacing = false;
  function gpu() {
    if (chip != null) return chip;
    chip = "";
    try {
      const gl = document.createElement("canvas").getContext("webgl");
      const x = gl.getExtension("WEBGL_debug_renderer_info");
      chip = String(gl.getParameter(x ? x.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {}
    return chip;
  }
  const recall = () => { try { return JSON.parse(localStorage.getItem(STORE)) || {}; } catch { return {}; } };
  function best() {
    const name = gpu();
    if (!name || /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name)) return "solid";
    const was = recall();
    return was.gpu === name && TIERS.includes(was.tier) && Date.now() - was.at < WEEK ? was.tier : low ? "frosted" : "full";
  }
  // Automatic quality only: late frames twice in a row mean this chip can't keep up, so step down one
  // tier and remember it for a week (it may have been busy with something else). Choosing a quality by
  // hand clears that memory. A frame in which the page was rewritten doesn't count: when an answer
  // streams in, the processor makes it late, and less glass wouldn't help.
  function pace() {
    if (pacing || asked !== "auto" || tier === "solid") return;
    pacing = true;
    const gaps = [];
    let last = 0, sum = 0;
    requestAnimationFrame(function tick(t) {
      if (written) written--; else if (last) { gaps.push(t - last); sum += t - last; }
      last = t;
      const enough = gaps.length === 40 || sum > 1500; // at one frame a second nobody waits for forty
      if (!enough && !document.hidden && root.hasAttribute("data-lg-flow")) return requestAnimationFrame(tick);
      pacing = false;
      if (!enough) return;
      const typical = gaps.sort((a, b) => a - b)[gaps.length >> 1];
      slow = typical > 30 ? slow + 1 : 0;
      if (slow === 1) { pacing = true; setTimeout(() => { pacing = false; pace(); }, 400); }
      if (slow < 2) return;
      slow = 0;
      try { localStorage.setItem(STORE, JSON.stringify({ gpu: gpu(), tier: TIERS[TIERS.indexOf(tier) - 1], at: Date.now() })); } catch { return; }
      settle();
      pace(); // the next one down can be too much as well
    });
  }

  function settle() {
    const next = less.matches ? "solid" : asked === "auto" ? best() : asked;
    if (next === tier && root.dataset.glass === tier) return;
    tier = next;
    if (tier !== "solid") shelf();
    root.dataset.glass = tier;
    if (tier === "solid") { sleep(); for (const el of lit) el.style.setProperty("--lg-lit", "0"); lit.clear(); }
    for (const el of [...pieces.keys()]) cut(el);
    document.dispatchEvent(new CustomEvent("gp-glass", { detail: { tier, quality: asked } }));
  }

  const known = (q) => (q === "auto" || TIERS.includes(q) ? q : "auto");
  let on = false;
  window.GpGlass = {
    KINDS,
    lensPixels,
    start({ quality = "auto", drift = 6000 } = {}) {
      asked = known(quality);
      settle();
      if (on) return;
      on = true;
      hello = drift; // a few seconds of movement, which is also when a slow chip shows itself
      watch.observe(root, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["data-lg", "data-lg-cut"] });
      document.querySelectorAll("[data-lg]").forEach(add);
      mood = moodOf(document.body ?? root);
      for (const el of [root, document.body]) if (el) themes.observe(el, { attributes: true, attributeFilter: ["class"] });
      less.addEventListener("change", settle);
      addEventListener("pointermove", (e) => { px = e.clientX; py = e.clientY; raf ||= requestAnimationFrame(light); }, { passive: true });
      root.addEventListener("pointerleave", () => { px = py = -9999; raf ||= requestAnimationFrame(light); });
      // Nobody is looking: rest. (An app may keep its page "visible" in the background, so focus counts too.)
      document.addEventListener("visibilitychange", () => (document.hidden ? sleep() : stir()));
      addEventListener("blur", sleep);
      addEventListener("focus", stir);
      navigator.getBattery?.().then((b) => {
        const check = () => { const was = low; low = !b.charging && b.level <= 0.2; if (low) sleep(); if (low !== was) settle(); };
        check(); b.addEventListener("levelchange", check); b.addEventListener("chargingchange", check);
      }).catch(() => {});
    },
    setQuality(q) { asked = known(q); slow = 0; try { localStorage.removeItem(STORE); } catch {} settle(); },
    flow(hold) { const was = held; held = !!hold; if (held) wake(0); else if (was && root.hasAttribute("data-lg-flow")) { clearTimeout(rest); rest = setTimeout(tire, 1500); } },
    refresh() { for (const el of [...pieces.keys()]) cut(el); }, // after a change of corner radius alone
    get quality() { return asked; },
    get tier() { return tier; },
    get stats() { return { pieces: pieces.size, filters: filters.size, maps: maps.size, gpu: gpu() }; },
  };
})();
