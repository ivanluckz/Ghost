// Lyrics for the desktop player (src/lyrics.js), with a fake LRCLIB: LRC parsing, how Spotify's names are matched to
// LRCLIB's, the lookup order and the pick, errors that must not stick, and the disk cache.   node test/lyrics.js
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseLrc, lineAt, cleanTitle, titleVariants, artistVariants, firstArtist, normalise, createLyrics } from "../src/lyrics.js";

const DAY = 86_400_000;

// ---- parseLrc

const l = parseLrc("[ar:x]\n[ti:y]\n[length: 03:25]\n[by:someone]\n[00:01.50] One\n[00:04.00][00:10.00] Two\n[00:07.25]\nnot a line");
assert.deepEqual(l.map((x) => [x.t, x.text]), [[1.5, "One"], [4, "Two"], [7.25, ""], [10, "Two"]], "tags skipped, several stamps, empty lines kept");
assert.ok(l.every((x) => !("words" in x)), "no word stamps: no words");
assert.deepEqual(parseLrc("[0:05]a\r\n[01:02.5]b\r[00:03:25]c\n[02:00.125]d").map((x) => x.t), [3.25, 5, 62.5, 120.125], "stamp spellings");

// [offset:]: positive is earlier (t = stamp - offset/1000), for the whole file, never before 0.
assert.deepEqual(parseLrc("[offset:+500]\n[00:10.00]A\n[00:20.25]B").map((x) => x.t), [9.5, 19.75], "positive offset: earlier");
assert.deepEqual(parseLrc("[00:10.00]A\n[offset: -250]").map((x) => x.t), [10.25], "negative offset: later, wherever the tag is");
assert.equal(parseLrc("[offset:+3000]\n[00:01.00]A")[0].t, 0, "never before 0");

// Enhanced LRC: word stamps leave the text and become words whose texts join up to exactly the line.
assert.deepEqual(parseLrc("[00:12.00]<00:12.00>Hello <00:12.50>world<00:13.20>"),
  [{ t: 12, text: "Hello world", words: [{ t: 12, text: "Hello " }, { t: 12.5, text: "world" }] }]);
assert.deepEqual(parseLrc("[offset:+500]\n[00:12.00][01:00.00] <00:12.00> Hi <00:12.40>  there "), [
  { t: 11.5, text: "Hi   there", words: [{ t: 11.5, text: "Hi " }, { t: 11.9, text: "  there" }] },
  { t: 59.5, text: "Hi   there", words: [{ t: 59.5, text: "Hi " }, { t: 59.9, text: "  there" }] },
], "offset and a repeated line move the words too");
assert.deepEqual(parseLrc("[00:01.00]Hey [00:01.50]you")[0].words, [{ t: 1, text: "Hey " }, { t: 1.5, text: "you" }], "inline [mm:ss] stamps are words");
assert.deepEqual(parseLrc("<00:02.00>Only <00:02.50>words\n[re:Editor <00:00.00>]"), [{ t: 2, text: "Only words", words: [{ t: 2, text: "Only " }, { t: 2.5, text: "words" }] }], "a line of word stamps only; a tag isn't one");
assert.deepEqual(parseLrc("[00:05.00]Lead <00:05.60>in")[0].words, [{ t: 5, text: "Lead " }, { t: 5.6, text: "in" }], "words before the first stamp start with the line");

// Junk never throws, and what comes out is always sane and in order.
for (const junk of [null, undefined, 42, {}, [], "", "[", "]]][[[", "[00:00.00", "<00:01.00>", "[ar:]\n[offset:abc]", "\u0000￿[00:01]\ud800", "[00:01.00]<<>>[]<00:>"]) {
  const out = parseLrc(junk);
  assert.ok(Array.isArray(out), String(junk));
}
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
for (let i = 0; i < 400; i++) {
  let s = "";
  for (let j = 0; j < 80; j++) s += "[]<>:.0123456789 \nab-+offset"[Math.floor(rnd() * 28)];
  const out = parseLrc(s);
  assert.ok(out.every((x, k) => Number.isFinite(x.t) && x.t >= 0 && typeof x.text === "string" && (k === 0 || out[k - 1].t <= x.t)), s);
  for (const x of out) if (x.words) assert.equal(x.words.map((w) => w.text).join(""), x.text, s);
}

// ---- lineAt: exact (the page adds its own lead)

