// When the floating now-playing pill shows (electron/now-playing.js). No Electron here, so tests can load it.
export const isSpotify = (host) => /(^|\.)spotify\.com$/i.test(String(host ?? ""));

/** Whether the pill shows for a media state, by settings.nowPlaying: "spotify" (default) | "any" | "island" | "off". */
export function wantsPill(state, mode = "spotify") {
  if (!state || mode === "off" || mode === "island") return false; // "island": the old title-bar island instead
  if (!state.playing) return false;
  return mode === "any" || isSpotify(state.host);
}
