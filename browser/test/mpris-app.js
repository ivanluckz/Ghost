// The Spotify desktop app's MPRIS state for the player (electron/mpris-app.js parseMpris).   node test/mpris-app.js
import assert from "node:assert/strict";
import { parseMpris } from "../electron/mpris-app.js";
const meta = { "mpris:length": { data: 143662000 }, "mpris:artUrl": { data: "https://i.scdn.co/image/x" }, "xesam:album": { data: "COLD" }, "xesam:artist": { data: ["Nemzzz", "Other"] }, "xesam:title": { data: "COLD" } };
const s = parseMpris([JSON.stringify({ data: meta }), JSON.stringify({ data: "Playing" }), JSON.stringify({ data: 82545000 })].join("\n"));
assert.deepEqual([s.title, s.artist, s.playing, Math.round(s.position), Math.round(s.duration), s.host, s.app], ["COLD", "Nemzzz, Other", true, 83, 144, "open.spotify.com", true]);
assert.equal(parseMpris([JSON.stringify({ data: { ...meta, "mpris:artUrl": { data: "file:///etc/x" } } }), '{"data":"Paused"}', '{"data":0}'].join("\n")).artwork, null, "only https artwork");
assert.equal(parseMpris(['{"data":{}}', '{"data":"Stopped"}', '{"data":0}'].join("\n")), null, "stopped with nothing: no state");
assert.equal(parseMpris(""), null);
console.log("mpris-app: all checks passed");
