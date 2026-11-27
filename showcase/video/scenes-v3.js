// The first showcase (v3): vertical tabs, the agent, themes, Graphite, profiles, study and safety pages.
// Drawn by compose.js from capture.mjs's shots/.
scene(5.2, { id: "intro", theme: "ghost", draw(g, t) {
  const th = THEMES.ghost;
  const m = ease.outBack(prog(t, 0.3, 1.5));
  ghostMark(g, W / 2, H / 2 - 110, 200 * (0.7 + 0.3 * m), th, { alpha: prog(t, 0.3, 1.0), glow: 1.4 });
  // The wordmark, wiped in from the left.
  g.save();
  g.font = 'italic 500 128px "Bodoni Moda"'; g.textAlign = "center"; g.fillStyle = "#fff";
  const wipe = ease.inOut(prog(t, 1.1, 2.2));
  g.beginPath(); g.rect(W / 2 - 520, H / 2 - 30, 1040 * wipe, 220); g.clip();
  wordmark(g, W / 2, H / 2 + 100, 128);
  g.restore();
  g.save(); g.font = '400 36px "Geist"'; g.textAlign = "center"; g.fillStyle = "rgba(255,255,255,0.8)"; g.globalAlpha = ease.out(prog(t, 2.1, 3.0));
  g.letterSpacing = "2px"; g.fillText("The browser that does it for you.", W / 2, H / 2 + 175 + 14 * (1 - ease.out(prog(t, 2.1, 3.0)))); g.restore();
} });

scene(7.2, { id: "hero", theme: "ghost", shots: ["ghost-hero"], draw(g, t, d) {
  const p = plates["ghost-hero"];
  const k = ease.inOut(prog(t, 0, d));
  const place = windowShot(g, p, mixCam({ x: -40, y: -30, w: 1520, h: 980 }, { x: 0, y: 10, w: 1380, h: 880 }, k), { glow: THEMES.ghost.glow[0], lift: 30 * (1 - ease.out(prog(t, 0, 1.2))) });
  highlight(g, place, { x: 10, y: 32, w: 240, h: 330 }, prog(t, 1.6, 5.6), "#ff5a6e");
  captions(g, [{ at: 0.6, title: "Vertical tabs.", sub: "All your tabs in one calm column, the agent at your side." }], t, d);
} });

const AGENT = ["agent-0", "agent-1", "agent-2", "agent-3", "agent-4", "agent-done"];
scene(11.5, { id: "agent", theme: "ghost", shots: AGENT, draw(g, t, d) {
  const per = (d - 2.4) / (AGENT.length - 1);
  const f = clamp((t - 0.9) / per, 0, AGENT.length - 1);
  const i = Math.floor(f), frac = ease.inOut(clamp((f - i) / 0.35));
  const cam = mixCam({ x: 240, y: 20, w: 1210, h: 900 }, { x: 640, y: 30, w: 820, h: 900 }, ease.inOut(prog(t, 0.5, 4.5)));
  windowShot(g, plates[AGENT[i]], cam, { glow: THEMES.ghost.glow[0] });
  if (i + 1 < AGENT.length && frac > 0) windowShot(g, plates[AGENT[i + 1]], cam, { alpha: frac, glow: THEMES.ghost.glow[0] });
  captions(g, [{ at: 0.3, title: "Ask in plain words.", sub: "It opens the site, reads it and compares for you." },
    { at: d / 2 + 0.3, title: "It shows its work.", sub: "Every step as it happens, and an answer you can check." }], t, d);
} });

scene(5.6, { id: "approval", theme: "ghost", shots: ["approval"], draw(g, t, d) {
  const cam = mixCam({ x: 640, y: 30, w: 820, h: 900 }, { x: 1040, y: 330, w: 410, h: 600 }, ease.inOut(prog(t, 0.2, 2.6)));
  windowShot(g, plates.approval, cam, { glow: THEMES.ghost.glow[0] });
  captions(g, [{ at: 0.5, title: "It asks before it acts.", sub: "Buying, sending, posting or deleting always waits for your OK." }], t, d);
} });

scene(6.2, { id: "parallel", theme: "ghost", shots: ["parallel"], draw(g, t, d) {
  const cam = mixCam({ x: 0, y: 30, w: 400, h: 460 }, FULL, ease.inOut(prog(t, 1.6, 4.6)));
  const place = windowShot(g, plates.parallel, cam, { glow: THEMES.ghost.glow[0] });
  highlight(g, place, { x: 12, y: 270, w: 236, h: 80 }, prog(t, 0.3, 3.0), "#ff5a6e");
  captions(g, [{ at: 0.4, title: "An agent in every tab.", sub: "Run as many as you like, side by side." }], t, d);
} });

