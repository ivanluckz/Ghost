// The Spotify desktop app on Linux, for the now-playing player: it says what it plays over MPRIS (D-Bus), read here
// with busctl every 1.5 s while it runs, and takes play/pause, next and previous the same way. Linux only; nothing
// runs where there's no busctl or no Spotify app.
//   watchSpotifyApp() → EventEmitter "state" (null | { title, artist, album, artwork, playing, position, duration,
//     rate, host: "open.spotify.com", app: true }) with .act(action) and .raise()
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";

const NAME = "org.mpris.MediaPlayer2.spotify", PATH = "/org/mpris/MediaPlayer2", PLAYER = "org.mpris.MediaPlayer2.Player";
const BUSCTL = ["/usr/bin/busctl", "/bin/busctl"].find((p) => fs.existsSync(p));
const run = (args) => new Promise((resolve) => execFile(BUSCTL, ["--user", ...args], { timeout: 2000 }, (err, out) => resolve(err ? null : out)));

/** busctl --json=short get-property output (one JSON per line: Metadata, PlaybackStatus, Position) → a state. */
export function parseMpris(out) {
  const [meta, status, pos] = String(out ?? "").trim().split("\n").map((l) => { try { return JSON.parse(l).data; } catch { return null; } });
  if (!meta || !status) return null;
  const v = (k) => meta[k]?.data;
  const title = v("xesam:title");
  if (!title && status === "Stopped") return null;
  return {
    title: title || "", artist: (v("xesam:artist") ?? []).join(", "), album: v("xesam:album") || "",
    artwork: /^https:\/\//.test(v("mpris:artUrl") ?? "") ? v("mpris:artUrl") : null,
    playing: status === "Playing", position: Math.max(0, Number(pos ?? 0) / 1e6), duration: Number(v("mpris:length") ?? 0) / 1e6, rate: 1,
    host: "open.spotify.com", app: true, tabId: null, url: v("xesam:url") || null,
  };
}

export function watchSpotifyApp({ every = 1500 } = {}) {
  const em = new EventEmitter();
  em.act = () => {}; em.raise = () => {};
  if (process.platform !== "linux" || !BUSCTL) return em;
  let last = "";
  const tick = async () => {
    const out = await run(["--json=short", "get-property", NAME, PATH, PLAYER, "Metadata", "PlaybackStatus", "Position"]);
    const state = parseMpris(out);
    const sig = JSON.stringify(state && { ...state, position: Math.round(state.position) });
    if (sig !== last) { last = sig; em.emit("state", state); }
  };
  const timer = setInterval(tick, every);
  timer.unref?.();
  tick();
  const METHOD = { toggle: "PlayPause", nexttrack: "Next", previoustrack: "Previous" };
  em.act = (action) => { if (METHOD[action]) run(["call", NAME, PATH, PLAYER, METHOD[action]]).then(tick); };
  em.raise = () => run(["call", NAME, PATH, "org.mpris.MediaPlayer2", "Raise"]);
  em.stop = () => clearInterval(timer);
  return em;
}
