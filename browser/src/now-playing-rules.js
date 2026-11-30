import { EventEmitter } from "node:events";

// When the floating now-playing pill shows (electron/now-playing.js). No Electron here, so tests can load it.
export const isSpotify = (host) => /(^|\.)spotify\.com$/i.test(String(host ?? ""));

/** Whether the pill shows for a media state, by settings.nowPlaying: "spotify" (default) | "any" | "island" | "off". */
export function wantsPill(state, mode = "spotify") {
  if (!state || mode === "off" || mode === "island") return false; // "island": the old title-bar island instead
  if (!state.playing) return false;
  return mode === "any" || isSpotify(state.host);
}

// Two sources for the player (electron/now-playing.js): tabs (electron/media.js) and the Spotify desktop app
// (electron/mpris-app.js). The one shown stays shown until the other one starts playing, so pausing the app doesn't
// hand the player to some paused tab; the controls and "go to it" act on the one shown.
export function combine(tabs, app, openTab) {
  const em = new EventEmitter();
  let t = null, a = null, cur = null, which = null; // which: "tab" | "app"
  const pick = () => {
    const tp = !!t?.playing, ap = !!a?.playing;
    if (tp && !ap) which = "tab";
    else if (ap && !tp) which = "app";
    else if (!(which === "tab" ? t : which === "app" ? a : null)) which = t ? "tab" : a ? "app" : null; // the shown one went away
    cur = which === "tab" ? t : which === "app" ? a : null;
    em.emit("state", cur);
  };
  tabs.on("state", (s) => { t = s; pick(); });
  app.on("state", (s) => { a = s; pick(); });
  em.act = (action, arg) => (cur?.app ? app.act(action, arg) : tabs.act(action, arg));
  em.open = (tabId) => (cur?.app ? app.raise() : openTab(tabId));
  em.current = () => cur;
  return em;
}
