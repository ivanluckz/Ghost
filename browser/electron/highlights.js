import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { tokens } from "./history-index.js";
import { readJson, writeJsonAtomic } from "./json-file.js";

// Highlights and notes: text you marked on a page (with an optional note), shown again when you
// come back to it (electron/page-tools-preload.cjs) and listed on ghost://notes. Pages are matched
// without their #fragment, so a highlight survives an in-page link.

export const pageKey = (url) => { try { const u = new URL(url); u.hash = ""; return u.href; } catch { return url; } };

export class Highlights {
  constructor(dir) {
    this.file = path.join(dir, "highlights.json");
    this.items = readJson(this.file, []); // a damaged file is set aside, never overwritten (electron/json-file.js)
    if (!Array.isArray(this.items)) this.items = [];
  }

  #save() { try { writeJsonAtomic(this.file, this.items, 1); } catch (err) { console.warn("[highlights] save:", err.message); } }

  forUrl(url) { const k = pageKey(url); return this.items.filter((h) => h.page === k); }

  add({ url, title, text, prefix = "", suffix = "", color = "yellow", note = "" }) {
    const h = { id: randomUUID(), page: pageKey(url), title: String(title ?? "").slice(0, 200), text: String(text).slice(0, 2000),
      prefix: String(prefix).slice(-40), suffix: String(suffix).slice(0, 40), color, note: String(note).slice(0, 2000), at: Date.now() };
    this.items.unshift(h);
    this.#save();
    return h;
  }

  update(id, { note, color }) {
    const h = this.items.find((x) => x.id === id);
    if (!h) return null;
    if (note != null) h.note = String(note).slice(0, 2000);
    if (color) h.color = color;
    this.#save();
    return h;
  }

  remove(id) { this.items = this.items.filter((h) => h.id !== id); this.#save(); }

  search(query) {
    const q = tokens(query);
    if (!q.length) return this.items;
    return this.items.filter((h) => { const t = tokens(`${h.text} ${h.note} ${h.title} ${h.page}`); return q.every((w) => t.includes(w)); });
  }
}