const two = parseLrc("[00:01.50]a\n[00:04.00]b");
assert.equal(lineAt(two, 0), -1); assert.equal(lineAt(two, 1.49), -1); assert.equal(lineAt(two, 1.5), 0);
assert.equal(lineAt(two, 3.9), 0, "no hidden lead: 0.1 s before a line is still the line before");
assert.equal(lineAt(two, 4), 1); assert.equal(lineAt(two, 1e9), 1);
assert.equal(lineAt([], 3), -1); assert.equal(lineAt(null, 3), -1); assert.equal(lineAt(two, NaN), -1);

// ---- names

for (const [raw, clean] of [
  ["Hey Jude - Remastered 2015", "Hey Jude"], ["Wish You Were Here - 2011 Remaster", "Wish You Were Here"],
  ["Comfortably Numb - 2011 Remastered Version", "Comfortably Numb"], ["Song - Live", "Song"], ["Song - Live at Wembley 1986", "Song"],
  ["Song - Radio Edit", "Song"], ["Song - Single Version", "Song"], ["Song - Mono", "Song"], ["Song - Stereo", "Song"],
  ["Song (feat. Someone)", "Song"], ["Song [feat. Someone]", "Song"], ["Stay (with Justin Bieber)", "Stay"], ["Song (Remastered)", "Song"],
  ["Song (Official Video)", "Song"], ["Song (Lyrics)", "Song"], ["Song (feat. X) - Remastered 2011", "Song"],
  ["(I Can't Get No) Satisfaction - Mono Version", "(I Can't Get No) Satisfaction"], ["Ob-La-Di, Ob-La-Da - Remastered 2009", "Ob-La-Di, Ob-La-Da"],
  ["Love Story (Taylor's Version)", "Love Story (Taylor's Version)"], ["Song - Acoustic", "Song - Acoustic"], ["Song (Instrumental)", "Song (Instrumental)"],
  ["Interlude - 2", "Interlude - 2"], ["(Live)", "(Live)"], ["夜に駆ける", "夜に駆ける"],
]) assert.equal(cleanTitle(raw), clean, raw);

assert.deepEqual(titleVariants("Amour Plastique - There is nothing we can do"), ["Amour Plastique - There is nothing we can do", "Amour Plastique"]);
assert.deepEqual(titleVariants("Stay (with Justin Bieber)"), ["Stay"], "a guest");
assert.deepEqual(titleVariants("Song (feat. X) - Remastered 2011"), ["Song"], "a guest and a remaster");
assert.deepEqual(titleVariants("Hey Jude - Remastered 2015"), ["Hey Jude"], "a remaster");
assert.deepEqual(titleVariants("夜に駆ける"), ["夜に駆ける"], "Japanese, intact");
assert.deepEqual(titleVariants("残響散歌 (feat. Someone)"), ["残響散歌"], "Japanese with a guest");
assert.deepEqual(titleVariants("Love Story (Taylor's Version)"), ["Love Story (Taylor's Version)", "Love Story"], "(Subtitle)");
assert.deepEqual(titleVariants("Videoclub - Amour Plastique (Official Video)", "Videoclub"), ["Amour Plastique", "Videoclub - Amour Plastique"], "video style, artist first");

assert.deepEqual(artistVariants("Simon & Garfunkel", ["Simon & Garfunkel"]), ["Simon & Garfunkel"], "the list says it's one artist");
assert.deepEqual(artistVariants("Simon & Garfunkel"), ["Simon & Garfunkel", "Simon"], "no list: split at the clear separator");
assert.deepEqual(artistVariants("Queen, David Bowie", ["Queen", "David Bowie"]), ["Queen, David Bowie", "Queen"]);
assert.deepEqual(artistVariants("", ["A", "B"]), ["A, B", "A"]);
assert.deepEqual(artistVariants("A feat. B"), ["A feat. B", "A"]); assert.deepEqual(artistVariants("A ft. B"), ["A ft. B", "A"]);
assert.deepEqual(artistVariants("A x B"), ["A x B", "A"]); assert.deepEqual(artistVariants("A with B"), ["A with B", "A"]);
assert.deepEqual(artistVariants("Lil Nas X"), ["Lil Nas X"]); assert.deepEqual(artistVariants("AC/DC"), ["AC/DC"]);
assert.deepEqual(artistVariants("Earth, Wind & Fire", ["Earth, Wind & Fire"]), ["Earth, Wind & Fire"]);
assert.equal(firstArtist("A, B & C"), "A");
assert.equal(normalise("Beyoncé & Jay-Z"), "beyonce and jay z"); assert.equal(normalise("Don't Stop Me Now!"), "dont stop me now"); assert.equal(normalise("夜に駆ける"), "夜に駆ける");

