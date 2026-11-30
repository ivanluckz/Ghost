// Song lyrics for the desktop player (electron/desktop-player.js, and its Chrome copy in electron/player-server.js),
// from LRCLIB (lrclib.net: free, no key; timed "LRC" lyrics where it has them). Only the track's title, artist,
// album and length are sent. Plain Node (no Electron), so test/lyrics.js runs with node.
//
//   const l = createLyrics({ fetch, offline, userAgent, cacheFile, now, timeoutMs })
//   await l.lookup({ title, artist, artists?, album?, duration? })   (duration in seconds) → exactly one of
//     { status: "ok", synced: [{ t, text, words? }] | null, plain: string | null, instrumental: false, duration, id }
//     { status: "ok", synced: null, plain: null, instrumental: true, duration, id }   LRCLIB: the song has no words
//     { status: "none" }            LRCLIB answered and has nothing that fits (asked again after 3 days)
//     { status: "error", message }  offline, no network, too slow, LRCLIB busy: never remembered, so a retry asks again
//   await l.get(track) → { synced, plain, instrumental } | null   (the older shape)
//   l.flush() writes the disk cache now (otherwise ~1 s after a change); l.clearMemory() forgets what's in memory
//   (the disk cache stays: the next lookup reads it again). offline: answers from the cache only, nothing is sent.
//   Don't change the arrays you get: they're the cache's.
//   parseLrc(text) → [{ t, text, words? }] by time; lineAt(lines, sec) → the line being sung (-1 before the first)
//   cleanTitle, titleVariants, artistVariants, firstArtist, normalise: how Spotify's names are matched to LRCLIB's
//
// How a song is found: LRCLIB's exact match first (/api/get: title, artist, album, length within 2 s), then a few
// searches over spellings of the title and artist, then free text. The lyric must be the song's length (within 3 s;
// 8 s only when nothing is closer); timed beats untimed only at the right length; then the closest title and artist.
// Answers are kept in memory and, with cacheFile, on disk (JSON: 600 songs at most, found lyrics for 180 days).
import fs from "node:fs";
import path from "node:path";

const API = "https://lrclib.net/api";
const DAY = 86_400_000;
const KEEP = { ok: 180 * DAY, none: 3 * DAY }, MAX_SONGS = 600, SAVE_AFTER_MS = 1000;
const MAX_SEARCHES = 4, MAX_ERRORS = 2; // field searches per lookup; failed requests before giving up for now
const NEAR = 3, FAR = 8; // seconds apart: the same recording / perhaps, when nothing is nearer
const TITLE_MIN = 0.75, STRONG = 0.9, ARTIST_MIN = 0.6; // name similarity, 0…1
const MAX_TEXT = 200_000; // characters kept of one lyric (a real one is a few thousand)

// ---- LRC

const STAMP = String.raw`(\d{1,3}):(\d{1,2})(?:[.:](\d+))?`;
const LEAD = new RegExp(String.raw`^\s*\[${STAMP}\]`);
const INLINE = new RegExp(String.raw`<${STAMP}>|\[${STAMP}\]`, "g");
const OFFSET = /^\s*\[offset:\s*([+-]?\d+(?:\.\d+)?)\s*\]/im;
const seconds = (m, i) => Number(m[i]) * 60 + Number(m[i + 1]) + (m[i + 2] ? Number(`0.${m[i + 2]}`) : 0);
const ms = (t) => Math.round(Math.max(0, t) * 1000) / 1000;

/**
 * LRC text → [{ t, text, words? }] by time (t in seconds). A line may carry several stamps ("[00:12.10][01:40.00]
 * chorus"). "[offset:+500]" moves every line 0.5 s earlier (the LRC rule; negative is later). Enhanced LRC word
 * stamps ("[00:12.00]<00:12.00>Hello <00:12.50>world") come out of the text and are kept as words
 * [{ t: 12, text: "Hello " }, { t: 12.5, text: "world" }], whose texts join up to exactly the line's text.
 * Tags ([ar:], [ti:], [length:] …) and lines without a time are skipped. Never throws: junk gives [].
 */
