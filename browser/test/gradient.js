// Unit tests for the browser-colour maths (ui/gradient-theme.js): gradient → tokens, contrast and
// ink choice, page colour → gradient, ignoring greys, "match the current tab", the new-tab hash.
// Run: node test/gradient.js
import assert from "node:assert/strict";
import "../ui/accent-palette.js";
import "../ui/gradient-theme.js";

const G = globalThis.gpGradientTheme;
const P = globalThis.gpAccentPalette;
const { backdropCss, BACKDROP_CSS } = await import("../electron/darkmode.js"); // the Ghost backdrop (it reads the globals above)
let n = 0;
const t = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const L = (hex) => P.toOklch(P.hexToRgb(hex)).L;
const hue = (hex) => P.toOklch(P.hexToRgb(hex)).h;
const hueDist = (a, b) => { const d = Math.abs(a - b) % 360; return Math.min(d, 360 - d); };
// "rgba(r, g, b, a)" over a background → hex, for contrast checks on glass.
const flat = (c, under) => {
  const m = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(c);
  if (!m) return c;
  const a = +m[4], u = P.hexToRgb(under);
  return P.rgbToHex([+m[1], +m[2], +m[3]].map((v, i) => v * a + u[i] * (1 - a)));
};

t("defaults reproduce today's look: no classes, no tokens", () => {
  for (const s of [undefined, {}, { night: G.DEFAULTS.night, day: G.DEFAULTS.day }, { follow: { on: true } }]) {
    const lk = G.look(s);
    assert.deepEqual(lk.cls, []);
    assert.deepEqual(lk.vars, {});
    assert.equal(lk.accent, null);
  }
  assert.deepEqual(G.tokens(G.DEFAULTS.night, "night"), G.KIT.night);
  assert.deepEqual(G.tokens(G.DEFAULTS.day, "day"), G.KIT.day);
  assert.equal(G.KIT.night["au-2"], "#ff1a3c");
  assert.equal(G.KIT.day["au-base"], "#f4eff0");
  assert.equal(G.toHash({}), "");
});

