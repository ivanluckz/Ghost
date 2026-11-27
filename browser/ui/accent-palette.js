// Turns one free colour into the full set of accent tokens fx-accent.css's
// .accent-custom block reads (--gpa-* for Night, --gpa-day-* for Day), so a colour
// taken from the wallpaper reskins the UI like the named accents do.
// Shared by the main process (electron/accent-from-wallpaper.js imports it for its
// side effect) and the new-tab page (a classic <script>), so it has no import/export:
//   globalThis.gpAccentPalette(hex) → { hex, vars, pointer, night, day }
(() => {
  // ---------- sRGB <-> OKLab / OKLCH ----------
  const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const gam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
  const hexToRgb = (hex) => { const n = parseInt(hex.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const rgbToHex = (rgb) => `#${rgb.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;

  function rgbToOklab([r, g, b]) {
    const [R, G, B] = [r, g, b].map((v) => lin(v / 255));
    const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
    const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
    const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
    return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
  }
  // Linear (unclamped) sRGB, so callers can tell when a colour is out of gamut.
  function oklabToLinear([L, a, b]) {
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
  }
  const oklabToRgb = (lab) => oklabToLinear(lab).map((v) => gam(Math.min(1, Math.max(0, v))) * 255);
  function toOklch(rgb) {
    const [L, a, b] = rgbToOklab(rgb);
    return { L, C: Math.hypot(a, b), h: ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360 };
  }
  // OKLCH to hex, lowering chroma until it fits sRGB (keeps lightness and hue).
  function oklch(L, C, h) {
    const rad = (h * Math.PI) / 180;
    let c = Math.max(0, C);
    for (let i = 0; i < 24; i++) {
      const lab = [L, c * Math.cos(rad), c * Math.sin(rad)];
      if (oklabToLinear(lab).every((v) => v >= -0.0005 && v <= 1.0005)) return rgbToHex(oklabToRgb(lab));
      c *= 0.9;
    }
    return rgbToHex(oklabToRgb([L, 0, 0]));
  }

  // ---------- WCAG contrast ----------
  const luminance = (hex) => { const [r, g, b] = hexToRgb(hex).map((v) => lin(v / 255)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  function contrast(a, b) {
    const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
    return (x + 0.05) / (y + 0.05);
  }
  // color-mix(in oklab, a, b t)
  const mixOklab = (a, b, t) => {
    const A = rgbToOklab(hexToRgb(a)), B = rgbToOklab(hexToRgb(b));
    return rgbToHex(oklabToRgb(A.map((v, i) => v + (B[i] - v) * t)));
  };
  const mixSrgb = (a, b, t) => { const A = hexToRgb(a), B = hexToRgb(b); return rgbToHex(A.map((v, i) => v + (B[i] - v) * t)); };

  // Where text sits on a filled accent: the kit's --gp-accent-fill runs from the accent
  // (lightened 16%) through the accent darkened 12% at 48% down to --gp-accent-2. Labels
  // sit in the middle band, so check the accent itself, the 48% stop, and partway on.
  function fillBand(accent, accent2) {
    const mid = mixOklab(accent, "#000000", 0.12);
    return [accent, mid, mixSrgb(mid, accent2, 0.42)];
  }
  const minContrast = (ink, colours) => Math.min(...colours.map((c) => contrast(ink, c)));

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const spin = (h, d) => (h + d + 360) % 360;

  // One theme's tokens. L/C/h describe the accent; the rest follow from it with the
  // same relationships as the hand-tuned accents in fx-accent.css.
  function themeTokens(day, h, C) {
    const start = day ? 0.56 : 0.68;
    const darkInk = oklch(0.2, Math.min(C, 0.05), h);
    const pair = (L) => {
      const accent = oklch(L, C, h);
      return { L, accent, accent2: oklch(clamp(L - (day ? 0.13 : 0.16), 0.3, 0.7), C * 0.95, spin(h, -4)) };
    };
    // Text on the fill is white or a dark tinted ink. Walk the accent's lightness
    // down (white ink) and up (dark ink) until the ink reaches 4.5:1 across the band
    // where labels sit, then keep whichever stays the more colourful: reds and blues
    // usually darken a little, yellows, greens and cyans lighten.
    // Scored by the chroma that survives the sRGB gamut, less a little for drifting
    // from the theme's usual lightness (yellows only get vivid when they're light).
    const score = (p) => toOklch(hexToRgb(p.accent)).C - Math.abs(p.L - start) * 0.25;
    const search = (ink, lo, hi) => {
      let best = null;
      for (let L = lo; L <= hi + 1e-9; L += 0.01) {
        const p = pair(L);
        if (minContrast(ink, fillBand(p.accent, p.accent2)) < 4.5) continue;
        if (!best || score(p) > score(best)) best = { ...p, ink };
      }
      return best;
    };
    const options = [search("#ffffff", day ? 0.3 : 0.48, start), search(darkInk, start, day ? 0.9 : 0.88)].filter(Boolean);
    const best = options.sort((p, q) => score(q) - score(p))[0] ?? { ...pair(day ? 0.4 : 0.85), ink: day ? "#ffffff" : darkInk };
    const { L, accent, accent2, ink } = best;
    // Accent as text on the theme's own background (links, kickers, focus rings).
    const bgs = day ? ["#f3eef0", "#ffffff", "#ece5e8"] : ["#050505", "#141416", "#1f1d21"];
    let inkL = day ? Math.min(L, 0.5) : Math.max(L, 0.74);
    let accentInk = oklch(inkL, C, h);
    for (let i = 0; i < 30 && minContrast(accentInk, bgs) < 4.5; i++) accentInk = oklch((inkL += day ? -0.015 : 0.015), C, h);
    const focus = day ? accentInk : oklch(Math.max(inkL, 0.8), C * 0.85, h);

    const t = {
      accent, "accent-2": accent2, ember: oklch(L + (day ? 0.05 : 0.04), C, spin(h, 22)), "accent-ink": accentInk, focus,
      "fr-dim": oklch(day ? 0.22 : 0.14, Math.min(C, 0.06), h), hot: oklch(0.93, Math.min(C, 0.06), spin(h, 10)),
      "text-on-accent": ink,
      "au-1": day ? oklch(0.86, Math.min(C, 0.09), h) : oklch(0.45, C * 0.9, spin(h, -4)),
      "au-2": day ? oklch(0.8, Math.min(C, 0.12), h) : accent,
      "au-3": day ? oklch(0.88, Math.min(C, 0.08), spin(h, 25)) : oklch(0.72, C * 0.9, spin(h, 28)),
      "au-4": day ? oklch(0.92, Math.min(C, 0.02), h) : oklch(0.2, Math.min(C, 0.08), h),
      "mk-1": oklch(0.84, C * 0.6, spin(h, 18)), "mk-2": oklch(0.68, C, h), "mk-3": oklch(0.42, C * 0.9, h),
      "mk-4": day ? oklch(0.32, C * 0.8, h) : oklch(0.18, Math.min(C, 0.06), h),
    };
    return t;
  }

  function gpAccentPalette(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(hex ?? "")) return null;
    const { C, h } = toOklch(hexToRgb(hex.toLowerCase()));
    if (C < 0.035) return null; // grey: no hue to build an accent from
    // An accent has to read as a colour: grey-ish sources get a floor of chroma,
    // neon ones are held back so glows don't clip.
    const c = clamp(C, 0.1, 0.24);
    const night = themeTokens(false, h, c);
    const day = themeTokens(true, h, Math.min(c, 0.2));
    const vars = {};
    for (const [k, v] of Object.entries(night)) vars[`--gpa-${k}`] = v;
    for (const [k, v] of Object.entries(day)) vars[`--gpa-day-${k}`] = v;
    // The in-page agent cursor (src/overlay.js) is drawn on any site, Night colours.
    const pointer = { a: night.accent, b: night["accent-2"], e: night.ember, ink: night["accent-ink"] };
    return { hex: hex.toLowerCase(), vars, pointer, night, day };
  }

  // Black and white, for grey sources (a Graphite gradient, ui/gradient-theme.js accentFor): near-white
  // fills with black ink on Night, near-black fills with white ink on Day, and neutral glows and
  // markers. gpAccentPalette(grey) itself stays null, so a grey wallpaper keeps the chosen accent.
  function mono() {
    const g = (L) => oklch(L, 0, 0);
    const night = { ...themeTokens(false, 0, 0),
      accent: g(0.95), "accent-2": g(0.8), ember: g(0.99), "accent-ink": g(0.92), focus: g(0.95), hot: g(0.99),
      "text-on-accent": g(0.16), "fr-dim": g(0.14), "au-1": g(0.42), "au-2": g(0.72), "au-3": g(0.58), "au-4": g(0.2) };
    const day = { ...themeTokens(true, 0, 0),
      accent: g(0.22), "accent-2": g(0.36), ember: g(0.3), "accent-ink": g(0.24), focus: g(0.24), hot: g(0.96),
      "text-on-accent": "#ffffff", "fr-dim": g(0.3), "au-1": g(0.86), "au-2": g(0.78), "au-3": g(0.9), "au-4": g(0.93) };
    const vars = {};
    for (const [k, v] of Object.entries(night)) vars[`--gpa-${k}`] = v;
    for (const [k, v] of Object.entries(day)) vars[`--gpa-day-${k}`] = v;
    const pointer = { a: night.accent, b: night["accent-2"], e: night.ember, ink: night["accent-ink"] };
    return { hex: night.accent, vars, pointer, night, day };
  }

  Object.assign(gpAccentPalette, { mono, contrast, fillBand, toOklch, oklch, hexToRgb, rgbToHex, rgbToOklab });
  globalThis.gpAccentPalette = gpAccentPalette;
})();
