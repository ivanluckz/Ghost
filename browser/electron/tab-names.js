import fs from "node:fs";
import path from "node:path";
import * as electron from "electron"; // ipcMain; the pure helpers below also run in plain Node (tests)
import { parseJson } from "../src/llm.js";

// Tidy tab names: long or noisy tab titles get a short name of 2–4 words ("Inbox (3) - jes@… - Gmail"
// → "Gmail inbox"). With the setting on and an AI set up, titles go to the AI in batches (one call
// for several tabs); without an AI, a heuristic does it. Page titles leave the machine only when
// the user turned the setting on. Names are cached per address, never made while a title is still
// loading, and the tab's tooltip keeps the original title. A tab can also be renamed by hand
// ("Rename tab…" in its menu) or put back to its own title ("Restore original name").
//
// deps: { win, tabs, settings, saveSettings, send, llm, aiReady() → an AI is set up, dir }

const SETTLE_MS = 1500; // a title must stay the same this long before it's named
const BATCH = 10;
const MAX_CACHE = 600;

const EMAIL = /[\w.+-]+@[\w-]+(\.[\w-]+)*(…|\.\.\.)?|[\w.+-]+@…/g;
const COUNT = /^\(\d+\+?\)\s*|\s*\(\d+\+?\)(?=\s|$)/g;
const SEP = /\s+[-|–—·•:»]\s+|\s+[|–—·•»]\s*/;
const GENERIC = /^(inbox|home|dashboard|settings|search|search results|sign in|log in|login|feed|notifications|messages|chats?|explore|library|watch later|subscriptions|calendar|drive|my drive|account|profile|overview|mail)$/i;

/** The title with notification counts and email addresses taken out (also the cache's key). */
export function baseTitle(title) {
  return String(title ?? "").replace(EMAIL, "").replace(COUNT, " ").replace(/\s+([-|–—·•])\s+(?=[-|–—·•]\s)/g, " ").replace(/\s{2,}/g, " ").trim()
    .replace(/^[-|–—·•:\s]+|[-|–—·•:\s]+$/g, "");
}

/** Whether a title is long or noisy enough to be worth a short name. */
export function needsTidy(title, url = "") {
  const t = String(title ?? "").trim();
  if (!t || !/^https?:/i.test(url) || t === url || /^https?:\/\//.test(t)) return false;
  if (EMAIL.test(t)) { EMAIL.lastIndex = 0; return true; }
  EMAIL.lastIndex = 0;
  if (/^\(\d+\+?\)/.test(t)) return true;
  return t.length > 26;
}

const siteOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };
const words = (s, n) => s.split(/\s+/).filter(Boolean).slice(0, n).join(" ");