t("a custom gradient becomes tokens; Night and Day keep their own", () => {
  const s = { night: { stops: ["#18c8ff", "#02080f"], angle: 120, glow: 0.8 } };
  const lk = G.look(s);
  assert.deepEqual(lk.cls, ["gp-grad"]);
  assert.equal(lk.vars["--gpg-au-base"], "#02080f");
  assert.equal(lk.vars["--gpg-au-2"], "#18c8ff");
  assert.equal(lk.vars["--gpg-au-angle"], "120deg");
  // Day untouched: the kit's own values.
  assert.equal(lk.vars["--gpg-day-au-base"], G.KIT.day["au-base"]);
  assert.equal(lk.vars["--gpg-day-text-1"], G.KIT.day["text-1"]);
  // Every token, both themes.
  for (const k of G.TOKENS) { assert.ok(lk.vars[`--gpg-${k}`], k); assert.ok(lk.vars[`--gpg-day-${k}`], `day ${k}`); }
  // Glass and lines take the background's hue (a blue tint, not the kit's red).
  const glass = /rgba\((\d+), (\d+), (\d+)/.exec(lk.vars["--gpg-glass-2"]).slice(1).map(Number);
  assert.ok(glass[2] > glass[0], `glass is blue-ish: ${glass}`);
});

t("cleaning: bad stops, angles and glow fall back; 2–4 stops kept", () => {
  assert.deepEqual(G.cleanSpec({ stops: ["#ABCDEF"] }, "night").stops, G.DEFAULTS.night.stops);
  assert.equal(G.cleanSpec({ stops: ["#000000", "#111111", "#222222", "#333333", "#444444"] }).stops.length, 4);
  assert.equal(G.cleanSpec({ stops: ["#ABCDEF", "nope", "#000000"] }).stops[0], "#abcdef");
  assert.equal(G.cleanSpec({ angle: 999, glow: -3 }).angle, 360);
  assert.equal(G.cleanSpec({ glow: "x" }).glow, 1);
  const c = G.cleanSettings({ accent: "bogus", follow: { strength: 7, scope: "nowhere", sites: { "WWW.Example.com": "mine", "a.com": "#ABCDEF", "b.com": "red", "": "mine" } } });
  assert.equal(c.accent, "follow");
  assert.equal(c.follow.strength, 1);
  assert.equal(c.follow.scope, "sidebar");
  assert.deepEqual(c.follow.sites, { "example.com": "mine", "a.com": "#abcdef" });
  assert.equal(c.follow.on, false);
  assert.equal(c.follow.ignoreNeutral, true);
});

t("text stays readable on any gradient (contrast checks, ink flips on light backgrounds)", () => {
  const colours = ["#ff1a3c", "#18c8ff", "#ffff00", "#00ff00", "#7f7f7f", "#ffffff", "#000000", "#3366ff", "#ff00ff", "#c0c0c0", "#804000", "#00ffd0"];
  let checked = 0;
  for (const theme of ["night", "day"]) for (const glow of colours) for (const base of colours) {
    const k = G.tokens({ stops: [glow, base], glow: 1.5 }, theme);
    const surface = flat(k["glass-2"], k["au-base"]);
    assert.ok(P.contrast(k["text-1"], k["au-base"]) >= 4.5, `${theme} ${glow}→${base}: text-1 ${k["text-1"]} on ${k["au-base"]}`);
    assert.ok(P.contrast(k["text-1"], surface) >= 4.5, `${theme} ${glow}→${base}: text-1 on glass`);
    assert.ok(P.contrast(k["text-2"], surface) >= 3, `${theme} ${glow}→${base}: text-2 on glass`);
    // Light backgrounds get dark ink; dark ones light ink.
    assert.equal(L(k["text-1"]) < 0.5, G.isLight(base), `${theme} ${glow}→${base}: ink side`);
    checked++;
  }
  assert.equal(checked, 2 * colours.length ** 2);
});

t("inkFor picks the readable ink", () => {
  assert.equal(G.inkFor("#ffffff"), "#111111");
  assert.equal(G.inkFor("#000000"), "#ffffff");
  assert.equal(G.inkFor("#ffd400"), "#111111");
  assert.equal(G.inkFor("#2a0bb0"), "#ffffff");
  const r = G.readable("#777777", ["#000000"], 7, true);
  assert.ok(P.contrast(r, "#000000") >= 7);
});

t("page colours: theme-color formats parse; greys, near-blacks and near-whites are ignored", () => {
  assert.equal(G.parseColour("#ABC"), "#aabbcc");
  assert.equal(G.parseColour("#3366ffcc"), "#3366ff");
  assert.equal(G.parseColour("rgb(255, 0, 0)"), "#ff0000");
  assert.equal(G.parseColour("rgba(0 128 255 / .5)"), "#0080ff");
  assert.equal(G.parseColour("red"), null);
  assert.equal(G.parseColour(null), null);
  assert.equal(G.classify("#3366ff"), "ok");
  assert.equal(G.classify("#ff0000"), "ok");
  assert.equal(G.classify("#0f0f0f"), "dark"); // YouTube's dark theme-color
  assert.equal(G.classify("#ffffff"), "light");
  assert.equal(G.classify("#f8f9fa"), "light");
  assert.equal(G.classify("#808080"), "grey");
  assert.equal(G.classify("#6b7280"), "grey"); // slate grey
  assert.equal(G.classify("#24292f"), "grey"); // GitHub's header
  assert.equal(G.classify("nope"), "none");
});

t("a page colour makes a gradient of its hue: deep for Night, pale for Day", () => {
  for (const c of ["#3366ff", "#e60023", "#1db954", "#ff9900"]) {
    const n = G.fromColour(c, "night"), d = G.fromColour(c, "day");
    assert.ok(hueDist(hue(n.stops[0]), hue(c)) < 12, `night glow hue ${c}`);
    assert.ok(hueDist(hue(d.stops[0]), hue(c)) < 12, `day glow hue ${c}`);
    assert.ok(L(n.stops.at(-1)) < 0.2, "night base is dark");
    assert.ok(L(d.stops.at(-1)) > 0.9, "day base is pale");
  }
});

t("match the current tab: strength mixes, scope decides where it reaches", () => {
  const s = { follow: { on: true, strength: 1, scope: "sidebar" } };
  const full = G.look(s, { colour: "#3366ff" });
  assert.deepEqual(full.cls, ["gp-grad", "gp-follow", "gpf-sidebar"]);
  assert.ok(hueDist(hue(full.vars["--gpf-au-2"]), hue("#3366ff")) < 12, "full strength takes the page's hue");
  assert.equal(full.vars["--gpg-au-2"], G.KIT.night["au-2"], "the user's own gradient travels along (for the sidebar in 'chrome only')");
  const half = G.look({ follow: { ...s.follow, strength: 0.5 } }, { colour: "#3366ff" });
  const h = hue(half.vars["--gpf-au-2"]);
  assert.ok(hueDist(h, hue("#3366ff")) > 10 && hueDist(h, hue("#ff1a3c")) > 10, `half strength sits between: ${h}`);
  // Outside the main window only "everything" follows the tab.
  assert.equal(G.look(s, { colour: "#3366ff", surface: "page" }).following, false);
  assert.equal(G.look({ follow: { ...s.follow, scope: "everything" } }, { colour: "#3366ff", surface: "page" }).following, true);
  // Off, or no colour: the user's gradient.
  assert.equal(G.look({ follow: { on: false } }, { colour: "#3366ff" }).following, false);
  assert.deepEqual(G.look(s, { colour: null }).cls, []);
  // Accent follows the tab only in "everything".
  assert.equal(full.accent, null, "default gradient, chrome scope: the chosen accent stays");
  const every = G.look({ follow: { ...s.follow, scope: "everything" } }, { colour: "#1db954" });
  assert.ok(every.accent && hueDist(hue(every.accent.vars["--gpa-accent"]), hue("#1db954")) < 20, "accent takes the page's green");
});

t("mixing gradients: t=0 is the first, t=1 the second", () => {
  const a = { stops: ["#ff0000", "#000000"] }, b = { stops: ["#0000ff", "#101010"] };
  assert.deepEqual(G.mixSpec(a, b, 0).stops, G.canonical(a).map((c) => G.mix(c, c, 0)));
  assert.ok(G.mixSpec(a, b, 1).stops.every((c, i) => P.contrast(c, G.canonical(b)[i]) < 1.05));
});

t("the accent follows a custom gradient, readable on it; a kept accent stays", () => {
  const s = { night: { stops: ["#2ee6a6", "#030a07"] }, day: { stops: ["#93e0c2", "#eef5f1"] } };
  const lk = G.look(s);
  assert.ok(lk.accent, "accent suggested");
  assert.ok(hueDist(hue(lk.accent.vars["--gpa-accent"]), hue("#2ee6a6")) < 20);
  assert.ok(lk.accent.vars["--gpa-day-accent"]);
  const tn = G.tokens(s.night, "night"), td = G.tokens(s.day, "day");
  assert.ok(P.contrast(lk.accent.vars["--gpa-accent-ink"], flat(tn["glass-2"], tn["au-base"])) >= 4.3);
  assert.ok(P.contrast(lk.accent.vars["--gpa-day-accent-ink"], flat(td["glass-2"], td["au-base"])) >= 4.3);
  assert.equal(G.look({ ...s, accent: "keep" }).accent, null);
});

t("grey gradients (Graphite) give a black-and-white accent: readable fills, grey glows and ghost", () => {
  const graphite = G.PRESETS.find((p) => p.id === "mono");
  assert.equal(graphite.name, "Graphite");
  for (const st of [...graphite.night.stops, ...graphite.day.stops]) assert.ok(P.toOklch(P.hexToRgb(st)).C < 0.002, `${st} is a pure grey`);
  const a = G.look({ night: graphite.night, day: graphite.day }).accent;
  assert.ok(a, "an accent, not the chosen colour left over");
  const L = (hex) => P.toOklch(P.hexToRgb(hex)).L, C = (hex) => P.toOklch(P.hexToRgb(hex)).C;
  const v = a.vars;
  assert.ok(L(v["--gpa-accent"]) > 0.9 && L(v["--gpa-day-accent"]) < 0.3, "white on Night, black on Day");
  assert.ok(P.contrast(v["--gpa-text-on-accent"], v["--gpa-accent"]) >= 7 && P.contrast(v["--gpa-day-text-on-accent"], v["--gpa-day-accent"]) >= 7, "button labels read");
  for (const k of ["accent", "accent-2", "ember", "focus", "hot", "au-1", "au-2", "mk-1", "mk-2", "mk-3", "mk-4"]) {
    assert.ok(C(v[`--gpa-${k}`]) < 0.002 && C(v[`--gpa-day-${k}`]) < 0.002, `${k} has no colour`);
  }
  const tn = G.tokens(graphite.night, "night"), td = G.tokens(graphite.day, "day");
  assert.ok(P.contrast(v["--gpa-accent-ink"], flat(tn["glass-2"], tn["au-base"])) >= 4.5 && P.contrast(v["--gpa-day-accent-ink"], flat(td["glass-2"], td["au-base"])) >= 4.5, "accent text reads on the glass");
  assert.ok(["text-1", "text-2"].every((k) => C(tn[k]) < 0.01 && C(td[k]) < 0.01), "neutral text, no blue tint");
  assert.ok(L(a.hexNight) > 0.9 && L(a.hexDay) < 0.3, "each theme's own hex (the new-tab URL)");
});

t("the Ghost backdrop behind websites paints the Night gradient; the default stays today's red", () => {
  assert.equal(backdropCss(null), BACKDROP_CSS);
  assert.equal(backdropCss(G.DEFAULTS.night), BACKDROP_CSS, "the default gradient is the old CSS exactly");
  assert.match(BACKDROP_CSS, /rgba\(255, 26, 60, \.30\)/);
  const mono = backdropCss(G.PRESETS.find((p) => p.id === "mono").night);
  const rgbs = [...mono.matchAll(/rgba\((\d+), (\d+), (\d+)/g)].map((m) => m.slice(1).map(Number));
  assert.ok(rgbs.length >= 3 && rgbs.every(([r, g, b]) => r === g && g === b), "Graphite: greys only");
  assert.match(mono, /background-color: #030303/);
  const ocean = backdropCss(G.PRESETS.find((p) => p.id === "ocean").night);
  assert.match(ocean, /rgba\(24, 200, 255, 0\.3\)/, "Ocean's main glow, top left");
});

t("new-tab hash round-trips and can't trip the page's other hash tests", () => {
  const s = G.cleanSettings({ night: { stops: ["#18c8ff", "#3df0e0", "#02080f"], angle: 45, glow: 1.2 }, day: G.DEFAULTS.day, accent: "keep" });
  const h = G.toHash(s);
  assert.match(h, /^\.g[0-9a-fxz-]+$/);
  assert.ok(!/day|\.c[0-9a-f]{6}|\.rm|\.(sage|violet|cyan|mint|amber|rose)/i.test(h));
  const back = G.fromHash(`#night.violet${h}`);
  assert.deepEqual(back.night, s.night);
  assert.deepEqual(back.day, s.day);
  assert.equal(back.accent, "keep");
  assert.equal(G.fromHash("#night"), null);
});

t("presets are valid and the first is today's look", () => {
  assert.equal(G.PRESETS[0].id, "ghost");
  assert.ok(G.isDefault(G.PRESETS[0].night, "night") && G.isDefault(G.PRESETS[0].day, "day"));
  for (const p of G.PRESETS) for (const th of ["night", "day"]) assert.deepEqual(G.cleanSpec(p[th], th), p[th]);
});

console.log(`\n${n} tests passed`);