const THEME_SEQ = [["ghost-hero", "ghost"], ["ocean-hero", "ocean"], ["violet-hero", "violet"], ["graphite-hero", "graphite"]];
scene(9.4, { id: "themes", theme: (t, d) => { const f = clamp(t / (d / THEME_SEQ.length), 0, THEME_SEQ.length - 1); const i = Math.floor(f); const nx = Math.min(i + 1, THEME_SEQ.length - 1); return blendTheme(THEMES[THEME_SEQ[i][1]], THEMES[THEME_SEQ[nx][1]], ease.inOut(clamp((f - i - 0.55) / 0.45))); },
  shots: THEME_SEQ.map((s) => s[0]), draw(g, t, d, th) {
    const seg = d / THEME_SEQ.length;
    const f = clamp(t / seg, 0, THEME_SEQ.length - 1);
    const i = Math.floor(f), frac = ease.inOut(clamp((f - i - 0.55) / 0.45));
    const cam = mixCam({ x: 0, y: 0, w: 1440, h: 920 }, { x: 60, y: 30, w: 1320, h: 845 }, ease.inOut(prog(t, 0, d)));
    windowShot(g, plates[THEME_SEQ[i][0]], cam, { glow: th.glow[0] });
    if (i + 1 < THEME_SEQ.length && frac > 0) windowShot(g, plates[THEME_SEQ[i + 1][0]], cam, { alpha: frac, glow: th.glow[0] });
    captions(g, [{ at: 0.3, title: "Make it yours.", sub: "Ghost, Ocean, Violet dusk, Graphite, or your own colours." },
      { at: d / 2, title: "Everything follows.", sub: "Tabs, sidebar, buttons, icons and the ghost itself." }], t, d);
  } });

scene(5.4, { id: "backdrop", theme: "graphite", shots: ["graphite-backdrop"], draw(g, t, d) {
  windowShot(g, plates["graphite-backdrop"], mixCam(FULL, { x: 240, y: 40, w: 760, h: 880 }, ease.inOut(prog(t, 0.3, d))), { glow: "#bbbbbb" });
  captions(g, [{ at: 0.4, title: "Even behind websites.", sub: "The Ghost backdrop paints your colours under the page." }], t, d);
} });

scene(6.0, { id: "profiles", theme: "graphite", shots: ["profiles", "graphite-profile"], draw(g, t, d) {
  const k = ease.inOut(prog(t, 2.4, 3.2));
  windowShot(g, plates.profiles, mixCam({ x: 240, y: 40, w: 760, h: 880 }, { x: 250, y: 60, w: 740, h: 440 }, ease.inOut(prog(t, 0, 2.6))), { glow: "#bbbbbb", alpha: 1 - k });
  if (k > 0) { const place = windowShot(g, plates["graphite-profile"], mixCam({ x: 900, y: 0, w: 540, h: 360 }, { x: 1180, y: 0, w: 260, h: 170 }, ease.inOut(prog(t, 2.6, 5.2))), { glow: "#bbbbbb", alpha: k }); highlight(g, place, { x: 1287, y: 2, w: 42, h: 34 }, prog(t, 3.4, 5.8), "#ffffff"); }
  captions(g, [{ at: 0.4, title: "Profiles, with your picture.", sub: "Separate logins for school and home, each with its own face." }], t, d);
} });

scene(5.4, { id: "palette", theme: "ghost", shots: ["palette"], draw(g, t, d) {
  windowShot(g, plates.palette, mixCam(FULL, { x: 220, y: 20, w: 1000, h: 640 }, ease.inOut(prog(t, 0.2, d))), { glow: THEMES.ghost.glow[0] });
  captions(g, [{ at: 0.4, title: "Command palette.", sub: "Ctrl+K: every tab, setting and action, one keystroke away." }], t, d);
} });

scene(5.4, { id: "newtab", theme: "graphite", shots: ["graphite-newtab"], draw(g, t, d) {
  windowShot(g, plates["graphite-newtab"], mixCam({ x: 60, y: 30, w: 1320, h: 845 }, { x: 250, y: 60, w: 760, h: 700 }, ease.inOut(prog(t, 0.2, d))), { glow: "#bbbbbb" });
  captions(g, [{ at: 0.4, title: "A calm new tab.", sub: "The time, your shortcuts, one bar to search or ask." }], t, d);
} });

scene(5.6, { id: "exam", theme: "ghost", shots: ["exam"], draw(g, t, d) {
  windowShot(g, plates.exam, mixCam(FULL, { x: 240, y: 40, w: 780, h: 700 }, ease.inOut(prog(t, 0.2, d))), { glow: THEMES.ghost.glow[0] });
  captions(g, [{ at: 0.4, title: "Made for school.", sub: "Practice exams from your own notes, with feedback on the criteria." }], t, d);
} });

scene(5.6, { id: "permissions", theme: "ghost", shots: ["permissions"], draw(g, t, d) {
  windowShot(g, plates.permissions, mixCam(FULL, { x: 240, y: 40, w: 780, h: 700 }, ease.inOut(prog(t, 0.2, d))), { glow: THEMES.ghost.glow[0] });
  captions(g, [{ at: 0.4, title: "You're in control.", sub: "Allow, ask or block: you decide what it may do on each site." }], t, d);
} });

scene(6.4, { id: "outro", theme: "ghost", draw(g, t, d) {
  const th = THEMES.ghost;
  const a = ease.out(prog(t, 0.3, 1.4)) * (1 - ease.inOut(prog(t, d - 1.4, d)));
  ghostMark(g, W / 2, H / 2 - 120, 170, th, { alpha: a, glow: 1.2 });
  g.save(); g.globalAlpha = a; g.textAlign = "center";
  g.fillStyle = "#fff"; wordmark(g, W / 2, H / 2 + 60, 104, " Browser");
  g.font = '400 34px "Geist"'; g.fillStyle = "rgba(255,255,255,0.78)"; g.globalAlpha = a * ease.out(prog(t, 0.9, 1.9));
  g.fillText("Ask. Watch it work. Stay in control.", W / 2, H / 2 + 130);
  g.font = '400 24px "Geist Mono"'; g.fillStyle = "rgba(255,255,255,0.5)"; g.globalAlpha = a * ease.out(prog(t, 1.5, 2.5));
  g.fillText("Built on a Chromebook", W / 2, H / 2 + 200);
  g.restore();
} });

publish();
