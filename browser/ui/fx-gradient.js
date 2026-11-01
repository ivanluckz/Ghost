// Turns a custom gradient (electron/wallpaper.js cleanGradient: { style, colors[2-4],
// angle, intensity, motion }) into CSS, the same way everywhere it's drawn: the
// new-tab page, its editor preview and swatches, and behind the window chrome.
//   window.gpGradient.css(g, { day }) → a background-image value
//   window.gpGradient.apply(el, g, { day }) → styles a .gp-wall element
(() => {
  const rgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  function css(g, { day = false } = {}) {
    if (!g?.colors?.length) return "";
    const cs = g.colors.map(rgb);
    const k = g.intensity ?? 0.85;
    // Night pulls the base toward black, Day toward white, so text on top stays readable.
    const shade = (c, t) => mix(c, day ? [250, 246, 247] : [4, 3, 6], t);
    const base = `linear-gradient(160deg, ${rgba(shade(cs[0], 0.78), 1)}, ${rgba(shade(cs[cs.length - 1], 0.86), 1)})`;
    const at = (i) => cs[i % cs.length];
    switch (g.style) {
      case "linear":
        return `linear-gradient(${rgba(day ? [255, 255, 255] : [0, 0, 0], (1 - k) * 0.75)}, ${rgba(day ? [255, 255, 255] : [0, 0, 0], (1 - k) * 0.75)}), ` +
          `linear-gradient(${g.angle ?? 135}deg, ${cs.map((c, i) => `${rgba(c, 1)} ${Math.round((i / (cs.length - 1)) * 100)}%`).join(", ")})`;
      case "radial":
        return `linear-gradient(${rgba(day ? [255, 255, 255] : [0, 0, 0], (1 - k) * 0.75)}, ${rgba(day ? [255, 255, 255] : [0, 0, 0], (1 - k) * 0.75)}), ` +
          `radial-gradient(circle at 50% 38%, ${cs.map((c, i) => `${rgba(c, 1)} ${Math.round((i / (cs.length - 1)) * 85)}%`).join(", ")})`;
      case "mesh":
        // Four soft corners blending into each other.
        return [[0, 0], [100, 0], [100, 100], [0, 100]]
          .map(([x, y], i) => `radial-gradient(75% 75% at ${x}% ${y}%, ${rgba(at(i), k)}, ${rgba(at(i), 0)} 70%)`).join(", ") + `, ${base}`;
      default: // aurora: glowing blobs over a dark (or light) base
        return [[20, 22, 58], [82, 14, 52], [72, 88, 60], [14, 86, 50]]
          .map(([x, y, r], i) => `radial-gradient(${r}% ${r + 6}% at ${x}% ${y}%, ${rgba(at(i), k)}, ${rgba(at(i), 0)} 72%)`).join(", ") + `, ${base}`;
    }
  }

  function apply(el, g, opts) {
    el.dataset.wp = "custom";
    el.dataset.motion = g?.motion === false ? "off" : "on";
    el.style.backgroundImage = css(g, opts);
  }

  window.gpGradient = { css, apply };
})();
