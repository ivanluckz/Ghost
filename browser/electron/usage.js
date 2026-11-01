import fs from "node:fs";
import path from "node:path";

/**
 * What Ghost-Prime's AI use adds up to, per month and per provider: tasks, tokens in and out,
 * and the cost wherever the provider reports one (Claude, OpenRouter). Others' prices change
 * too often to guess, so they show tokens only. Kept in usage.json next to the agent's other
 * files; nothing in it is secret.
 *   { "2026-10": { "openai": { label, tasks, input, output, cost, costKnown } } }
 */
export class Usage {
  constructor(dir) {
    this.file = path.join(dir, "usage.json");
    try { this.data = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.data = {}; }
    this.timer = null;
  }

  static month(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }

  /** One finished run: { input, output, cost } (any may be missing). */
  add(key, label, { input = 0, output = 0, cost = null } = {}) {
    const m = (this.data[Usage.month()] ??= {});
    const row = (m[key] ??= { label, tasks: 0, input: 0, output: 0, cost: 0, costKnown: false });
    row.label = label;
    row.tasks += 1;
    row.input += Math.max(0, Math.round(Number(input) || 0));
    row.output += Math.max(0, Math.round(Number(output) || 0));
    if (cost != null && Number.isFinite(Number(cost))) { row.cost += Number(cost); row.costKnown = true; }
    this.#save();
  }

  /** This month's rows, busiest first, plus totals. */
  summary(month = Usage.month()) {
    const rows = Object.entries(this.data[month] ?? {}).map(([key, r]) => ({ key, ...r })).sort((a, b) => (b.input + b.output) - (a.input + a.output));
    const total = rows.reduce((t, r) => ({ tasks: t.tasks + r.tasks, tokens: t.tokens + r.input + r.output, cost: t.cost + (r.costKnown ? r.cost : 0) }), { tasks: 0, tokens: 0, cost: 0 });
    return { month, rows, total };
  }

  months() { return Object.keys(this.data).sort().reverse(); }

  clear() { this.data = {}; this.#save(true); }

  #save(now = false) {
    clearTimeout(this.timer);
    const write = () => { try { fs.writeFileSync(this.file, JSON.stringify(this.data, null, 1)); } catch {} };
    if (now) write(); else this.timer = setTimeout(write, 400);
  }
}

/** 12345 → "12.3k", 2500000 → "2.5M". */
export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
