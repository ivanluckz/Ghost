// When the floating now-playing pill shows (src/now-playing-rules.js).   node test/now-playing.js
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { wantsPill, isSpotify, combine } from "../src/now-playing-rules.js";
assert.ok(isSpotify("open.spotify.com") && isSpotify("spotify.com") && !isSpotify("notspotify.com.evil") && !isSpotify("youtube.com"));
const sp = { host: "open.spotify.com", playing: true }, yt = { host: "youtube.com", playing: true };
assert.equal(wantsPill(sp), true, "Spotify playing: shows (default)");
assert.equal(wantsPill(yt), false, "YouTube: not by default");
assert.equal(wantsPill({ ...sp, playing: false }), false, "paused: not (the host keeps it briefly)");
assert.equal(wantsPill(yt, "any"), true, "any tab when chosen");
assert.equal(wantsPill(sp, "off"), false); assert.equal(wantsPill(sp, "island"), false); assert.equal(wantsPill(null), false);

// Two sources: the one shown stays until the other starts playing.
{
  const tabs = new EventEmitter(), app = new EventEmitter(), acts = [];
  tabs.act = (a, v) => acts.push(["tab", a, v]); app.act = (a, v) => acts.push(["app", a, v]); app.raise = () => acts.push(["app", "raise"]);
  const opened = [];
  const c = combine(tabs, app, (id) => opened.push(id));
  const seen = []; c.on("state", (s) => seen.push(s));
  const oldTab = { host: "open.spotify.com", playing: false, tabId: "t1" }, song = { title: "COLD", playing: true, app: true };
  tabs.emit("state", oldTab);
  assert.equal(seen.at(-1), oldTab, "only a paused tab: it shows");
  app.emit("state", song);
  assert.equal(seen.at(-1), song, "the app starts playing: it takes over");
  app.emit("state", { ...song, playing: false });
  assert.equal(seen.at(-1).app, true, "pausing the app keeps the app shown (not the old paused tab)");
  c.act("toggle"); c.act("seekto", 42); c.open("t1");
  assert.deepEqual(acts, [["app", "toggle", undefined], ["app", "seekto", 42], ["app", "raise"]], "controls go to the app, with their argument");
  tabs.emit("state", { ...oldTab, playing: true });
  assert.equal(seen.at(-1).tabId, "t1", "a tab starts playing: it takes over");
  c.act("nexttrack"); c.open("t1");
  assert.deepEqual(acts.at(-1), ["tab", "nexttrack", undefined]); assert.deepEqual(opened, ["t1"]);
  app.emit("state", null); tabs.emit("state", { ...oldTab, playing: false });
  assert.equal(seen.at(-1).tabId, "t1", "the tab pauses: it stays");
  tabs.emit("state", null);
  assert.equal(seen.at(-1), null, "nothing left: nothing shown");
}
console.log("now-playing: all checks passed");
