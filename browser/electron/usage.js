import path from "node:path";
import { readJson, writeJsonAtomic } from "./json-file.js";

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
    this.data = readJson(this.file, {}) ?? {}; // a damaged file is set aside, never overwritten (electron/json-file.js)
    this.timer = null;
  }

  static month(d = new Date()) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; }

  /** One finished run: { input, output, cost } (any may be missing). */
  add(key, label, { input = 0, output = 0, cost = null } = {}) {
    const row = this.#row(key, label);
    row.tasks += 1;
    this.#tokens(row, input, output);
    if (cost != null && Number.isFinite(Number(cost))) { row.cost += Number(cost); row.costKnown = true; }
    this.#save();
  }

  /** One request, as it happens and without a task: Azure bills it also when the task fails or is stopped (meterAzure in src/providers.js). */
  count(key, label, { input = 0, output = 0 } = {}) {
    this.#tokens(this.#row(key, label), input, output);
    this.#save();
  }

  /** This month's tokens of one provider, in and out. */
  tokens(key) { const r = this.data[Usage.month()]?.[key]; return r ? r.input + r.output : 0; }

  #row(key, label) {
    const row = ((this.data[Usage.month()] ??= {})[key] ??= { label, tasks: 0, input: 0, output: 0, cost: 0, costKnown: false });
    row.label = label;
    return row;
  }

  #tokens(row, input, output) {
    row.input += Math.max(0, Math.round(Number(input) || 0));
    row.output += Math.max(0, Math.round(Number(output) || 0));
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
    const write = () => { try { writeJsonAtomic(this.file, this.data, 1); } catch {} };
    if (now) write(); else this.timer = setTimeout(write, 400);
  }
}

/** Why Azure isn't asked any more this month, as a sentence for the user, or "". limit: tokens a month (settings.azureLimit), 0 = none. */
export function azureStop(usage, limit, now = new Date()) {
  if (!limit || usage.tokens("azure") < limit) return "";
  return `Azure stops at ${limit.toLocaleString("en-GB")} tokens a month, as you set it, and ${now.toLocaleDateString("en-GB", { month: "long" })} is there. Raise it on ghost://memory (Memory & account in the app menu), or pick another AI.`;
}

/** 12345 → "12.3k", 2500000 → "2.5M". */
export const fmtTokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : String(n));
