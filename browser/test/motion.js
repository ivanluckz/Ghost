// Pure tests for the motion setting and its memory-pressure decision (electron/motion-core.js). No Electron.
//   node test/motion.js
import assert from "node:assert/strict";
import {
  MOTION, SETTINGS, cleanMotion, parseMeminfo, readMemory, initialAuto, stepAuto, effective, describeLevel, levelForPct,
} from "../electron/motion-core.js";

let n = 0;
const ok = (name, fn) => { fn(); n++; console.log(`  ok  ${name}`); };
const MIN = 60_000;
// Feeds readings every 30 s and returns the levels seen.
const run = (readings, start = initialAuto(), t0 = 0) => {
  let st = start, t = t0;
  const levels = [];
  for (const r of readings) { st = stepAuto(st, { pct: r, now: t }); levels.push(st.level); t += MOTION.SAMPLE_MS; }
  return { st, levels, t };
};
const rep = (v, count) => Array(count).fill(v);

ok("the setting is one of four, default full", () => {
  assert.deepEqual(SETTINGS, ["full", "calm", "still", "auto"]);
  for (const s of SETTINGS) assert.equal(cleanMotion(s), s);
  for (const bad of [undefined, null, "", "AUTO", "off", 3, {}]) assert.equal(cleanMotion(bad), "full");
});

ok("the thresholds are named constants in one place", () => {
  assert.equal(MOTION.SAMPLE_MS, 30_000);
  assert.equal(MOTION.CALM_BELOW, 15);
  assert.equal(MOTION.STILL_BELOW, 8);
  assert.equal(MOTION.CALM_UP_ABOVE, 20);
  assert.equal(MOTION.STILL_UP_ABOVE, 12);
  assert.equal(MOTION.UP_AFTER_MS, MIN);
});

ok("plenty of memory stays full", () => {
  const { levels } = run(rep(60, 10));
  assert.ok(levels.every((l) => l === "full"));
});

ok("below 15 % available steps down to calm at once", () => {
  assert.equal(run([14.9]).levels[0], "calm");
  assert.equal(run([40, 40, 14]).levels.at(-1), "calm");
});

ok("below 8 % steps down to still at once, even from full", () => {
  assert.equal(run([60, 7.9]).levels.at(-1), "still");
  assert.equal(run([14, 7]).levels.join(), "calm,still");
});

ok("exactly on a threshold does not step down", () => {
  assert.equal(run([15]).levels[0], "full");
  assert.equal(run([14, 8]).levels.at(-1), "calm");
});

ok("stepping back up needs a full minute above 20 % (calm to full)", () => {
  // 14 → calm; then 21 % for 30 s, 60 s: only after a minute has passed since the first good reading.
  const { levels } = run([14, 21, 21, 21, 21]);
  assert.deepEqual(levels, ["calm", "calm", "calm", "full", "full"]);
});

ok("between the thresholds nothing changes (hysteresis band)", () => {
  assert.ok(run([14, ...rep(17, 20)]).levels.every((l) => l === "calm"), "17 % never lifts calm");
  assert.ok(run([7, ...rep(10, 20)]).levels.every((l) => l === "still"), "10 % never lifts still");
});

ok("still steps up to calm above 12 % for a minute, and only then toward full", () => {
  const { levels } = run([7, 13, 13, 13, 13, 13, 13]);
  assert.deepEqual(levels, ["still", "still", "still", "calm", "calm", "calm", "calm"]);
  const up = run([7, ...rep(25, 8)]).levels; // 25 %: one step per minute of its own
  assert.deepEqual(up, ["still", "still", "still", "calm", "calm", "calm", "full", "full", "full"]);
});

ok("a dip below the up-threshold restarts the minute", () => {
  const { levels } = run([14, 21, 21, 19, 21, 21, 21]);
  assert.deepEqual(levels, ["calm", "calm", "calm", "calm", "calm", "calm", "full"]);
});

ok("a step down in the middle of climbing cancels the climb", () => {
  const { levels } = run([7, 13, 13, 6, 13, 13, 13]);
  assert.deepEqual(levels, ["still", "still", "still", "still", "still", "still", "calm"]);
});

ok("never flaps: memory wobbling around 15 % changes the level once", () => {
  const wobble = [16, 14, 16, 15.5, 14.5, 16, 14.9, 17, 15, 18, 14];
  const { levels } = run(wobble);
  let changes = 0;
  for (let i = 1; i < levels.length; i++) if (levels[i] !== levels[i - 1]) changes++;
  assert.equal(changes, 1, levels.join());
  assert.equal(levels.at(-1), "calm");
});

ok("never flaps around 8 % and 12 % either", () => {
  const { levels } = run([9, 7, 9, 11, 8.5, 12.5, 7.5, 9, 11.9, 12.1, 7]);
  let changes = 0;
  for (let i = 1; i < levels.length; i++) if (levels[i] !== levels[i - 1]) changes++;
  assert.ok(changes <= 2, levels.join());
});

ok("bad readings are ignored and do not count toward stepping up", () => {
  const bad = [NaN, undefined, null, -1, 101, "12", Infinity, {}];
  for (const b of bad) assert.equal(run([14, b]).levels.at(-1), "calm");
  assert.equal(run([60, NaN, NaN]).levels.at(-1), "full");
  // a bad reading in the middle of a good run neither resets nor advances it
  const { levels } = run([14, 21, NaN, 21, 21]);
  assert.deepEqual(levels, ["calm", "calm", "calm", "full", "full"]);
});

