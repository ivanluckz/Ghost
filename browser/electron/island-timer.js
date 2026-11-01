import { EventEmitter } from "node:events";

/**
 * A countdown on the island: a plain timer, or a focus session (focus, then a short break).
 * Lives in the main process so the pill and the expanded panel show the same thing.
 * state: { kind: "timer" | "focus" | "break", label, total, endsAt, left, paused } or null.
 * Emits "change" on every start/pause/stop, and "done" ({ kind, label }) when one runs out.
 */
export class IslandTimer extends EventEmitter {
  state = null;
  #t = null;

  start(minutes, { kind = "timer", label } = {}) {
    const total = Math.round(Math.max(0.1, Math.min(600, Number(minutes) || 0)) * 60000);
    this.state = { kind, label: label ?? (kind === "focus" ? "Focus" : kind === "break" ? "Break" : `${fmtMin(total)} timer`), total, endsAt: Date.now() + total, left: total, paused: false };
    this.#arm();
    this.emit("change", this.state);
  }

  pause() {
    const s = this.state;
    if (!s || s.paused) return;
    s.left = Math.max(0, s.endsAt - Date.now());
    s.paused = true;
    clearTimeout(this.#t);
    this.emit("change", s);
  }

  resume() {
    const s = this.state;
    if (!s?.paused) return;
    s.endsAt = Date.now() + s.left;
    s.paused = false;
    this.#arm();
    this.emit("change", s);
  }

  /** ms: added to the time left (negative takes off). */
  add(ms) {
    const s = this.state;
    if (!s) return;
    if (s.paused) s.left = Math.max(1000, s.left + ms); else s.endsAt = Math.max(Date.now() + 1000, s.endsAt + ms);
    s.total = Math.max(s.total, s.paused ? s.left : s.endsAt - Date.now());
    if (!s.paused) this.#arm();
    this.emit("change", s);
  }

  stop() {
    if (!this.state) return;
    clearTimeout(this.#t);
    this.state = null;
    this.emit("change", null);
  }

  #arm() {
    clearTimeout(this.#t);
    this.#t = setTimeout(() => this.#finish(), Math.max(0, this.state.endsAt - Date.now()));
  }

  #finish() {
    const { kind, label } = this.state;
    this.state = null;
    this.emit("done", { kind, label });
    // A focus session runs into a 5-minute break; the break just ends.
    if (kind === "focus") this.start(5, { kind: "break" });
    else this.emit("change", null);
  }
}

export const fmtMin = (ms) => {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}` : `${Math.max(1, m)} min`;
};
