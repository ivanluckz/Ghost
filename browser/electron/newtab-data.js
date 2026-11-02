import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// Data for the new-tab page (a file:// page) over ghost://newtab/… : most-visited
// sites, bookmarks, recent and closed pages, the greeting's name, the wallpaper, and
// the dashboard widgets (which are shown, a quick note, the weather city). Every route needs this per-launch
// key, which only reaches the page through its own URL (newTabUrl() in main.js),
// so websites can't read your top sites by fetching or embedding ghost:// URLs.
export const NEWTAB_KEY = crypto.randomUUID();

const MAX_SITES = 8;
const hostKey = (url) => { try { return new URL(url).host.replace(/^www\./, "").toLowerCase(); } catch { return ""; } };

// Dashboard widgets, in page order. A fresh page is calm: the clock, greeting, search and shortcuts;
// the rest is in Customize. ("glance": a row of small cards for a running focus timer, the next thing
// due from the daily check-in and what's playing, shown only when there is something to show.)
export const WIDGETS = ["shortcuts", "glance", "bookmarks", "weather", "ask", "recent", "note", "ghost"];
const DEFAULT_WIDGETS = { shortcuts: true, glance: false, bookmarks: false, weather: false, ask: false, recent: false, note: false, ghost: true };
// How the page looks (Customize): the clock's style and format, the greeting, and the ambient effects.
export const CLOCK_STYLES = ["minimal", "bold", "analog", "word", "flip"];
const DEFAULT_PREFS = { clockStyle: "minimal", hours: "auto", seconds: false, greeting: true, parallax: true, particles: false };
const MAX_PINNED = 12;
/** A safe copy of the page's look settings: known keys and values only. */
export function cleanPrefs(p = {}, base = DEFAULT_PREFS) {
  const out = { ...base };
  if (CLOCK_STYLES.includes(p.clockStyle)) out.clockStyle = p.clockStyle;
  if (["auto", "12", "24"].includes(p.hours)) out.hours = p.hours;
  for (const k of ["seconds", "greeting", "parallax", "particles"]) if (typeof p[k] === "boolean") out[k] = p[k];
  return out;
}
const WEATHER_TTL = 30 * 60 * 1000;
// name → [display name, country, latitude, longitude]
const KNOWN_CITIES = {
  kigali: ["Kigali", "RW", -1.9441, 30.0619], musanze: ["Musanze", "RW", -1.4998, 29.6349], huye: ["Huye", "RW", -2.5967, 29.7394],
  rubavu: ["Rubavu", "RW", -1.6789, 29.2594], gisenyi: ["Gisenyi", "RW", -1.6789, 29.2594], rwamagana: ["Rwamagana", "RW", -1.9487, 30.4347],
  nairobi: ["Nairobi", "KE", -1.2864, 36.8172], kampala: ["Kampala", "UG", 0.3476, 32.5825], "dar es salaam": ["Dar es Salaam", "TZ", -6.7924, 39.2083],
  bujumbura: ["Bujumbura", "BI", -3.3614, 29.3599], goma: ["Goma", "CD", -1.6585, 29.2203], "addis ababa": ["Addis Ababa", "ET", 9.0301, 38.7407],
  london: ["London", "GB", 51.5072, -0.1276], paris: ["Paris", "FR", 48.8566, 2.3522], "new york": ["New York", "US", 40.7128, -74.006],
  dubai: ["Dubai", "AE", 25.2048, 55.2708], johannesburg: ["Johannesburg", "ZA", -26.2041, 28.0473], lagos: ["Lagos", "NG", 6.5244, 3.3792],
};

const json = (data) => new Response(JSON.stringify(data), {
  headers: { "content-type": "application/json", "cache-control": "no-store", "access-control-allow-origin": "*" },
});

export class NewTabData {
  #timer = null;