export function parseLrc(lrc) {
  if (typeof lrc !== "string" || !lrc) return [];
  const src = lrc.length > 2_000_000 ? lrc.slice(0, 2_000_000) : lrc;
  const offset = (Number(OFFSET.exec(src)?.[1]) || 0) / 1000;
  const out = [];
  for (const raw of src.split(/\r\n|\r|\n/)) {
    if (out.length >= 5000) break;
    const stamps = [];
    let rest = raw, m;
    while ((m = LEAD.exec(rest))) { stamps.push(seconds(m, 1)); rest = rest.slice(m[0].length); }
    const { text, words, first } = splitWords(rest);
    if (!stamps.length) { // only word stamps ("<00:02.00>Only <00:02.50>words"): the line starts with its first word
      if (first == null || !/^\s*</.test(rest)) continue;
      stamps.push(first);
    }
    for (const s of stamps) {
      const line = { t: ms(s - offset), text };
      // Word times belong to the first stamp; a repeat of the line ("[00:12.10][01:40.00]") moves them along.
      if (words?.length) line.words = words.map((w) => ({ t: ms((w.t ?? stamps[0]) + (s - stamps[0]) - offset), text: w.text }));
      out.push(line);
    }
  }
  return out.sort((a, b) => a.t - b.t).slice(0, 3000);
}

// The text after a line's stamps → { text, words, first }. words is null without word stamps, else [{ t, text }]
// (t null for words before the first stamp: they start with the line); first is the first word stamp's time.
function splitWords(rest) {
  const pieces = [];
  let at = 0, t = null, first = null;
  for (const m of rest.matchAll(INLINE)) {
    pieces.push({ t, text: rest.slice(at, m.index) });
    t = m[1] !== undefined ? seconds(m, 1) : seconds(m, 4);
    first ??= t;
    at = m.index + m[0].length;
  }
  if (!pieces.length) return { text: rest.trim(), words: null, first: null };
  pieces.push({ t, text: rest.slice(at) });
  const words = [];
  for (const p of pieces) {
    if (!p.text) continue; // a stamp with nothing after it (the end of the last word)
    if (!p.text.trim()) { if (words.length) words[words.length - 1].text += p.text; continue; } // a lone space
    words.push(p);
  }
  if (words.length) {
    words[0].text = words[0].text.trimStart();
    words[words.length - 1].text = words[words.length - 1].text.trimEnd();
  }
  return { text: words.map((w) => w.text).join(""), words, first };
}

/** Index of the line being sung at `sec`: the last one whose time has come (-1 before the first, or no lines). */
export function lineAt(lines, sec) {
  if (!Array.isArray(lines) || !lines.length || !(sec >= lines[0]?.t)) return -1;
  let lo = 0, hi = lines.length - 1, ans = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (lines[mid].t <= sec) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
  return ans;
}

// ---- names: Spotify's spelling vs LRCLIB's

