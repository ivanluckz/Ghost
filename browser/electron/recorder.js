import { EventEmitter } from "node:events";
import path from "node:path";

// Teach by showing: records what the user does across tabs while a recording is on, so it can
// be saved as a skill (src/skills.js) that Ghost-Prime replays later. The page side is
// electron/recorder-preload.cjs; this side adds where the user went (page loads, switching
// tabs), keeps the steps, and tells the tabs when to listen.
//
// Events: "change" ({ recording, count, last }) whenever the recording starts, grows or ends.

const MAX_STEPS = 300;
const WEB = /^(https?|file):/;

export class Recorder extends EventEmitter {
  steps = null; // while recording: [{ kind, … }] (see describeSteps in src/skills.js)
  #lastTab = null;
  #lastUrl = new Map(); // tab id -> last recorded URL, so reloads and in-page repeats aren't steps

  /**
   * tabs: the TabManager. paused(): true while steps should be ignored (Ghost-Prime is working:
   * its clicks are real input too). isInternal(url): pages that aren't steps (new-tab page).
   */
  constructor({ tabs, session, root, ipcMain, paused = () => false, isInternal = () => false }) {
    super();
    this.tabs = tabs;
    this.paused = paused;
    this.isInternal = isInternal;
    session.registerPreloadScript({ type: "frame", id: "gp-recorder", matches: ["http://*/*", "https://*/*", "file:///*"], filePath: path.join(root, "electron/recorder-preload.cjs") });
    ipcMain.handle("recorder:state", (e) => this.recording && !!this.#tabId(e.sender));
    ipcMain.on("recorder:step", (e, step) => {
      const id = this.#tabId(e.sender);
      if (id && this.recording && !this.paused()) this.#pageStep(id, step);
    });
    const watch = (wc) => {
      const nav = (url) => {
        const id = this.#tabId(wc);
        if (!id || !this.recording || this.paused()) return;
        this.#visit(id, url);
      };
      wc.on("did-navigate", (_e, url) => nav(url));
      wc.on("did-navigate-in-page", (_e, url, isMainFrame) => { if (isMainFrame) nav(url); });
    };
    for (const t of tabs.tabs.values()) watch(t.wc);
    tabs.on("created", watch);
  }

  get recording() { return !!this.steps; }

  start() {
    if (this.recording) return;
    const active = this.tabs.active;
    const url = active?.wc.getURL() ?? "";
    this.steps = [];
    this.#lastUrl.clear();
    this.#lastTab = this.tabs.activeId ?? null;
    if (this.#lastTab && WEB.test(url) && !this.isInternal(url)) {
      this.steps.push({ kind: "start", url, title: active.wc.getTitle() });
      this.#lastUrl.set(this.#lastTab, url);
    }
    this.#broadcast(true);
    this.#changed();
  }

  /** Ends the recording and returns its steps (null when none was on). */
  stop() {
    const steps = this.steps;
    this.steps = null;
    this.#broadcast(false);
    this.#changed();
    return steps;
  }

  #tabId(wc) {
    for (const [id, t] of this.tabs.tabs) if (t.wc === wc) return id;
    return null;
  }

  #push(step) {
    if (this.steps.length >= MAX_STEPS) return;
    this.steps.push(step);
    this.#changed();
  }

  // Doing something in a tab other than the last one means the user switched to it.
  #enter(id) {
    if (id === this.#lastTab) return;
    this.#lastTab = id;
    const wc = this.tabs.tabs.get(id)?.wc;
    const url = wc?.getURL() ?? "";
    if (!WEB.test(url) || this.isInternal(url)) return;
    this.#push({ kind: "tab", url, title: wc.getTitle() });
    this.#lastUrl.set(id, url);
  }

  #visit(id, url) {
    if (!WEB.test(url) || this.isInternal(url) || this.#lastUrl.get(id) === url) return;
    this.#enter(id);
    this.#lastUrl.set(id, url);
    // The first real page of a recording begun on a new tab is where it starts.
    this.#push(this.steps.length ? { kind: "page", url } : { kind: "start", url, title: "" });
  }

  #pageStep(id, step) {
    const s = sanitize(step);
    if (!s) return;
    this.#enter(id);
    this.#push(s);
  }

  #broadcast(on) {
    for (const t of this.tabs.tabs.values()) if (!t.wc.isDestroyed()) t.wc.send("recorder:state", on);
  }

  #changed() {
    const steps = this.steps ?? [];
    this.emit("change", { recording: this.recording, count: steps.filter((s) => s.kind !== "page").length, last: steps.at(-1) ?? null });
  }
}

// Only the fields each kind has, as short strings: the page is not trusted.
const str = (v, n) => (v == null ? undefined : String(v).replace(/\s+/g, " ").trim().slice(0, n));
function sanitize(step) {
  if (!step || typeof step !== "object") return null;
  switch (step.kind) {
    case "click": return { kind: "click", role: str(step.role, 40) || "element", name: str(step.name, 80), href: str(step.href, 300) };
    case "type": return step.secret ? { kind: "type", field: str(step.field, 60), secret: true } : { kind: "type", field: str(step.field, 60), value: str(step.value, 300) ?? "" };
    case "select": return { kind: "select", field: str(step.field, 60), value: str(step.value, 120) ?? "" };
    case "check": return { kind: "check", field: str(step.field, 60), checked: !!step.checked };
    case "file": return { kind: "file", field: str(step.field, 60) };
    case "key": return { kind: "key", key: "Enter", field: str(step.field, 60) }; // the only key the page reports
    default: return null;
  }
}
