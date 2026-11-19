// "Show me", the page side: runs in each tab's isolated world (WORLD), so the page's own scripts
// can't see or change it. It tracks the pointer, reads what's visible for the AI (an outline of
// visible elements with [sN] refs), and draws the annotations — boxes, arrows, labels, step
// numbers — on the real elements, in a click-through layer (a closed shadow root) that follows
// them every frame as the page scrolls, resizes or changes. electron/showme.js calls it.

import { randomBytes } from "node:crypto";

export const WORLD = 1093;

/* eslint-disable no-undef */
function pageMain(OPEN, TOKEN) {
  if (window.__gpShow) return true;
  const S = { refs: new Map(), byEl: new WeakMap(), n: 0, mouse: null, items: [], link: null, raf: 0, host: null, root: null, svg: null, accent: "#ff1a3c" };
  window.__gpShow = S;
  addEventListener("mousemove", (e) => { S.mouse = [e.clientX, e.clientY]; }, { capture: true, passive: true });
  // Alt+S and Esc that main didn't see (input injected into the page), passed on with the secret token.
  // Real key presses only (CDP-injected input is trusted too): a page's synthetic Alt+S must not open Show me.
  addEventListener("keydown", (e) => {
    if (!e.isTrusted) return;
    if (e.code === "KeyS" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); if (!e.repeat) console.debug(TOKEN + ":down"); }
    else if (e.key === "Escape" && (S.items.length || S.link)) console.debug(TOKEN + ":esc");
  }, true);
  addEventListener("keyup", (e) => { if (e.isTrusted && (e.code === "KeyS" || e.key === "Alt")) console.debug(TOKEN + ":up"); }, true);

  const clip = (s, n) => (s.length > n ? s.slice(0, n) + "…" : s);
  const refOf = (el) => {
    let r = S.byEl.get(el);
    if (!r) { r = "s" + (++S.n); S.byEl.set(el, r); S.refs.set(r, new WeakRef(el)); }
    return r;
  };
  const INTERACTIVE = /^(A|BUTTON|INPUT|SELECT|TEXTAREA|SUMMARY|LABEL|OPTION)$/;
  const MEDIA = /^(IMG|SVG|CANVAS|VIDEO|PICTURE|IFRAME|AUDIO|MATH)$/i;
  const HEAD = /^H[1-6]$/;
  const REGION = /^(HEADER|NAV|MAIN|ASIDE|FOOTER|SECTION|ARTICLE|FIGURE|TABLE|FORM|UL|OL|DL|BLOCKQUOTE|PRE|TR)$/;
  const SKIP = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|META|LINK|HEAD|TITLE|GP-SHOWME-LAYER|GP-PAGE-TOOLS|GP-BOOST)$/i;
  const ownText = (el) => { let t = ""; for (const n of el.childNodes) if (n.nodeType === 3) t += n.nodeValue; return t.replace(/\s+/g, " ").trim(); };
  const nameOf = (el) => ownText(el) || el.getAttribute("aria-label") || el.getAttribute("alt") || el.getAttribute("title") || el.getAttribute("placeholder")
    || (el.tagName === "INPUT" && el.type !== "password" ? el.value : "") || "";
  const desc = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id && el.id.length < 40) s += "#" + el.id;
    const cls = [...el.classList].filter((c) => c.length < 30).slice(0, 2);
    if (cls.length) s += "." + cls.join(".");
    const attrs = [];
    for (const a of ["role", "type", "name", "href", "data-testid"]) {
      const v = el.getAttribute(a);
      if (v) attrs.push(a + '="' + clip(v.replace(/\s+/g, " "), a === "href" ? 40 : 24) + '"');
    }
    return attrs.length ? s + " [" + attrs.join(" ") + "]" : s;
  };
  const box = (r) => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) });

  /** What's visible, for the AI. pt: the pointer [x, y] in viewport px (or null: the last one seen). */
  S.context = (pt, useMouse) => {
    const vw = innerWidth, vh = innerHeight, lines = [];
    let size = 0;
    const walk = (el, depth) => {
      for (const k of el.children) {
        if (lines.length >= 320 || size >= 15000) return;
        if (SKIP.test(k.tagName)) continue;
        const r = k.getBoundingClientRect();
        const near = r.bottom > -40 && r.top < vh + 40 && r.right > -10 && r.left < vw + 10;
        let listed = false;
        if (near && r.width > 2 && r.height > 2) {
          const tag = k.tagName.toUpperCase();
          const text = nameOf(k);
          const notable = INTERACTIVE.test(tag) || MEDIA.test(tag) || HEAD.test(tag) || text.length >= 2 || k.hasAttribute("role")
            || (REGION.test(tag) && (k.id || k.getAttribute("aria-label") || r.width * r.height > vw * vh * 0.03));
          if (notable) {
            const cs = getComputedStyle(k);
            if (cs.visibility !== "hidden" && cs.opacity !== "0") {
              const line = "  ".repeat(Math.min(depth, 8)) + "[" + refOf(k) + "] " + desc(k) + (text ? ' "' + clip(text, 90) + '"' : "")
                + " @" + Math.round(r.left) + "," + Math.round(r.top) + " " + Math.round(r.width) + "×" + Math.round(r.height);
              lines.push(line); size += line.length + 1; listed = true;
            }
          }
        }
        if (!MEDIA.test(k.tagName) && (near || (r.width === 0 && r.height === 0) || getComputedStyle(k).position === "fixed")) walk(k, depth + (listed ? 1 : 0));
      }
    };
    if (document.body) walk(document.body, 0);
    // The pointer: the last one seen in this page, else the one main worked out (pt); none when useMouse is false.
    const p = useMouse === false ? pt : (S.mouse || pt);
    let cursor = null;
    const under = p ? document.elementFromPoint(p[0], p[1]) : null;
    if (under && under !== document.documentElement && under !== document.body) {
      const path = [];
      for (let a = under.parentElement, i = 0; a && a !== document.body && i < 3; a = a.parentElement, i++) path.push("[" + refOf(a) + "] " + desc(a));
      cursor = { ref: refOf(under), desc: desc(under), text: clip((under.innerText || nameOf(under) || "").replace(/\s+/g, " ").trim(), 400), path: path.join(" < "), rect: box(under.getBoundingClientRect()) };
    }
    const sel = String(getSelection?.() ?? "").replace(/\s+/g, " ").trim();
    return { title: document.title, url: location.href, vw, vh, scrollY: Math.round(scrollY), outline: lines.join("\n"), cursor, selection: clip(sel, 2000), point: p ? [p[0], p[1]] : null };
  };

  /** The element a target names: { ref } (ours, or the agent's eN snapshot refs), { selector } or { text }. */
  S.find = (t) => {
    if (!t) return null;
    if (t.ref) {
      const el = S.refs.get(t.ref)?.deref();
      if (el?.isConnected) return el;
      if (/^e\d+$/.test(t.ref)) { const a = document.querySelector('[data-agent-ref="' + t.ref + '"]'); if (a) return a; }
    }
    if (t.selector) { try { const el = document.querySelector(t.selector); if (el) return el; } catch {} }
    if (t.text) {
      const want = t.text.toLowerCase();
      let best = null, area = Infinity;
      for (const el of document.body.querySelectorAll("*")) {
        if (SKIP.test(el.tagName)) continue;
        const own = nameOf(el).toLowerCase();
        if (!own.includes(want)) continue;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        const a = r.width * r.height + (r.bottom < 0 || r.top > innerHeight ? 1e9 : 0);
        if (a < area) { area = a; best = el; }
      }
      if (best) return best;
    }
    return null;
  };
  S.rect = (t) => { const el = S.find(t); return el ? box(el.getBoundingClientRect()) : null; };

  // ---------- The layer ----------
  const CSS = `
    :host { all: initial; }
    .f { position: fixed; left: 0; top: 0; pointer-events: none; box-sizing: border-box; }
    .box { border-radius: 10px; border: 2px solid var(--a);
      box-shadow: 0 0 0 4px color-mix(in srgb, var(--a) 20%, transparent), 0 0 26px color-mix(in srgb, var(--a) 55%, transparent), inset 0 0 16px color-mix(in srgb, var(--a) 22%, transparent);
      animation: gp-pop .5s cubic-bezier(.2, 1.35, .4, 1) both; }
    .box::after { content: ""; position: absolute; inset: -2px; border-radius: inherit; border: 2px solid var(--a); animation: gp-ping 1.1s ease-out .35s both; }
    .hl { border-radius: 5px; background: color-mix(in srgb, var(--a) 22%, transparent);
      box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--a) 65%, transparent), 0 0 20px color-mix(in srgb, var(--a) 38%, transparent);
      animation: gp-sweep .55s cubic-bezier(.3, .7, .2, 1) both; }
    .ring { border-radius: 9px; border: 1.5px dashed color-mix(in srgb, var(--a) 85%, transparent); background: color-mix(in srgb, var(--a) 6%, transparent); animation: gp-fade .4s ease-out both; }
    .badge { width: 28px; height: 28px; margin: -14px 0 0 -14px; border-radius: 50%; display: grid; place-items: center;
      font: 700 13.5px/1 "Geist", "Segoe UI", system-ui, sans-serif; color: #fff;
      background: radial-gradient(circle at 34% 28%, color-mix(in srgb, var(--a), #fff 38%), var(--a) 58%, color-mix(in srgb, var(--a), #000 32%));
      box-shadow: 0 0 0 2px rgba(255, 255, 255, .92), 0 6px 18px rgba(0, 0, 0, .35), 0 0 22px var(--a); animation: gp-pop .45s cubic-bezier(.2, 1.5, .4, 1) both; }
    .tag { font: 600 12.5px/1.25 "Geist", "Segoe UI", system-ui, sans-serif; letter-spacing: .01em; color: #fff7f8; white-space: nowrap;
      background: linear-gradient(180deg, rgba(40, 16, 22, .94), rgba(18, 8, 11, .94)); border: 1px solid color-mix(in srgb, var(--a) 60%, rgba(255, 255, 255, .1));
      padding: 5px 11px 5px 9px; border-radius: 999px; display: flex; align-items: center; gap: 7px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, .38), inset 0 1px 0 rgba(255, 255, 255, .08), 0 0 18px color-mix(in srgb, var(--a) 30%, transparent);
      animation: gp-rise .45s cubic-bezier(.2, 1.2, .4, 1) both; }
    .tag::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--a); box-shadow: 0 0 8px var(--a); flex: none; }
    .tag.n::before { display: none; }
    svg { position: fixed; left: 0; top: 0; width: 100vw; height: 100vh; overflow: visible; pointer-events: none; }
    .arrow { fill: none; stroke: var(--a); stroke-width: 3; stroke-linecap: round; filter: drop-shadow(0 0 5px color-mix(in srgb, var(--a) 70%, transparent));
      stroke-dasharray: 1400; stroke-dashoffset: 1400; animation: gp-draw .7s cubic-bezier(.4, 0, .2, 1) both; }
    .head { fill: var(--a); animation: gp-fade .3s ease-out both; }
    .link { fill: none; stroke: var(--a); stroke-width: 1.6; stroke-dasharray: 3 6; opacity: .75; animation: gp-flow 1.2s linear infinite, gp-fade .5s ease-out both; }
    .dot { fill: var(--a); filter: drop-shadow(0 0 6px var(--a)); }
    @keyframes gp-pop { from { opacity: 0; transform: scale(.82); } }
    @keyframes gp-ping { from { opacity: .9; transform: scale(1); } to { opacity: 0; transform: scale(1.16); } }
    @keyframes gp-sweep { from { clip-path: inset(0 100% 0 0); } to { clip-path: inset(0 0 0 0); } }
    @keyframes gp-rise { from { opacity: 0; transform: translateY(6px) scale(.94); } }
    @keyframes gp-fade { from { opacity: 0; } }
    @keyframes gp-draw { to { stroke-dashoffset: 0; } }
    @keyframes gp-flow { to { stroke-dashoffset: -18; } }
    @media (prefers-reduced-motion: reduce) { * { animation-duration: .01s !important; animation-iteration-count: 1 !important; } }`;
  const NS = "http://www.w3.org/2000/svg";

  function layer() {
    if (S.host?.isConnected) return;
    const host = document.createElement("gp-showme-layer");
    host.style.cssText = "all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483646;pointer-events:none;";
    const root = host.attachShadow({ mode: OPEN ? "open" : "closed" });
    try { const sh = new CSSStyleSheet(); sh.replaceSync(CSS); root.adoptedStyleSheets = [sh]; }
    catch { const st = document.createElement("style"); st.textContent = CSS; root.append(st); }
    const wrap = document.createElement("div");
    wrap.className = "wrap";
    const svg = document.createElementNS(NS, "svg");
    root.append(svg, wrap);
    document.documentElement.append(host);
    Object.assign(S, { host, root: wrap, svg, shadow: root });
    host.style.setProperty("--a", S.accent);
  }
  const div = (cls, text) => { const d = document.createElement("div"); d.className = "f " + cls; if (text != null) d.textContent = text; S.root.append(d); return d; };
  const svgEl = (tag, cls) => { const e = document.createElementNS(NS, tag); if (cls) e.setAttribute("class", cls); S.svg.append(e); return e; };
  const place = (d, x, y, w, h) => { d.style.left = x + "px"; d.style.top = y + "px"; if (w != null) { d.style.width = w + "px"; d.style.height = h + "px"; } };

  function make(it, i, n) {
    const delay = (i * 0.09).toFixed(2) + "s";
    const e = { spec: it, style: it.style, label: it.label, el: S.find(it), nodes: [], key: "" };
    if (it.style === "number") {
      e.frame = div("ring"); e.badge = div("badge", String(n)); e.nodes.push(e.frame, e.badge);
      if (it.label) { e.tag = div("tag n", it.label); e.nodes.push(e.tag); }
    } else if (it.style === "arrow") {
      e.path = svgEl("path", "arrow"); e.head = svgEl("path", "head"); e.nodes.push(e.path, e.head);
      if (it.label) { e.tag = div("tag", it.label); e.nodes.push(e.tag); }
    } else {
      e.frame = div(it.style === "highlight" ? "hl" : "box"); e.nodes.push(e.frame);
      if (it.label) { e.tag = div("tag", it.label); e.nodes.push(e.tag); }
    }
    for (const nd of e.nodes) nd.style.animationDelay = delay;
    if (e.head) e.head.style.animationDelay = (i * 0.09 + 0.55).toFixed(2) + "s";
    return e;
  }

  function position(e, r) {
    const vw = innerWidth, vh = innerHeight;
    const show = (on) => { for (const nd of e.nodes) nd.style.display = on ? "" : "none"; };
    if (!r) return show(false);
    show(true);
    const tagW = e.tag ? e.tag.offsetWidth || 90 : 0, tagH = e.tag ? e.tag.offsetHeight || 26 : 0;
    if (e.style === "arrow") {
      const cx = r.left + r.width / 2;
      const dir = cx > vw / 2 ? -1 : 1;
      // Where the label goes: the spot (above or below, either side) that covers the fewest other annotated things.
      const others = S.items.filter((o) => o !== e && o.r).map((o) => o.r);
      let best = null;
      for (const [sx0, up] of [[dir, true], [dir, false], [-dir, true], [-dir, false]]) {
        let x = cx + sx0 * (r.width / 2 + 70), y = up ? r.top - 58 : r.bottom + 58;
        x = Math.max(tagW / 2 + 8, Math.min(vw - tagW / 2 - 8, x));
        y = Math.max(tagH + 8, Math.min(vh - tagH - 8, y));
        const lb = { left: x - tagW / 2 - 6, right: x + tagW / 2 + 6, top: (y < r.top ? y - tagH : y) - 6, bottom: (y < r.top ? y : y + tagH) + 6 };
        let cost = 0;
        for (const o of [r, ...others]) cost += Math.max(0, Math.min(lb.right, o.right) - Math.max(lb.left, o.left)) * Math.max(0, Math.min(lb.bottom, o.bottom) - Math.max(lb.top, o.top));
        if (!best || cost < best.cost - 1) best = { x, y, cost };
      }
      const tx = best.x, ty = best.y;
      const above = ty < r.top;
      // The arrow ends on the element's edge, nearest the tail.
      const px = Math.max(r.left + 3, Math.min(r.right - 3, tx)), py = Math.max(r.top + 3, Math.min(r.bottom - 3, ty));
      const sx = tx, sy = above ? ty + 4 : ty - 4;
      const mx = (sx + px) / 2 + (py - sy) * 0.25 * dir, my = (sy + py) / 2 - Math.abs(px - sx) * 0.18;
      e.path.setAttribute("d", `M${sx.toFixed(1)},${sy.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${px.toFixed(1)},${py.toFixed(1)}`);
      const ang = Math.atan2(py - my, px - mx), L = 13, W = 7;
      const hx = px - Math.cos(ang) * L, hy = py - Math.sin(ang) * L;
      e.head.setAttribute("d", `M${px.toFixed(1)},${py.toFixed(1)} L${(hx - Math.sin(ang) * W).toFixed(1)},${(hy + Math.cos(ang) * W).toFixed(1)} L${(hx + Math.sin(ang) * W).toFixed(1)},${(hy - Math.cos(ang) * W).toFixed(1)}Z`);
      if (e.tag) place(e.tag, sx - tagW / 2, above ? ty - tagH : ty);
      return;
    }
    const pad = e.style === "highlight" ? 2 : 5;
    place(e.frame, r.left - pad, r.top - pad, r.width + pad * 2, r.height + pad * 2);
    if (e.badge) place(e.badge, r.left - pad, r.top - pad);
    if (e.tag) {
      let x = r.left - pad + (e.badge ? 20 : 0), y = r.top - pad - tagH - 8;
      if (y < 6) y = r.bottom + pad + 8;
      if (y + tagH > vh - 4) y = Math.max(6, r.top + 6);
      x = Math.max(6, Math.min(vw - tagW - 6, x));
      place(e.tag, x, y);
    }
  }

  // The dashed line from the element a card is about to the card itself.
  function positionLink() {
    const L = S.link;
    if (!L) return;
    if (!L.el?.isConnected) L.el = S.find(L.spec);
    const r = L.el?.getBoundingClientRect();
    if (!r || !L.to) { L.path.style.display = L.dot.style.display = "none"; return; }
    const g = L.to;
    const gx = g.x + g.w / 2 < r.left + r.width / 2 ? g.x + g.w : g.x;
    const gy = Math.max(g.y + 24, Math.min(g.y + g.h - 24, r.top + r.height / 2));
    const ex = gx > r.right ? r.right : r.left;
    const ey = Math.max(r.top, Math.min(r.bottom, gy));
    // No line when the card sits over the element (a narrow window) or right against it.
    if ((gx > r.left && gx < r.right) || Math.hypot(gx - ex, gy - ey) < 24) { L.path.style.display = L.dot.style.display = "none"; return; }
    L.path.style.display = L.dot.style.display = "";
    const mx = (ex + gx) / 2;
    L.path.setAttribute("d", `M${ex.toFixed(1)},${ey.toFixed(1)} C${mx.toFixed(1)},${ey.toFixed(1)} ${mx.toFixed(1)},${gy.toFixed(1)} ${gx.toFixed(1)},${gy.toFixed(1)}`);
    L.dot.setAttribute("cx", ex.toFixed(1)); L.dot.setAttribute("cy", ey.toFixed(1));
  }

  function frame() {
    S.raf = 0;
    if (!S.items.length && !S.link) return;
    for (const e of S.items) { // where everything is first (arrow labels keep clear of the others)
      if (!e.el?.isConnected) e.el = S.find(e.spec);
      const r = e.el ? e.el.getBoundingClientRect() : null;
      e.r = r && r.width + r.height > 0 ? r : null;
    }
    const all = S.items.map((e) => (e.r ? `${e.r.left|0},${e.r.top|0},${e.r.width|0},${e.r.height|0}` : "-")).join(";") + innerWidth + "x" + innerHeight;
    for (const e of S.items) {
      const key = (e.r ? `${e.r.left|0},${e.r.top|0},${e.r.width|0},${e.r.height|0},${innerWidth},${innerHeight}` : "none") + (e.style === "arrow" ? all : "");
      if (key !== e.key) { e.key = key; position(e, e.r); }
    }
    positionLink();
    S.raf = requestAnimationFrame(frame);
  }
  const run = () => { if (!S.raf) S.raf = requestAnimationFrame(frame); };

  /** Draws annotations. opts: { replace, accent, anchor (a target whose rect is returned) } → { found: [bool], anchor: rect|null } */
  S.draw = (items, opts = {}) => {
    if (opts.accent) S.accent = opts.accent;
    if (opts.replace) S.clear();
    layer();
    S.host.style.setProperty("--a", S.accent);
    let n = S.items.filter((e) => e.style === "number").length;
    const found = [];
    items.forEach((it, i) => {
      const e = make(it, i, it.style === "number" ? ++n : 0);
      found.push(!!e.el);
      S.items.push(e);
    });
    run();
    return { found, anchor: opts.anchor ? S.rect(opts.anchor) : null, boxes: S.items.map((e) => (e.el ? box(e.el.getBoundingClientRect()) : null)) };
  };
  /** Links the element spec to the card group at rect { x, y, w, h } (viewport px), or removes the link. */
  S.setLink = (spec, to) => {
    if (!spec || !to) { S.link?.path.remove(); S.link?.dot.remove(); S.link = null; return; }
    layer();
    if (!S.link || JSON.stringify(S.link.spec) !== JSON.stringify(spec)) {
      S.link?.path.remove(); S.link?.dot.remove();
      S.link = { spec, el: S.find(spec), path: svgEl("path", "link"), dot: svgEl("circle", "dot") };
      S.link.dot.setAttribute("r", "4");
    }
    S.link.to = to;
    run();
  };
  S.clear = () => {
    S.items = []; S.link = null;
    if (S.raf) cancelAnimationFrame(S.raf);
    S.raf = 0;
    S.host?.remove();
    S.host = null;
  };
  /** For tests: where each annotation's frame (or arrow tip) is, in viewport px. */
  S.boxes = () => S.items.map((e) => {
    const n = e.frame ?? e.tag;
    return n ? { style: e.style, label: e.label, rect: box(n.getBoundingClientRect()), el: e.el ? box(e.el.getBoundingClientRect()) : null } : null;
  });
  return true;
}
/* eslint-enable no-undef */

const OPEN = process.env.GP_TEST_OPEN_SHADOW === "1";
/** A per-launch secret: the page side's key messages carry it, so a page can't fake them. */
export const KEY_TOKEN = `__gpShow_${randomBytes(12).toString("hex")}`;
/** The script that sets the page side up (idempotent). */
export const INSTALL = `(${pageMain.toString()})(${OPEN}, ${JSON.stringify(KEY_TOKEN)});`;
/** A call into it, with JSON arguments. */
export const call = (fn, ...args) => `window.__gpShow ? window.__gpShow.${fn}(${args.map((a) => JSON.stringify(a ?? null)).join(", ")}) : null`;
