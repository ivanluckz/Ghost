// Browser colours: the gradient behind the whole browser (the aurora, glass, lines and text)
// as the user edits it on ghost://appearance, and "Match the current tab".
// A gradient is { stops: 2–4 hex colours, glow first and the background last, angle, glow }.
// Night and Day each have their own; the defaults are today's red→black and red→white, and a
// default gradient gives no tokens at all, so nothing changes until the user edits it.
//
// Shared like ui/accent-palette.js (load that first): the main process imports this file for its
// side effect (electron/browser-colours.js), the new-tab page loads it as a classic <script>, and
// test/gradient.js tests it. So no import/export:
//   globalThis.gpGradientTheme.look(settings.gradient, { colour, strength, scope }) → { cls, vars, accent }
// The tokens land on the .gp element as --gpg-* (Night) / --gpg-day-* (Day) for the user's own
// gradient and --gpf-* / --gpf-day-* for the tab-tinted one; ui/fx-accent.css maps them onto the
// kit's --gp-* tokens (the "Browser colours" section at its end).
(() => {
  const P = globalThis.gpAccentPalette;
  if (!P) throw new Error("gradient-theme.js needs accent-palette.js first");
  const { contrast, toOklch, oklch, hexToRgb, rgbToHex, rgbToOklab } = P;
  const HEX = /^#[0-9a-f]{6}$/i;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const spin = (h, d) => (h + d + 360) % 360;
  const num = (v, lo, hi, d) => (Number.isFinite(+v) ? clamp(+v, lo, hi) : d);

  // ---------- OKLab helpers ----------
  const lab = (hex) => rgbToOklab(hexToRgb(hex));
  // OKLab → hex through OKLCH (gamut-fitted by accent-palette's oklch()).
  const fromLab = ([L, a, b]) => oklch(clamp(L, 0, 1), Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360);
  const mix = (x, y, t) => { const A = lab(x), B = lab(y); return fromLab(A.map((v, i) => v + (B[i] - v) * t)); };
  const lch = (hex) => toOklch(hexToRgb(hex));
  // A light background (dark ink reads better on it than white), whatever the theme is called.
  const isLight = (hex) => contrast("#000000", hex) > contrast("#ffffff", hex);
  const rgba = (hex, a) => { const [r, g, b] = hexToRgb(hex); return `rgba(${r}, ${g}, ${b}, ${+a.toFixed(3)})`; };
  // Straight sRGB compositing, for the contrast checks (what the eye actually gets behind text).
  const over = (top, a, under) => rgbToHex(hexToRgb(top).map((v, i) => v * a + hexToRgb(under)[i] * (1 - a)));
  const screen = (top, a, under) => rgbToHex(hexToRgb(top).map((v, i) => 255 - (255 - v * a) * (1 - hexToRgb(under)[i] / 255)));

  // ---------- Defaults: today's look (ui/ghost-prime.css) ----------
  const DEFAULTS = {
    night: { stops: ["#ff1a3c", "#ff4d2e", "#c0001a", "#050505"], angle: 160, glow: 1 },
    day: { stops: ["#ff8a9c", "#ffc4ab", "#ffb3bf", "#f4eff0"], angle: 160, glow: 1 },
  };
  // The kit's own token values: what a default gradient means, exactly (used where a part of
  // the window must show the user's gradient while the rest follows the tab).
  const KIT = {
    night: {
      void: "#050505", "bg-0": "#070708", "bg-1": "#0a0a0c", "bg-2": "#0d0d0f", "bg-3": "#16141a",
      "glass-1": "rgba(22, 10, 13, 0.44)", "glass-2": "rgba(26, 11, 15, 0.58)", "glass-3": "rgba(34, 13, 18, 0.66)", "glass-4": "rgba(30, 12, 16, 0.84)", "glass-solid": "#170b0e",
      hover: "rgba(255, 226, 231, 0.065)", press: "rgba(255, 226, 231, 0.11)",
      "text-1": "#f6f0f1", "text-2": "#c4b8bb", "text-3": "#918689",
      "line-1": "rgba(255, 228, 233, 0.08)", "line-2": "rgba(255, 228, 233, 0.14)", "line-3": "rgba(255, 228, 233, 0.24)",
      "au-base": "#050505", "au-1": "#c0001a", "au-2": "#ff1a3c", "au-3": "#ff4d2e", "au-4": "#4a0012", "au-op": "0.95", "au-blend": "screen",
      "au-wash": "#050505", "au-angle": "160deg", shade: "#000000", smoke: "#050505",
      rim: "linear-gradient(145deg, rgba(255,150,168,.42) 0%, rgba(255,255,255,.07) 26%, rgba(255,255,255,0) 50%, rgba(120,214,255,.11) 80%, rgba(255,92,60,.28) 100%)",
    },
    day: {
      void: "#f3eef0", "bg-0": "#f6f2f3", "bg-1": "#faf8f8", "bg-2": "#ffffff", "bg-3": "#ebe4e6",
      "glass-1": "rgba(255, 255, 255, 0.46)", "glass-2": "rgba(255, 251, 252, 0.58)", "glass-3": "rgba(255, 255, 255, 0.7)", "glass-4": "rgba(255, 253, 253, 0.88)", "glass-solid": "#fbf8f8",
      hover: "rgba(70, 0, 16, 0.05)", press: "rgba(70, 0, 16, 0.09)",
      "text-1": "#1b0b0f", "text-2": "#4d3c41", "text-3": "#716267",
      "line-1": "rgba(60, 0, 14, 0.08)", "line-2": "rgba(60, 0, 14, 0.13)", "line-3": "rgba(60, 0, 14, 0.22)",
      "au-base": "#f4eff0", "au-1": "#ffb3bf", "au-2": "#ff8a9c", "au-3": "#ffc4ab", "au-4": "#ead6dc", "au-op": "0.78", "au-blend": "normal",
      "au-wash": "#f4eff0", "au-angle": "160deg", shade: "#460a18", smoke: "#f8f4f5",
      rim: "linear-gradient(145deg, rgba(255,255,255,.98) 0%, rgba(255,255,255,.35) 28%, rgba(255,255,255,0) 52%, rgba(110,190,255,.16) 80%, rgba(255,60,90,.26) 100%)",
    },
  };
  const TOKENS = Object.keys(KIT.night);

  const PRESETS = [
    { id: "ghost", name: "Ghost (default)", night: DEFAULTS.night, day: DEFAULTS.day },
    { id: "ocean", name: "Ocean", night: { stops: ["#18c8ff", "#3df0e0", "#005f9e", "#02080f"] }, day: { stops: ["#8fd8f0", "#b9f3ea", "#a8e6f5", "#eef5f7"] } },
    { id: "violet", name: "Violet dusk", night: { stops: ["#9b5cff", "#ff5fa2", "#5a1fd1", "#07040f"] }, day: { stops: ["#bfa2ff", "#ffc2da", "#d7c4ff", "#f3f0f8"] } },
    { id: "ember", name: "Ember", night: { stops: ["#ffb020", "#ff7a1a", "#b35a00", "#080502"] }, day: { stops: ["#ffc670", "#ffe0b0", "#ffd9a0", "#f7f1e8"] } },
    { id: "forest", name: "Forest", night: { stops: ["#2ee6a6", "#9af07a", "#067a55", "#030a07"] }, day: { stops: ["#93e0c2", "#d2f2b8", "#b4ecd6", "#eef5f1"] } },
    { id: "sunset", name: "Sunset", night: { stops: ["#ff5f6d", "#ffc371", "#c2185b", "#0a0406"] }, day: { stops: ["#ff9fae", "#ffd9a8", "#ffc2cf", "#f8f0ef"] } },
    // Black and white: pure greys (no tint), a silver glow over black / graphite shade over white. Grey glows
    // give the black-and-white accent (accentFor), so buttons, the ghost and the icons go monochrome too.
    { id: "mono", name: "Graphite", night: { stops: ["#f0f0f0", "#a6a6a6", "#4a4a4a", "#030303"] }, day: { stops: ["#8f8f8f", "#cfcfcf", "#b3b3b3", "#f8f8f8"] } },
  ].map((p) => ({ ...p, night: { angle: 160, glow: 1, ...p.night }, day: { angle: 160, glow: 1, ...p.day } }));

  // ---------- Settings ----------
  /** One theme's gradient, cleaned: 2–4 hex stops, angle 0–360, glow 0–1.5 (1 = today's strength). */
  function cleanSpec(g, theme = "night") {
    const d = DEFAULTS[theme === "day" ? "day" : "night"];
    const stops = (Array.isArray(g?.stops) ? g.stops : []).filter((c) => HEX.test(c ?? "")).slice(0, 4).map((c) => c.toLowerCase());
    return { stops: stops.length >= 2 ? stops : [...d.stops], angle: Math.round(num(g?.angle, 0, 360, d.angle)), glow: Math.round(num(g?.glow, 0, 1.5, d.glow) * 100) / 100 };
  }
  const isDefault = (g, theme = "night") => {
    const a = cleanSpec(g, theme), d = DEFAULTS[theme === "day" ? "day" : "night"];
    return a.angle === d.angle && a.glow === d.glow && a.stops.join() === d.stops.join();
  };
  const SCOPES = ["chrome", "sidebar", "everything"];
  const site = (h) => String(h ?? "").toLowerCase().replace(/^www\./, "").replace(/[^a-z0-9.:-]/g, "").slice(0, 120);
  /** settings.gradient, cleaned (missing → defaults, which reproduce today's look). */
  function cleanSettings(s) {
    const f = s?.follow ?? {};
    const sites = {};
    for (const [h, v] of Object.entries(f.sites ?? {}).slice(0, 300)) {
      const k = site(h);
      if (k && (v === "mine" || HEX.test(v ?? ""))) sites[k] = v === "mine" ? v : v.toLowerCase();
    }
    return {
      night: cleanSpec(s?.night, "night"), day: cleanSpec(s?.day, "day"),
      accent: s?.accent === "keep" ? "keep" : "follow", // the accent follows a custom gradient, or keeps the chosen one
      saved: (Array.isArray(s?.saved) ? s.saved : []).slice(0, 40).map((x, i) => ({
        id: /^[a-z0-9-]{1,40}$/.test(x?.id ?? "") ? x.id : `g${i}-${Math.random().toString(36).slice(2, 8)}`,
        name: String(x?.name ?? "").replace(/[\p{C}<>]/gu, "").trim().slice(0, 30) || "My colours",
        night: cleanSpec(x?.night, "night"), day: cleanSpec(x?.day, "day"),
      })),
      follow: {
        on: !!f.on,
        strength: Math.round(num(f.strength, 0.1, 1, 0.6) * 100) / 100, // subtle tint 0.1 … full 1
        scope: SCOPES.includes(f.scope) ? f.scope : "sidebar", // chrome | sidebar (chrome + sidebar) | everything
        ignoreNeutral: f.ignoreNeutral !== false, // very dark, very light and grey pages keep my gradient
        readable: f.readable !== false, // keep text readable (contrast checks); off = the page's colours as they are
        sites, // host → "mine" (always my gradient) | "#hex" (pin a colour)
      },
    };
  }

  // ---------- Page colours ----------
  /** "ok" for a colour worth following; "dark", "light" or "grey" for one to ignore. */
  function classify(hex) {
    if (!HEX.test(hex ?? "")) return "none";
    const { L, C } = lch(hex);
    if (L < 0.2) return "dark";
    if (L > 0.94 && C < 0.08) return "light";
    if (C < 0.045) return "grey";
    return "ok";
  }
  /** Any CSS colour string a page gives (theme-color) → #rrggbb, or null. Handles #rgb, #rrggbb(aa), rgb(a)(). */
  function parseColour(s) {
    s = String(s ?? "").trim().toLowerCase();
    let m = /^#([0-9a-f]{3,4})$/.exec(s);
    if (m) return `#${[...m[1].slice(0, 3)].map((c) => c + c).join("")}`;
    m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(s);
    if (m) return `#${m[1]}`;
    m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(s);
    if (m) return rgbToHex([+m[1], +m[2], +m[3]]);
    return null;
  }
  /** The gradient a page colour makes, for one theme: the colour glowing over a deep (Night) or pale (Day) base of its hue. */
  function fromColour(hex, theme = "night") {
    const { C, h } = lch(hex);
    const c = C < 0.045 ? C : clamp(C, 0.08, 0.22);
    const stops = theme === "day"
      ? [oklch(0.8, Math.min(c, 0.13), h), oklch(0.88, Math.min(c, 0.08), spin(h, 25)), oklch(0.86, Math.min(c, 0.09), h), oklch(0.955, Math.min(c * 0.12, 0.018), h)]
      : [oklch(0.64, c, h), oklch(0.7, c * 0.9, spin(h, 26)), oklch(0.42, c * 0.95, spin(h, -4)), oklch(0.13, Math.min(c * 0.25, 0.035), h)];
    return { stops, angle: 160, glow: 1 };
  }

  // ---------- Gradient → tokens ----------
  /** The four colours the aurora uses, [main glow, second glow, deep glow, background], filling in missing ones. */
  function canonical(spec, theme = "night") {
    const g = cleanSpec(spec, theme);
    const base = g.stops.at(-1);
    const glows = g.stops.slice(0, -1);
    const g0 = glows[0];
    const { L, C, h } = lch(g0);
    const light = isLight(base);
    const second = glows[1] ?? oklch(clamp(L + 0.04, 0, 0.95), C * 0.9, spin(h, 24));
    const deep = glows[2] ?? (light ? oklch(clamp(L + 0.05, 0, 0.92), C * 0.8, h) : oklch(clamp(L - 0.14, 0.2, 1), C * 0.95, spin(h, -4)));
    return [g0, second, deep, base];
  }
  /** Mixes two gradients stop by stop (t = 0 → a, 1 → b), in OKLab. */
  function mixSpec(a, b, t, theme = "night") {
    const A = canonical(a, theme), B = canonical(b, theme);
    const sa = cleanSpec(a, theme), sb = cleanSpec(b, theme);
    return { stops: A.map((c, i) => mix(c, B[i], t)), angle: Math.round(sa.angle + (sb.angle - sa.angle) * t), glow: Math.round((sa.glow + (sb.glow - sa.glow) * t) * 100) / 100 };
  }

  /** Light or dark ink, whichever reads better on bg (the WCAG contrast ratio decides). */
  function inkFor(bg, light = "#ffffff", dark = "#111111") {
    return contrast(light, bg) >= contrast(dark, bg) ? light : dark;
  }
  /** Moves an ink's lightness away from the surfaces until it reaches `target` contrast on all of them (or the end of the range). */
  function readable(ink, surfaces, target, up) {
    let { L, C, h } = lch(ink);
    let out = ink;
    for (let i = 0; i < 60 && Math.min(...surfaces.map((s) => contrast(out, s))) < target; i++) {
      L = clamp(L + (up ? 0.012 : -0.012), 0, 1);
      out = oklch(L, C, h);
      if (L === 0 || L === 1) break;
    }
    return out;
  }

  /**
   * One theme's tokens for a gradient: { "au-base", "au-1".., "glass-1".., "text-1".., ... } (names without
   * the --gp- prefix). A default gradient gives the kit's own values. readable: false skips the contrast fixes.
   */
  function tokens(spec, theme = "night", { readable: fix = true } = {}) {
    const t = theme === "day" ? "day" : "night";
    if (isDefault(spec, t)) return { ...KIT[t] };
    const g = cleanSpec(spec, t);
    const [g0, g1, g2, base] = canonical(g, t);
    const B = lch(base), G = lch(g0);
    const light = isLight(base); // the surface decides the ink, whatever the theme is called
    // Neutrals take the background's hue when it has one, else a faint tint of the main glow.
    const hn = B.C >= 0.02 ? B.h : G.h;
    const cn = B.C >= 0.02 ? Math.min(B.C, 0.04) : Math.min(G.C * 0.12, 0.03);
    const n = (L, k = 1) => oklch(clamp(L, 0, 1), cn * k, hn);
    let op = clamp((light ? 0.78 : 0.95) * Math.min(g.glow, 1.2), 0, 1);
    const out = {
      "au-base": base, "au-1": g2, "au-2": g0, "au-3": g1, "au-4": mix(g2, base, light ? 0.7 : 0.65),
      "au-blend": light ? "normal" : "screen", "au-wash": mix(base, g0, clamp((light ? 0.3 : 0.2) * g.glow, 0, 0.5)), "au-angle": `${g.angle}deg`,
      smoke: light ? n(Math.min(B.L + 0.02, 0.99), 0.3) : base,
      rim: light
        ? `linear-gradient(145deg, rgba(255,255,255,.98) 0%, rgba(255,255,255,.35) 28%, rgba(255,255,255,0) 52%, ${rgba(g1, 0.16)} 80%, ${rgba(g0, 0.26)} 100%)`
        : `linear-gradient(145deg, ${rgba(mix(g0, "#ffffff", 0.5), 0.42)} 0%, rgba(255,255,255,.07) 26%, rgba(255,255,255,0) 50%, ${rgba(g1, 0.11)} 80%, ${rgba(g1, 0.28)} 100%)`,
    };
    let glass, glassA, ink, dim, faint, tint;
    if (light) {
      Object.assign(out, { void: n(B.L - 0.01, 0.6), "bg-0": n(B.L, 0.5), "bg-1": n(Math.min(B.L + 0.02, 0.99), 0.3), "bg-2": n(Math.min(B.L + 0.04, 0.995), 0.15), "bg-3": n(B.L - 0.035, 0.6) });
      glass = n(Math.min(B.L + 0.045, 0.995), 0.3); glassA = [0.46, 0.58, 0.7, 0.88];
      ink = n(0.2, 1.2); dim = n(0.38, 1); faint = n(0.5, 0.8); tint = n(0.25, 2);
      out.shade = tint;
      out.hover = rgba(tint, 0.05); out.press = rgba(tint, 0.09);
      ["0.08", "0.13", "0.22"].forEach((a, i) => (out[`line-${i + 1}`] = rgba(tint, +a)));
    } else {
      Object.assign(out, { void: base, "bg-0": n(B.L + 0.01, 0.4), "bg-1": n(B.L + 0.025, 0.4), "bg-2": n(B.L + 0.04, 0.4), "bg-3": n(B.L + 0.08, 0.6) });
      const gl = clamp(B.L + 0.055, 0.16, 0.5);
      glass = n(gl, 1.1); glassA = [0.44, 0.58, 0.66, 0.84];
      ink = n(0.96, 0.25); dim = n(0.8, 0.5); faint = n(0.64, 0.5); tint = n(0.93, 0.6);
      out.shade = "#000000";
      out.hover = rgba(tint, 0.065); out.press = rgba(tint, 0.11);
      ["0.08", "0.14", "0.24"].forEach((a, i) => (out[`line-${i + 1}`] = rgba(tint, +a)));
    }
    glassA.forEach((a, i) => (out[`glass-${i + 1}`] = rgba(glass, a)));
    out["glass-solid"] = glass;

    // Text sits on glass over the aurora: check it where the glow is brightest, and lower the
    // glow if even the strongest ink can't reach 4.5:1 there.
    const surfaces = () => {
      const peak = light ? over(g0, op * 0.6, base) : screen(g0, op * 0.6, base);
      return [over(glass, glassA[1], base), over(glass, glassA[1], peak), over(glass, glassA[0], peak)];
    };
    if (fix) {
      for (let i = 0; i < 10 && Math.min(...surfaces().map((s) => contrast(light ? "#000000" : "#ffffff", s))) < 6 && op > 0.2; i++) op = Math.max(0.2, op - 0.1);
      const s = surfaces();
      out["text-1"] = readable(ink, s, 7, !light);
      out["text-2"] = readable(dim, s, 4.5, !light);
      out["text-3"] = readable(faint, s, 3, !light);
    } else Object.assign(out, { "text-1": ink, "text-2": dim, "text-3": faint });
    out["au-op"] = String(Math.round(op * 100) / 100);
    return out;
  }

  /** The surface text sits on most (glass over the background), for accent-ink checks. */
  const surfaceOf = (tk) => over(tk["glass-solid"], 0.58, tk["au-base"]);

  /**
   * The accent a gradient suggests: accent-palette's tokens from the main glow, Night from the Night
   * gradient and Day from the Day one, with the accent's text colour checked on the gradient's own
   * surface. When both glows are grey (Graphite) it's black and white: white fills on Night, black on Day.
   */
  function accentFor(night, day, { nightTokens, dayTokens } = {}) {
    const hn = canonical(night, "night")[0], hd = canonical(day, "day")[0];
    let pn = P(hn), pd = P(hd);
    if (!pn && !pd) { const m = P.mono(); pn = { ...m, hex: m.night.accent }; pd = { ...m, hex: m.day.accent }; }
    pn = pn ?? P(hd); pd = pd ?? P(hn);
    const vars = {};
    for (const [k, v] of Object.entries(pn.vars)) if (!k.startsWith("--gpa-day-")) vars[k] = v;
    for (const [k, v] of Object.entries(pd.vars)) if (k.startsWith("--gpa-day-")) vars[k] = v;
    const fixInk = (key, tk) => {
      if (!tk || !vars[key]) return;
      const bg = surfaceOf(tk);
      vars[key] = readable(vars[key], [bg], 4.5, lch(bg).L < 0.6);
    };
    fixInk("--gpa-accent-ink", nightTokens ?? tokens(night, "night"));
    fixInk("--gpa-day-accent-ink", dayTokens ?? tokens(day, "day"));
    return { name: "custom", hexNight: pn.hex, hexDay: pd.hex, vars, pointer: pn.pointer };
  }

  /** Token map → CSS custom properties with a prefix ("--gpg-" or "--gpg-day-"). */
  const toVars = (tk, prefix) => Object.fromEntries(Object.entries(tk).map(([k, v]) => [`${prefix}${k}`, String(v)]));

  /**
   * Everything a page needs. s: settings.gradient; follow: { colour: "#hex"|null } for the active tab
   * (already resolved by electron/browser-colours.js: per-site rules, ignored colours), plus
   * { forOverlay: true } when the caller is outside the main window (follow only reaches it in "everything").
   * → { cls: ["gp-grad", "gp-follow", "gpf-sidebar"], vars: {...}, accent: { name, vars, pointer, hexNight, hexDay } | null, custom, following }
   */
  function look(s, { colour = null, surface = "window" } = {}) {
    const c = cleanSettings(s);
    const custom = !isDefault(c.night, "night") || !isDefault(c.day, "day");
    const reach = surface === "window" || c.follow.scope === "everything";
    const following = !!(c.follow.on && colour && HEX.test(colour) && reach);
    if (!custom && !following) return { cls: [], vars: {}, accent: null, custom, following };
    const opt = { readable: true };
    const tn = tokens(c.night, "night", opt), td = tokens(c.day, "day", opt);
    const vars = { ...toVars(tn, "--gpg-"), ...toVars(td, "--gpg-day-") };
    const cls = ["gp-grad"];
    let en = c.night, ed = c.day, fn = tn, fd = td;
    if (following) {
      en = mixSpec(c.night, fromColour(colour, "night"), c.follow.strength, "night");
      ed = mixSpec(c.day, fromColour(colour, "day"), c.follow.strength, "day");
      fn = tokens(en, "night", { readable: c.follow.readable }); fd = tokens(ed, "day", { readable: c.follow.readable });
      Object.assign(vars, toVars(fn, "--gpf-"), toVars(fd, "--gpf-day-"));
      cls.push("gp-follow", `gpf-${c.follow.scope}`);
    }
    // The accent follows the gradient (unless the user kept theirs); the tab's colour moves it only in "everything".
    let accent = null;
    if (c.accent === "follow") {
      const byTab = following && c.follow.scope === "everything";
      if (custom || byTab) accent = byTab ? accentFor(en, ed, { nightTokens: fn, dayTokens: fd }) : accentFor(c.night, c.day, { nightTokens: tn, dayTokens: td });
    }
    return { cls, vars, accent, custom, following };
  }

  // ---------- Compact form for the new-tab page's URL hash ----------
  // Only hex digits, "x", "z" and "-", so the page's own hash tests (#day, .violet, .c<hex>) can't misfire.
  function toHash(s) {
    const c = cleanSettings(s);
    if (isDefault(c.night, "night") && isDefault(c.day, "day")) return "";
    const one = (g) => `${g.stops.map((x) => x.slice(1)).join("-")}x${g.angle}x${Math.round(g.glow * 100)}`;
    return `.g${one(c.night)}z${one(c.day)}z${c.accent === "keep" ? 0 : 1}`;
  }
  function fromHash(hash) {
    const m = /\.g([0-9a-f-]+)x(\d+)x(\d+)z([0-9a-f-]+)x(\d+)x(\d+)z([01])/.exec(hash ?? "");
    if (!m) return null;
    const one = (stops, angle, glow) => ({ stops: stops.split("-").map((x) => `#${x}`), angle: +angle, glow: +glow / 100 });
    return cleanSettings({ night: one(m[1], m[2], m[3]), day: one(m[4], m[5], m[6]), accent: m[7] === "0" ? "keep" : "follow" });
  }

  /** Applies a look to an element (.gp): its classes and custom properties, removing an earlier one's. */
  function apply(el, lk, { accent = true } = {}) {
    if (!el) return;
    for (const k of [...el.style]) if (k.startsWith("--gpg-") || k.startsWith("--gpf-")) el.style.removeProperty(k);
    for (const c of [...el.classList]) if (c === "gp-grad" || c === "gp-follow" || c.startsWith("gpf-")) el.classList.remove(c);
    for (const [k, v] of Object.entries(lk?.vars ?? {})) el.style.setProperty(k, v);
    for (const c of lk?.cls ?? []) el.classList.add(c);
    if (accent && lk?.accent) {
      for (const k of [...el.style]) if (k.startsWith("--gpa-")) el.style.removeProperty(k);
      for (const c of [...el.classList]) if (c.startsWith("accent-")) el.classList.remove(c);
      for (const [k, v] of Object.entries(lk.accent.vars)) el.style.setProperty(k, v);
      el.classList.add("accent-custom");
    }
  }

  globalThis.gpGradientTheme = {
    DEFAULTS, KIT, TOKENS, PRESETS, SCOPES,
    cleanSpec, cleanSettings, isDefault, classify, parseColour, fromColour, canonical, mixSpec, tokens, inkFor, readable,
    accentFor, look, toVars, isLight, toHash, fromHash, apply, contrast, mix, site,
  };
})();