/** A short name without an AI: the page's own part of the title, with the site for generic pages. */
export function heuristicName(title, url = "") {
  const base = baseTitle(title);
  if (!base) return null;
  const host = siteOf(url);
  const hostWord = host.split(".").at(-2) ?? host;
  let parts = base.split(SEP).map((s) => s.trim()).filter(Boolean);
  // "Amazon.com: Anker USB C Hub…" — a site name in front, then the page.
  const lead = base.match(/^([\w .'-]{2,24}?):\s+(.+)$/);
  if (lead && (lead[1].toLowerCase().includes(hostWord.toLowerCase()) || /\.\w{2,4}$/.test(lead[1]))) parts = [lead[2], lead[1]];
  // The site's name is the part matching the address (or the last short part).
  const siteIdx = parts.findIndex((p) => p.toLowerCase().replace(/[^a-z0-9]/g, "").includes(hostWord.toLowerCase().replace(/[^a-z0-9]/g, "")) && p.length <= 24);
  const site = siteIdx >= 0 ? parts[siteIdx] : parts.length > 1 && parts.at(-1).length <= 18 ? parts.at(-1) : null;
  const own = parts.filter((p, i) => i !== siteIdx && p !== site).map((p) => p.replace(/\s*[,(\[].*$/, "").replace(/[.!?]+$/, "").trim() || p);
  // "Artist - Song title": a short first part gives way to a fuller one after it.
  let main = own[0] ?? parts[0];
  if (own[1] && main.split(" ").length <= 2 && own[1].split(" ").length > 2) main = own[1];
  if (site && GENERIC.test(main)) return `${site.replace(/\.com$/i, "")} ${main.toLowerCase()}`.slice(0, 32);
  const name = words(main, 5);
  return name.length > 34 ? `${name.slice(0, 32).trimEnd()}…` : name;
}

/** A name from the AI is usable: a few words, not the whole title again. */
export function goodName(name, title) {
  const n = String(name ?? "").replace(/^["'“”]+|["'“”]+$/g, "").replace(/\s+/g, " ").trim();
  if (!n || n.length > 40 || n.split(" ").length > 6 || /[\n{}]/.test(n)) return null;
  if (n === String(title).trim()) return null;
  return n;
}

const SYSTEM = `You shorten browser tab titles into tidy tab names, like Arc's "Tidy tab titles".
For each tab, give a clear name of 2 to 4 words that says what the page is: keep the product, document or topic, drop site boilerplate, notification counts, email addresses and SEO filler. Add the site's name only when the page itself is generic (an inbox, a home page, search results).
Examples: "Inbox (3) - jes@example.com - Gmail" → "Gmail inbox"; "Amazon.com: Anker USB C Hub, 7-in-1 USB C Adapter with 4K HDMI…" → "Anker USB-C hub"; "How to center a div with CSS - Stack Overflow" → "Centering a div".
Answer with only a JSON object mapping each tab's "i" to its name, e.g. {"0": "Gmail inbox", "1": "Anker USB-C hub"}.`;

export class TabNames {
  #cache; // url → { base, name }
  #seen = new Map(); // tab id → { key, at }
  #timer = null;
  #busy = false;
  #aiPauseUntil = 0;

  constructor({ win, tabs, settings, saveSettings, send, llm, aiReady = () => false, dir }) {
    Object.assign(this, { win, tabs, settings, saveSettings, send, llm, aiReady });
    this.file = path.join(dir, "tab-names.json");
    try { this.#cache = new Map(Object.entries(JSON.parse(fs.readFileSync(this.file, "utf8")))); } catch { this.#cache = new Map(); }
    tabs.on("change", () => this.#schedule());
    electron.ipcMain.on("tab:set-name", (e, { id, name } = {}) => { if (e.sender === win.webContents) this.setName(String(id), name); });
  }

  get on() { return !!this.settings.tidyTabs; }

  set(on) {
    this.settings.tidyTabs = !!on;
    this.saveSettings();
    this.tabs.notify();
  }

  /** Extra fields for a tab in the strip's list: the name to show, and the original title for the tooltip. */
  decorate(t) {
    const tab = this.tabs.tabs.get(t.id);
    if (!tab) return {};
    if (tab.manualName) return { title: tab.manualName, fullTitle: t.title, named: "manual" };
    if (!this.on || tab.nameOff === t.url) return {};
    const c = this.#cache.get(t.url);
    if (c && c.base === baseTitle(t.title) && c.name) return { title: c.name, fullTitle: t.title, named: "auto" };
    return {};
  }

  /** The tab's right-click menu items. */
  menuItems(id) {
    const tab = this.tabs.tabs.get(id);
    if (!tab) return [];
    const shown = this.decorate({ id, url: tab.wc.getURL(), title: tab.title });
    return [
      { label: "Rename tab…", click: () => { this.win.webContents.focus(); this.send("tab:rename", { id, name: shown.title ?? tab.title }); } },
      { label: "Restore original name", enabled: !!shown.named, click: () => this.restore(id) },
    ];
  }

  /** A name typed by the user; empty puts the original back. */
  setName(id, name) {
    const tab = this.tabs.tabs.get(id);
    if (!tab) return;
    const n = String(name ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
    tab.manualName = n && n !== tab.title ? n : null;
    if (!n) tab.nameOff = tab.wc.getURL();
    this.tabs.notify();
  }

  restore(id) {
    const tab = this.tabs.tabs.get(id);
    if (!tab) return;
    tab.manualName = null;
    tab.nameOff = tab.wc.getURL(); // no tidy name again until it goes somewhere else
    this.tabs.notify();
  }

  // Titles that have stopped changing get named a moment later, a batch at a time.
  #schedule() {
    if (!this.on) return;
    const now = Date.now();
    for (const t of this.tabs.tabs.values()) {
      if (t.wc.isDestroyed()) continue;
      const key = `${t.loading ? "L" : ""}|${t.wc.getURL()}|${t.title}`;
      if (this.#seen.get(t.id)?.key !== key) this.#seen.set(t.id, { key, at: now });
    }
    for (const id of this.#seen.keys()) if (!this.tabs.tabs.has(id)) this.#seen.delete(id);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.#run(), SETTLE_MS + 100);
  }

  // Tabs whose settled title needs a name nobody has made yet.
  #pending() {
    const now = Date.now();
    const out = [];
    for (const t of this.tabs.tabs.values()) {
      if (t.wc.isDestroyed() || t.loading || t.manualName) continue;
      const url = t.wc.getURL();
      const title = t.title;
      if (t.nameOff === url || !needsTidy(title, url)) continue;
      const seen = this.#seen.get(t.id);
      if (!seen || now - seen.at < SETTLE_MS || seen.key !== `|${url}|${title}`) continue; // still loading or changing
      const c = this.#cache.get(url);
      if (c && c.base === baseTitle(title)) continue;
      out.push({ id: t.id, url, title });
    }
    return out;
  }

  async #run() {
    if (!this.on || this.#busy) return;
    const todo = this.#pending().slice(0, BATCH);
    if (!todo.length) return;
    this.#busy = true;
    try {
      let names = {};
      if (this.aiReady() && Date.now() > this.#aiPauseUntil) {
        try { names = await this.#ask(todo); } catch (err) {
          console.warn("[tab-names]", err.message);
          this.#aiPauseUntil = Date.now() + 60_000; // don't hammer a failing AI; the heuristic covers meanwhile
        }
      }
      for (const [i, t] of todo.entries()) {
        const name = goodName(names[i], t.title) ?? heuristicName(t.title, t.url);
        this.#cache.delete(t.url);
        this.#cache.set(t.url, { base: baseTitle(t.title), name });
      }
      while (this.#cache.size > MAX_CACHE) this.#cache.delete(this.#cache.keys().next().value);
      try { fs.writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.#cache))); } catch {}
      this.tabs.notify();
    } finally {
      this.#busy = false;
      if (this.#pending().length) this.#timer = setTimeout(() => this.#run(), 300);
    }
  }

  // One call for the whole batch → { index: name }.
  async #ask(todo) {
    const list = todo.map((t, i) => ({ i, title: t.title.slice(0, 200), site: siteOf(t.url) }));
    const text = await this.llm({ system: SYSTEM, prompt: `Tabs:\n${JSON.stringify(list)}`, maxTokens: 400 });
    const j = parseJson(text);
    return Array.isArray(j) ? Object.fromEntries(j.map((n, i) => [i, n])) : j ?? {};
  }
}
