import fs from "node:fs";
import path from "node:path";

// Search your history by what pages said, not just their titles: "that hotel with the rooftop
// pool I looked at last week". When a web page finishes loading, its text (up to TEXT_MAX
// characters) goes into a local index; it never leaves this computer. Searching ranks pages with
// BM25 over their words; Ghost-Prime's search_history tool adds the "by meaning" part by trying
// several phrasings. Cleared with your history (Clear browsing data).

const TEXT_MAX = 6000;
const MAX_PAGES = 5000;
const STOP = new Set("a an and are as at be but by for from has have i in is it its of on or that the this to was were will with you your our we they he she".split(" "));

export function tokens(s) {
  return String(s ?? "").toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map((w) => w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, (m, _x, i) => (w.length - m.length >= 3 ? "" : m)));
}

export class HistoryIndex {
  #saveTimer = null;

  constructor(dir) {
    this.file = path.join(dir, "history-text.json");
    try { this.pages = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { this.pages = []; }
    this.#reindex();
  }

  #reindex() {
    this.df = new Map();
    this.totalLen = 0;
    this.docs = this.pages.map((p) => this.#doc(p));
  }

  // A page's term counts; adds them to the document frequencies.
  #doc(p) {
    const toks = tokens(`${p.title} ${p.title} ${p.text}`); // the title counts double
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    for (const t of tf.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.totalLen += toks.length;
    return { tf, len: toks.length };
  }

  #drop(i) {
    const d = this.docs[i];
    for (const t of d.tf.keys()) { const n = this.df.get(t) - 1; if (n > 0) this.df.set(t, n); else this.df.delete(t); }
    this.totalLen -= d.len;
    this.docs.splice(i, 1);
    this.pages.splice(i, 1);
  }

  get avgLen() { return this.totalLen / Math.max(1, this.docs.length); }

  /** A page was visited: keep (or refresh) its text. */
  add({ url, title, text }) {
    if (!/^https?:/.test(url) || !text) return;
    const clean = String(text).replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
    const old = this.pages.findIndex((p) => p.url === url);
    if (old >= 0) this.#drop(old);
    const page = { url, title: String(title ?? "").slice(0, 200), text: clean, at: Date.now() };
    this.pages.push(page);
    this.docs.push(this.#doc(page));
    while (this.pages.length > MAX_PAGES) this.#drop(0);
    clearTimeout(this.#saveTimer);
    this.#saveTimer = setTimeout(() => { try { fs.writeFileSync(this.file, JSON.stringify(this.pages)); } catch {} }, 2000);
  }

  clear() {
    this.pages = [];
    this.#reindex();
    try { fs.rmSync(this.file, { force: true }); } catch {}
  }

  /** BM25 search. days: only pages seen in the last N days. → [{ url, title, at, score, snippet }] */
  search(query, { limit = 8, days = null } = {}) {
    const q = [...new Set(tokens(query))];
    if (!q.length) return [];
    const N = this.docs.length, k1 = 1.4, b = 0.75;
    const since = days ? Date.now() - days * 86400_000 : 0;
    const scored = [];
    this.docs.forEach((d, i) => {
      const p = this.pages[i];
      if (p.at < since) return;
      let s = 0;
      for (const t of q) {
        const f = d.tf.get(t);
        if (!f) continue;
        const idf = Math.log(1 + (N - this.df.get(t) + 0.5) / (this.df.get(t) + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / this.avgLen));
      }
      if (s > 0) scored.push({ i, s: s * (1 + 0.15 * Math.exp(-(Date.now() - p.at) / (7 * 86400_000))) }); // a nudge for recent pages
    });
    scored.sort((a, b2) => b2.s - a.s);
    return scored.slice(0, limit).map(({ i, s }) => {
      const p = this.pages[i];
      return { url: p.url, title: p.title, at: p.at, score: Math.round(s * 100) / 100, snippet: snippet(p.text, q) };
    });
  }
}

// ~220 characters around the densest run of query words.
function snippet(text, q) {
  const lower = text.toLowerCase();
  let best = 0, bestHits = -1;
  for (let i = 0; i < lower.length; i += 80) {
    const win = lower.slice(i, i + 220);
    const hits = q.reduce((n, t) => n + (win.includes(t) ? 1 : 0), 0);
    if (hits > bestHits) { bestHits = hits; best = i; }
  }
  return `${best > 0 ? "…" : ""}${text.slice(best, best + 220).trim()}${best + 220 < text.length ? "…" : ""}`;
}
