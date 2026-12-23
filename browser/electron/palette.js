import { ipcMain, webContents as allWebContents } from "electron";
import { LazyView, keepKeys, passThrough } from "./lazy-view.js";
import fs from "node:fs";
import path from "node:path";

const WORD_START = /[\s\-_./:?#=&]/;
const RECENT_MAX = 30;
const CLOSING = 190; // ms: the sheet going back into the address bar (.ov-shut in ui/overlay-glass.css) and a frame

/**
 * Fuzzy-ish match score of `query` in `text` (0 = no match). Every word of the query
 * must match: a prefix beats a word start, which beats a substring, which beats
 * the letters appearing in order ("gthb" finds "github").
 */
export function fuzzy(query, text) {
  if (!text) return 0;
  const t = (Array.isArray(text) ? text.join(" ") : String(text)).toLowerCase(); // a command's keywords may not be a string
  let total = 0;
  for (const w of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    const i = t.indexOf(w);
    let s;
    if (i === 0) s = 100;
    else if (i > 0) s = WORD_START.test(t[i - 1]) ? 80 : 60 - Math.min(20, i / 4);
    else {
      let last = -1, gaps = 0, starts = 0;
      for (const c of w) {
        const k = t.indexOf(c, last + 1);
        if (k < 0) return 0;
        if (k === 0 || WORD_START.test(t[k - 1])) starts++;
        if (last >= 0) gaps += k - last - 1;
        last = k;
      }
      if (w.length < 2 || gaps > w.length * 3) return 0; // too scattered to mean anything
      s = Math.max(5, 40 + starts * 6 - gaps * 2);
    }
    total += s;
  }
  return total;
}

const bare = (url) => url.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
const KIND_WEIGHT = { tab: 8, command: 5, bookmark: 4, history: 0 };
const RECENT_SHOWN = 5; // rows in the empty palette's "Recent" section

/**
 * The palette's command groups, in the order the empty palette lists them. A command
 * declares one with `group: "…"`; without one (or with a name not listed here) it gets a
 * group from its id and keywords (groupOf), so a new module's commands land somewhere sensible.
 */
export const GROUPS = ["Tabs & spaces", "Navigate", "Page tools", "Agent & tasks", "Create", "Media & island",
  "Performance", "Privacy & safety", "Settings & help", "More"];
const GUESS = [
  ["Media & island", /\b(media|video|music|island|meeting|timer|audio|lyrics)\b/],
  ["Create", /\b(boost|app|research|make|create|generate|show me)\b/],
  ["Agent & tasks", /\b(agent|task|skill|schedule|automate|ai|model)\b/],
  ["Privacy & safety", /\b(privacy|private|password|block|safety|permission|cookies)\b/],
  ["Performance", /\b(performance|cpu|ram|memory|gaming|sleep)\b/],
  ["Tabs & spaces", /\b(tab|tabs|space|spaces|window)\b/],
  ["Page tools", /\b(page|site|screenshot|print)\b/],
  ["Settings & help", /\b(setting|settings|theme|turn on|turn off|help)\b/],
];
export function groupOf(c) {
  if (typeof c?.group === "string" && GROUPS.includes(c.group)) return c.group;
  const text = [c?.id, c?.title, c?.keywords].map((v) => (Array.isArray(v) ? v.join(" ") : String(v ?? ""))).join(" ").toLowerCase().replace(/[-_:]/g, " ");
  return GUESS.find(([, re]) => re.test(text))?.[0] ?? "More";
}

/** One row per command: the first with an id (or the same title) wins and keeps the others' keywords. */
export function dedupeCommands(list) {
  const out = [];
  const byId = new Map(), byTitle = new Map();
  const norm = (t) => String(t ?? "").toLowerCase().replace(/[…\s.]+$/g, "").replace(/\s+/g, " ").trim();
  for (const c of list) {
    if (!c || c.id == null) continue;
    const prev = byId.get(c.id) ?? byTitle.get(norm(c.title));
    if (prev) {
      const extra = [c.keywords, c.id].map((v) => (Array.isArray(v) ? v.join(" ") : String(v ?? ""))).join(" ").trim();
      prev.keywords = `${Array.isArray(prev.keywords) ? prev.keywords.join(" ") : prev.keywords ?? ""} ${extra}`.trim();
      continue;
    }
    const copy = { ...c };
    out.push(copy);
    byId.set(c.id, copy);
    byTitle.set(norm(c.title), copy);
  }
  return out;
}

/**
 * The command palette (Ctrl+K): a full-window view of its own, because web pages
 * are native layers above the app UI. It dims everything behind it and holds the
 * keyboard focus while open.
 * sources: { tabs() → [{id,title,url,favicon,active}], history() → [{url,title}],
 *            bookmarks() → [{url,title}], commands() → [{id,title,sub?,keys?,icon,group?,keywords?,run}] }
 *   (group: one of GROUPS; titles are verb-first sentence case, "…" only when it asks for more)
 * on: { tab(id), open(url), search(text), ask(text), shortcut(input) → handled? }
 * page: () → { x, y, width } of the web page in the window. The address bar lies above its middle, and
 *   that is where the palette's sheet comes from and goes back to.
 * pages: () → the tabs' webContents (one that is still loading must not take the keyboard from the palette)
 */
export class CommandPalette {
  constructor(win, { preload, file, dataDir, sources, on, look, page = () => null, pages = () => [] }) {
    this.win = win;
    this.sources = sources;
    this.on = on;
    this.look = look;
    this.page = page;
    this.pages = pages;
    this.visible = false;
    this.items = [];
    this.recentFile = path.join(dataDir, "palette-recent.json");
    try { this.recent = JSON.parse(fs.readFileSync(this.recentFile, "utf8")); } catch { this.recent = []; }
    if (!Array.isArray(this.recent)) this.recent = [];

    // Made on the first Ctrl+K (electron/lazy-view.js).
    this.lazy = new LazyView(win, { preload, file, setup: (wc) => {
      // App shortcuts still work while the palette has focus; they close it first.
      wc.on("before-input-event", (event, input) => {
        if (input.type !== "keyDown" || !this.visible) return;
        if (on.shortcut?.(input)) event.preventDefault();
      });
      passThrough(win, this.view, () => this.visible); // while the sheet leaves, the page has the pointer again
    } });
    win.on("resize", () => this.visible && this.#fit());
    const mine = (e) => this.lazy.owns(e.sender);
    ipcMain.on("palette:query", (e, q) => { if (mine(e)) this.#query(String(q ?? "").slice(0, 500)); });
    ipcMain.on("palette:pick", (e, key) => { if (mine(e)) this.#pick(key); });
    ipcMain.on("palette:close", (e) => { if (mine(e)) this.close(); });
  }

  get view() { return this.lazy.view; }

  // The middle of the address bar, roughly: 24 px above the page's top edge.
  #from() {
    const p = this.page(), [width] = this.win.getContentSize();
    return p?.width ? { x: p.x + p.width / 2, y: Math.max(0, p.y - 24) } : { x: width / 2, y: 0 };
  }

  #fit() {
    const [width, height] = this.win.getContentSize();
    this.view.setBounds({ x: 0, y: 0, width, height });
  }

  open() {
    if (this.visible) return;
    this.returnFocus = allWebContents.getFocusedWebContents?.() ?? null;
    this.#fit();
    this.win.contentView.addChildView(this.view); // re-adding raises it above every tab
    clearTimeout(this.hideTimer);
    this.view.setVisible(true);
    this.visible = true;
    this.items = this.#build("");
    this.lazy.send("palette:open", { look: this.look(), items: this.#wire(this.items), from: this.#from() });
    this.lazy.ready().then(() => { if (this.visible) this.view.webContents.focus(); });
    keepKeys(this.win, this.view.webContents, this.pages(), () => this.visible);
  }

  close({ refocus = true } = {}) {
    if (!this.visible || !this.lazy.exists) return;
    this.visible = false;
    // The view goes once the sheet is back in the address bar. Reduced motion (overlayLook) skips the wait.
    clearTimeout(this.hideTimer);
    this.lazy.send("palette:hide");
    if (this.look().reduced) this.view.setVisible(false);
    else this.hideTimer = setTimeout(() => { if (!this.visible && !this.win.isDestroyed()) this.view.setVisible(false); }, CLOSING); // (a command may have closed the window)
    const back = this.returnFocus;
    this.returnFocus = null;
    if (refocus && back && !back.isDestroyed()) back.focus();
    else this.win.webContents.focus();
  }

  toggle() {
    if (this.visible) this.close();
    else this.open();
  }

  #query(q) {
    this.items = this.#build(q);
    this.lazy.send("palette:items", { q, items: this.#wire(this.items) });
  }

  // What the page needs to draw a row (no functions over IPC).
  #wire(items) {
    return items.map(({ key, kind, title, sub, hint, favicon, keys, icon, group, section }) => ({ key, kind, title, sub, hint, favicon, keys, icon, group, section }));
  }

  #remember(key) {
    this.recent = [key, ...this.recent.filter((k) => k !== key)].slice(0, RECENT_MAX);
    try { fs.writeFileSync(this.recentFile, JSON.stringify(this.recent)); } catch {}
  }

  #pick(key) {
    const item = this.items.find((i) => i.key === key);
    if (!item) return;
    if (item.kind !== "ask" && item.kind !== "search") this.#remember(item.key);
    // Actions that move focus somewhere else (a tab, the sidebar) do it themselves.
    this.close({ refocus: item.kind === "command" && !item.keepFocus });
    if (item.kind === "tab") this.on.tab(item.tabId);
    else if (item.kind === "history" || item.kind === "bookmark") this.on.open(item.url);
    else if (item.kind === "search") this.on.search(item.text);
    else if (item.kind === "ask") this.on.ask(item.text);
    else item.run?.();
  }

  #build(q) {
    const query = q.trim();
    const rank = new Map(this.recent.map((k, i) => [k, i]));
    const recency = (key) => (rank.has(key) ? 40 - rank.get(key) : 0);
    const out = [];
    const seen = new Set();

    const tabs = this.sources.tabs();
    for (const t of tabs) {
      const key = `url:${t.url}`;
      seen.add(t.url);
      out.push({ key, kind: "tab", tabId: t.id, title: t.title, sub: t.newTab ? "New tab" : bare(t.url), hint: t.active ? "Current tab" : "Switch to tab",
        favicon: t.favicon, url: t.url, match: [t.title, bare(t.url)] });
    }
    for (const c of dedupeCommands(this.sources.commands())) {
      const group = groupOf(c);
      const words = [c.keywords, c.sub, group].map((v) => (Array.isArray(v) ? v.join(" ") : typeof v === "string" ? v : "")).join(" ");
      out.push({ ...c, title: String(c.title ?? ""), sub: typeof c.sub === "string" ? c.sub : undefined, group, key: `cmd:${c.id}`, kind: "command", hint: c.hint ?? "Run", match: [String(c.title ?? ""), words] });
    }
    // History and bookmarks only when searching (or when picked recently).
    const pages = [...this.sources.bookmarks().map((b) => ({ ...b, kind: "bookmark" })), ...this.sources.history().map((h) => ({ ...h, kind: "history" }))];
    for (const p of pages) {
      if (seen.has(p.url)) continue;
      seen.add(p.url);
      const key = `url:${p.url}`;
      if (!query && !rank.has(key)) continue;
      out.push({ key, kind: p.kind, url: p.url, title: p.title || bare(p.url), sub: bare(p.url), hint: "Open", match: [p.title, bare(p.url)] });
    }

    let list;
    if (!query) {
      // Sections: recent picks first, then open tabs, then every command by group.
      const recent = out.filter((it) => rank.has(it.key)).sort((a, b) => rank.get(a.key) - rank.get(b.key)).slice(0, RECENT_SHOWN);
      const shown = new Set(recent.map((it) => it.key));
      const order = (g) => GROUPS.indexOf(g);
      list = [
        ...recent.map((it) => ({ ...it, section: "Recent" })),
        ...out.filter((it) => it.kind === "tab" && !shown.has(it.key)).map((it) => ({ ...it, section: "Open tabs" })),
        ...out.filter((it) => it.kind === "command" && !shown.has(it.key))
          .map((it, i) => ({ it, i })).sort((a, b) => order(a.it.group) - order(b.it.group) || a.i - b.i)
          .map(({ it }) => ({ ...it, section: it.group })),
      ];
    } else {
      list = out.map((it) => {
        const [a, b] = it.match;
        const m = Math.max(fuzzy(query, a), 0.8 * fuzzy(query, b));
        return { it, s: m ? m + KIND_WEIGHT[it.kind] + recency(it.key) : 0 };
      }).filter(({ s }) => s > 0).sort((a, b) => b.s - a.s).slice(0, 9).map(({ it }) => it);
      const search = { key: "search", kind: "search", title: `Search Google for “${query}”`, text: query, hint: "Search" };
      const ask = { key: "ask", kind: "ask", title: `Ask Ghost-Prime: ${query}`, text: query, hint: "Ask" };
      // Nothing matched: it's probably a request for the agent, so Enter asks it.
      list.push(...(list.length ? [search, ask] : [ask, search]));
    }
    return list;
  }
}
