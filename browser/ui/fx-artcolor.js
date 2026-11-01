// Island colours from the album art: samples the artwork on a tiny canvas and sets
// --isl-c1..3 on #island (its glow, progress line and equaliser; fx-island.css). Without
// art, or with grey art, the island keeps the accent colours. Remote artwork comes from
// main as a data: URL ("island:art"), since a cross-origin image would taint the canvas.
(() => {
  const ipc = window.api;
  const island = document.getElementById("island");
  if (!island) return;
  const SIZE = 36;
  let key = "";
  let hues = null; // [{ h, s, l }] straight from the art, adjusted per theme on apply

  const toHsl = (r, g, b) => {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
    if (!d) return { h: 0, s: 0, l };
    const s = d / (1 - Math.abs(2 * l - 1));
    const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: (h * 60 + 360) % 360, s, l };
  };

  async function sample(src) {
    const img = new Image();
    img.src = src;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = SIZE;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, SIZE, SIZE);
    const px = g.getImageData(0, 0, SIZE, SIZE).data;
    // Hue buckets weighted by how vivid each pixel is; greys, blacks and whites don't vote.
    const bins = Array.from({ length: 18 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    let total = 0;
    for (let i = 0; i < px.length; i += 4) {
      if (px[i + 3] < 128) continue;
      total++;
      const { h, s, l } = toHsl(px[i], px[i + 1], px[i + 2]);
      if (s < 0.2 || l < 0.1 || l > 0.92) continue;
      const w = s * (1 - Math.abs(l - 0.5));
      const bin = bins[Math.floor(h / 20) % 18];
      bin.w += w; bin.r += px[i] * w; bin.g += px[i + 1] * w; bin.b += px[i + 2] * w;
    }
    const vivid = bins.reduce((a, b) => a + b.w, 0);
    if (!total || vivid < total * 0.03) return null;
    const picked = [];
    for (const bin of [...bins].sort((a, b) => b.w - a.w)) {
      if (picked.length === 3 || bin.w < vivid * 0.06) break;
      const c2 = toHsl(bin.r / bin.w, bin.g / bin.w, bin.b / bin.w);
      // Distinct colours only: neighbours on the wheel read as one.
      if (picked.every((p) => Math.min(Math.abs(p.h - c2.h), 360 - Math.abs(p.h - c2.h)) >= 30)) picked.push(c2);
    }
    if (!picked.length) return null;
    while (picked.length < 3) {
      const b = picked[0];
      picked.push({ ...b, h: (b.h + (picked.length === 1 ? 28 : 332)) % 360 });
    }
    return picked;
  }

  // Bright and saturated enough to glow on the Night glass, deep enough to read on Day's.
  function apply() {
    if (!hues) {
      for (const n of [1, 2, 3]) island.style.removeProperty(`--isl-c${n}`);
      island.classList.remove("has-art-colors");
      return;
    }
    const day = document.body.classList.contains("theme-day");
    hues.forEach(({ h, s, l }, i) => {
      const S = Math.min(0.92, Math.max(0.5, s)) * 100;
      const L = (day ? Math.min(0.5, Math.max(0.36, l)) : Math.min(0.7, Math.max(0.56, l))) * 100;
      island.style.setProperty(`--isl-c${i + 1}`, `hsl(${h.toFixed(0)} ${S.toFixed(0)}% ${L.toFixed(0)}%)`);
    });
    island.classList.add("has-art-colors");
  }

  ipc.on("media:state", async (s) => {
    const url = s ? s.artwork || s.favicon || "" : "";
    if (url === key) return;
    key = url;
    let colours = null;
    if (url) {
      try {
        const data = url.startsWith("data:image/") ? url : await ipc.invoke("island:art", { url, tabId: s.tabId });
        if (data && key === url) colours = await sample(data);
      } catch {}
    }
    if (key !== url) return;
    hues = colours;
    apply();
  });
  new MutationObserver(apply).observe(document.body, { attributes: true, attributeFilter: ["class"] });
})();
