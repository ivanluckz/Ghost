import { EventEmitter } from "node:events";
import { webContents as allWebContents } from "electron";
import { processMetrics, totals } from "./perf.js";

// Gaming mode: the browser gets out of the way of a game (a web game, or cloud gaming in a tab).
//   - background tabs are frozen (no scripts or timers) until you switch to them; tabs playing
//     sound, Discord, and tabs Ghost-Prime is working in are left alone
//   - scheduled tasks, page watchers and queued background tasks wait; downloads can pause
//   - other tabs can be muted
//   - the UI drops its glass blur and ambient animations (body.gaming, ui/fx-gaming.css)
//   - the island shows the game tab's frame rate and the browser's CPU and memory
// Freezing uses the page's lifecycle state over the debugger protocol. In this app Chromium can
// accept that and still let the page run, so each freeze is checked: a page that still answers
// has its JavaScript paused through the debugger instead (only when it has a process of its own,
// so nothing else is paused with it).
//
// deps: { tabs, settings, saveSettings, downloads, busy() → true while the agent works }
// Events: "change" (on/off or options), "stats" ({ fps, cpu, mb }) every second while on.

export const GAMING_DEFAULTS = { freezeTabs: true, pauseTasks: true, pauseDownloads: false, muteOthers: false, hud: true, autoSites: [] };
// Sites that look like games: visiting one offers gaming mode.
export const GAME_SITES = /(^|\.)(poki\.com|crazygames\.com|now\.gg|play\.geforcenow\.com|xbox\.com|itch\.io|kongregate\.com|armorgames\.com|miniclip\.com|krunker\.io|slither\.io|agar\.io|diep\.io|shellshock\.io|chess\.com|lichess\.org|y8\.com|coolmathgames\.com|boosteroid\.com|games\.app|playhop\.com)$/;

const FPS_PROBE = `(() => {
  if (!window.__gpFps) {
    let frames = 0, since = performance.now();
    const tick = () => { frames++; window.__gpFpsRaf = requestAnimationFrame(tick); };
    window.__gpFpsRaf = requestAnimationFrame(tick);
    window.__gpFps = { take() { const now = performance.now(), fps = frames * 1000 / (now - since); frames = 0; since = now; return Math.round(fps); },
      stop() { cancelAnimationFrame(window.__gpFpsRaf); delete window.__gpFps; } };
  }
  return window.__gpFps.take();
})()`;

export class GamingMode extends EventEmitter {
  isOn = false;
  #frozen = new Set(); // webContents frozen by gaming mode
  #paused = new Set(); // …of those, the ones held by pausing their JavaScript
  #muted = new Set(); // tabs muted by gaming mode
  #pausedDownloads = new Set();
  #timer = null;
  #autoOn = false; // turned on by visiting an auto site (and off again when leaving it)