ok("the same reading twice with no time passing does not step", () => {
  let st = stepAuto(initialAuto(), { pct: 14, now: 0 });
  st = stepAuto(st, { pct: 30, now: 1000 });
  st = stepAuto(st, { pct: 30, now: 1000 });
  assert.equal(st.level, "calm");
});

ok("the app's own share of memory can hold calm, with its own hysteresis", () => {
  const heavy = (s, now, share) => stepAuto(s, { pct: 50, now, appShare: share });
  let s = heavy(initialAuto(), 0, 0.45);
  assert.equal(s.level, "calm", "50 % free but the app alone uses 45 %");
  s = heavy(s, 30_000, 0.35); s = heavy(s, 60_000, 0.35); s = heavy(s, 120_000, 0.35);
  assert.equal(s.level, "calm", "35 % is inside the band: still heavy");
  s = heavy(s, 150_000, 0.2); s = heavy(s, 180_000, 0.2); s = heavy(s, 240_000, 0.2);
  assert.equal(s.level, "full", "light again for a minute");
  assert.equal(stepAuto(initialAuto(), { pct: 50, now: 0, appShare: undefined }).level, "full", "no app reading: ignored");
});

ok("levelForPct is the plain mapping", () => {
  assert.equal(levelForPct(30), "full"); assert.equal(levelForPct(14), "calm"); assert.equal(levelForPct(7), "still");
});

ok("effective level: a fixed choice wins, auto follows memory, the system's reduced motion is a floor", () => {
  assert.equal(effective({ setting: "full", auto: "still", systemReduced: false }).level, "full");
  assert.equal(effective({ setting: "calm", auto: "full", systemReduced: false }).level, "calm");
  assert.equal(effective({ setting: "still", auto: "full", systemReduced: false }).level, "still");
  assert.equal(effective({ setting: "auto", auto: "calm", systemReduced: false }).level, "calm");
  assert.equal(effective({ setting: "full", auto: "full", systemReduced: true }).level, "still");
  assert.equal(effective({ setting: "calm", auto: "full", systemReduced: true }).level, "still");
  assert.equal(effective({ setting: "bogus", auto: "full", systemReduced: false }).level, "full");
});

ok("the line under the control says the level and why", () => {
  const line = (o) => describeLevel(o);
  assert.equal(line({ setting: "auto", level: "calm", pct: 11.2 }), "Auto: calm, 11 % memory free");
  assert.equal(line({ setting: "auto", level: "full", pct: 63 }), "Auto: full, 63 % memory free");
  assert.equal(line({ setting: "auto", level: "still", pct: 4.6 }), "Auto: still, 5 % memory free");
  assert.equal(line({ setting: "auto", level: "full", pct: null }), "Auto: full, memory not measured yet");
  assert.equal(line({ setting: "calm", level: "calm" }), "Calm: your choice");
  assert.equal(line({ setting: "full", level: "full" }), "Full: all effects on");
  assert.match(line({ setting: "full", level: "still", systemReduced: true }), /system asks for reduced motion/i);
  assert.match(line({ setting: "auto", level: "still", pct: 30, systemReduced: true }), /system asks for reduced motion/i);
});

ok("MemAvailable is read from /proc/meminfo (not MemFree)", () => {
  const text = "MemTotal:        6400000 kB\nMemFree:          120000 kB\nMemAvailable:    1600000 kB\nBuffers:  1 kB\n";
  const m = parseMeminfo(text);
  assert.equal(m.totalKb, 6400000);
  assert.equal(m.availableKb, 1600000);
  assert.equal(m.pct, 25);
  assert.equal(parseMeminfo("MemTotal: 100 kB\n"), null, "no MemAvailable");
  assert.equal(parseMeminfo("garbage"), null);
  assert.equal(parseMeminfo("MemTotal: 0 kB\nMemAvailable: 0 kB"), null);
  assert.equal(parseMeminfo("MemTotal: 100 kB\nMemAvailable: 900 kB"), null, "more available than total is nonsense");
});

ok("readMemory: Linux reads /proc/meminfo, anything else (or a failure) falls back to os.freemem", () => {
  const os = { freemem: () => 2 * 2 ** 30, totalmem: () => 8 * 2 ** 30 };
  const linux = readMemory({ platform: "linux", readFile: () => "MemTotal: 1000 kB\nMemAvailable: 100 kB\n", os });
  assert.equal(linux.pct, 10); assert.equal(linux.source, "meminfo");
  const mac = readMemory({ platform: "darwin", readFile: () => { throw new Error("no"); }, os });
  assert.equal(mac.pct, 25); assert.equal(mac.source, "os");
  const broken = readMemory({ platform: "linux", readFile: () => { throw new Error("EACCES"); }, os });
  assert.equal(broken.pct, 25); assert.equal(broken.source, "os");
  const none = readMemory({ platform: "linux", readFile: () => "x", os: { freemem: () => NaN, totalmem: () => 0 } });
  assert.equal(none, null);
});

console.log(`\n${n} checks passed`);
