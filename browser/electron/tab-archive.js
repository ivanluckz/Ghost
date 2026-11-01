import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tokens } from "./history-index.js";

// Smart tab cleanup's archive: tabs Ghost-Prime closed for you because you were done with them,
// each with a one-line summary and the task it belonged to, so "bring back my flight tabs" works.
// Listed on ghost://archive.

export class TabArchive {
  constructor(dir) {
    this.file = path.join(dir, "tab-archive.json");
    try { this.items = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.items = []; }
  }

  #save() { try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 1)); } catch {} }

  /** entries: [{ url, title, summary, group }] → the stored items. */
  add(entries) {
    const batch = randomUUID();
    const added = entries.map((e) => ({ id: randomUUID(), batch, url: e.url, title: String(e.title ?? "").slice(0, 200),
      summary: String(e.summary ?? "").slice(0, 300), group: String(e.group ?? "").slice(0, 80), at: Date.now() }));
    this.items.unshift(...added);
    this.items = this.items.slice(0, 1000);
    this.#save();
    return added;
  }

  remove(ids) {
    const set = new Set(ids);
    this.items = this.items.filter((i) => !set.has(i.id));
    this.#save();
  }

  batch(id) { return this.items.filter((i) => i.batch === id); }

  /** Items matching words of the query in their title, summary, group or address, best first. */
  search(query) {
    const q = tokens(query);
    if (!q.length) return this.items.slice(0, 30);
    return this.items.map((i) => {
      const t = tokens(`${i.title} ${i.summary} ${i.group} ${i.url}`);
      return { i, s: q.filter((w) => t.includes(w)).length };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.i);
  }
}