  /** opts: { dir, store, wallpapers, settings, saveSettings, closed() → recently closed tabs, ask(text),
   *    greeting() → the lock greeting's words, extras() → { timer, media, due } for the glance row } */
  constructor(opts) {
    Object.assign(this, opts);
    this.file = path.join(opts.dir, "newtab.json");
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    this.hidden = Array.isArray(saved.hidden) ? saved.hidden : []; // hosts the user removed with ×
    this.icons = saved.icons && typeof saved.icons === "object" ? saved.icons : {}; // host -> favicon URL
    this.widgets = { ...DEFAULT_WIDGETS, ...(saved.widgets ?? {}) };
    this.note = typeof saved.note === "string" ? saved.note : "";
    this.city = saved.city ?? null; // { name, country, lat, lon } from the geocoder
    this.prefs = cleanPrefs(saved.prefs ?? {});
    // Shortcuts the user added with + (shown first): [{ url, title }]
    this.pinned = (Array.isArray(saved.pinned) ? saved.pinned : []).filter((p) => /^https?:\/\//i.test(p?.url ?? "")).slice(0, MAX_PINNED);
    this.weatherCache = null; // { at, data }
  }

  #save() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => {
      try { fs.writeFileSync(this.file, JSON.stringify({ hidden: this.hidden, icons: this.icons, widgets: this.widgets, note: this.note, city: this.city, prefs: this.prefs, pinned: this.pinned })); } catch {}
    }, 500);
  }

  /** Remembers each site's favicon from the tab list, for the tiles. */
  noteFavicons(list) {
    let changed = false;
    for (const t of list) {
      if (!t.favicon || !/^https?:/i.test(t.url ?? "")) continue;
      if (!/^(https?:|data:image\/)/i.test(t.favicon) || t.favicon.length > 120000) continue;
      const host = hostKey(t.url);
      if (host && this.icons[host] !== t.favicon) { this.icons[host] = t.favicon; changed = true; }
    }
    if (changed) this.#save();
  }

  /** The shortcuts: the ones you added (pinned: true), then most-visited sites, one tile per host. */
  topSites(limit = MAX_SITES) {
    const pinned = this.pinned.map((p) => ({ host: hostKey(p.url), url: p.url, title: p.title || hostKey(p.url), icon: this.#icon(p.url), pinned: true }));
    const taken = new Set(pinned.map((p) => p.host));
    return [...pinned, ...this.#mostVisited(Math.max(0, limit - pinned.length), taken)];
  }

  #mostVisited(limit, taken) {
    const byHost = new Map();
    this.store.history.forEach((h, i) => {
      if (!/^https?:/i.test(h.url)) return;
      const host = hostKey(h.url);
      if (!host || this.hidden.includes(host) || taken.has(host)) return;
      let site = byHost.get(host);
      if (!site) byHost.set(host, site = { host, count: 0, newest: i, pages: new Map() });
      site.count++;
      const page = site.pages.get(h.url) ?? { url: h.url, title: "", count: 0 };
      page.count++;
      page.title ||= h.title;
      site.pages.set(h.url, page);
    });
    return [...byHost.values()]
      .sort((a, b) => b.count - a.count || a.newest - b.newest)
      .slice(0, limit)
      .map((s) => {
        // Map order is newest first, so ties go to the page visited most recently.
        const page = [...s.pages.values()].reduce((best, p) => (p.count > best.count ? p : best));
        return { host: s.host, url: page.url, title: page.title || s.host, icon: this.icons[s.host] ?? null };
      });
  }

  #icon(url) {
    return this.icons[hostKey(url)] ?? null;
  }

  bookmarks(limit = 24) {
    return this.store.bookmarks.slice(0, limit).map((b) => ({ url: b.url, title: b.title || b.url, host: hostKey(b.url), icon: this.#icon(b.url) }));
  }

  /** "Jump back in": recently closed tabs, then the latest distinct pages from history. */
  recent(limit = 6) {
    const seen = new Set();
    const out = [];
    const add = (url, title, kind) => {
      if (!/^https?:/i.test(url ?? "") || seen.has(url) || out.length >= limit) return;
      seen.add(url);
      out.push({ url, title: title || url, host: hostKey(url), icon: this.#icon(url), kind });
    };
    for (const t of [...(this.closed?.() ?? [])].reverse()) add(t.url, t.title, "closed");
    for (const h of this.store.history) add(h.url, h.title, "visited");
    return out;
  }

  // Open-Meteo: free, no key. Fetched in the main process and cached, so the page
  // needs no network access of its own.
  async weather() {
    if (!this.city) return null;
    if (this.weatherCache && Date.now() - this.weatherCache.at < WEATHER_TTL && this.weatherCache.city === this.city.name) return this.weatherCache.data;
    const q = new URLSearchParams({ latitude: this.city.lat, longitude: this.city.lon, timezone: "auto", forecast_days: "1",
      current: "temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m", daily: "temperature_2m_max,temperature_2m_min" });
    const r = await fetch(`https://api.open-meteo.com/v1/forecast?${q}`, { signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`weather ${r.status}`);
    const j = await r.json();
    const data = { city: this.city.name, country: this.city.country, temp: j.current?.temperature_2m, feels: j.current?.apparent_temperature,
      code: j.current?.weather_code, day: !!j.current?.is_day, wind: j.current?.wind_speed_10m,
      max: j.daily?.temperature_2m_max?.[0], min: j.daily?.temperature_2m_min?.[0], unit: j.current_units?.temperature_2m ?? "°C" };
    this.weatherCache = { at: Date.now(), city: this.city.name, data };
    return data;
  }

  async setCity(name) {
    // Common cities resolve without the geocoder (which some networks block); anything else asks it.
    const known = KNOWN_CITIES[name.toLowerCase().replace(/,.*$/, "").trim()];
    if (known) {
      this.city = { name: known[0], country: known[1], lat: known[2], lon: known[3] };
      this.weatherCache = null;
      this.#save();
      return this.city;
    }
    const q = new URLSearchParams({ name, count: "1", format: "json" });
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${q}`, { signal: AbortSignal.timeout(8000) });
    const hit = r.ok ? (await r.json()).results?.[0] : null;
    if (!hit) return null;
    this.city = { name: hit.name, country: hit.country_code ?? "", lat: hit.latitude, lon: hit.longitude };
    this.weatherCache = null;
    this.#save();
    return this.city;
  }

  wallpaper() {
    const { id, gradient, video = null } = this.wallpaperApi.current();
    return { id, gradient, chosen: this.settings.wallpaper ?? "ghost",
      video, // the video wallpaper's source and effect (electron/video-wallpaper.js), or null
      image: id === "image" ? `ghost://newtab/wallpaper?k=${NEWTAB_KEY}&v=${this.wallpapers.version()}` : null,
      // With "Match wallpaper" on, the accent that goes with it (main.js accentLook).
      accent: this.wallpaperApi.accent?.() ?? null };
  }

  data() {
    return { name: this.settings.userName ?? "", wallpaper: this.wallpaper(), sites: this.topSites(), bookmarks: this.bookmarks(),
      recent: this.recent(), widgets: this.widgets, note: this.note, city: this.city?.name ?? null,
      wallpapers: this.wallpaperApi.choices(), prefs: this.prefs, greeting: this.#greeting(), glance: this.glance() };
  }

  // The lock screen's greeting words ("Welcome, strongest of today"); the page puts the time of day in front.
  #greeting() {
    try { return String(this.greeting?.() ?? "").slice(0, 200) || null; } catch { return null; }
  }

  /** The glance row: a running timer, the next thing due, what's playing. Only what exists, nothing fetched. */
  glance() {
    let g = {};
    try { g = this.extras?.() ?? {}; } catch {}
    const t = g.timer;
    const m = g.media;
    const d = g.due;
    return {
      timer: t ? { kind: t.kind, label: String(t.label ?? ""), total: t.total, endsAt: t.endsAt, left: t.left, paused: !!t.paused } : null,
      media: m?.title ? { title: String(m.title).slice(0, 120), artist: String(m.artist ?? "").slice(0, 80), playing: !!m.playing, host: m.host ?? null } : null,
      due: d?.title ? { title: String(d.title).slice(0, 120), due: d.due, course: d.course ?? "" } : null,
    };
  }

  /** Handles ghost://newtab/<action>. */
  async handle(url) {
    if (url.searchParams.get("k") !== NEWTAB_KEY) return new Response("Forbidden", { status: 403 });
    const [, action = "data"] = url.pathname.split("/");
    const host = (url.searchParams.get("host") ?? "").toLowerCase();
    switch (action) {
      case "data":
        return json(this.data());
      case "wallpaper": {
        const bytes = this.wallpapers.imageBytes();
        // CORS: the page reads a few pixels of it to keep the clock readable over bright photos.
        return bytes ? new Response(bytes, { headers: { "content-type": "image/jpeg", "cache-control": "max-age=31536000", "access-control-allow-origin": "*" } })
          : new Response("Not found", { status: 404 });
      }
      case "hide":
        if (host && !this.hidden.includes(host)) { this.hidden.push(host); this.#save(); }
        return json({ sites: this.topSites() });
      case "unhide":
        this.hidden = host ? this.hidden.filter((h) => h !== host) : [];
        this.#save();
        return json({ sites: this.topSites() });
      case "name": {
        // Control characters out, and short enough to fit in the greeting.
        const name = (url.searchParams.get("v") ?? "").replace(/[\p{C}]/gu, "").trim().slice(0, 40);
        this.settings.userName = name;
        this.saveSettings();
        return json({ name });
      }
      case "set-wallpaper":
        this.wallpaperApi.set(url.searchParams.get("v") ?? "");
        return json({ wallpaper: this.wallpaper(), wallpapers: this.wallpaperApi.choices() });
      case "save-gradient": {
        let spec = null;
        try { spec = JSON.parse(url.searchParams.get("v") ?? "null"); } catch {}
        const id = this.wallpaperApi.save(spec);
        return json({ id, wallpaper: this.wallpaper(), wallpapers: this.wallpaperApi.choices() });
      }
      case "choose-video": // Customize → Choose video… (the file dialog opens in the app)
        await this.wallpaperApi.chooseVideo?.();
        return json({ wallpaper: this.wallpaper(), wallpapers: this.wallpaperApi.choices() });
      case "delete-gradient":
        this.wallpaperApi.remove(url.searchParams.get("id") ?? "");
        return json({ wallpaper: this.wallpaper(), wallpapers: this.wallpaperApi.choices() });
      case "unbookmark":
        this.store.removeBookmark(url.searchParams.get("url") ?? "");
        return json({ bookmarks: this.bookmarks() });
      case "widgets": {
        // { id: bool } for known widgets only.
        let v = {};
        try { v = JSON.parse(url.searchParams.get("v") ?? "{}"); } catch {}
        for (const id of WIDGETS) if (typeof v[id] === "boolean") this.widgets[id] = v[id];
        this.#save();
        return json({ widgets: this.widgets });
      }
      case "prefs": {
        let v = {};
        try { v = JSON.parse(url.searchParams.get("v") ?? "{}"); } catch {}
        this.prefs = cleanPrefs(v, this.prefs);
        this.#save();
        return json({ prefs: this.prefs });
      }
      case "glance":
        return json({ glance: this.glance() });
      case "add-site": {
        // A shortcut you add with +: an http(s) address (https:// is assumed), and an optional name.
        let raw = (url.searchParams.get("url") ?? "").trim();
        if (raw && !/^[a-z][\w+.-]*:\/\//i.test(raw)) raw = `https://${raw}`;
        let u = null;
        try { u = new URL(raw); } catch {}
        if (!u || !/^https?:$/.test(u.protocol) || !u.hostname.includes(".") && u.hostname !== "localhost") return json({ error: "bad-url", sites: this.topSites() });
        const title = (url.searchParams.get("title") ?? "").replace(/[\p{C}]/gu, "").trim().slice(0, 40);
        const host = hostKey(u.href);
        this.pinned = [{ url: u.href, title }, ...this.pinned.filter((p) => hostKey(p.url) !== host)].slice(0, MAX_PINNED);
        this.hidden = this.hidden.filter((h) => h !== host);
        this.#save();
        return json({ sites: this.topSites() });
      }
      case "remove-site":
        this.pinned = this.pinned.filter((p) => hostKey(p.url) !== host);
        this.#save();
        return json({ sites: this.topSites() });
      case "note":
        this.note = (url.searchParams.get("v") ?? "").slice(0, 4000);
        this.#save();
        return json({ ok: true });
      case "ask": {
        const text = (url.searchParams.get("v") ?? "").trim().slice(0, 2000);
        if (text) this.ask?.(text);
        return json({ ok: !!text });
      }
      case "city": {
        const name = (url.searchParams.get("v") ?? "").replace(/[\p{C}]/gu, "").trim().slice(0, 80);
        if (!name) { this.city = null; this.#save(); return json({ city: null }); }
        try { return json({ city: (await this.setCity(name))?.name ?? null }); } catch { return json({ city: null, error: "offline" }); }
      }
      case "weather":
        try { return json({ weather: await this.weather() }); } catch { return json({ weather: null, error: "offline" }); }
      default:
        return new Response("Not found", { status: 404 });
    }
  }
}
