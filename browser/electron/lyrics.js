import { net } from "electron";

/**
 * Synced lyrics for the media island, from LRCLIB (free, no key). Fetched here in main,
 * not in the UI page, so the UI's strict CSP stays closed to the network. One lookup per
 * track, cached for the session; a track with no lyrics (or no network) simply has none.
 *
 * Sends "lyrics:data" { title, artist, lines: [{ t, text }] | null, instrumental } whenever
 * the island's track changes. GP_LRCLIB overrides the server (tests use a local fake).
 */
const BASE = (process.env.GP_LRCLIB || "https://lrclib.net").replace(/\/+$/, "");
const UA = "Ghost-Prime-Browser/1.0 (desktop browser; media island lyrics)";
const TIMEOUT_MS = 9000;
const RETRY_MS = 60_000; // a network failure is only remembered this long
const MAX_CACHE = 300;

/** LRC text -> [{ t: seconds, text }] sorted by time, or null if it has no timestamps. */
export function parseLrc(lrc) {
  if (typeof lrc !== "string" || !lrc) return null;
  let offset = 0;
  const lines = [];
  for (const raw of lrc.split(/\r?\n/)) {
    const off = /^\[offset:\s*([+-]?\d+)\s*\]/i.exec(raw);
    if (off) { offset = Number(off[1]) / 1000; continue; }
    // A line can carry several stamps: "[00:12.10][01:40.00]chorus".
    const stamps = [];
    let rest = raw;
    let m;
    while ((m = /^\s*\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/.exec(rest))) {
      stamps.push(Number(m[1]) * 60 + Number(m[2].replace(":", ".")));
      rest = rest.slice(m[0].length);
    }
    // Enhanced LRC word stamps (<00:12.34>) aren't shown.
    const text = rest.replace(/<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g, "").trim();
    for (const t of stamps) lines.push({ t: Math.max(0, t - offset), text });
  }
  if (!lines.length) return null;
  lines.sort((a, b) => a.t - b.t);
  return lines.slice(0, 3000);
}

// Video sites put the artist and extras into the title: "Artist - Song (Official Video) [4K]".
const NOISE = /\s*[([](?:official|lyrics?|audio|video|visuali[sz]er|hd|hq|4k|remaster(?:ed)?|explicit|clean|mv|m\/v|live|color coded)[^)\]]*[)\]]/gi;
export function cleanTitle(title, artist) {
  let track = String(title ?? "").replace(NOISE, "").replace(/\s*\|.*$/, "").replace(/\s+(?:ft|feat)\.?\s.*$/i, "").trim();
  let who = String(artist ?? "").replace(/\s+-\s+Topic$/i, "").replace(/VEVO$/i, "").trim();
  const dash = /^(.+?)\s+[-–—]\s+(.+)$/.exec(track);
  if (dash && (!who || dash[1].toLowerCase().includes(who.toLowerCase()) || who.toLowerCase().includes(dash[1].toLowerCase()) || /youtube|music/i.test(who))) {
    who = dash[1].trim();
    track = dash[2].trim();
  }
  return { track, artist: who };
}

async function getJson(path) {
  const r = await net.fetch(`${BASE}${path}`, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`LRCLIB ${r.status}`);
  return r.json();
}

const result = (rec) => {
  if (!rec) return null;
  const lines = parseLrc(rec.syncedLyrics);
  if (lines) return { lines, instrumental: false };
  if (rec.instrumental) return { lines: null, instrumental: true };
  return null;
};

/** The best LRCLIB match for a track: { lines, instrumental } or null. Throws on network errors. */
export async function findLyrics({ title, artist, album, duration }) {
  const q = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== "" && v != null)).toString();
  const dur = Number.isFinite(duration) && duration > 0 ? Math.round(duration) : null;
  const cleaned = cleanTitle(title, artist);
  // /api/get is an exact lookup (it needs all four fields, duration within ±2s).
  if (artist && title && album && dur) {
    const hit = result(await getJson(`/api/get?${q({ artist_name: artist, track_name: title, album_name: album, duration: dur })}`));
    if (hit) return hit;
  }
  const pick = (list) => {
    if (!Array.isArray(list)) return null;
    // The version closest in length; a different cut (radio edit, live) would be out of sync.
    const off = (r) => (dur ? Math.abs((r.duration ?? 0) - dur) : 0);
    const best = list.filter((r) => r?.syncedLyrics && off(r) <= 10).sort((a, b) => off(a) - off(b))[0];
    return result(best) ?? (list.some((r) => r?.instrumental) ? { lines: null, instrumental: true } : null);
  };
  const tries = [];
  if (cleaned.track) tries.push(q({ track_name: cleaned.track, artist_name: cleaned.artist }));
  tries.push(q({ q: `${cleaned.artist} ${cleaned.track}`.trim() }));
  for (const t of new Set(tries)) {
    const hit = pick(await getJson(`/api/search?${t}`));
    if (hit) return hit;
  }
  return null;
}

// enabled: () → whether anything shows these lyrics (the title-bar island); when not, nothing is looked up.
export function setupLyrics({ media, send, enabled = () => true }) {
  const cache = new Map(); // track key -> Promise<{ lines, instrumental } | null>
  let latest = null;
  let key = "";
  let timer = null;

  const lookup = (s) => {
    const k = `${s.artist}\n${s.title}\n${s.album}`.toLowerCase();
    if (!cache.has(k)) {
      const p = findLyrics(s).catch(() => {
        setTimeout(() => { if (cache.get(k) === p) cache.delete(k); }, RETRY_MS).unref?.();
        return null;
      });
      cache.set(k, p);
      if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    }
    return cache.get(k);
  };

  let looked = false; // the current song has been looked up (or is being)
  media.on("state", (s) => {
    latest = s;
    const k = s ? `${s.title}\n${s.artist}` : "";
    if (k !== key) { key = k; looked = false; clearTimeout(timer); send("lyrics:data", null); }
    // Only once per song, and only while something shows them (turned on mid-song: looked up then).
    if (looked || !s?.title || !enabled()) return;
    looked = true;
    // Sites publish the duration a moment after the title: wait for it, it makes the match exact.
    timer = setTimeout(async () => {
      const now = latest;
      if (!now || `${now.title}\n${now.artist}` !== k) return;
      const r = await lookup({ title: now.title, artist: now.artist || "", album: now.album || "", duration: now.duration });
      if (key !== k) return;
      send("lyrics:data", { title: now.title, artist: now.artist || "", lines: r?.lines ?? null, instrumental: !!r?.instrumental });
    }, 1200);
  });
}
