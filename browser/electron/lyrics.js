// Synced lyrics for the title-bar media island (ui/fx-lyrics.js), through the app's one LRCLIB client
// (electron/song-info.js lyricsService: its matching, which also untangles video titles like "Artist - Song
// (Official Video)", and its disk cache). Fetched here in main, so the UI's strict CSP stays closed to the network.
//
// Sends "lyrics:data" { title, artist, lines: [{ t, text }] | null, instrumental } when the island's track changes.
// enabled: () → whether anything shows these lyrics (the title-bar island); when not, nothing is looked up, and a
// song playing when it's turned on is looked up then.
import { keyOf, lyricsService } from "./song-info.js";

export function setupLyrics({ media, send, enabled = () => true }) {
  let latest = null, key = "", looked = false, timer = null;
  media.on("state", (s) => {
    latest = s;
    const k = keyOf(s);
    if (k !== key) { key = k; looked = false; clearTimeout(timer); send("lyrics:data", null); }
    if (looked || !s?.title || !enabled()) return;
    looked = true;
    // Sites publish the duration a moment after the title: wait for it, it makes the match exact.
    timer = setTimeout(async () => {
      const now = latest;
      if (keyOf(now) !== k) return;
      const r = await lyricsService().lookup({ title: now.title, artist: now.artist || "", album: now.album || "", duration: now.duration || undefined });
      if (key !== k) return;
      const ok = r.status === "ok";
      send("lyrics:data", { title: now.title, artist: now.artist || "", lines: ok && r.synced?.length ? r.synced : null, instrumental: ok && r.instrumental });
    }, 1200);
  });
}
