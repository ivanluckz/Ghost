import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { readJson, writeJsonAtomic } from "./json-file.js";

// Show me's scene history (electron/showme.js): every finished Ghost Render scene's raw GRS lines and
// the question, kept on this computer in showme-history.json (the newest 100). It is also the answer
// cache: the same question, page and model within 10 minutes reuses the stored scene (no model call).
// Plain Node, so test/showme-history.js runs it directly. The GRS is data: it is only ever parsed and
// validated by ui/ghost-render-core.js, never run.

export const MAX_HISTORY = 100;
export const CACHE_MS = 10 * 60 * 1000;
const MAX_GRS = 60_000;
const MAX_Q = 2000;

const str = (v, n) => String(v ?? "").slice(0, n);
const norm = (q) => String(q ?? "").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * The cache key: the question (case and spacing ignored), the page (address, title, selection) and
 * the model. Anything else that changes means a fresh answer.
 */
export function cacheKey({ question, page = null, model = "" } = {}) {
  const p = page ?? {};
  const parts = [norm(question), String(p.url ?? "").replace(/#.*$/, ""), String(p.title ?? ""), norm(p.selection).slice(0, 500), String(model ?? "")];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);
}

/** A history entry as a Library item (electron/library.js kind "scene"), which reopens with no model call. */
export function sceneItem(entry, extra = {}) {
  return { kind: "scene", title: entry.title || entry.question || "Show me scene", question: entry.question, grs: entry.grs, content: entry.speech || entry.question || "",
    source: { kind: "showme", id: entry.id, title: entry.question || null, ...(entry.url ? { url: entry.url } : {}) }, sites: entry.url ? [entry.url] : [], ...extra };
}
/** What a Library scene item reopens: { grs, question }, or null when it isn't one. */
export function sceneFromItem(item) {
  if (!item || item.kind !== "scene" || !String(item.grs ?? "").trim()) return null;
  return { grs: String(item.grs), question: String(item.question ?? item.title ?? "") };
}

export class SceneHistory {
  constructor(dir, { max = MAX_HISTORY, now = () => Date.now() } = {}) {
    this.file = dir ? path.join(dir, "showme-history.json") : null;
    this.max = max;
    this.now = now;
    this.items = [];
    const j = readJson(this.file, []); // a damaged file is set aside, never overwritten (electron/json-file.js)
    if (Array.isArray(j)) this.items = j.filter((x) => x && x.id && typeof x.grs === "string");
  }
  #save() { if (this.file) try { writeJsonAtomic(this.file, this.items); } catch (err) { console.warn("[showme-history] save:", err.message); } }

  /** Keeps a finished scene: { grs (raw lines), question, title, speech, url, key, model, id? } → the entry. */
  add(e = {}) {
    const grs = str(e.grs, MAX_GRS);
    if (!grs.trim()) return null;
    const entry = { id: str(e.id, 80) || randomUUID(), at: Number(e.at) || this.now(), question: str(e.question, MAX_Q).trim(), title: str(e.title, 200).trim(),
      speech: str(e.speech, 1400).trim(), url: str(e.url, 2000), key: str(e.key, 64), model: str(e.model, 200), grs };
    this.items = [entry, ...this.items.filter((x) => x.id !== entry.id)].slice(0, this.max);
    this.#save();
    return entry;
  }
  get(id) { return this.items.find((x) => x.id === id) ?? null; }
  /** Newest first. */
  list(limit = this.max) { return this.items.slice(0, limit); }
  remove(id) { const n = this.items.length; this.items = this.items.filter((x) => x.id !== id); if (this.items.length !== n) this.#save(); return this.items.length !== n; }
  /** Notes something about an entry (a quiz answer…), capped. */
  note(id, field, value, cap = 20) {
    const e = this.get(id);
    if (!e) return null;
    e[field] = [...(Array.isArray(e[field]) ? e[field] : []), value].slice(-cap);
    this.#save();
    return e;
  }
  /** The newest scene with this cache key from the last 10 minutes, or null. */
  cached(key, now = this.now(), ttl = CACHE_MS) {
    if (!key) return null;
    return this.items.find((x) => x.key === key && now - x.at >= 0 && now - x.at < ttl) ?? null;
  }
}
