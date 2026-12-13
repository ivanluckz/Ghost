// The motion setting and the memory-pressure decision behind its "auto" choice. Pure: no Electron, no timers,
// no globals, so test/motion.js runs it directly. The main-process side is electron/motion.js.
//
//   full   everything on (the default, so nothing changes for people who never touch it)
//   calm   no decorative loops, particles or glow extras, short fades only, the ghost's idle pauses
//   still  what the system's "reduce motion" gives (.gp-rm): opacity-only or nothing
//   auto   follows free memory: calm when it runs low, still when it runs very low, and back up slowly
//
// Levels reach the pages as classes on the UI roots: .gp-rm for still (the class the kit already styles), .gp-calm for calm.

export const SETTINGS = ["full", "calm", "still", "auto"];
export const LEVELS = ["full", "calm", "still"]; // best to least motion; index = "how much we have given up"

// Every number the automatic choice uses, in one place. Percentages are of memory still available.
export const MOTION = {
  SAMPLE_MS: 30_000,      // how often memory is read while the setting is auto
  CALM_BELOW: 15,         // under this much available: step down to calm
  STILL_BELOW: 8,         // under this much: step down to still
  CALM_UP_ABOVE: 20,      // calm goes back to full only above this ...
  STILL_UP_ABOVE: 12,     // ... and still goes back to calm only above this
  UP_AFTER_MS: 60_000,    // ... and only after being above it for this long, without a dip
  APP_HEAVY_ABOVE: 0.40,  // the browser alone using this share of the machine's memory holds at least calm
  APP_LIGHT_BELOW: 0.30,  // ... until it falls under this share
};

export const cleanMotion = (v) => (SETTINGS.includes(v) ? v : "full");

const valid = (x) => typeof x === "number" && Number.isFinite(x) && x >= 0 && x <= 100;
const worse = (a, b) => LEVELS.indexOf(a) > LEVELS.indexOf(b);

/** The level a reading calls for on its own, with no history. */
export const levelForPct = (pct) => (pct < MOTION.STILL_BELOW ? "still" : pct < MOTION.CALM_BELOW ? "calm" : "full");

export const initialAuto = () => ({ level: "full", upSince: null, heavy: false, pct: null });

/**
 * One step of the automatic choice. state is what this returned last time; reading is { pct, now, appShare? }:
 * pct is the percentage of memory available, now is a clock in ms, appShare (0..1) is the browser's own share.
 * Down is immediate. Up is one level at a time, only after a whole minute above the higher threshold.
 * A bad reading changes nothing (it neither steps nor restarts the minute).
 */
export function stepAuto(state, { pct, now, appShare } = {}) {
  if (!valid(pct) || !Number.isFinite(now)) return state;
  let heavy = state.heavy;
  if (typeof appShare === "number" && Number.isFinite(appShare)) {
    if (appShare >= MOTION.APP_HEAVY_ABOVE) heavy = true;
    else if (appShare < MOTION.APP_LIGHT_BELOW) heavy = false;
  }
  // A browser that is itself most of the machine's memory counts as pressure, however much cache is reclaimable.
  const p = heavy ? Math.min(pct, MOTION.CALM_BELOW - 1) : pct;
  const want = levelForPct(p);
  if (worse(want, state.level)) return { level: want, upSince: null, heavy, pct };
  const up = state.level === "still" ? MOTION.STILL_UP_ABOVE : state.level === "calm" ? MOTION.CALM_UP_ABOVE : Infinity;
  if (!(p > up)) return { ...state, upSince: null, heavy, pct };
  const since = state.upSince ?? now;
  if (now - since >= MOTION.UP_AFTER_MS) return { level: LEVELS[LEVELS.indexOf(state.level) - 1], upSince: null, heavy, pct };
  return { ...state, upSince: since, heavy, pct };
}

/** The level in effect: a fixed choice, or auto's; the system's own "reduce motion" is a floor under all of them. */
export function effective({ setting, auto, systemReduced = false }) {
  const s = cleanMotion(setting);
  const base = s === "auto" ? (LEVELS.includes(auto) ? auto : "full") : s;
  return { level: systemReduced ? "still" : base, setting: s, systemReduced: !!systemReduced };
}

const cap = (w) => w[0].toUpperCase() + w.slice(1);

/** The one line under the control: the level in effect and why. */
export function describeLevel({ setting, level, pct = null, systemReduced = false, heavy = false }) {
  if (systemReduced) return `${cap(level)}: your system asks for reduced motion`;
  if (setting === "auto") {
    if (heavy && level !== "full") return `Auto: ${level}, the browser is using a lot of memory`;
    return valid(pct) ? `Auto: ${level}, ${Math.round(pct)} % memory free` : `Auto: ${level}, memory not measured yet`;
  }
  return setting === "full" ? "Full: all effects on" : `${cap(level)}: your choice`;
}

// ---------- Reading memory ----------

/** /proc/meminfo text → { totalKb, availableKb, pct } or null. MemAvailable counts reclaimable cache; MemFree does not. */
export function parseMeminfo(text) {
  const grab = (key) => { const m = new RegExp(`^${key}:\\s+(\\d+)\\s*kB`, "m").exec(String(text)); return m ? Number(m[1]) : null; };
  const totalKb = grab("MemTotal"), availableKb = grab("MemAvailable");
  if (!totalKb || availableKb == null || availableKb > totalKb) return null;
  return { totalKb, availableKb, pct: (availableKb / totalKb) * 100 };
}

/**
 * Free memory as a percentage. Linux: MemAvailable. Elsewhere, or when that cannot be read: os.freemem / os.totalmem.
 * deps are injectable for tests: { platform, readFile(path) → text, os: { freemem, totalmem } }.
 * Returns { pct, totalKb, source: "meminfo" | "os" } or null.
 */
export function readMemory({ platform, readFile, os }) {
  if (platform === "linux") {
    try { const m = parseMeminfo(readFile("/proc/meminfo")); if (m) return { pct: m.pct, totalKb: m.totalKb, source: "meminfo" }; } catch {}
  }
  try {
    const free = os.freemem(), total = os.totalmem();
    if (Number.isFinite(free) && Number.isFinite(total) && total > 0 && free >= 0 && free <= total) return { pct: (free / total) * 100, totalKb: total / 1024, source: "os" };
  } catch {}
  return null;
}
