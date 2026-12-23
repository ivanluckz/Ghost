import { EventEmitter } from "node:events";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { BrowserWindow } from "electron";
import { readJson, writeJsonAtomic } from "./json-file.js";
import { parseNumber, signature, test, describeCondition } from "../src/watch-conditions.js";

export { parseNumber, describeCondition };

// Page watchers: "tell me when this drops under $200", "…when it's back in stock". The agent sets
// one up once (watch_page), choosing where on the page the value is; after that the checks need no
// AI: a hidden window loads the page in the browser's own session (so sign-ins count), reads that
// spot, and compares. When the condition becomes true you get a Windows notification.
//
// A watcher: { id, url, label, selector, kind: "number" | "text", op, value, everyMinutes,
//              last: { value, text, at, ok }, history: [{ at, value }], triggered, created }
// ops: below, above (numbers) · changes · contains, missing (text on the page or in the spot)

const MIN_EVERY = 5;
const LOAD_MS = 25_000;
const SETTLE_MS = 2500;

// Runs in the page: the watched spot's text, or the whole page's when there's no selector.
const READ = (selector) => {
  const el = selector ? document.querySelector(selector) : null;
  const text = (el ? el.innerText : document.body?.innerText ?? "").replace(/\s+/g, " ").trim();
  return { found: !selector || !!el, text: text.slice(0, 4000), title: document.title };
};

export class Watchers extends EventEmitter {
  #busy = false;

  constructor({ dir, partition }) {
    super();
    this.partition = partition;
    this.file = path.join(dir, "watchers.json");
    this.items = readJson(this.file, []); // a damaged file is set aside, never overwritten (electron/json-file.js)
    if (!Array.isArray(this.items)) this.items = [];
    this.timer = setInterval(() => this.tick(), 60_000);
    setTimeout(() => this.tick(), 15_000);
  }

  list() { return this.items.map((w) => ({ ...w, conditionText: describeCondition(w) })); }

  add({ url, label, selector = null, kind = "number", op, value = null, everyMinutes = 60, first = null }) {
    const w = { id: randomUUID(), url, label: String(label ?? url).slice(0, 80), selector: selector || null, kind: kind === "text" ? "text" : "number",
      op, value, everyMinutes: Math.max(MIN_EVERY, Number(everyMinutes) || 60), created: Date.now(), last: null, history: [], triggered: false };
    if (first) this.#record(w, first, false);
    this.items.push(w);
    this.#save();
    return { ...w, conditionText: describeCondition(w) };
  }

  find(idOrName) {
    const k = String(idOrName ?? "").toLowerCase().trim();
    return this.items.find((w) => w.id === idOrName) ?? this.items.find((w) => w.label.toLowerCase() === k)
      ?? (this.items.filter((w) => w.label.toLowerCase().includes(k)).length === 1 ? this.items.find((w) => w.label.toLowerCase().includes(k)) : null);
  }

  remove(id) {
    const w = this.find(id);
    if (!w) return false;
    this.items = this.items.filter((x) => x !== w);
    this.#save();
    return true;
  }

  async tick(now = Date.now()) {
    if (this.#busy || this.isPaused?.()) return; // gaming mode holds the checks
    this.#busy = true;
    try {
      for (const w of this.items) if (!w.last || now - w.last.at >= w.everyMinutes * 60_000) await this.check(w);
    } finally { this.#busy = false; }
  }

  /** Loads the page hidden, reads the spot, compares, records. */
  async check(w) {
    const win = new BrowserWindow({ show: false, width: 1280, height: 900, webPreferences: { partition: this.partition, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    win.webContents.setAudioMuted(true);
    let reading;
    try {
      await Promise.race([win.loadURL(w.url), new Promise((_, rej) => setTimeout(() => rej(new Error("The page took too long to load.")), LOAD_MS))]);
      await new Promise((r) => setTimeout(r, SETTLE_MS));
      reading = await win.webContents.executeJavaScript(`(${READ})(${JSON.stringify(w.selector)})`);
      if (!reading.found) reading = { ...reading, error: "The watched spot isn't on the page any more." };
    } catch (err) {
      reading = { found: false, text: "", error: err.message };
    } finally {
      win.destroy();
    }
    this.#record(w, reading, true);
    this.#save();
    return w.last;
  }

  #record(w, reading, notify) {
    const prev = w.last;
    const value = w.kind === "number" ? parseNumber(reading.text) : reading.text.slice(0, 200);
    // A failed check keeps the last good value and signature, so the next good one is compared with that.
    w.last = reading.error
      ? { value: w.kind === "number" ? null : "", text: "", ...(prev ?? {}), at: Date.now(), ok: false, error: reading.error }
      : { at: Date.now(), ok: true, error: null, value, text: reading.text.slice(0, 200), ...(w.kind === "number" ? {} : { sig: signature(reading.text) }) };
    if (reading.error) return;
    w.history.push({ at: w.last.at, value: w.kind === "number" ? value : null });
    if (w.history.length > 60) w.history.splice(0, w.history.length - 60);
    const hit = test(w, reading, prev);
    // Tell once each time it becomes true (for "changes", every change).
    if (hit && (!w.triggered || w.op === "changes") && notify) this.emit("triggered", w);
    w.triggered = hit;
  }

  #save() {
    try { writeJsonAtomic(this.file, this.items, 1); } catch {}
    this.emit("change", this.list());
  }
}
