import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import { MOTION, cleanMotion, describeLevel, effective, initialAuto, readMemory, stepAuto } from "./motion-core.js";
import { totals } from "./perf.js";

// The motion setting (settings.motion: full | calm | still | auto) and, for auto, the memory watch that lowers it.
// The decision is pure (electron/motion-core.js); this reads memory on a slow timer, only while the setting is auto,
// and tells the UI. The pages show the level as classes on their roots: .gp-rm (still; the same class the system's
// "reduce motion" sets, ui/fx-motion.css) and .gp-calm (ui/fx-motion.css), set by ui/fx-motion.js and ui/overlay-look.js.
//
// deps: { settings, saveSettings, systemReduced() → bool, tickMs?, appShare?() → 0..1 }
// Events: "change" ({ level, setting }) when the level in effect or the setting changes. Nothing is announced to the user.
export class Motion extends EventEmitter {
  #auto = initialAuto();
  #timer = null;
  #last = "";

  constructor({ settings, saveSettings, systemReduced = () => false, tickMs = MOTION.SAMPLE_MS, appShare = defaultAppShare }) {
    super();
    Object.assign(this, { settings, saveSettings, systemReduced, tickMs, appShare });
    this.settings.motion = cleanMotion(this.settings.motion);
    this.#last = this.#sig();
    this.#restart();
  }

  get setting() { return cleanMotion(this.settings.motion); }
  get level() { return this.#effective().level; }
  #effective() { return effective({ setting: this.setting, auto: this.#auto.level, systemReduced: !!this.systemReduced() }); }
  #sig() { const e = this.#effective(); return `${e.setting}|${e.level}`; }

  /** { setting, level, pct, line, systemReduced } for the UI and the settings page. */
  state() {
    const e = this.#effective();
    return { setting: e.setting, level: e.level, pct: this.#auto.pct, systemReduced: e.systemReduced,
      line: describeLevel({ setting: e.setting, level: e.level, pct: this.#auto.pct, systemReduced: e.systemReduced, heavy: this.#auto.heavy }) };
  }

  set(value) {
    this.settings.motion = cleanMotion(value);
    this.saveSettings();
    if (this.setting !== "auto") this.#auto = initialAuto();
    this.#restart();
    this.#changed();
  }

  /** One memory reading, now. Also what the timer runs. Returns the state. */
  sample(now = Date.now()) {
    if (this.setting === "auto") {
      const fake = process.env.GP_MOTION_FAKE_PCT; // tests: pretend this percentage of memory is free
      const mem = fake !== undefined && fake !== "" ? { pct: Number(fake) } : readMemory({ platform: process.platform, readFile: (p) => fs.readFileSync(p, "utf8"), os });
      if (mem) this.#auto = stepAuto(this.#auto, { pct: mem.pct, now, appShare: mem.totalKb ? this.appShare(mem.totalKb) : undefined });
      this.#changed();
    }
    return this.state();
  }

  #restart() {
    clearInterval(this.#timer);
    this.#timer = null;
    if (this.setting !== "auto") return;
    this.sample(); // right away: auto is right from the first moment, not after 30 s
    this.#timer = setInterval(() => this.sample(), this.tickMs);
    this.#timer.unref?.();
  }

  #changed() {
    const sig = this.#sig();
    if (sig === this.#last) return;
    this.#last = sig;
    this.emit("change", { level: this.level, setting: this.setting });
  }

  dispose() { clearInterval(this.#timer); this.#timer = null; }

  /** The settings page's row (electron/settings-hub.js): a four-way choice with the level in effect and why underneath. */
  hubControls() {
    return {
      motion: { title: "Motion", seg: true, k: "motion animation animations reduce reduced calm still low memory ram effects auto full",
        desc: "How much the browser moves. Calm drops the loops, particles and glow extras and keeps short fades. Still shows no motion but fades. Auto goes calm when memory runs low and still when it runs very low, and comes back on its own.",
        options: [["full", "Full"], ["calm", "Calm"], ["still", "Still"], ["auto", "Auto"]],
        get: () => this.setting, set: (v) => this.set(v), note: () => this.state().line },
    };
  }
}

// The browser's own memory as a share of the machine's (all its processes, from app.getAppMetrics).
function defaultAppShare(totalKb) {
  try { const mb = totals().mb; return totalKb > 0 && Number.isFinite(mb) ? (mb * 1024) / totalKb : undefined; } catch { return undefined; }
}
