// Song lyrics for the desktop player (electron/desktop-player.js), from LRCLIB (lrclib.net: free, no key, synced
// "LRC" lyrics where it has them). Only the track's title, artist, album and length are sent. No Electron here.
//   const l = createLyrics({ fetch }); await l.get({ title, artist, album, duration }) → { synced: [{ t, text }] | null, plain: string | null } | null
//   lineAt(synced, seconds) → index of the line being sung (-1 before the first)
const API = "https://lrclib.net/api";

/** "[01:02.34] words" lines → [{ t: 62.34, text: "words" }], in time order. A line may carry several stamps. */
export function parseLrc(lrc) {
  const out = [];
  for (const raw of String(lrc ?? "").split(/\r?\n/)) {
    const stamps = [...raw.matchAll(/\[(\d+):(\d+(?:[.:]\d+)?)\]/g)];
    if (!stamps.length) continue;
    const text = raw.replace(/\[[^\]]*\]/g, "").trim();
    for (const m of stamps) out.push({ t: Number(m[1]) * 60 + Number(m[2].replace(":", ".")), text });
  }
  return out.sort((a, b) => a.t - b.t);
}

export function lineAt(synced, sec) {
  if (!synced?.length) return -1;
  let lo = 0, hi = synced.length - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (synced[mid].t <= sec + 0.15) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

// Spotify titles carry extras LRCLIB doesn't: "Song - Remastered 2011", "Song (feat. X)".
export const cleanTitle = (t) => String(t ?? "").replace(/\s+-\s+(remaster(ed)?|live|radio edit|mono|stereo|single version|\d{4} remaster).*$/i, "").replace(/\s*[([](feat\.?|ft\.?|with)\s[^)\]]*[)\]]/i, "").trim();
export const firstArtist = (a) => String(a ?? "").split(/,\s*|\s+&\s+|\s+feat\.?\s+/i)[0].trim();

export function createLyrics({ fetch = globalThis.fetch, offline = false, userAgent = "Ghost-Prime Browser (desktop player)" } = {}) {
  const cache = new Map();
  const shape = (r) => (r && (r.syncedLyrics || r.plainLyrics) ? { synced: r.syncedLyrics ? parseLrc(r.syncedLyrics) : null, plain: r.plainLyrics || null, instrumental: !!r.instrumental } : r?.instrumental ? { synced: null, plain: null, instrumental: true } : null);
  async function ask(url) {
    const res = await fetch(url, { headers: { "user-agent": userAgent }, signal: AbortSignal.timeout(8000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`lyrics: ${res.status}`);
    return res.json();
  }
  async function look({ title, artist, album, duration }) {
    const t = cleanTitle(title), a = firstArtist(artist);
    if (!t) return null;
    const q = new URLSearchParams({ track_name: t, artist_name: a });
    if (album) q.set("album_name", album);
    if (duration) q.set("duration", String(Math.round(duration)));
    const exact = shape(await ask(`${API}/get?${q}`).catch(() => null));
    if (exact) return exact;
    const list = await ask(`${API}/search?${new URLSearchParams({ track_name: t, artist_name: a })}`).catch(() => null);
    if (!Array.isArray(list) || !list.length) return null;
    // The closest length wins, synced first.
    const best = list.filter((r) => r.syncedLyrics || r.plainLyrics)
      .sort((x, y) => (!!y.syncedLyrics - !!x.syncedLyrics) || (duration ? Math.abs(x.duration - duration) - Math.abs(y.duration - duration) : 0))[0];
    return shape(best);
  }
  return {
    async get(track) {
      if (offline || !track?.title) return null;
      const key = `${cleanTitle(track.title)}|${firstArtist(track.artist)}`.toLowerCase();
      if (!cache.has(key)) cache.set(key, look(track).catch(() => { cache.delete(key); return null; }));
      return cache.get(key);
    },
  };
}