// ---- a fake LRCLIB

// route(url: URL, opts) → { status?, body? } | { raw } (a body that isn't JSON) | an Error to throw | a Promise of those.
function fakeLrclib(route) {
  const calls = [];
  async function fetch(url, opts = {}) {
    calls.push({ url, opts });
    const r = await route(new URL(url), opts);
    if (r instanceof Error) throw r;
    const status = r?.status ?? 200;
    return { ok: status >= 200 && status < 300, status, json: async () => (r?.raw !== undefined ? JSON.parse(r.raw) : r?.body ?? null) };
  }
  // "get?track_name=…" / "search?q=…", in the order asked
  const asked = () => calls.map((c) => { const u = new URL(c.url); return `${u.pathname.replace("/api/", "")}?${u.searchParams}`; });
  return { fetch, calls, asked };
}
const kind = (u) => u.pathname.replace("/api/", "");
const param = (u, k) => u.searchParams.get(k);
const record = (o) => ({ id: 1, trackName: "Song", artistName: "Artist", albumName: "Album", duration: 200, instrumental: false, plainLyrics: null, syncedLyrics: null, ...o });
const notFound = { status: 404, body: { code: 404, name: "TrackNotFound", message: "Failed to find specified track" } };
const song = { title: "Song", artist: "Artist", album: "Album", duration: 200 };
const timed = () => fakeLrclib(() => ({ body: record({ syncedLyrics: "[00:01.00]la\n[00:02.00]di", plainLyrics: "la\ndi" }) }));

// The exact match: one request, with the cleaned title, artist, album and rounded length, the user agent and a timeout.
{
  const f = fakeLrclib((u) => (kind(u) === "get" ? { body: record({ id: 7, trackName: "Hey Jude", artistName: "The Beatles", duration: 431,
    syncedLyrics: "[00:00.50] Hey Jude\n[00:04.00]<00:04.00>don't <00:04.40>make it bad", plainLyrics: "Hey Jude\ndon't make it bad" }) } : { body: [] }));
  const ly = createLyrics({ fetch: f.fetch });
  const jude = { title: "Hey Jude - Remastered 2015", artist: "The Beatles", album: "1 (Remastered)", duration: 431.4 };
  const r = await ly.lookup(jude);
  assert.deepEqual(Object.keys(r), ["status", "synced", "plain", "instrumental", "duration", "id"]);
  assert.equal(r.status, "ok"); assert.equal(r.instrumental, false); assert.equal(r.duration, 431); assert.equal(r.id, 7);
  assert.deepEqual(r.synced, [{ t: 0.5, text: "Hey Jude" }, { t: 4, text: "don't make it bad", words: [{ t: 4, text: "don't " }, { t: 4.4, text: "make it bad" }] }]);
  assert.equal(r.plain, "Hey Jude\ndon't make it bad");
  assert.equal(f.calls.length, 1, "the exact match answered: nothing else asked");
  const u = new URL(f.calls[0].url);
  assert.equal(`${u.origin}${u.pathname}`, "https://lrclib.net/api/get");
  assert.deepEqual(Object.fromEntries(u.searchParams), { track_name: "Hey Jude", artist_name: "The Beatles", album_name: "1 (Remastered)", duration: "431" });
  assert.equal(f.calls[0].opts.headers["user-agent"], "Ghost-Prime Browser (desktop player)");
  assert.ok(f.calls[0].opts.signal instanceof AbortSignal, "every request can time out");
  const g = await ly.get(jude);
  assert.deepEqual(g, { synced: r.synced, plain: r.plain, instrumental: false }, "get(): the older shape");
  assert.equal(f.calls.length, 1, "remembered");
}

// LRCLIB says instrumental: done; the user agent is the one given.
{
  const f = fakeLrclib(() => ({ body: record({ trackName: "Interlude", instrumental: true }) }));
  const r = await createLyrics({ fetch: f.fetch, userAgent: "test-agent" }).lookup({ ...song, title: "Interlude" });
  assert.deepEqual(r, { status: "ok", synced: null, plain: null, instrumental: true, duration: 200, id: 1 });
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].opts.headers["user-agent"], "test-agent");
}