  constructor({ tabs, settings, saveSettings, downloads, busy = () => false, keep = () => false }) {
    super();
    Object.assign(this, { tabs, settings, saveSettings, downloads, busy, keep });
    processMetrics(); // prime the CPU readings
    tabs.on("change", () => this.#sync());
  }

  get options() { return { ...GAMING_DEFAULTS, ...(this.settings.gaming ?? {}) }; }

  setOptions(patch) {
    this.settings.gaming = { ...this.options, ...patch };
    this.saveSettings();
    if (this.isOn) { this.#release(); this.#sync(); }
    this.emit("change");
  }

  set(on, { auto = false } = {}) {
    on = !!on;
    if (on === this.isOn) return;
    this.isOn = on;
    this.#autoOn = on && auto;
    if (on) {
      const o = this.options;
      if (o.pauseDownloads) for (const d of this.downloads.list()) if (d.state === "progressing" && !d.paused) { this.downloads.pause(d.id); this.#pausedDownloads.add(d.id); }
      this.#timer = setInterval(() => this.#tick(), 1000);
      this.#sync();
    } else {
      clearInterval(this.#timer);
      this.#release();
      for (const id of this.#pausedDownloads) this.downloads.resume(id);
      this.#pausedDownloads.clear();
      this.#stopProbe();
    }
    this.emit("change");
  }

  toggle() { this.set(!this.isOn); }

  /** Re-checks which tabs to freeze (call when the agent starts or stops working). */
  refresh() { return this.#sync(); }

  /** Auto sites: on when the active tab is on one, off again when you leave it (if it turned on by itself). */
  checkAuto(url) {
    let host = "";
    try { host = new URL(url).hostname.replace(/^www\./, ""); } catch {}
    const auto = !!host && this.options.autoSites.includes(host);
    if (auto && !this.isOn) this.set(true, { auto: true });
    else if (!auto && this.isOn && this.#autoOn) this.set(false);
  }

  /** Whether a site looks like a game (to offer gaming mode). */
  static isGameSite(url) {
    try { return GAME_SITES.test(new URL(url).hostname.replace(/^www\./, "")); } catch { return false; }
  }

  // Freeze what's in the background, thaw what's in front; mute others if asked.
  async #sync() {
    if (!this.isOn) return;
    const o = this.options;
    const active = this.tabs.activeId;
    const split = this.tabs.split ? [this.tabs.split.left, this.tabs.split.right] : [];
    const agentBusy = this.busy(); // the agent reads and drives tabs: nothing frozen meanwhile
    for (const t of this.tabs.tabs.values()) {
      const wc = t.wc;
      if (wc.isDestroyed()) continue;
      const front = t.id === active || split.includes(t.id);
      const spare = front || agentBusy || wc.isCurrentlyAudible() || this.keep(t);
      if (o.freezeTabs && !spare) await this.#freeze(wc, () => this.isOn && t.id !== this.tabs.activeId && ![this.tabs.split?.left, this.tabs.split?.right].includes(t.id));
      else await this.#thaw(wc);
      if (o.muteOthers && !front && !wc.audioMuted) { wc.setAudioMuted(true); this.#muted.add(t.id); }
      if (front && this.#muted.has(t.id)) { wc.setAudioMuted(false); this.#muted.delete(t.id); }
    }
    this.emit("change");
  }

  // Whether a page still runs script (a frozen or paused one can't answer).
  #answers(wc) {
    return Promise.race([wc.executeJavaScript("1").then(() => true, () => true), new Promise((r) => setTimeout(() => r(false), 350))]);
  }

  // Another page or view in the same renderer process would be paused with it.
  #sharesProcess(wc) {
    const pid = wc.getOSProcessId();
    return allWebContents.getAllWebContents().some((o) => o !== wc && !o.isDestroyed() && o.getOSProcessId() === pid && !this.#paused.has(o));
  }

  // still(): whether it is still meant to be frozen. That takes a moment, and a new tab loads (and counts as one in the
  // background) before it is activated: it would be held just when it has come to the front, and #thaw was already here.
  async #freeze(wc, still = () => true) {
    if (this.#frozen.has(wc)) return;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Page.setWebLifecycleState", { state: "frozen" });
      const runs = await this.#answers(wc);
      if (!still()) return void (await wc.debugger.sendCommand("Page.setWebLifecycleState", { state: "active" }));
      if (runs) {
        if (this.#sharesProcess(wc)) return; // can't hold it without holding others: leave it running
        await wc.debugger.sendCommand("Debugger.enable");
        await wc.debugger.sendCommand("Debugger.pause");
        this.#paused.add(wc);
      }
      if (process.env.GP_PERF === "1") console.log("[gaming] froze", wc.getURL());
      this.#frozen.add(wc);
      wc.once("destroyed", () => this.#frozen.delete(wc));
      if (!still()) await this.#thaw(wc);
    } catch (err) { if (process.env.GP_PERF === "1") console.warn("[gaming] freeze:", err.message); } // DevTools open on it, or a page that can't be frozen
  }

  // (Re)applies a freeze; another debugging client coming or going can detach our session.
  async #assertFrozen(wc) {
    if (wc.isDestroyed()) return;
    try {
      if (!wc.debugger.isAttached()) wc.debugger.attach("1.3");
      await wc.debugger.sendCommand("Page.setWebLifecycleState", { state: "frozen" });
    } catch (err) { if (process.env.GP_PERF === "1") console.warn("[gaming] freeze:", err.message); }
  }

  async #thaw(wc) {
    if (!this.#frozen.has(wc)) return;
    this.#frozen.delete(wc);
    if (process.env.GP_PERF === "1") console.log("[gaming] thawed", wc.getURL());
    // The session stays attached: the tab shares it with the sign-in shim and dark mode (identity.js, darkmode.js).
    try {
      if (this.#paused.delete(wc)) { await wc.debugger.sendCommand("Debugger.resume"); await wc.debugger.sendCommand("Debugger.disable"); }
      await wc.debugger.sendCommand("Page.setWebLifecycleState", { state: "active" });
    } catch {}
  }

  #release() {
    for (const wc of [...this.#frozen]) this.#thaw(wc);
    for (const id of this.#muted) this.tabs.tabs.get(id)?.wc.setAudioMuted(false);
    this.#muted.clear();
    this.tabs.notify();
  }

  get frozenCount() { return this.#frozen.size; }

  // Resource limits (resource-limits.js) borrow the same freeze for background tabs over the CPU limit.
  freeze(wc, still) { return this.#freeze(wc, still); }
  thaw(wc) { return this.#thaw(wc); }
  isFrozen(wc) { return this.#frozen.has(wc); }
  reassert(wc) { if (this.#frozen.has(wc) && !this.#paused.has(wc)) return this.#assertFrozen(wc); }

  #ticks = 0;
  async #tick() {
    if (this.busy()) this.#sync(); // the agent started: thaw everything for it
    // Chromium ignores a freeze while a tab counts as visible (e.g. a debugging client is
    // attached for a moment), so frozen tabs are told again every couple of seconds.
    else if (++this.#ticks % 2 === 0) for (const wc of this.#frozen) if (!this.#paused.has(wc)) this.#assertFrozen(wc);
    const t = totals(processMetrics());
    let fps = null;
    if (this.options.hud) {
      const wc = this.tabs.active?.wc;
      if (wc && !wc.isDestroyed() && /^https?:|^file:/.test(wc.getURL())) fps = await wc.executeJavaScript(FPS_PROBE).catch(() => null);
    }
    this.emit("stats", { fps, cpu: t.cpu, mb: t.mb, frozen: this.#frozen.size });
  }

  #stopProbe() {
    for (const t of this.tabs.tabs.values()) if (!t.wc.isDestroyed()) t.wc.executeJavaScript("window.__gpFps?.stop()").catch(() => {});
  }
}
