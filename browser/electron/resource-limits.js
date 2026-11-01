import { EventEmitter } from "node:events";
import os from "node:os";
import { webContents as allWebContents } from "electron";
import { processMetrics, totals } from "./perf.js";

// Resource limits and hot tabs (like Opera GX's): soft limits on the browser's memory and CPU.
//   - over the RAM limit, the least recently used background tabs are put to sleep: their renderer
//     process is ended, the tab keeps its title, icon and history, and it reloads when shown again
//   - over the CPU limit (for a few seconds running), the hungriest background tabs are frozen with
//     gaming mode's freeze (electron/gaming.js) until you switch to them
// Never touched: the tabs on screen, tabs playing sound, pinned tabs, Discord, and tabs Ghost-Prime
// (or a background task) is working in (spare()). Only this window's own tabs, found through their
// webContents, are ever slept: nothing is killed by process name.
// ghost://performance lists tabs by CPU and memory, with Sleep / Close and "Kill hot tabs".
//
// deps: { tabs, settings, saveSettings, gaming, spare(tab) → leave it alone }
// Events: "limit" ({ kind: "ram" | "cpu", text, tabs }) when a limit kicks in, "change".

const GB = 1024; // MB
export const LIMIT_DEFAULTS = {
  on: false,
  ramGb: Math.min(16, Math.max(2, Math.round(os.totalmem() / 2 ** 30 / 2))), // half the machine's memory
  cpu: 80, // % of all cores
};
const TICK = Number(process.env.GP_LIMITS_TICK) || 3000;
// CPU readings (perf.js, from app.getAppMetrics) are % of the whole machine, like Task Manager's.
const HOT_CORE = 40, HOT_MB = 400; // a hot tab for "Kill hot tabs": 40% of one core, or 400 MB

export class ResourceLimits extends EventEmitter {
  #held = new Set(); // webContents frozen for the CPU limit
  #timer = null;
  #last = null; // { at, metrics }
  #ramWait = 0;
  #cpuWait = 0;
  #cpuOver = 0;
  #stuckAt = 0;
  #ticks = 0;

  constructor({ tabs, settings, saveSettings, gaming, spare = () => false }) {
    super();
    Object.assign(this, { tabs, settings, saveSettings, gaming, spare });
    this.cores = Math.max(1, os.cpus().length);
    tabs.on("change", () => this.#onTabs());
    this.#arm();
  }

  get options() { return { ...LIMIT_DEFAULTS, ...(this.settings.limits ?? {}) }; }

  setOptions(patch) {
    const o = { ...this.options, ...patch };
    o.on = !!o.on;
    o.ramGb = Math.min(256, Math.max(0.25, Number(o.ramGb) || LIMIT_DEFAULTS.ramGb));
    o.cpu = Math.min(100, Math.max(5, Math.round(Number(o.cpu) || LIMIT_DEFAULTS.cpu)));
    this.settings.limits = o;
    this.saveSettings();
    if (!o.on) this.#releaseAll();
    this.#arm();
    this.emit("change");
  }

  #arm() {
    clearInterval(this.#timer);
    this.#timer = this.options.on ? setInterval(() => this.#tick(), TICK) : null;
  }

  // Readings: fresh unless one was taken a moment ago (CPU is measured since the last reading).
  #metrics() {
    if (this.#last && Date.now() - this.#last.at < 1500) return this.#last.metrics;
    this.#last = { at: Date.now(), metrics: processMetrics() };
    return this.#last.metrics;
  }

  #front(t) {
    const split = this.tabs.splitVisible && this.tabs.split ? [this.tabs.split.left, this.tabs.split.right] : [];
    return t.id === this.tabs.activeId || split.includes(t.id);
  }

  // Why a tab is left alone by the limits (null: it can sleep or be frozen).
  #protectedWhy(t) {
    if (t.wc.isDestroyed()) return "closed";
    if (this.#front(t)) return "on screen";
    if (t.wc.isCurrentlyAudible()) return "playing sound";
    if (t.pinned) return "pinned";
    if (this.spare(t)) return "in use by Ghost-Prime";
    if (!/^https?:/i.test(t.wc.getURL())) return "built-in page";
    return null;
  }

