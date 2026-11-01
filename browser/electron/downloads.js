import { EventEmitter } from "node:events";
import { shell } from "electron";
import path from "node:path";
import fs from "node:fs";

/**
 * Tracks downloads for one session. Saves into the Downloads folder without
 * overwriting existing files. Emits "change" with the list, "done" with a
 * finished item, and "event" with text the agent should hear about.
 */
export class Downloads extends EventEmitter {
  #n = 0;
  items = new Map();

  constructor(ses, dir) {
    super();
    this.dir = dir;
    ses.on("will-download", (_e, item, wc) => this.#track(item, wc));
  }

  // (item, webContents) → { name, refine?: Promise<name> } for a meaningless file name (download-names.js).
  namer = null;

  #uniquePath(name) {
    fs.mkdirSync(this.dir, { recursive: true });
    const ext = path.extname(name);
    const base = path.basename(name, ext) || "download";
    let file = path.join(this.dir, `${base}${ext}`);
    for (let i = 1; fs.existsSync(file); i++) file = path.join(this.dir, `${base} (${i})${ext}`);
    return file;
  }

  #track(item, wc) {
    const id = `d${++this.#n}`;
    let named = null;
    try { named = this.namer?.(item, wc); } catch {}
    const file = this.#uniquePath(named?.name ?? item.getFilename());
    item.setSavePath(file);
    const d = { id, item, file, name: path.basename(file), url: item.getURL(), total: item.getTotalBytes(), received: 0, state: "progressing", paused: false, ts: Date.now() };
    this.items.set(id, d);
    item.on("updated", (_e, state) => {
      d.received = item.getReceivedBytes();
      d.total = item.getTotalBytes();
      d.state = state === "interrupted" ? "interrupted" : "progressing";
      d.paused = item.isPaused();
      this.#changed();
    });
    item.once("done", async (_e, state) => {
      d.received = item.getReceivedBytes();
      // A name the AI suggested meanwhile: the finished file takes it (a few seconds at most).
      if (state === "completed" && named?.refine) await this.#rename(d, named.refine);
      d.state = state; // completed | cancelled | interrupted
      this.#changed();
      this.emit("done", this.#public(d));
      this.emit("event", state === "completed" ? `Downloaded file saved to ${d.file}` : `Download of ${d.name} ${state}`);
    });
    this.#changed();
  }

  async #rename(d, refine) {
    const name = await Promise.race([refine, new Promise((r) => setTimeout(() => r(null), 8000))]).catch(() => null);
    if (!name || name === d.name) return;
    try {
      const to = this.#uniquePath(name);
      fs.renameSync(d.file, to);
      Object.assign(d, { file: to, name: path.basename(to) });
    } catch {}
  }

  #public(d) {
    const { item, ...rest } = d;
    return { ...rest, exists: d.state === "completed" && fs.existsSync(d.file) };
  }

  list() {
    return [...this.items.values()].reverse().map((d) => this.#public(d));
  }

  /** Small summary for the toolbar indicator. */
  summary() {
    const all = [...this.items.values()];
    const active = all.filter((d) => d.state === "progressing");
    const total = active.reduce((s, d) => s + (d.total || 0), 0);
    const got = active.reduce((s, d) => s + d.received, 0);
    return { count: all.length, active: active.length, progress: total ? got / total : null };
  }

  open(id) { const d = this.items.get(id); if (d?.state === "completed") shell.openPath(d.file); }
  show(id) { const d = this.items.get(id); if (d) shell.showItemInFolder(d.file); }
  cancel(id) { this.items.get(id)?.item.cancel(); }
  pause(id) { this.items.get(id)?.item.pause(); this.#changed(); }
  resume(id) { const it = this.items.get(id)?.item; if (it?.canResume()) it.resume(); this.#changed(); }
  remove(id) {
    const d = this.items.get(id);
    if (d && d.state !== "progressing") { this.items.delete(id); this.#changed(); }
  }
  clear() {
    for (const [id, d] of this.items) if (d.state !== "progressing") this.items.delete(id);
    this.#changed();
  }

  #changed() {
    this.emit("change", this.summary());
  }
}