// The searches: a right-length untimed lyric beats a wrong-length timed one; another song of the right length isn't taken.
{
  const f = fakeLrclib((u) => (kind(u) === "get" ? notFound : { body: [
    record({ id: 1, trackName: "Other", artistName: "X", duration: 300, syncedLyrics: "[00:01.00]far" }),
    record({ id: 2, trackName: "Other", artistName: "X", duration: 181, plainLyrics: "close" }),
    record({ id: 3, trackName: "Another Song", artistName: "X", duration: 180, syncedLyrics: "[00:01.00]not this one" }),
  ] }));
  const r = await createLyrics({ fetch: f.fetch }).lookup({ title: "Other", artist: "X", duration: 180 });
  assert.deepEqual(r, { status: "ok", synced: null, plain: "close", instrumental: false, duration: 181, id: 2 });
  assert.deepEqual(f.asked(), ["get?track_name=Other&artist_name=X&duration=180", "search?track_name=Other&artist_name=X", "search?q=X+Other"]);
  const g = fakeLrclib((u) => (kind(u) === "get" ? notFound : { body: [record({ id: 1, duration: 206, syncedLyrics: "[00:01.00]6 s off" }), record({ id: 2, duration: 202, plainLyrics: "2 s off" })] }));
  assert.equal((await createLyrics({ fetch: g.fetch }).lookup(song)).plain, "2 s off", "within 3 s untimed beats within 8 s timed");
}
// Within 8 s only when nothing is within 3 s; further off is another cut, out of sync.
{
  const at = (d) => fakeLrclib((u) => (kind(u) === "get" ? notFound : { body: [record({ duration: d, syncedLyrics: "[00:01.00]la" })] }));
  assert.equal((await createLyrics({ fetch: at(206).fetch }).lookup(song)).synced[0].text, "la", "6 s off, nothing closer");
  assert.deepEqual(await createLyrics({ fetch: at(212).fetch }).lookup(song), { status: "none" }, "12 s off");
}
// A close title with another artist isn't taken; with the artist it is.
{
  const by = (artistName) => fakeLrclib((u) => (kind(u) === "get" ? notFound : { body: [record({ trackName: "Color", artistName, syncedLyrics: "[00:01.00]x" })] }));
  assert.deepEqual(await createLyrics({ fetch: by("Someone Else").fetch }).lookup({ title: "Colour", artist: "Adele", duration: 200 }), { status: "none" });
  assert.equal((await createLyrics({ fetch: by("Adele").fetch }).lookup({ title: "Colour", artist: "Adele", duration: 200 })).status, "ok");
}
// The exact match's untimed lyric is the fallback; a timed one of the right length from the search beats it.
{
  const exact = record({ id: 10, plainLyrics: "exact words" });
  let f = fakeLrclib((u) => (kind(u) === "get" ? { body: exact } : { body: [record({ id: 11, duration: 230, plainLyrics: "another cut" })] }));
  let r = await createLyrics({ fetch: f.fetch }).lookup(song);
  assert.equal(r.plain, "exact words"); assert.equal(r.id, 10); assert.equal(r.synced, null);
  f = fakeLrclib((u) => (kind(u) === "get" ? { body: exact } : { body: [exact, record({ id: 12, duration: 201.5, syncedLyrics: "[00:01.00]timed words" })] }));
  r = await createLyrics({ fetch: f.fetch }).lookup(song);
  assert.equal(r.synced[0].text, "timed words"); assert.equal(r.plain, "timed words"); assert.equal(r.id, 12);
  assert.equal(f.calls.length, 2, "a timed lyric of the song ends the search");
}
// Title variants: "Song - Subtitle" also tries "Song", and stops at a good match.
{
  const f = fakeLrclib((u) => {
    if (kind(u) === "get") return notFound;
    if (param(u, "track_name") === "Amour Plastique") return { body: [record({ id: 5, trackName: "Amour plastique", artistName: "Videoclub", duration: 240, syncedLyrics: "[00:10.00]Amour plastique" })] };
    return { body: [] };
  });
  const r = await createLyrics({ fetch: f.fetch }).lookup({ title: "Amour Plastique - There is nothing we can do", artist: "Videoclub", album: "Euphories", duration: 239 });
  assert.equal(r.id, 5);
  assert.deepEqual(f.asked(), [
    "get?track_name=Amour+Plastique+-+There+is+nothing+we+can+do&artist_name=Videoclub&album_name=Euphories&duration=239",
    "search?track_name=Amour+Plastique+-+There+is+nothing+we+can+do&artist_name=Videoclub",
    "search?track_name=Amour+Plastique&artist_name=Videoclub",
  ]);
  const g = fakeLrclib((u) => (kind(u) === "get" ? notFound : { body: [record({ id: 6, trackName: "Amour Plastique - There is nothing we can do", artistName: "Videoclub", duration: 239, syncedLyrics: "[00:10.00]Amour plastique" })] }));
  assert.equal((await createLyrics({ fetch: g.fetch }).lookup({ title: "Amour Plastique - There is nothing we can do", artist: "Videoclub", duration: 239 })).id, 6);
  assert.equal(g.calls.length, 2, "the first search found it: no more searches");
}
// Artist variants: the whole "Queen, David Bowie", then "Queen".
{
  const f = fakeLrclib((u) => {
    if (kind(u) === "search" && param(u, "artist_name") === "Queen") return { body: [record({ id: 8, trackName: "Under Pressure", artistName: "Queen & David Bowie", duration: 248, syncedLyrics: "[00:20.00]Pressure" })] };
    return kind(u) === "get" ? notFound : { body: [] };
  });
  const r = await createLyrics({ fetch: f.fetch }).lookup({ title: "Under Pressure - Remastered 2011", artist: "Queen, David Bowie", artists: ["Queen", "David Bowie"], album: "Hot Space", duration: 248.1 });
  assert.equal(r.id, 8);
  assert.deepEqual(f.asked(), [
    "get?track_name=Under+Pressure&artist_name=Queen%2C+David+Bowie&album_name=Hot+Space&duration=248",
    "search?track_name=Under+Pressure&artist_name=Queen%2C+David+Bowie",
    "search?track_name=Under+Pressure&artist_name=Queen",
  ]);
}
// The free-text fallback finds a lyric filed as "Artist - Song" under "Various Artists"; a different song isn't taken.
{
  const f = fakeLrclib((u) => {
    if (kind(u) === "get") return notFound;
    if (param(u, "q") === "Videoclub Amour plastique") return { body: [
      record({ id: 20, trackName: "Amour Toujours", artistName: "Videoclub", duration: 239, syncedLyrics: "[00:01.00]another song" }),
      record({ id: 21, trackName: "Videoclub - Amour Plastique", artistName: "Various Artists", duration: 240, syncedLyrics: "[00:01.00]the one" }),
    ] };
    return { body: [] };
  });
  const r = await createLyrics({ fetch: f.fetch }).lookup({ title: "Amour plastique", artist: "Videoclub", duration: 239 });
  assert.equal(r.id, 21);
  assert.deepEqual(f.asked(), ["get?track_name=Amour+plastique&artist_name=Videoclub&duration=239", "search?track_name=Amour+plastique&artist_name=Videoclub", "search?q=Videoclub+Amour+plastique"]);
}
// No artist known (some tabs): the title alone, and only an exact title of the right length.
{
  const f = fakeLrclib(() => ({ body: [record({ trackName: "Song", artistName: "Whoever", duration: 201, syncedLyrics: "[00:01.00]la" })] }));
  assert.equal((await createLyrics({ fetch: f.fetch }).lookup({ title: "Song", duration: 200 })).status, "ok");
  assert.deepEqual(f.asked(), ["search?track_name=Song"]);
}
// Nothing to look up: "none", nothing sent, never a throw.
{
  const f = timed();
  const ly = createLyrics({ fetch: f.fetch });
  for (const junk of [null, undefined, 42, {}, { artist: "X" }, { title: {} }]) assert.deepEqual(await ly.lookup(junk), { status: "none" });
  assert.equal(f.calls.length, 0);
}

