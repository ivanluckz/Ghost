// What the players know about the song playing, shared by the floating player (electron/desktop-player.js), the
// in-window pill (electron/now-playing.js) and the title-bar island's lyrics (electron/lyrics.js):
//   lyricsService()          one LRCLIB client for the app (src/lyrics.js), with its disk cache (lyrics-cache.json)
//   songLyrics({ … })        a song's lyrics as a little state machine: looked up once, retried with a growing wait
//                            when LRCLIB can't be reached, never shown for another song
//   albumTint({ onChange })  the cover's colours (electron/art-color.js), decoded here from music services' image
//                            servers only, the latest cover only, at most one every 2 s
//   mediaAct({ … })          the controls every player offers, checked: play/pause, next/previous, seek, volume,
//                            shuffle, repeat
//   isMusicSource(state), artAllowed(url), keyOf(state)
import { app, nativeImage, net } from "electron";
import path from "node:path";
import { createLyrics } from "../src/lyrics.js";
import { createArtColors } from "./art-color.js";

// Music sites (and the Spotify app) get lyrics and colours; other pages playing sound (videos…) don't, so their
// titles are never sent to LRCLIB and their images never decoded here.
const MUSIC_HOSTS = /(^|\.)(spotify\.com|music\.youtube\.com|soundcloud\.com|music\.apple\.com|deezer\.com|tidal\.com|bandcamp\.com|music\.amazon\.[a-z.]+|pandora\.com|audiomack\.com|jiosaavn\.com|qobuz\.com|napster\.com|anghami\.com|boomplay\.com|gaana\.com|music\.yandex\.[a-z]+)$/i;
export const isMusicSource = (s) => !!s && (!!s.app || MUSIC_HOSTS.test(String(s.host ?? "").replace(/^www\./, "")));
const ART_HOSTS = /(^|\.)(scdn\.co|spotifycdn\.com|ytimg\.com|googleusercontent\.com|ggpht\.com|sndcdn\.com|mzstatic\.com|dzcdn\.net|tidal\.com|bcbits\.com|media-amazon\.com|ssl-images-amazon\.com|p-cdn\.us|saavncdn\.com)$/i;
export const artAllowed = (url) => {
  try { const u = new URL(url); return (u.protocol === "https:" && ART_HOSTS.test(u.hostname)) || (process.env.GP_TEST_ART === "1" && u.protocol === "http:" && u.hostname === "127.0.0.1"); } catch { return false; }
};
export const keyOf = (s) => (s?.title ? `${s.title}|${s.artist ?? ""}` : "");
const offline = () => process.env.GP_OFFLINE === "1";

// ---------- Lyrics ----------
let service = null;
/** The app's one LRCLIB client. GP_LYRICS_BASE (or the island's older GP_LRCLIB) points it at a test server. */
export function lyricsService() {
  if (service) return service;
  const base = process.env.GP_LYRICS_BASE || process.env.GP_LRCLIB;
  service = createLyrics({
    offline: offline() && !base,
    cacheFile: path.join(app.getPath("userData"), "lyrics-cache.json"),
    // Electron's net.fetch: the system's proxy and certificates, and quicker than Node's fetch for these small requests.
    fetch: base ? (u, o) => fetch(u.replace("https://lrclib.net", base.replace(/\/+$/, "")), o) : (u, o) => net.fetch(u, o),
  });
  app.once("before-quit", () => service.flush());
  return service;
}

const BACKOFF = [4000, 12000, 30000, 60000, 120000]; // retries after a lookup couldn't reach LRCLIB
/**
 * A player's lyrics for the song it shows. current() is that song (the player's latest state); wanted(state) says
 * whether it gets lyrics at all; onChange(lyr) gets { key, status: "off" | "loading" | "ok" | "instrumental" |
 * "none" | "error", synced?, plain? } on every change.
 *   start(state)  a song (the same one again does nothing)   retry()  after "error", at once
 *   stop()        no more lookups or retries (lyrics turned off, the player stopped or closed)
 */
