// The whole-screen annotation layer (electron/screen-overlay.js). Items arrive already in this
// window's CSS px: { style: "box" | "highlight" | "arrow" | "number" | "point", label, x, y, w, h }.
(() => {
  const NS = "http://www.w3.org/2000/svg";
  const root = document.getElementById("root"), svg = document.getElementById("svg");
  const div = (cls, text) => { const d = document.createElement("div"); d.className = `f ${cls}`; if (text) d.textContent = text; root.append(d); return d; };
  const place = (d, x, y, w, h) => { d.style.left = `${x}px`; d.style.top = `${y}px`; if (w != null) { d.style.width = `${w}px`; d.style.height = `${h}px`; } };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  let n = 0;

  function tagNear(label, r, delay) {
    if (!label) return;
    const t = div("tag", label);
    t.style.animationDelay = delay;
    const tw = t.offsetWidth || 90, th = t.offsetHeight || 26, W = innerWidth, H = innerHeight;
    let x = r.x, y = r.y - th - 10;
    if (y < 6) y = r.y + r.h + 10;
    if (y + th > H - 6) y = Math.max(6, r.y + 6);
    place(t, clamp(x, 6, W - tw - 6), y);
  }

  function draw(it, i) {
    const delay = `${(i * 0.09).toFixed(2)}s`;
    const r = { x: +it.x || 0, y: +it.y || 0, w: Math.max(0, +it.w || 0), h: Math.max(0, +it.h || 0) };
    const style = it.style;
    if (style === "point" || (!r.w && !r.h && style !== "arrow")) {
      const d = div("dot"); d.style.animationDelay = delay; place(d, r.x, r.y);
      return tagNear(it.label, { x: r.x + 14, y: r.y - 4, w: 0, h: 8 }, delay);
    }
    if (style === "arrow") {
      const W = innerWidth;
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2, dir = cx > W / 2 ? -1 : 1;
      const tx = clamp(cx + dir * (r.w / 2 + 90), 40, W - 40), ty = r.y > 110 ? r.y - 70 : r.y + r.h + 70;
      const px = clamp(tx, r.x + 3, r.x + Math.max(3, r.w - 3)), py = clamp(ty, r.y + 3, r.y + Math.max(3, r.h - 3));
      const mx = (tx + px) / 2 + (py - ty) * 0.25 * dir, my = (ty + py) / 2 - Math.abs(px - tx) * 0.18;
      const p = document.createElementNS(NS, "path"); p.setAttribute("class", "arrow"); p.style.animationDelay = delay;
      p.setAttribute("d", `M${tx},${ty} Q${mx},${my} ${px},${py}`); svg.append(p);
      const a = Math.atan2(py - my, px - mx), L = 13, Wd = 7, hx = px - Math.cos(a) * L, hy = py - Math.sin(a) * L;
      const h = document.createElementNS(NS, "path"); h.setAttribute("class", "head");
      h.setAttribute("d", `M${px},${py} L${hx - Math.sin(a) * Wd},${hy + Math.cos(a) * Wd} L${hx + Math.sin(a) * Wd},${hy - Math.cos(a) * Wd}Z`); svg.append(h);
      return tagNear(it.label, { x: tx - 40, y: ty < r.y ? ty - 4 : ty + 4, w: 0, h: 0 }, delay);
    }
    const pad = style === "highlight" ? 2 : 5;
    const fr = div(style === "highlight" ? "hl" : style === "number" ? "ring" : "box");
    fr.style.animationDelay = delay;
    place(fr, r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2);
    if (style === "number") { const b = div("badge", String(++n)); b.style.animationDelay = delay; place(b, r.x - pad, r.y - pad); }
    tagNear(it.label, { x: r.x - pad + (style === "number" ? 20 : 0), y: r.y - pad, w: r.w, h: r.h + pad * 2 }, delay);
  }

  function clear() { root.replaceChildren(); svg.replaceChildren(); n = 0; }
  window.screenLayer.on("screen-layer:clear", clear);
  window.screenLayer.on("screen-layer:draw", ({ items = [], replace = true, accent } = {}) => {
    if (replace) clear();
    if (accent && /^#[0-9a-f]{3,8}$/i.test(accent)) document.body.style.setProperty("--a", accent);
    items.slice(0, 16).forEach(draw);
  });
  window.screenLayer.send("screen-layer:ready");
})();
