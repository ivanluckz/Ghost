// When the floating now-playing pill shows (src/now-playing-rules.js).   node test/now-playing.js
import assert from "node:assert/strict";
import { wantsPill, isSpotify } from "../src/now-playing-rules.js";
assert.ok(isSpotify("open.spotify.com") && isSpotify("spotify.com") && !isSpotify("notspotify.com.evil") && !isSpotify("youtube.com"));
const sp = { host: "open.spotify.com", playing: true }, yt = { host: "youtube.com", playing: true };
assert.equal(wantsPill(sp), true, "Spotify playing: shows (default)");
assert.equal(wantsPill(yt), false, "YouTube: not by default");
assert.equal(wantsPill({ ...sp, playing: false }), false, "paused: not (the host keeps it briefly)");
assert.equal(wantsPill(yt, "any"), true, "any tab when chosen");
assert.equal(wantsPill(sp, "off"), false); assert.equal(wantsPill(sp, "island"), false); assert.equal(wantsPill(null), false);
console.log("now-playing: all checks passed");
