// Show me's answers for the hackathon cut, written by hand in GRS (Ghost Render's scene language,
// browser/docs/ghost-render.md) and streamed by capture-hack.mjs's stand-in for the AI, one line at a
// time. The browser's own engine draws them: diagrams, charts, the 3D scene, the marks on the real page.
// The facts are real: escape speed is v = c·√(r_s / r); the absorption curves follow chlorophyll a and b.

export const BLACK_HOLE = [
  { t: "scene", layout: "full", title: "How a black hole forms", speech: "A black hole is what's left when a giant star collapses under its own gravity. Not even light gets back out." },
  { t: "3d", w: "half", title: "A black hole, up close", h: 320, cam: [0, 2.1, 5.6],
    parts: [
      { p: "sphere", id: "hole", s: 1.25, c: "#000000", m: "matte" },
      { p: "torus", id: "halo", s: [1.4, 0.05], c: "#ffd88a", m: "glow" },
      { p: "torus", id: "inner", s: [1.85, 0.2], r: [74, 0, 0], c: "#fff0c8", m: "glow" },
      { p: "torus", id: "disk", s: [2.7, 0.62], r: [74, 0, 0], c: "#ff6a1f", m: "glow" },
      { p: "torus", id: "outer", s: [3.7, 0.1], r: [74, 0, 0], c: "#ff2e4d", m: "glow", op: 0.7 },
    ],
    anim: ["rotate", "spin:disk", "spin:inner", "pulse:halo"],
    labels: [["Event horizon", [0, 1.75, 0]], ["Accretion disk", [3.3, -0.55, 0]]] },
  { t: "graph", w: "half", layout: "tb", flow: true,
    n: [{ id: "star", l: "Giant star", sub: "20+ times the Sun", c: "amber" }, { id: "fuel", l: "Fuel runs out", c: "ember" },
      { id: "sn", l: "Supernova", sub: "the outer layers blast off", c: "red" }, { id: "core", l: "Core collapses", c: "violet" },
      { id: "bh", l: "Black hole", s: "circle", c: "gray" }],
    e: ["star>fuel", "fuel>sn", "sn>core", "core>bh:gravity wins"] },
  { t: "mark", text: "event horizon", l: "The point of no return", st: "highlight" },
  { t: "chart", w: "half", kind: "area", labels: ["5", "4", "3", "2", "1.5", "1.2", "1"], data: [0.45, 0.5, 0.58, 0.71, 0.82, 0.91, 1],
    x: "Distance (× horizon radius)", y: "Escape speed (× light)" },
  { t: "kv", w: "half", items: [["Escape speed", "faster than light, inside"], ["Event horizon", "the point of no return"], ["Sagittarius A*", "about 4 million Suns"], ["Born from", "stars over ~20 Suns"]] },
];

export const PHOTOSYNTHESIS = [
  { t: "scene", layout: "full", title: "Photosynthesis in one picture", speech: "Plants use light to turn water and carbon dioxide into sugar, and they breathe out oxygen." },
  { t: "equation", x: "CO2 + H2O -> C6H12O6 + O2", balance: true, cap: "Light energy drives it" },
  { t: "graph", w: "half", layout: "cycle", flow: true,
    n: [{ id: "light", l: "Light reactions", sub: "thylakoids", c: "amber" }, { id: "atp", l: "ATP + NADPH", c: "ember" },
      { id: "calvin", l: "Calvin cycle", sub: "stroma", c: "green" }, { id: "adp", l: "ADP + NADP+", c: "teal" }],
    e: ["light>atp:energy", "atp>calvin", "calvin>adp", "adp>light:recharged"] },
  { t: "molecule", w: "half", f: "C6H12O6", name: "Glucose, the sugar it makes", "3d": true },
  { t: "chart", kind: "line", labels: ["400", "425", "450", "475", "500", "525", "550", "575", "600", "625", "650", "675", "700"],
    series: [{ name: "Chlorophyll a", c: "green", data: [0.55, 0.95, 0.6, 0.25, 0.1, 0.07, 0.06, 0.08, 0.15, 0.3, 0.75, 0.6, 0.05] },
      { name: "Chlorophyll b", c: "teal", data: [0.3, 0.45, 0.95, 0.75, 0.2, 0.08, 0.07, 0.1, 0.15, 0.4, 0.55, 0.15, 0.02] }],
    x: "Wavelength (nm)", y: "Light absorbed" },
  { t: "mark", text: "light energy", l: "Where it all starts", st: "highlight" },
  { t: "callout", tone: "ok", x: "Almost all the **oxygen** you breathe was made this way." },
];
