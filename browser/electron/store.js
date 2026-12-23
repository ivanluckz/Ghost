import fs from "node:fs";
import path from "node:path";
import { readJson, writeJsonAtomic } from "./json-file.js";

// History, bookmarks and site-permission decisions, kept as JSON files in the
// app's user-data folder. Writes are batched so browsing doesn't hit the disk on
// every navigation.

const HISTORY_LIMIT = 5000;
const SITE_PERMS = "site-permissions.json";
const strip = (url) => url.replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.#timers = {};
    this.history = readJson(path.join(dir, "history.json"), []);       // newest first: { url, title, ts }
    this.bookmarks = readJson(path.join(dir, "bookmarks.json"), []);   // { url, title, ts }
    // { "origin|permission": "allow" | "block" }. Its own file: permissions.json holds the agent's rules
    // (electron/permissions.js), and each of the two used to overwrite the other there.
    // (Only when it doesn't exist yet: a damaged site-permissions.json must not bring old decisions back.)
    this.permissions = fs.existsSync(path.join(dir, SITE_PERMS)) ? (this.#load(SITE_PERMS, {}) ?? {}) : this.#legacyPermissions();
  }

  // The site decisions saved in permissions.json before they had their own file: taken over once.
  #legacyPermissions() {
    const old = this.#load("permissions.json", {});
    const out = {};
    for (const [k, v] of Object.entries(old && typeof old === "object" ? old : {})) if (k.includes("|") && (v === "allow" || v === "block")) out[k] = v;
    if (Object.keys(out).length) this.#save(SITE_PERMS, out);
    return out;
  }

  #timers;

  #load(file, fallback) {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, file), "utf8")); } catch { return fallback; }
  }

  #save(file, data) {
    clearTimeout(this.#timers[file]);
    this.#timers[file] = setTimeout(() => {
      try { writeJsonAtomic(path.join(this.dir, file), data); } catch {}
    }, 400);
  }

  // ---------- History ----------

  addVisit(url, title = "") {
    if (!/^https?:/i.test(url)) return;
    const last = this.history[0];
    if (last && last.url === url && Date.now() - last.ts < 30 * 60_000) {
      last.ts = Date.now();
      if (title) last.title = title;
    } else {
      this.history.unshift({ url, title, ts: Date.now() });
      if (this.history.length > HISTORY_LIMIT) this.history.length = HISTORY_LIMIT;
    }
    this.#save("history.json", this.history);
  }

  updateTitle(url, title) {
    const entry = this.history.find((h) => h.url === url);
    if (!entry || !title || entry.title === title) return;
    entry.title = title;
    this.#save("history.json", this.history);
  }

  searchHistory(q = "", limit = 500) {
    const needle = q.trim().toLowerCase();
    const hits = needle
      ? this.history.filter((h) => h.url.toLowerCase().includes(needle) || h.title.toLowerCase().includes(needle))
      : this.history;
    return hits.slice(0, limit);
  }

  deleteVisit(ts) {
    this.history = this.history.filter((h) => h.ts !== ts);
    this.#save("history.json", this.history);
  }

  clearHistory() {
    this.history = [];
    this.#save("history.json", this.history);
  }

  /** Best inline completion for what's typed in the address bar, or null. */
  suggest(typed) {
    const t = strip(typed.trim());
    if (t.length < 2 || /\s/.test(t)) return null;
    const scores = new Map();
    for (const b of this.bookmarks) scores.set(b.url, (scores.get(b.url) ?? 0) + 5);
    for (const h of this.history) scores.set(h.url, (scores.get(h.url) ?? 0) + 1);
    let best = null;
    for (const [url, score] of scores) {
      // Offer the bare host first ("git" -> "github.com"), then full URLs.
      const host = strip(url).split("/")[0];
      for (const candidate of [host, strip(url)]) {
        if (!candidate.startsWith(t) || candidate === t) continue;
        const s = score + (candidate === host ? 2 : 0) - candidate.length / 100;
        if (!best || s > best.s) best = { s, completion: candidate };
        break;
      }
    }
    return best?.completion ?? null;
  }

  /** History and bookmark entries matching the typed text, best first, for the dropdown. */
  matches(typed, limit = 5) {
    const t = typed.trim().toLowerCase();
    if (!t) return [];
    const bare = strip(t);
    const byUrl = new Map();
    const consider = (entry, kind, weight) => {
      const url = entry.url.toLowerCase();
      const title = (entry.title || "").toLowerCase();
      const s = strip(url);
      let score = 0;
      if (s.startsWith(bare)) score = 30;                       // host/url prefix: "git" -> github.com
      else if (s.split("/")[0].includes(`.${bare}`)) score = 20; // subdomain/word start in host
      else if (title.split(/\W+/).some((w) => w.startsWith(t))) score = 12;
      else if (url.includes(t) || title.includes(t)) score = 6;
      if (!score) return;
      const prev = byUrl.get(entry.url);
      if (prev) { prev.score += weight; if (kind === "bookmark") prev.kind = kind; return; }
      byUrl.set(entry.url, { url: entry.url, title: entry.title || entry.url, kind, score: score + weight });
    };
    for (const b of this.bookmarks) consider(b, "bookmark", 8);
    for (const h of this.history) consider(h, "history", 1);
    return [...byUrl.values()]
      .sort((a, b) => b.score - a.score || a.url.length - b.url.length)
      .slice(0, limit)
      .map(({ url, title, kind }) => ({ url, title, kind }));
  }

  // ---------- Bookmarks ----------

  isBookmarked(url) {
    return this.bookmarks.some((b) => b.url === url);
  }

  toggleBookmark(url, title) {
    if (!/^(https?|file):/i.test(url)) return false;
    if (this.isBookmarked(url)) this.removeBookmark(url);
    else {
      this.bookmarks.unshift({ url, title: title || url, ts: Date.now() });
      this.#save("bookmarks.json", this.bookmarks);
    }
    return this.isBookmarked(url);
  }

  removeBookmark(url) {
    this.bookmarks = this.bookmarks.filter((b) => b.url !== url);
    this.#save("bookmarks.json", this.bookmarks);
  }

  // ---------- Site permissions ----------

  permission(origin, name) {
    return this.permissions[`${origin}|${name}`] ?? null;
  }

  setPermission(origin, name, decision) {
    this.permissions[`${origin}|${name}`] = decision;
    this.#save(SITE_PERMS, this.permissions);
  }

  clearPermissions() {
    this.permissions = {};
    this.#save(SITE_PERMS, this.permissions);
  }
}