// ---- errors: given, never remembered

{
  const fail = Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } });
  const f = fakeLrclib(() => fail);
  const ly = createLyrics({ fetch: f.fetch });
  assert.deepEqual(await ly.lookup(song), { status: "error", message: "network error (ECONNRESET)" });
  assert.equal(f.calls.length, 2, "two failures: given up for now");
  assert.equal(await ly.get(song), null);
  assert.equal(f.calls.length, 4, "an error isn't remembered: the next lookup asks again");
}
{
  const f = fakeLrclib(() => ({ status: 503 }));
  const ly = createLyrics({ fetch: f.fetch });
  assert.deepEqual(await ly.lookup(song), { status: "error", message: "LRCLIB answered 503" });
  await ly.lookup(song);
  assert.equal(f.calls.length, 4, "503: asked again next time");
}
{
  const f = fakeLrclib(() => ({ status: 429 }));
  assert.deepEqual(await createLyrics({ fetch: f.fetch }).lookup(song), { status: "error", message: "LRCLIB answered 429" });
  assert.equal(f.calls.length, 1, "asked to slow down: stops at once");
}
{
  // A request that never answers until its timeout fires (AbortSignal.timeout's timer doesn't hold the process open
  // the way a real socket does, so this test holds it).
  const hold = setInterval(() => {}, 1000);
  const f = fakeLrclib((u, opts) => new Promise((_, reject) => opts.signal.addEventListener("abort", () => reject(opts.signal.reason))));
  const t0 = Date.now();
  assert.deepEqual(await createLyrics({ fetch: f.fetch, timeoutMs: 30 }).lookup(song), { status: "error", message: "timed out" });
  assert.ok(Date.now() - t0 < 3000 && f.calls.length === 2, "slow network: each request times out");
  clearInterval(hold);
}
{
  const f = fakeLrclib(() => ({ raw: "<html>Sign in to the Wi-Fi</html>" }));
  const ly = createLyrics({ fetch: f.fetch });
  assert.deepEqual(await ly.lookup(song), { status: "error", message: "LRCLIB sent something unreadable" });
  await ly.lookup(song);
  assert.equal(f.calls.length, 4, "a captive portal's page isn't 'no lyrics'");
}
{ // an untimed lyric found while LRCLIB failed is given, not remembered: there may be a timed one
  const f = fakeLrclib((u) => (kind(u) === "get" ? { body: record({ plainLyrics: "words" }) } : { status: 503 }));
  const ly = createLyrics({ fetch: f.fetch });
  assert.equal((await ly.lookup(song)).plain, "words");
  assert.equal(f.calls.length, 3);
  await ly.lookup(song);
  assert.equal(f.calls.length, 6);
}