export function songLyrics({ current, wanted, onChange }) {
  let lyr = { key: "", status: "off" }, timer = null, tries = 0, stopped = false;
  const set = (v) => { lyr = v; onChange(lyr); };
  function start(s) {
    stopped = false;
    const key = keyOf(s);
    if (!wanted(s) || !key) { if (lyr.status !== "off" || lyr.key !== key) { clearTimeout(timer); set({ key, status: "off" }); } return; }
    if (key === lyr.key && lyr.status !== "off") return; // same song: already found, or on its way
    clearTimeout(timer);
    tries = 0;
    set({ key, status: "loading" });
    // Sites publish the length a moment after the title, and the length makes the match exact: wait for it briefly.
    if (s.app || s.duration > 0) lookup(key); else timer = setTimeout(() => lookup(key), 1200);
  }
  async function lookup(key) {
    clearTimeout(timer);
    timer = null;
    if (stopped || lyr.key !== key) return;
    const s = current();
    // The music moved on (or lyrics were turned off) before this lookup: start over when that song is back.
    if (keyOf(s) !== key || !wanted(s)) { set({ key: "", status: "off" }); return; }
    if (lyr.status !== "loading") set({ key, status: "loading" });
    const r = await lyricsService().lookup({ title: s.title, artist: s.artist || "", artists: s.artists, album: s.album || "", duration: s.duration || undefined });
    if (stopped || lyr.key !== key) return; // kept for the song, even if something else plays meanwhile
    if (r.status === "ok") set(r.instrumental ? { key, status: "instrumental" } : { key, status: "ok", synced: r.synced ?? null, plain: r.plain ?? null });
    else if (r.status === "none") set({ key, status: "none" });
    else {
      set({ key, status: "error", message: r.message });
      timer = setTimeout(() => lookup(key), BACKOFF[Math.min(tries++, BACKOFF.length - 1)]);
    }
  }
  return {
    start,
    retry() { if (lyr.key && lyr.status === "error") { tries = 0; set({ key: lyr.key, status: "loading" }); lookup(lyr.key); } },
    stop() { stopped = true; clearTimeout(timer); if (lyr.status === "loading" || lyr.status === "error") lyr = { key: "", status: "off" }; },
    get current() { return lyr; },
  };
}

// ---------- Album colours ----------
/** The cover's palette for a player: follow(state) on each update; palette(artwork) when it's the one shown. */
export function albumTint({ onChange }) {
  const colours = createArtColors({ nativeImage, fetch: (u, o) => net.fetch(u, o) });
  let url = "", palette = null, next = null, busy = false, at = 0, timer = null, stopped = false;
  function run() {
    if (busy || !next || stopped) return;
    const wait = at + 2000 - Date.now();
    if (wait > 0) { clearTimeout(timer); timer = setTimeout(run, wait); return; }
    const want = next;
    next = null; busy = true; at = Date.now();
    colours.colorFor(want).then((p) => {
      busy = false;
      if (!stopped && url === want) { palette = p && !p.neutral ? p : null; if (palette) onChange(); }
      run();
    });
  }
  return {
    follow(s) {
      const art = s?.artwork || "";
      if (art === url) return;
      url = art; palette = null;
      if (!art || !isMusicSource(s) || (offline() && process.env.GP_TEST_ART !== "1") || !artAllowed(art)) return;
      next = art;
      run();
    },
    palette: (artwork) => (url && url === artwork ? palette : null),
    stop() { stopped = true; clearTimeout(timer); },
  };
}

// ---------- Controls ----------
const LOOPS = ["None", "Track", "Playlist"];
/**
 * One control from a player, on the song state s, checked. media: now-playing's combined source; volume: () →
 * { get(tabId), set(tabId, v) } (tabs only). Returns true when it changed a tab's volume (the player shows it).
 */
export function mediaAct({ media, volume, s, action, arg }) {
  switch (action) {
    case "toggle": case "nexttrack": case "previoustrack": case "play": case "pause":
      media.act(action);
      return false;
    case "seekto":
      if (s && Number.isFinite(arg) && arg >= 0 && s.canSeek !== false && s.duration > 0) media.act("seekto", Math.min(arg, Math.max(0, s.duration - 0.5)));
      return false;
    case "volume":
      if (!(typeof arg === "number" && arg >= 0 && arg <= 1) || !s) return false;
      if (s.app) { media.act("volume", arg); return false; }
      if (s.tabId != null && volume()) { volume().set(s.tabId, arg); return true; }
      return false;
    case "shuffle": if (s?.app && typeof arg === "boolean") media.act("shuffle", arg); return false;
    case "repeat": if (s?.app && LOOPS.includes(arg)) media.act("repeat", arg); return false;
    default: return false;
  }
}

/** The volume a player shows for s: the Spotify app's, or the tab's own level (null when it can't be set). */
export const volumeOf = (s, volume) => {
  const v = s?.app ? s.volume : s?.tabId != null ? volume()?.get?.(s.tabId) : null;
  return Number.isFinite(v) ? v : null;
};