  /** Every tab with its process's CPU and memory, plus the browser's totals. */
  usage() {
    const metrics = this.#metrics();
    const byPid = new Map(metrics.map((m) => [m.pid, m]));
    const perPid = new Map();
    for (const w of allWebContents.getAllWebContents()) if (!w.isDestroyed()) { const p = w.getOSProcessId(); perPid.set(p, (perPid.get(p) ?? 0) + 1); }
    const rows = [...this.tabs.tabs.values()].filter((t) => !t.wc.isDestroyed()).map((t) => {
      const pid = t.asleep ? 0 : t.wc.getOSProcessId();
      const m = byPid.get(pid);
      return { id: t.id, title: t.title, url: t.wc.getURL(), favicon: t.favicon, pid, cpu: m?.cpu ?? 0, mb: m?.mb ?? 0,
        shared: (perPid.get(pid) ?? 0) > 1, asleep: !!t.asleep, frozen: this.#held.has(t.wc) || !!this.gaming?.isFrozen(t.wc),
        front: this.#front(t), protected: this.#protectedWhy(t), lastUsed: t.lastUsed ?? 0 };
    });
    const tot = totals(metrics);
    return { rows, totals: { ...tot, cpuPct: tot.cpu }, cores: this.cores, options: this.options };
  }

  /** Extra fields for a tab in the strip's list. */
  decorate(t) {
    const tab = this.tabs.tabs.get(t.id);
    return tab?.asleep ? { asleep: true } : tab && this.#held.has(tab.wc) ? { throttled: true } : {};
  }

  /**
   * Puts a background tab to sleep through the tab manager (electron/tabs.js sleep): its page is
   * swapped for an empty one, so its renderer process ends, and its history, scroll and form state
   * come back when it's shown. A process shared with a tab that can't sleep is left running.
   * force: the user asked for this tab (it may be playing sound or pinned, but not on screen).
   */
  sleep(id, { force = false } = {}) {
    const t = this.tabs.tabs.get(id);
    if (!t || t.asleep || t.wc.isDestroyed()) return false;
    const why = this.#protectedWhy(t);
    if (why && !(force && !["on screen", "closed", "built-in page"].includes(why))) return false;
    const pid = t.wc.getOSProcessId();
    if (!pid) return false;
    const tabByWc = new Map([...this.tabs.tabs.values()].map((x) => [x.wc, x]));
    const mates = allWebContents.getAllWebContents().filter((w) => !w.isDestroyed() && w !== t.wc && w.getOSProcessId() === pid);
    // Same-site tabs can share a process; they all sleep together, or none do.
    if (mates.some((w) => !tabByWc.has(w) || (!force && this.#protectedWhy(tabByWc.get(w))) || this.#front(tabByWc.get(w)))) return false;
    if (process.env.GP_PERF === "1") console.log("[limits] sleeping", t.wc.getURL(), `pid ${pid}`);
    let slept = false;
    for (const x of [t, ...mates.map((w) => tabByWc.get(w))]) {
      this.#held.delete(x.wc);
      if (this.tabs.sleep(x.id) && x === t) slept = true;
    }
    this.emit("change");
    return slept;
  }

  /** "Kill hot tabs": the hungriest background tabs go to sleep. → how many did */
  killHot(max = 3) {
    const hot = this.usage().rows.filter((r) => !r.asleep && !r.front && !r.protected && (r.cpu * this.cores >= HOT_CORE || r.mb >= HOT_MB))
      .sort((a, b) => (b.cpu * 20 + b.mb) - (a.cpu * 20 + a.mb));
    let n = 0;
    for (const r of hot) { if (n >= max) break; if (this.sleep(r.id)) n++; }
    return n;
  }

  close(id) { if (this.tabs.tabs.has(id)) this.tabs.close(id); }

  // A frozen tab shown again thaws. (A sleeping one wakes itself when shown: electron/tabs.js.)
  #onTabs() {
    for (const t of this.tabs.tabs.values()) {
      if (t.wc.isDestroyed()) continue;
      if (this.#held.has(t.wc) && this.#front(t)) { this.#held.delete(t.wc); this.gaming?.thaw(t.wc); }
    }
    for (const wc of this.#held) if (wc.isDestroyed()) this.#held.delete(wc);
  }

  #releaseAll() {
    for (const wc of this.#held) if (!wc.isDestroyed() && !this.gaming?.isOn) this.gaming?.thaw(wc);
    this.#held.clear();
    this.tabs.notify();
  }

  async #tick() {
    const o = this.options;
    if (!o.on) return;
    const { rows, totals: tot } = this.usage();
    const now = Date.now();
    const candidates = rows.filter((r) => !r.asleep && !r.protected);
    // Gaming mode thawing everything (turning off) drops our holds too.
    for (const wc of this.#held) if (!this.gaming?.isFrozen(wc)) this.#held.delete(wc);
    if (++this.#ticks % 2 === 0) for (const wc of this.#held) this.gaming?.reassert(wc);

    // Memory: least recently used first, until enough is (about to be) freed.
    const limitMb = o.ramGb * GB;
    if (tot.mb > limitMb && now > this.#ramWait) {
      let over = tot.mb - limitMb;
      const slept = [];
      for (const r of [...candidates].sort((a, b) => a.lastUsed - b.lastUsed)) {
        if (over <= 0) break;
        if (this.sleep(r.id)) { slept.push(r); over -= r.shared ? r.mb / 2 : r.mb; }
      }
      if (slept.length) {
        this.#ramWait = now + Math.max(8000, TICK * 2); // memory takes a moment to come back
        this.#warn("ram", `Memory over ${fmtGb(limitMb)}: put ${slept.length} background tab${slept.length === 1 ? "" : "s"} to sleep`, slept);
      } else if (now - this.#stuckAt > 120_000) {
        this.#stuckAt = now;
        this.#warn("ram", `Memory is over ${fmtGb(limitMb)}, but no background tab can sleep`, []);
      }
    }

    // CPU: over the limit for two readings running, freeze the hottest background tabs.
    const cpuPct = tot.cpu;
    this.#cpuOver = cpuPct > o.cpu ? this.#cpuOver + 1 : 0;
    if (this.#cpuOver >= 2 && now > this.#cpuWait && this.gaming && !this.gaming.isOn) {
      let over = cpuPct - o.cpu;
      const held = [];
      for (const r of candidates.filter((r) => r.cpu * this.cores >= 5 && !r.frozen).sort((a, b) => b.cpu - a.cpu)) {
        if (over <= 0) break;
        const wc = this.tabs.tabs.get(r.id)?.wc;
        if (!wc) continue;
        await this.gaming.freeze(wc);
        if (!this.gaming.isFrozen(wc)) continue;
        this.#held.add(wc);
        held.push(r);
        over -= r.cpu;
      }
      if (held.length) {
        this.#cpuWait = now + Math.max(6000, TICK * 2);
        this.#warn("cpu", `CPU over ${o.cpu}%: paused ${held.length} background tab${held.length === 1 ? "" : "s"}`, held);
        this.tabs.notify();
      }
    }
  }

  #warn(kind, text, list) {
    if (process.env.GP_PERF === "1") console.log(`[limits] ${text}`);
    this.lastWarning = { kind, text, at: Date.now(), tabs: list.map((r) => r.title) };
    this.emit("limit", this.lastWarning);
    this.emit("change");
  }
}

const fmtGb = (mb) => `${(mb / GB).toFixed(mb % GB ? 1 : 0)} GB`;

// ---------- ghost://performance ----------

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, ""); } catch { return url; } };
const fmtMb = (mb) => (mb >= GB ? `${(mb / GB).toFixed(2)} GB` : `${Math.round(mb)} MB`);

/**
 * The page and its actions. h: internal.js's helpers { html, back, page, token, theme }.
 * Actions: sleep / close / wake ?id=, kill, save (POST: on, ramGb, cpu).
 */
export function performancePage(limits, { action, url, form, tabs }, h) {
  const id = url.searchParams.get("id");
  if (action === "sleep" && id) return h.back(`ghost://performance?n=${limits.sleep(id, { force: true }) ? "slept" : "busy"}`);
  if (action === "close" && id) { limits.close(id); return h.back("ghost://performance"); }
  if (action === "wake" && id) { tabs.activate(id); return h.back("ghost://performance"); }
  if (action === "kill") return h.back(`ghost://performance?n=killed:${limits.killHot()}`);
  if (action === "save" && form) {
    limits.setOptions({ on: form.has("on"), ramGb: Number(form.get("ramGb")), cpu: Number(form.get("cpu")) });
    return h.back("ghost://performance?n=saved");
  }
  const u = limits.usage();
  const o = u.options;
  const n = url.searchParams.get("n") ?? "";
  const note = n === "slept" ? "Put to sleep. It reloads when you open it."
    : n === "busy" ? "That tab can't sleep right now (it's on screen, or shares a process with a tab that is)."
    : n.startsWith("killed:") ? (n === "killed:0" ? "No hot background tabs right now." : `Put ${n.slice(7)} hot tab${n === "killed:1" ? "" : "s"} to sleep.`)
    : n === "saved" ? "Saved." : "";
  const t = h.token;
  const rows = u.rows.sort((a, b) => (b.asleep ? -1 : b.cpu * 20 + b.mb) - (a.asleep ? -1 : a.cpu * 20 + a.mb)).map((r) => {
    const hot = !r.asleep && (r.cpu * u.cores >= HOT_CORE || r.mb >= HOT_MB);
    const state = r.asleep ? "asleep" : r.frozen ? "paused" : r.protected ?? "";
    const btns = r.asleep ? `<a class="gp-btn gp-btn-glass sm" href="ghost://performance/wake?id=${r.id}&t=${t}">Open</a>`
      : r.front ? "" : `<a class="gp-btn gp-btn-glass sm" href="ghost://performance/sleep?id=${r.id}&t=${t}">Sleep</a>`;
    return `<div class="row${hot ? " hot" : ""}" data-tab="${esc(r.id)}"><div class="main"><a href="ghost://performance/wake?id=${r.id}&t=${t}">${esc(r.title || r.url)}</a>
      <small>${esc(hostOf(r.url))}${state ? ` · ${esc(state)}` : ""}${r.shared && !r.asleep ? " · shares a process" : ""}</small></div>
      <span class="meta">${r.asleep ? "—" : `${r.cpu.toFixed(r.cpu < 10 ? 1 : 0)}% CPU · ${fmtMb(r.mb)}`}</span>
      ${btns}<a class="gp-btn gp-btn-ghost sm" href="ghost://performance/close?id=${r.id}&t=${t}">Close</a></div>`;
  }).join("");
  const warn = limits.lastWarning && Date.now() - limits.lastWarning.at < 10 * 60_000 ? `<p class="lede warn">${esc(limits.lastWarning.text)} (${new Date(limits.lastWarning.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })})</p>` : "";
  return h.html(h.page({ title: "Performance", theme: h.theme, style: `
    .row.hot .meta { color: var(--gp-danger); } .row .meta { min-width: 130px; text-align: right; }
    .warn { color: var(--gp-accent-ink); } .lim { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; padding: 10px 12px; }
    .lim input[type=number] { width: 70px; height: 32px; border-radius: 10px; border: 0; padding: 0 10px; color: var(--gp-text-1); background: var(--gp-hover); box-shadow: inset 0 0 0 1px var(--gp-line-2); font: 400 13px var(--gp-ui); }
    .lim label { display: flex; gap: 8px; align-items: center; font-size: 13px; color: var(--gp-text-2); }`, body: `
    <h1>Hot <span>tabs</span></h1>
    <p class="lede" id="totals">${u.totals.cpuPct}% CPU (of ${u.cores} cores) · ${fmtMb(u.totals.mb)} memory across ${u.totals.processes} processes</p>
    ${warn}${note ? `<p class="lede" id="note">${esc(note)}</p>` : ""}
    <div class="bar"><a class="gp-btn gp-btn-primary sm" id="kill" href="ghost://performance/kill?t=${t}" title="Puts the hungriest background tabs to sleep (up to 3)">Kill hot tabs</a>
      <a class="gp-btn gp-btn-glass sm" href="ghost://performance">Refresh</a></div>
    <div class="card" id="tabs">${rows || '<p class="day">No tabs</p>'}</div>
    <div class="card"><p class="day">Resource limits</p>
      <form method="post" action="ghost://performance/save" class="lim"><input type="hidden" name="t" value="${t}">
        <label><input type="checkbox" name="on" ${o.on ? "checked" : ""}> Limits on</label>
        <label>RAM limit <input type="number" name="ramGb" min="0.25" step="0.25" value="${o.ramGb}"> GB</label>
        <label>CPU limit <input type="number" name="cpu" min="5" max="100" step="5" value="${o.cpu}"> %</label>
        <button class="gp-btn gp-btn-glass sm" type="submit">Save</button></form>
      <p class="lede" style="padding:0 12px 6px;margin:0">Over the RAM limit, the least recently used background tabs go to sleep (they reload when you open them). Over the CPU limit, the busiest background tabs are paused until you switch to them. Tabs on screen or playing sound, Discord, and tabs Ghost-Prime is working in are left alone.</p></div>
    <script>let dirty = false; document.addEventListener("input", () => { dirty = true; }); // never refresh over a half-edited form
      setInterval(() => { if (!dirty && !document.querySelector("form :focus") && !document.hidden) location.replace("ghost://performance"); }, 4000);</script>` }));
}