// ---- "none" is remembered 3 days, lyrics 180 days

{
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const f = fakeLrclib((u) => (kind(u) === "get" ? notFound : { body: [] }));
  const ly = createLyrics({ fetch: f.fetch, now: () => clock });
  const nothing = { title: "Unknown Song", artist: "Nobody", album: "None", duration: 100 };
  assert.deepEqual(await ly.lookup(nothing), { status: "none" });
  assert.deepEqual(f.asked(), ["get?track_name=Unknown+Song&artist_name=Nobody&album_name=None&duration=100", "search?track_name=Unknown+Song&artist_name=Nobody", "search?q=Nobody+Unknown+Song"]);
  assert.deepEqual(await ly.lookup(nothing), { status: "none" });
  assert.equal(f.calls.length, 3, "404 and [] → none, remembered");
  clock += 3 * DAY - 1000; await ly.lookup(nothing); assert.equal(f.calls.length, 3);
  clock += 2000; await ly.lookup(nothing); assert.equal(f.calls.length, 6, "asked again after 3 days");
}
{
  let clock = Date.parse("2026-01-01T00:00:00Z");
  const f = timed();
  const ly = createLyrics({ fetch: f.fetch, now: () => clock });
  await ly.lookup(song);
  clock += 179 * DAY; await ly.lookup(song); assert.equal(f.calls.length, 1);
  clock += 2 * DAY; await ly.lookup(song); assert.equal(f.calls.length, 2, "asked again after 180 days");
}

// ---- lookups of the same song at once share one

{
  let release;
  const gate = new Promise((r) => (release = r));
  const f = fakeLrclib(async () => { await gate; return { body: record({ syncedLyrics: "[00:01.00]la" }) }; });
  const ly = createLyrics({ fetch: f.fetch });
  const p1 = ly.lookup(song), p2 = ly.lookup(song), p3 = ly.lookup({ ...song, duration: 201.2 });
  assert.equal(p1, p2, "the same promise");
  release();
  const [a, b, c] = await Promise.all([p1, p2, p3]);
  assert.equal(f.calls.length, 1, "one request for all three"); assert.equal(a, b); assert.deepEqual(a, c);
}

// ---- memory only: clearMemory forgets

{
  const f = timed();
  const ly = createLyrics({ fetch: f.fetch });
  await ly.lookup(song); await ly.lookup(song);
  assert.equal(f.calls.length, 1);
  ly.clearMemory();
  await ly.lookup(song);
  assert.equal(f.calls.length, 2, "forgotten: asked again");
}