const FOLD = { ø: "o", ß: "ss", æ: "ae", œ: "oe", đ: "d", ł: "l", þ: "th", ð: "d", ı: "i" };
/** For comparing names: lower case, accents off, "&" as "and", apostrophes dropped, other punctuation as spaces. */
export function normalise(s) {
  return String(s ?? "").replace(/['’‘`´]/g, "").normalize("NFKD").replace(/[̀-ͯ]/g, "").normalize("NFC")
    .toLowerCase().replace(/[øßæœđłþðı]/g, (c) => FOLD[c]).replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}
const normArtist = (s) => normalise(s).replace(/^the /, "");
const squash = (s) => s.replace(/ /g, "");

// How alike two normalised names are, 0…1 (Dice over letter pairs, so it works for any script, spaces or not).
function similarity(a, b) {
  if (!a || !b) return 0;
  if (a === b || squash(a) === squash(b)) return 1;
  const pairs = (s) => { const m = new Map(), p = ` ${s} `; for (let i = 0; i < p.length - 1; i++) { const g = p.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
  const A = pairs(a), B = pairs(b);
  let shared = 0, total = 0;
  for (const [g, n] of A) { shared += Math.min(n, B.get(g) ?? 0); total += n; }
  for (const n of B.values()) total += n;
  return (2 * shared) / total;
}

const DASH = /\s+[-–—]\s+/;
const DASHES = /\s+[-–—]\s+/g;
const BRACKETS = /\s*[([（【]([^()[\]（）【】]*)[)\]）】]/g;
const VERSION_WORD = /^(?:(?:19|20)\d\d|\d+(?:st|nd|rd|th)|re-?master(?:ed)?|remastering|digital(?:ly)?|radio|single|album|edit(?:ed)?|version|mix(?:ed)?|mono|stereo|explicit|clean|original|extended|short|bonus|track|anniversary|edition|deluxe|expanded|live|and|&|\/)$/;
const NOISE = /^(?:feat\.?|ft\.?|featuring)\s|^(?:live|ao vivo|en vivo|en directo)\b|^(?:official|lyrics?|lyric video|audio|video|visuali[sz]er|music video|hd|hq|4k|mv|m\/v|color coded)\b/;
const NOISE_IN_BRACKETS = /^(?:with|prod\.?(?: by)?)\s/; // "(with X)" is a guest; " - With You" is a subtitle

// Is this "(…)" or " - …" part an extra rather than the name: "Remastered 2011", "2011 Remaster", "Live at …",
// "Radio Edit", "Single Version", "Mono", "feat. X", "Official Video", "Lyrics"…? ("Acoustic", "Remix",
// "Instrumental" or "Taylor's Version" aren't: those are told apart by titleVariants and the song's length.)
function isExtra(part, inBrackets) {
  const x = part.trim().toLowerCase();
  if (!x) return inBrackets;
  if (NOISE.test(x) || (inBrackets && NOISE_IN_BRACKETS.test(x))) return true;
  return x.replace(/["“”]/g, "").split(/[\s,]+/).filter(Boolean).every((w) => VERSION_WORD.test(w));
}

/** A title without what Spotify adds and LRCLIB rarely has: "Song - Remastered 2011", "Song (feat. X)" → "Song". */
export function cleanTitle(title) {
  const original = String(title ?? "").replace(/\s+/g, " ").trim();
  let t = original;
  for (let round = 0; round < 4; round++) {
    const before = t;
    t = t.replace(BRACKETS, (all, inner) => (isExtra(inner, true) ? "" : all)).replace(/\s+/g, " ").replace(/\s+[-–—]$/, "").trim();
    const seps = [...t.matchAll(DASHES)]; // cut at the first " - " whose part is an extra
    for (let i = 0; i < seps.length; i++) {
      const from = seps[i].index + seps[i][0].length, to = seps[i + 1]?.index ?? t.length;
      if (seps[i].index > 0 && isExtra(t.slice(from, to), false)) { t = t.slice(0, seps[i].index).trim(); break; }
    }
    if (t === before) break;
  }
  return t || original;
}

// "Song - Subtitle (Part)" → "Song".
function withoutSubtitle(t) {
  const dash = DASH.exec(t);
  return (dash?.index ? t.slice(0, dash.index) : t).replace(BRACKETS, " ").replace(/\s+/g, " ").trim();
}

// A video-style title "Artist - Song" (the head is one of `names`, normalised) → "Song", else null.
function songAfterArtist(title, names) {
  const dash = DASH.exec(title);
  if (!dash?.index || !names.length) return null;
  const head = title.slice(0, dash.index), known = names.map(squash);
  if (![normArtist(head), ...artistParts(head)].some((h) => h && known.includes(squash(h)))) return null;
  return cleanTitle(title.slice(dash.index + dash[0].length)) || null;
}

/**
 * Titles to try, best first, no repeats: the cleaned title, then without its subtitle.
 * "Amour Plastique - There is nothing we can do" → ["Amour Plastique - There is nothing we can do", "Amour Plastique"]
 * "Hey Jude - Remastered 2015" → ["Hey Jude"]; "夜に駆ける" → ["夜に駆ける"]. With the artist, a video-style
 * "Artist - Song (Official Video)" gives "Song" first.
 */
export function titleVariants(title, artist) {
  const out = [];
  const add = (s) => { const x = s?.trim(); if (x && !out.some((y) => normalise(y) === normalise(x))) out.push(x); };
  const clean = cleanTitle(title);
  const names = artist ? [normArtist(artist), ...artistParts(artist)].filter(Boolean) : [];
  const song = songAfterArtist(clean, names);
  if (song) { add(song); add(clean); add(withoutSubtitle(song)); }
  else { add(clean); add(withoutSubtitle(clean)); }
  return out;
}

const SEPARATORS = /\s*,\s+|\s*;\s*|\s+(?:&|\/|feat\.?|ft\.?|featuring|with)\s+/i;
const COLLAB_X = /\s+x\s+/; // "A x B"; lower case only, so "Lil Nas X" stays whole
const FEATURING = /\s+(?:feat\.?|ft\.?|featuring)\s+/i; // never part of one artist's name
const splitArtists = (s) => String(s ?? "").split(SEPARATORS).flatMap((p) => p.split(COLLAB_X)).map((p) => p.trim()).filter(Boolean);
const artistParts = (s) => splitArtists(s).map(normArtist).filter(Boolean);

/** The first artist of "A, B & C" / "A feat. B" / "A x B" → "A". */
export const firstArtist = (a) => splitArtists(a)[0] ?? "";

/**
 * Artists to try, best first, no repeats: the whole artist string, the first of an explicit artists list, and the
 * first name split off at a clear separator (", " " & " " x " " feat. " " ft. " " with "). A list keeps a name
 * whole ("Simon & Garfunkel" with ["Simon & Garfunkel"] is one artist); without one, "Simon & Garfunkel" also
 * tries "Simon".
 */
export function artistVariants(artist, artists) {
  const list = Array.isArray(artists) ? artists.filter((a) => typeof a === "string").map((a) => a.replace(/\s+/g, " ").trim()).filter(Boolean) : [];
  const full = String(artist ?? "").replace(/\s+/g, " ").trim() || list.join(", ");
  const out = [];
  const add = (s) => { const x = s?.trim(); if (x && !out.some((y) => normalise(y) === normalise(x))) out.push(x); };
  add(full);
  if (list.length) { add(list[0]); add(list[0].split(FEATURING)[0]); }
  else add(firstArtist(full));
  return out;
}

// ---- LRCLIB's records → candidates, and the pick

const plainOf = (lines) => (lines.length ? lines.map((l) => l.text).join("\n") : null);
const text = (v) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim() : "");

// An LRCLIB record → a candidate ({ lines, plain, … } with its title variants), or null when it has nothing to show.
function candidate(r, want, exact = false) {
  if (!r || typeof r !== "object" || Array.isArray(r)) return null;
  const lrc = typeof r.syncedLyrics === "string" ? r.syncedLyrics.slice(0, MAX_TEXT) : "";
  const lines = parseLrc(lrc);
  const plain = typeof r.plainLyrics === "string" && r.plainLyrics.trim() ? r.plainLyrics.slice(0, MAX_TEXT) : null;
  if (!lines.length && !plain && r.instrumental !== true) return null;
  const trackName = text(r.trackName ?? r.name), artistName = text(r.artistName), d = Number(r.duration);
  const tv = titleVariants(trackName).map((x, i) => ({ n: normalise(x), w: i ? 0.9 : 1 }));
  const song = songAfterArtist(cleanTitle(trackName), want.artists); // filed as "Artist - Song" under someone else
  if (song) tv.unshift({ n: normalise(song), w: 1 });
  return { id: Number.isFinite(r.id) ? r.id : null, trackName, artistName, duration: Number.isFinite(d) && d > 0 ? d : null,
    lrc: lines.length ? lrc : null, lines, plain, exact, byArtist: !!song, tv };
}

function titleScore(ours, theirs) {
  let best = 0;
  for (const a of ours) for (const b of theirs) best = Math.max(best, similarity(a.n, b.n) * Math.min(a.w, b.w));
  return best;
}
function artistScore(names, theirs) {
  const them = [normArtist(theirs), ...artistParts(theirs)].filter(Boolean);
  let best = 0;
  for (const a of names) for (const b of them) best = Math.max(best, similarity(a, b));
  return best;
}

// The candidate that fits the song best, or null. It must be the song (title close; artist close, unless the title
// is exact and the length right) and the right length: within NEAR, or within FAR only when nothing is within NEAR.
// Among those: timed, then untimed, then "instrumental"; then the closer title, artist, the exact match, length.
function pick(pool, want) {
  const fits = [];
  for (const c of pool) {
    const ts = c.exact ? 1 : titleScore(want.titles, c.tv);
    const as = !want.artists.length ? null : c.exact || c.byArtist ? 1 : artistScore(want.artists, c.artistName);
    const dd = want.duration != null && c.duration != null ? Math.abs(c.duration - want.duration) : null;
    const near = want.duration == null || (dd != null && dd <= NEAR);
    if (ts < TITLE_MIN) continue;
    if (as == null ? ts < STRONG || !near : as < ARTIST_MIN && !(ts >= STRONG && near && dd != null)) continue;
    if (!near && dd != null && dd > FAR) continue;
    fits.push({ c, ts, as: as ?? 0, dd, near });
  }
  const right = fits.filter((f) => f.near), list = right.length ? right : fits;
  const kind = (c) => (c.lines.length ? 2 : c.plain ? 1 : 0), step = (x) => Math.round(x * 20);
  list.sort((x, y) => kind(y.c) - kind(x.c) || step(y.ts) - step(x.ts) || step(y.as) - step(x.as) || y.c.exact - x.c.exact || (x.dd ?? FAR) - (y.dd ?? FAR));
  return list[0] ?? null;
}
const good = (f) => !!f && f.near && f.c.lines.length > 0 && f.ts >= STRONG; // a timed lyric of this song: stop looking

// Field searches: each title with the first two artist spellings, then the rest; MAX_SEARCHES at most.
function searches(titles, artists) {
  const A = artists.length ? artists : [null], pairs = [];
  for (const t of titles) for (const a of A.slice(0, 2)) pairs.push([t, a]);
  for (const a of A.slice(2)) for (const t of titles) pairs.push([t, a]);
  return pairs.slice(0, MAX_SEARCHES).map(([t, a]) => (a ? { track_name: t, artist_name: a } : { track_name: t }));
}
const shortest = (list) => list.reduce((a, b) => (b.length < a.length ? b : a));

function readTrack(track) {
  const artists = Array.isArray(track?.artists) ? track.artists.map(text).filter(Boolean) : [];
  const n = Number(track?.duration);
  return { title: text(track?.title), artist: text(track?.artist) || artists.join(", "), artists, album: text(track?.album), duration: Number.isFinite(n) && n > 0 ? n : null };
}

const ok = (c) => (c.lines.length || c.plain
  ? { status: "ok", synced: c.lines.length ? c.lines : null, plain: c.plain ?? plainOf(c.lines), instrumental: false, duration: c.duration, id: c.id }
  : { status: "ok", synced: null, plain: null, instrumental: true, duration: c.duration, id: c.id });
const sameLength = (a, b) => a == null || b == null || Math.abs(a - b) <= NEAR;
const timedOut = (err) => err?.name === "TimeoutError" || err?.name === "AbortError";
const failure = (err) => (timedOut(err) ? "timed out" : `network error (${err?.cause?.code || err?.code || err?.message || "unknown"})`);
const discard = (res) => { try { res?.body?.cancel?.()?.catch?.(() => {}); } catch {} }; // frees the connection

// One cache entry from the file, checked (anything odd is dropped).
function revive(x) {
  if (!x || typeof x !== "object" || typeof x.k !== "string" || !Number.isFinite(x.at)) return null;
  const e = { k: x.k, d: Number.isFinite(x.d) ? x.d : null, s: x.s, at: x.at };
  if (x.s === "none") return e;
  if (x.s !== "ok") return null;
  if (typeof x.lrc === "string" && x.lrc) e.lrc = x.lrc;
  if (typeof x.plain === "string" && x.plain) e.plain = x.plain;
  if (x.inst === true && !e.lrc && !e.plain) e.inst = true;
  if (!e.lrc && !e.plain && !e.inst) return null;
  if (Number.isFinite(x.dur)) e.dur = x.dur;
  if (Number.isFinite(x.id)) e.id = x.id;
  return e;
}

export function createLyrics({ fetch: fetchImpl = globalThis.fetch, offline = false, userAgent = "Ghost-Prime Browser (desktop player)", cacheFile = null, now = () => Date.now(), timeoutMs = 9000 } = {}) {
  const wait = Number(timeoutMs) > 0 ? Number(timeoutMs) : 9000;
  // `${title|artist}|${length}` → { k, d, s: "ok" | "none", at, lrc?, plain?, inst?, dur?, id? }, least recently
  // used first. It mirrors cacheFile: loaded on the first lookup, written ~1 s after a change.
  const songs = new Map();
  const flights = []; // lookups on their way: { key, d, promise }
  let loaded = false, dirty = false, timer = null;

  const fresh = (e, t) => { const age = t - e.at; return age > -60_000 && age < KEEP[e.s]; };
  function load() {
    if (loaded) return;
    loaded = true;
    if (!cacheFile) return;
    let data;
    try { data = JSON.parse(fs.readFileSync(cacheFile, "utf8")); } catch { return; } // missing, unreadable or corrupt: start empty
    if (data?.v !== 1 || !Array.isArray(data.entries)) return;
    const t = now();
    for (const x of data.entries.slice(-MAX_SONGS)) { const e = revive(x); if (e && fresh(e, t)) songs.set(`${e.k}|${e.d ?? ""}`, e); }
  }
  // Writes the cache now, atomically (a .tmp file renamed over the old one). A failure only loses this save.
  function persist() {
    clearTimeout(timer);
    timer = null;
    if (!cacheFile || !dirty) return;
    dirty = false;
    const entries = [...songs.values()].map(({ k, d, s, at, lrc, plain, inst, dur, id }) => ({ k, d, s, at, lrc, plain, inst, dur, id }));
    const tmp = `${cacheFile}.tmp`;
    try {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ v: 1, entries }), { mode: 0o600 }); // a listening history: owner only
      fs.renameSync(tmp, cacheFile);
    } catch {
      try { fs.rmSync(tmp, { force: true }); } catch {}
    }
  }
  function save() {
    if (!cacheFile) return;
    dirty = true;
    if (!timer) timer = setTimeout(persist, SAVE_AFTER_MS); // kept referenced: a plain Node process waits for the save
  }

  // The remembered answer for this song: same title and artist, and a length within NEAR (or a length unknown on
  // either side, after any known close one). Expired answers are dropped on the way.
  function recall(key, d) {
    load();
    const t = now();
    let best = null, bestRank = Infinity;
    for (const [id, e] of songs) {
      if (e.k !== key) continue;
      if (!fresh(e, t)) { songs.delete(id); save(); continue; }
      const unknown = d == null || e.d == null;
      if (!unknown && Math.abs(e.d - d) > NEAR) continue;
      const rank = unknown ? NEAR + 1 : Math.abs(e.d - d);
      if (rank <= bestRank) { best = id; bestRank = rank; }
    }
    if (best == null) return null;
    const e = songs.get(best);
    songs.delete(best); songs.set(best, e); // now the most recently used
    save();
    return e;
  }
  function remember(key, d, c) {
    load();
    const e = { k: key, d, s: c ? "ok" : "none", at: now() };
    if (c) {
      if (c.lrc) { e.lrc = c.lrc; e.lines = c.lines; } // the raw LRC goes to disk; the parsed lines stay in memory
      if (c.plain && c.plain !== plainOf(c.lines)) e.plain = c.plain; // untimed text only when it isn't the timed one's
      if (!c.lines.length && !c.plain) e.inst = true;
      if (c.duration != null) e.dur = c.duration;
      if (c.id != null) e.id = c.id;
    }
    const id = `${key}|${d ?? ""}`;
    songs.delete(id);
    songs.set(id, e);
    while (songs.size > MAX_SONGS) songs.delete(songs.keys().next().value);
    save();
  }
  function answer(e) {
    if (e.s === "none") return { status: "none" };
    if (e.inst) return { status: "ok", synced: null, plain: null, instrumental: true, duration: e.dur ?? null, id: e.id ?? null };
    e.lines ??= parseLrc(e.lrc);
    return { status: "ok", synced: e.lines.length ? e.lines : null, plain: e.plain ?? plainOf(e.lines), instrumental: false, duration: e.dur ?? null, id: e.id ?? null };
  }

  // One LRCLIB request → { data } (null for "not found") or { error, busy? }.
  async function ask(kind, params) {
    let res;
    try {
      res = await fetchImpl(`${API}/${kind}?${new URLSearchParams(params)}`, { headers: { "user-agent": userAgent, accept: "application/json" }, signal: AbortSignal.timeout(wait) });
    } catch (err) {
      return { error: failure(err) };
    }
    const status = Number(res?.status) || 0;
    if (status === 404 || status === 400 || status === 422) { discard(res); return { data: null }; } // not there (or a question it won't take)
    if (!(res?.ok ?? (status >= 200 && status < 300))) { discard(res); return { error: status ? `LRCLIB answered ${status}` : "LRCLIB answered oddly", busy: status === 429 }; }
    let data;
    try { data = await res.json(); } catch (err) { return { error: timedOut(err) ? "timed out" : "LRCLIB sent something unreadable" }; }
    const fits = kind === "search" ? Array.isArray(data) : !!data && typeof data === "object" && !Array.isArray(data);
    return fits ? { data } : { error: "LRCLIB sent something unexpected" };
  }

  // Looks a song up on LRCLIB → { cand, keep } (keep: complete enough to remember), { none: true } or { error }.
  async function find(t) {
    const titles = titleVariants(t.title, t.artist), artists = artistVariants(t.artist, t.artists);
    const names = new Set([...artists, ...t.artists].map(normArtist)); // every spelling of the artist, for scoring
    if (!t.artists.length) for (const p of artistParts(t.artist)) names.add(p);
    names.delete("");
    const want = { titles: titles.map((x, i) => ({ n: normalise(x), w: i ? 0.9 : 1 })), artists: [...names], duration: t.duration };
    const pool = new Map();
    let errors = 0, message = "", stop = false;
    const call = async (kind, params) => {
      if (stop) return null;
      const r = await ask(kind, params);
      if (!r.error) return r.data;
      errors++;
      message = r.error;
      if (r.busy || errors >= MAX_ERRORS) stop = true; // asked to slow down, or the network is bad: the caller retries later
      return null;
    };
    const take = (list) => { for (const r of Array.isArray(list) ? list : []) { const c = candidate(r, want); if (c) { const k = c.id ?? `${c.trackName}|${c.artistName}|${c.duration}`; if (!pool.has(k)) pool.set(k, c); } } };
    const best = () => pick([...pool.values()], want);

    // 1) LRCLIB's exact match for this title, artist, album and length (within 2 s). Timed or instrumental: done;
    // untimed is kept as the fallback while the searches look for a timed one.
    if (artists.length && t.duration != null) {
      const params = { track_name: titles[0], artist_name: artists[0] };
      if (t.album) params.album_name = t.album;
      params.duration = String(Math.round(t.duration));
      const c = candidate(await call("get", params), want, true);
      if (c && (c.lines.length || !c.plain)) return { cand: c, keep: true };
      if (c) pool.set(c.id ?? "exact", c);
    }
    // 2) Searches by title and artist, over their spellings, until a timed lyric of this song turns up.
    for (const params of searches(titles, artists)) {
      if (stop || good(best())) break;
      take(await call("search", params));
    }
    // 3) Free text, for lyrics filed oddly ("Various Artists", or "Artist - Song" as the title).
    if (!stop && artists.length && !good(best())) take(await call("search", { q: `${shortest(artists)} ${shortest(titles)}` }));
    const b = best();
    // An untimed answer found while a request failed may not be the best there is: given, not remembered.
    if (b) return { cand: b.c, keep: errors === 0 || (b.near && b.c.lines.length > 0) };
    return errors ? { error: message } : { none: true };
  }

  function lookup(track) {
    try {
      const t = readTrack(track);
      if (!t.title) return Promise.resolve({ status: "none" });
      const key = `${normalise(t.title)}|${normalise(t.artist)}`, d = t.duration == null ? null : Math.round(t.duration);
      const hit = recall(key, d);
      if (hit) return Promise.resolve(answer(hit));
      if (offline) return Promise.resolve({ status: "error", message: "offline" });
      const same = flights.find((f) => f.key === key && sameLength(f.d, d));
      if (same) return same.promise;
      const flight = { key, d, promise: null };
      flight.promise = find(t)
        .then(({ cand, keep, none, error }) => {
          if (cand) { if (keep) remember(key, d, cand); return ok(cand); }
          if (none) { remember(key, d, null); return { status: "none" }; }
          return { status: "error", message: error };
        })
        .catch((err) => ({ status: "error", message: String(err?.message || err) }))
        .finally(() => { const i = flights.indexOf(flight); if (i >= 0) flights.splice(i, 1); });
      flights.push(flight);
      return flight.promise;
    } catch (err) {
      return Promise.resolve({ status: "error", message: String(err?.message || err) });
    }
  }

  return {
    lookup,
    async get(track) {
      const r = await lookup(track);
      return r.status === "ok" ? { synced: r.synced, plain: r.plain, instrumental: r.instrumental } : null;
    },
    flush: persist,
    clearMemory() { persist(); songs.clear(); loaded = false; },
    // Forget every song (memory and the file): the cache is a listening history, so "Clear browsing data → History"
    // clears it. Lookups already on their way finish but aren't written.
    clear() {
      clearTimeout(timer);
      timer = null;
      songs.clear();
      flights.length = 0;
      dirty = false;
      loaded = true;
      if (cacheFile) for (const f of [cacheFile, `${cacheFile}.tmp`]) { try { fs.rmSync(f, { force: true }); } catch {} }
    },
  };
}
