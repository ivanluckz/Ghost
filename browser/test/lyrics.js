// Lyrics for the desktop player (src/lyrics.js), with a fake LRCLIB.   node test/lyrics.js
import assert from "node:assert/strict";
import { parseLrc, lineAt, cleanTitle, firstArtist, createLyrics } from "../src/lyrics.js";

const l = parseLrc("[ar:x]\n[00:01.50] One\n[00:04.00][00:10.00] Two\n[00:07.25]\nnot a line");
assert.deepEqual(l.map((x) => [x.t, x.text]), [[1.5, "One"], [4, "Two"], [7.25, ""], [10, "Two"]]);
assert.equal(lineAt(l, 0), -1); assert.equal(lineAt(l, 1.5), 0); assert.equal(lineAt(l, 5), 1); assert.equal(lineAt(l, 99), 3); assert.equal(lineAt([], 3), -1);
assert.equal(cleanTitle("Hey Jude - Remastered 2015"), "Hey Jude"); assert.equal(cleanTitle("Song (feat. Someone)"), "Song");
assert.equal(firstArtist("A, B & C"), "A");

const asked = [];
const fake = async (url) => {
  asked.push(url);
  const u = new URL(url);
  if (u.pathname.endsWith("/get") && u.searchParams.get("track_name") === "Hey Jude") return { ok: true, status: 200, json: async () => ({ syncedLyrics: "[00:00.50] Hey Jude", plainLyrics: "Hey Jude" }) };
  if (u.pathname.endsWith("/get")) return { ok: false, status: 404, json: async () => ({}) };
  return { ok: true, status: 200, json: async () => [{ duration: 300, plainLyrics: "far" }, { duration: 181, plainLyrics: "close" }] };
};
const ly = createLyrics({ fetch: fake });
const a = await ly.get({ title: "Hey Jude - Remastered 2015", artist: "The Beatles", duration: 431 });
assert.equal(a.synced[0].text, "Hey Jude", "exact match, synced");
assert.ok(/track_name=Hey\+Jude&artist_name=The\+Beatles/.test(asked[0]) && /duration=431/.test(asked[0]), asked[0]);
await ly.get({ title: "Hey Jude", artist: "The Beatles" });
assert.equal(asked.length, 1, "cached per song");
const b = await ly.get({ title: "Other", artist: "X", duration: 180 });
assert.equal(b.plain, "close", "search falls back to the closest length");
assert.equal(await createLyrics({ fetch: fake, offline: true }).get({ title: "Hey Jude" }), null, "offline: nothing sent");
console.log("lyrics: all checks passed");