// ---- offline: nothing sent

{
  const f = timed();
  const ly = createLyrics({ fetch: f.fetch, offline: true });
  assert.deepEqual(await ly.lookup(song), { status: "error", message: "offline" });
  assert.equal(await ly.get(song), null);
  assert.equal(f.calls.length, 0, "offline: nothing sent");
}

// ---- the disk cache

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "gp-lyrics-test-"));
let fetched = 0;
const noFetch = async () => { fetched++; throw new Error("must not be asked"); };
// Every instance on disk, so their pending saves are written before the folder goes (a save after would remake it).
const onDisk = [];
const diskLyrics = (opts) => { const ly = createLyrics(opts); onDisk.push(ly); return ly; };
try {
  // Round trip: a second instance on the same file answers everything without asking.
  {
    const file = path.join(DIR, "profile", "lyrics-cache.json"); // its folder doesn't exist yet
    const f = fakeLrclib((u) => {
      const t = param(u, "track_name");
      if (kind(u) !== "get") return { body: [] };
      if (t === "Hey Jude") return { body: record({ id: 7, trackName: t, artistName: "The Beatles", duration: 431,
        syncedLyrics: "[offset:+250]\n[00:00.50] Hey Jude\n[00:04.00]<00:04.00>don't <00:04.40>make it bad", plainLyrics: "Hey Jude,\ndon't make it bad." }) };
      if (t === "Song") return { body: record({ id: 8, syncedLyrics: "[00:01.00]la\n[00:02.00]di", plainLyrics: "la\ndi" }) };
      if (t === "Plain Song") return { body: record({ id: 9, trackName: t, plainLyrics: "just words" }) };
      if (t === "Quiet") return { body: record({ id: 10, trackName: t, instrumental: true }) };
      return notFound;
    });
    const one = diskLyrics({ fetch: f.fetch, cacheFile: file });
    const tracks = [
      { title: "Hey Jude - Remastered 2015", artist: "The Beatles", album: "1", duration: 431 }, song,
      { ...song, title: "Plain Song" }, { ...song, title: "Quiet" }, { ...song, title: "Nowhere" },
    ];
    const first = [];
    for (const t of tracks) first.push(await one.lookup(t));
    assert.deepEqual(first.map((r) => r.status), ["ok", "ok", "ok", "ok", "none"]);
    assert.ok(!fs.existsSync(file), "not written at once");
    one.flush();
    assert.ok(fs.existsSync(file) && !fs.existsSync(`${file}.tmp`), "written atomically");
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(saved.entries.length, 5);
    assert.ok(saved.entries[0].lrc.startsWith("[offset:+250]"), "timed lyrics kept as their LRC text");
    assert.equal(saved.entries[1].plain, undefined, "untimed text that's just the timed lines isn't kept twice");
    const before = f.calls.length;
    const two = diskLyrics({ fetch: noFetch, cacheFile: file });
    for (let i = 0; i < tracks.length; i++) assert.deepEqual(await two.lookup(tracks[i]), first[i], tracks[i].title);
    assert.equal(fetched, 0, "served from disk with zero fetches");
    assert.equal(f.calls.length, before);
    // offline still has what's on disk
    assert.deepEqual(await diskLyrics({ fetch: noFetch, offline: true, cacheFile: file }).lookup(song), first[1]);
    assert.equal(fetched, 0);
  }
  // Written by itself about a second after a change.
  {
    const file = path.join(DIR, "debounced.json");
    const ly = diskLyrics({ fetch: timed().fetch, cacheFile: file });
    await ly.lookup(song);
    assert.ok(!fs.existsSync(file));
    await new Promise((r) => setTimeout(r, 1300));
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).entries.length, 1, "written ~1 s later");
  }
  // Errors never reach the disk.
  {
    const file = path.join(DIR, "errors.json");
    const ly = diskLyrics({ fetch: fakeLrclib(() => ({ status: 503 })).fetch, cacheFile: file });
    assert.equal((await ly.lookup(song)).status, "error");
    ly.flush();
    assert.ok(!fs.existsSync(file), "nothing to write");
  }
  // A corrupt, odd or unreadable file is ignored, never fatal.
  {
    const file = path.join(DIR, "corrupt.json");
    fs.writeFileSync(file, "{ this is not json");
    const f = timed();
    const ly = diskLyrics({ fetch: f.fetch, cacheFile: file });
    assert.equal((await ly.lookup(song)).status, "ok");
    assert.equal(f.calls.length, 1);
    ly.flush();
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).v, 1, "replaced by a good one");
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: [null, 5, { k: 3 }, { k: "song|artist", s: "ok", at: "yesterday" }, { k: "song|artist", d: 200, s: "maybe", at: Date.now() }, { k: "song|artist", d: 200, s: "ok", at: Date.now() }] }));
    assert.equal((await diskLyrics({ fetch: f.fetch, cacheFile: file }).lookup(song)).status, "ok");
    assert.equal(f.calls.length, 2, "odd entries dropped one by one");
    fs.writeFileSync(file, JSON.stringify({ v: 1, entries: "nope" }));
    assert.equal((await diskLyrics({ fetch: f.fetch, cacheFile: file }).lookup(song)).status, "ok");
    const folder = path.join(DIR, "a-folder");
    fs.mkdirSync(folder);
    const odd = diskLyrics({ fetch: f.fetch, cacheFile: folder });
    assert.equal((await odd.lookup(song)).status, "ok");
    odd.flush();
    odd.clearMemory();
    assert.ok(fs.statSync(folder).isDirectory() && !fs.existsSync(`${folder}.tmp`), "can't write there: no harm done");
  }
  // Two versions of a song (different lengths) don't share an entry, on disk either.
  {
    const file = path.join(DIR, "versions.json");
    const f = fakeLrclib((u) => (kind(u) === "get" ? { body: record({ id: Number(param(u, "duration")), duration: Number(param(u, "duration")), syncedLyrics: `[00:01.00]the ${param(u, "duration")} s cut` }) } : { body: [] }));
    const ly = diskLyrics({ fetch: f.fetch, cacheFile: file });
    assert.equal((await ly.lookup({ ...song, duration: 200 })).synced[0].text, "the 200 s cut");
    assert.equal((await ly.lookup({ ...song, duration: 260 })).synced[0].text, "the 260 s cut");
    assert.equal((await ly.lookup({ ...song, duration: 201.6 })).synced[0].text, "the 200 s cut", "within 3 s: the same version");
    assert.equal((await ly.lookup({ ...song, duration: 258 })).synced[0].text, "the 260 s cut");
    assert.equal(f.calls.length, 2);
    ly.flush();
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).entries.length, 2);
    const again = diskLyrics({ fetch: noFetch, cacheFile: file });
    assert.equal((await again.lookup({ ...song, duration: 260 })).synced[0].text, "the 260 s cut");
    assert.equal((await again.lookup({ ...song, duration: 200 })).synced[0].text, "the 200 s cut");
    assert.equal(fetched, 0);
  }
  // clearMemory with a disk cache: what was pending is written first, and read back.
  {
    const file = path.join(DIR, "clear.json");
    const f = timed();
    const ly = diskLyrics({ fetch: f.fetch, cacheFile: file });
    await ly.lookup(song);
    ly.clearMemory();
    assert.ok(fs.existsSync(file));
    await ly.lookup(song);
    assert.equal(f.calls.length, 1, "read back from disk");
  }
  // At most 600 songs: the least recently used goes.
  {
    const file = path.join(DIR, "lru.json");
    const f = fakeLrclib((u) => ({ body: record({ trackName: param(u, "track_name"), syncedLyrics: "[00:01.00]la" }) }));
    const ly = diskLyrics({ fetch: f.fetch, cacheFile: file });
    const nth = (i) => ({ ...song, title: `Song ${i}` });
    for (let i = 0; i < 600; i++) await ly.lookup(nth(i));
    await ly.lookup(nth(0)); // used again: now the most recent
    for (let i = 600; i < 605; i++) await ly.lookup(nth(i));
    ly.flush();
    assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).entries.length, 600);
    const n = f.calls.length;
    const reread = diskLyrics({ fetch: f.fetch, cacheFile: file });
    await reread.lookup(nth(0)); assert.equal(f.calls.length, n, "song 0 was used lately: kept");
    await reread.lookup(nth(604)); assert.equal(f.calls.length, n);
    await reread.lookup(nth(1)); assert.equal(f.calls.length, n + 1, "song 1 was the least recently used: dropped");
  }
} finally {
  for (const ly of onDisk) ly.flush();
  fs.rmSync(DIR, { recursive: true, force: true });
}

console.log("lyrics: all checks passed");
