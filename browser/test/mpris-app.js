// The Spotify desktop app over MPRIS (electron/mpris-app.js): busctl's output read into the player's state, the
// busctl commands behind the controls, the lock that lets one Ghost-Prime process watch the app, and the polling.
// Fake readers and runners only: nothing here touches the real bus or the user's music.   node test/mpris-app.js
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PROPS, actArgs, busReader, createOwnerLock, isObjectPath, parseMpris, repeatArgs, seekArgs, shuffleArgs, volumeArgs, watchSpotifyApp } from "../electron/mpris-app.js";

const NAME = "org.mpris.MediaPlayer2.spotify", PATH = "/org/mpris/MediaPlayer2", PLAYER = "org.mpris.MediaPlayer2.Player";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what, ms = 3000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await sleep(3); } };

// The older 3-line read (Metadata, PlaybackStatus, Position) still works; what it lacks reads as unknown.
const meta = { "mpris:length": { data: 143662000 }, "mpris:artUrl": { data: "https://i.scdn.co/image/x" }, "xesam:album": { data: "COLD" }, "xesam:artist": { data: ["Nemzzz", "Other"] }, "xesam:title": { data: "COLD" } };
const s = parseMpris([JSON.stringify({ data: meta }), JSON.stringify({ data: "Playing" }), JSON.stringify({ data: 82545000 })].join("\n"));
assert.deepEqual([s.title, s.artist, s.playing, Math.round(s.position), Math.round(s.duration), s.host, s.app], ["COLD", "Nemzzz, Other", true, 83, 144, "open.spotify.com", true]);
assert.deepEqual([s.artists, s.trackId, s.volume, s.shuffle, s.loop, s.canSeek, s.canPrev, s.canNext, s.rate, s.tabId, s.url], [["Nemzzz", "Other"], null, null, null, null, true, true, true, 1, null, null]);
assert.equal(parseMpris([JSON.stringify({ data: { ...meta, "mpris:artUrl": { data: "file:///etc/x" } } }), '{"data":"Paused"}', '{"data":0}'].join("\n")).artwork, null, "only https artwork");
assert.equal(parseMpris(['{"data":{}}', '{"data":"Stopped"}', '{"data":0}'].join("\n")), null, "stopped with nothing: no state");
assert.equal(parseMpris(""), null);
assert.equal(parseMpris("not json\n{}"), null);

// The full read, as busctl --json=short prints it: a line per property in PROPS order.
const TRACK = "/com/spotify/track/0AYMRvZbMZ5hkcX4NtFINU";
const META = { "mpris:trackid": { type: "o", data: TRACK }, "mpris:length": { type: "t", data: 143662000 }, "mpris:artUrl": { type: "s", data: "https://i.scdn.co/image/ab67616d0000b273" },
  "xesam:title": { type: "s", data: "COLD" }, "xesam:artist": { type: "as", data: ["Nemzzz", "Other"] }, "xesam:album": { type: "s", data: "COLD" }, "xesam:url": { type: "s", data: "https://open.spotify.com/track/0AYMRvZbMZ5hkcX4NtFINU" } };
const line = (type, data) => JSON.stringify({ type, data });
const out9 = ({ meta = META, status = "Playing", pos = 82545000, volume = 0.42, shuffle = true, loop = "Playlist", canSeek = true, canNext = false, canPrev = true } = {}) =>
  [line("a{sv}", meta), line("s", status), line("x", pos), line("d", volume), line("b", shuffle), line("s", loop), line("b", canSeek), line("b", canNext), line("b", canPrev)].join("\n") + "\n";
assert.deepEqual(PROPS, ["Metadata", "PlaybackStatus", "Position", "Volume", "Shuffle", "LoopStatus", "CanSeek", "CanGoNext", "CanGoPrevious"]);
const n = parseMpris(out9());
assert.deepEqual(n, { title: "COLD", artist: "Nemzzz, Other", artists: ["Nemzzz", "Other"], album: "COLD", artwork: "https://i.scdn.co/image/ab67616d0000b273", playing: true,
  position: 82.545, duration: 143.662, rate: 1, at: null, host: "open.spotify.com", app: true, tabId: null, url: "https://open.spotify.com/track/0AYMRvZbMZ5hkcX4NtFINU",
  trackId: TRACK, volume: 0.42, shuffle: true, loop: "Playlist", canSeek: true, canPrev: true, canNext: false });
// busctl writes doubles long-hand
assert.equal(parseMpris(out9().replace('{"type":"d","data":0.42}', '{"type":"d","data":4.199999999999999844569e-01}')).volume, 0.42);
// odd values: kept in range or unknown
const odd = parseMpris(out9({ status: "Paused", pos: -5, volume: 1.7, shuffle: "yes", loop: "Bogus", canSeek: "no", canNext: null }));
assert.deepEqual([odd.playing, odd.position, odd.volume, odd.shuffle, odd.loop, odd.canSeek, odd.canNext], [false, 0, 1, null, null, true, true]);
assert.equal(parseMpris(out9({ pos: 999e6 })).position, 143.662, "never past the end");
assert.deepEqual(parseMpris(out9({ volume: "loud" })).volume, null);
const solo = parseMpris(out9({ meta: { ...META, "xesam:artist": { type: "s", data: "Solo" } } }));
assert.deepEqual([solo.artist, solo.artists], ["Solo", ["Solo"]], "one artist sent as a plain string");
assert.deepEqual(parseMpris(out9({ meta: { ...META, "xesam:artist": { type: "as", data: [] } } })).artists, []);
// the track id only when it's a real D-Bus object path (older apps sent "spotify:track:…")
for (const bad of ["spotify:track:0AYMRvZbMZ5hkcX4NtFINU", "/com/spotify/track/", "/com//track", "/com/spotify/track/0AYM-RvZ", "com/spotify", "", "/org/mpris/MediaPlayer2/TrackList/NoTrack", 42, null])
  assert.equal(parseMpris(out9({ meta: { ...META, "mpris:trackid": { type: "o", data: bad } } })).trackId, null, `track id ${JSON.stringify(bad)}`);
for (const [p, ok] of [["/", true], ["/a", true], ["/a/b_c/D9", true], [TRACK, true], ["", false], ["a/b", false], ["/a/", false], ["//", false], ["/a b", false], ["/a/b\n", false], ["/é", false], [7, false], [null, false]])
  assert.equal(isObjectPath(p), ok, `isObjectPath(${JSON.stringify(p)})`);

// Seeking: SetPosition on the track id, kept within the song.
const st = { ...n, at: 10_000 };
assert.deepEqual(seekArgs(st, 30), ["call", NAME, PATH, PLAYER, "SetPosition", "ox", TRACK, "30000000"]);
assert.equal(seekArgs(st, 30.25).at(-1), "30250000");
assert.equal(seekArgs(st, 500).at(-1), "143162000", "half a second before the end, so it doesn't skip the song");
assert.equal(seekArgs(st, -3).at(-1), "0");
for (const bad of [NaN, Infinity, -Infinity, "30", null, undefined]) assert.equal(seekArgs(st, bad), null, `seek to ${String(bad)}`);
assert.equal(seekArgs({ ...st, canSeek: false }, 30), null, "the app says it can't seek");
assert.equal(seekArgs(null, 30), null);
// …and with no usable id, Seek by the distance from where the song is by now, "--" first (it may be negative)
const noId = { ...st, trackId: null, position: 50, at: 1000, playing: true }; // 2 s later it's at 52
const back = seekArgs(noId, 47, 3000);
assert.deepEqual(back, ["call", NAME, PATH, PLAYER, "Seek", "x", "--", "-5000000"]);
assert.ok(back.indexOf("--") < back.indexOf("-5000000"));
assert.deepEqual(seekArgs(noId, 60, 3000).slice(4), ["Seek", "x", "--", "8000000"]);
assert.equal(seekArgs({ ...noId, playing: false }, 47, 3000).at(-1), "-3000000", "paused: from where it stopped");
assert.equal(seekArgs(noId, 52, 3000), null, "already there");
assert.equal(seekArgs(noId, 500, 3000).at(-1), String(Math.round((143.662 - 0.5 - 52) * 1e6)));
assert.equal(seekArgs({ ...noId, trackId: "spotify:track:x" }, 47, 3000)[4], "Seek", "an id that isn't an object path isn't used");
assert.equal(seekArgs({ ...noId, trackId: "/org/mpris/MediaPlayer2/TrackList/NoTrack" }, 47, 3000)[4], "Seek");
assert.equal(seekArgs({ ...noId, duration: 0 }, 1e300, 3000), null, "nothing busctl can take");

// Volume, shuffle and repeat: set-property, with the argument checked.
assert.deepEqual(volumeArgs(0.5), ["set-property", NAME, PATH, PLAYER, "Volume", "d", "0.5"]);
assert.deepEqual([volumeArgs(0).at(-1), volumeArgs(1).at(-1)], ["0", "1"]);
for (const bad of [NaN, 2, -0.1, 1.0001, Infinity, "0.5", null, undefined, "bogus", true]) assert.equal(volumeArgs(bad), null, `volume ${String(bad)}`);
assert.deepEqual(shuffleArgs(true), ["set-property", NAME, PATH, PLAYER, "Shuffle", "b", "true"]);
assert.equal(shuffleArgs(false).at(-1), "false");
for (const bad of ["true", 1, 0, null, undefined, NaN, 2, "bogus"]) assert.equal(shuffleArgs(bad), null, `shuffle ${String(bad)}`);
for (const m of ["None", "Track", "Playlist"]) assert.deepEqual(repeatArgs(m), ["set-property", NAME, PATH, PLAYER, "LoopStatus", "s", m]);
for (const bad of ["track", "bogus", "", null, undefined, NaN, 2, true]) assert.equal(repeatArgs(bad), null, `repeat ${String(bad)}`);
// Every action in one place
for (const [action, method] of [["toggle", "PlayPause"], ["play", "Play"], ["pause", "Pause"], ["nexttrack", "Next"], ["previoustrack", "Previous"]])
  assert.deepEqual(actArgs(null, action), ["call", NAME, PATH, PLAYER, method]);
for (const bad of ["bogus", "constructor", "__proto__", "toString", "hasOwnProperty", "", null, undefined, 3]) assert.equal(actArgs(st, bad, 1), null, `action ${String(bad)}`);
assert.deepEqual(actArgs(st, "seekto", 30), seekArgs(st, 30));
assert.deepEqual([actArgs(st, "volume", 0.3), actArgs(st, "shuffle", false), actArgs(st, "repeat", "Track")], [volumeArgs(0.3), shuffleArgs(false), repeatArgs("Track")]);
assert.deepEqual([actArgs(st, "volume", 2), actArgs(st, "shuffle", "no"), actArgs(st, "repeat", "bogus"), actArgs(null, "seekto", 30)], [null, null, null, null]);

// The bus read (busctl faked): one call for everything; a property the app refuses is left out from then on.
{
  const calls = [];
  let answer;
  const read = busReader(async (argv) => { calls.push(argv); return answer(argv); });
  answer = () => ({ ok: true, stdout: out9(), stderr: "" });
  assert.deepEqual(parseMpris(await read()), n);
  assert.deepEqual(calls[0], ["--json=short", "get-property", NAME, PATH, PLAYER, ...PROPS]);
  const lines = out9().trim().split("\n");
  // an app without Volume: busctl prints what it got before it and fails
  answer = (argv) => (argv.includes("Volume") ? { ok: false, stdout: lines.slice(0, 3).join("\n") + "\n", stderr: `Failed to get property Volume on interface ${PLAYER}: Unknown property` }
    : { ok: true, stdout: lines.filter((_, i) => i !== 3).join("\n") + "\n", stderr: "" });
  const partial = parseMpris(await read());
  assert.deepEqual([partial.title, partial.position, partial.volume, partial.shuffle, partial.canNext], ["COLD", 82.545, null, null, true], "what came before still shows");
  assert.deepEqual(parseMpris(await read()), { ...n, volume: null }, "the rest in their places");
  assert.equal(calls.at(-1).includes("Volume"), false, "left out from then on");
  // the app goes away: nothing, and when it's back everything is asked for again
  answer = () => ({ ok: false, stdout: "", stderr: `Failed to get property Metadata on interface ${PLAYER}: The name ${NAME} was not provided by any .service files` });
  assert.equal(await read(), null);
  answer = () => ({ ok: true, stdout: out9(), stderr: "" });
  assert.deepEqual(parseMpris(await read()), n);
  assert.equal(calls.at(-1).includes("Volume"), true);
  // no answer (timed out, no busctl), or the status refused: nothing, and nothing learned
  answer = () => ({ ok: false, stdout: "", stderr: "" });
  assert.equal(await read(), null);
  answer = () => ({ ok: false, stdout: lines[0] + "\n", stderr: `Failed to get property PlaybackStatus on interface ${PLAYER}: Timeout` });
  assert.equal(await read(), null);
  answer = () => ({ ok: false, stdout: lines[0] + "\n", stderr: `Failed to get property Shuffle on interface ${PLAYER}: Remote peer disconnected` });
  assert.equal(await read(), null, "Shuffle refused but the lines before it are missing: not the app lacking it");
  answer = () => ({ ok: true, stdout: out9(), stderr: "" });
  await read();
  assert.deepEqual(calls.at(-1), ["--json=short", "get-property", NAME, PATH, PLAYER, ...PROPS]);
}

// The lock: one Ghost-Prime process watches the app.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gp-mpris-test-"));
try {
  const file = path.join(dir, "spotify.lock");
  const holder = () => Number.parseInt(fs.readFileSync(file, "utf8"), 10);
  const lock = createOwnerLock({ file });
  assert.equal(lock.owns(), true, "no file: ours");
  assert.equal(holder(), process.pid);
  assert.match(fs.readFileSync(file, "utf8"), new RegExp(`^${process.pid}( \\d+)?\\n$`));
  assert.equal(lock.owns(), true, "still ours");
  fs.writeFileSync(file, String(process.pid));
  assert.equal(lock.owns(), true, "our pid: ours");
  assert.equal(holder(), process.pid);
  fs.writeFileSync(file, `${process.ppid}\n`);
  assert.equal(lock.owns(), false, "another live process (the one running this test) holds it");
  assert.equal(fs.readFileSync(file, "utf8"), `${process.ppid}\n`, "and it's left alone");
  if (process.pid !== 1) {
    fs.writeFileSync(file, "1\n");
    assert.equal(lock.owns(), false, "a live process we may not signal (init: EPERM) holds it too");
  }
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await new Promise((r) => child.once("exit", r));
  fs.writeFileSync(file, `${child.pid}\n`);
  assert.equal(lock.owns(), true, "its process is gone: taken over");
  assert.equal(holder(), process.pid);
  if (fs.existsSync(`/proc/${process.ppid}/stat`)) {
    fs.writeFileSync(file, `${process.ppid} 1\n`);
    assert.equal(lock.owns(), true, "a live pid that started at another time is a newer process: the owner is gone");
  }
  for (const junk of ["garbage", "", "0", "-1", "99999999999", "12abc"]) {
    fs.writeFileSync(file, junk);
    assert.equal(lock.owns(), true, `nonsense in the file: ${JSON.stringify(junk)}`);
    assert.equal(holder(), process.pid);
  }
  // two processes on one file: the second waits until the first lets go
  const other = createOwnerLock({ file, pid: process.ppid });
  assert.equal(other.owns(), false);
  other.release();
  assert.equal(holder(), process.pid, "release leaves someone else's lock alone");
  lock.release();
  assert.equal(fs.existsSync(file), false);
  assert.equal(other.owns(), true);
  assert.equal(holder(), process.ppid);
  assert.equal(lock.owns(), false);
  other.release();
  assert.equal(createOwnerLock({ file: dir }).owns(), true, "unreadable (a folder here): watch anyway");

  // The lock goes when the process exits.
  const exitFile = path.join(dir, "exit.lock");
  const mod = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), "../electron/mpris-app.js")).href;
  const code = `import fs from "node:fs"; import { watchSpotifyApp, createOwnerLock } from ${JSON.stringify(mod)};
    watchSpotifyApp({ read: async () => null, run: async () => {}, lock: createOwnerLock({ file: ${JSON.stringify(exitFile)} }) });
    setTimeout(() => { process.stdout.write(fs.readFileSync(${JSON.stringify(exitFile)}, "utf8")); process.exit(0); }, 30);`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], { encoding: "utf8", timeout: 15000, env: { ...process.env, DISCORD_BOT_TOKEN: "" } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(Number.parseInt(r.stdout, 10), r.pid, "it held the lock while it ran");
  assert.equal(fs.existsSync(exitFile), false, "and let go when it exited");
} finally { fs.rmSync(dir, { recursive: true, force: true }); }

// Polling (reader faked): one read at a time, a missed read or two keep the state, three show nothing.
const yes = { owns: () => true, release() {} };
const noop = async () => {};
// A reader that answers from a list, then holds the next read open (so nothing more happens) and says it got there:
// by then every listed answer has been dealt with. (Waited for with until(): the watcher's timer doesn't keep
// Node running on its own.)
function scripted(answers) {
  let i = 0;
  const me = { done: false, read: async () => { if (i < answers.length) return answers[i++]; me.done = true; return new Promise(() => {}); } };
  return me;
}
{
  const A = (pos, o = {}) => out9({ pos: pos * 1e6, ...o });
  const script = scripted([A(82.5), A(82.6), null, null, A(84), null, null, null, null, A(90, { volume: 0.3 }), A(90.2, { volume: 0.3 }), A(90.3, { volume: 0.31 }), A(90.4, { volume: 0.31, shuffle: false }), A(90.4, { volume: 0.31, shuffle: false, loop: "Track" })]);
  const t0 = Date.now(), seen = [];
  const w = watchSpotifyApp({ every: 1, read: script.read, lock: yes, run: noop });
  w.on("state", (x) => seen.push(x));
  await until(() => script.done, "every scripted read");
  w.stop();
  assert.deepEqual(seen.map((x) => x && [Math.round(x.position), x.volume, x.shuffle, x.loop]),
    [[83, 0.42, true, "Playlist"], [84, 0.42, true, "Playlist"], null, [90, 0.3, true, "Playlist"], [90, 0.31, true, "Playlist"], [90, 0.31, false, "Playlist"], [90, 0.31, false, "Track"]],
    "same second: not sent again; 2 misses: kept; 3: null, once; volume, shuffle and repeat count as changes");
  assert.ok(seen.every((x) => !x || (Number.isInteger(x.at) && x.at >= t0 && x.at <= Date.now())), "at: when it was read");
}
{
  // never two reads at once; a stop with a read out sends nothing after
  let out = 0, most = 0, reads = 0;
  const seen = [];
  const w = watchSpotifyApp({ every: 2, lock: yes, run: noop, read: async () => { reads++; out++; most = Math.max(most, out); await sleep(25); out--; return out9(); } });
  w.on("state", (x) => seen.push(x));
  await until(() => reads >= 4, "a few reads");
  assert.equal(most, 1, "one read at a time: the ticks while one is out are skipped");
  await until(() => out === 1, "a read out");
  w.stop();
  const was = seen.length;
  await sleep(60);
  assert.equal(seen.length, was, "nothing after stop");
}
{
  // actions: the command, then a read ~150 ms on; bad ones ignored
  const calls = [], readAt = [];
  const w = watchSpotifyApp({ every: 60_000, lock: yes, read: async () => { readAt.push(Date.now()); return out9(); }, run: async (argv) => { calls.push(argv); } });
  await until(() => readAt.length === 1, "the first read");
  const t = Date.now();
  assert.equal(await w.act("volume", 0.25), true);
  assert.deepEqual(calls, [["set-property", NAME, PATH, PLAYER, "Volume", "d", "0.25"]]);
  await until(() => readAt.length === 2, "read again after the action");
  assert.ok(readAt[1] - t >= 140, `about 150 ms after, not at once (${readAt[1] - t} ms)`);
  for (const [a, v] of [["volume", 2], ["volume", NaN], ["repeat", "bogus"], ["shuffle", "true"], ["seekto", Infinity], ["bogus"], ["constructor"]]) assert.equal(await w.act(a, v), false, `${a} ${String(v)}`);
  assert.equal(calls.length, 1, "nothing sent for those");
  await w.act("seekto", 30);
  assert.deepEqual(calls.at(-1), ["call", NAME, PATH, PLAYER, "SetPosition", "ox", TRACK, "30000000"], "seek on the track that's playing");
  await w.act("repeat", "Track"); await w.act("shuffle", false); await w.act("toggle");
  assert.deepEqual(calls.slice(-3).map((c) => c.slice(4)), [["LoopStatus", "s", "Track"], ["Shuffle", "b", "false"], ["PlayPause"]]);
  await w.raise();
  assert.deepEqual(calls.at(-1), ["call", NAME, PATH, "org.mpris.MediaPlayer2", "Raise"]);
  w.stop();
  assert.equal(await w.act("toggle"), false, "stopped: ignored");
}
{
  // an action while a read is out: the read after it waits for that one, then comes straight after
  let reads = 0, letGo = null;
  const w = watchSpotifyApp({ every: 60_000, lock: yes, run: noop, read: async () => { reads++; if (reads === 2) await new Promise((r) => (letGo = r)); return out9(); } });
  await until(() => reads === 1, "the first read");
  await w.act("toggle");
  await until(() => letGo, "the read after the action, held open");
  await w.act("nexttrack");
  await sleep(220);
  assert.equal(reads, 2, "no second read while one is out");
  letGo();
  await until(() => reads === 3, "the waiting read");
  w.stop();
}
{
  // another process holds the lock: no reads, null once (if something showed); it takes over when free
  let owner = true, reads = 0;
  const seen = [];
  const w = watchSpotifyApp({ every: 3, run: noop, lock: { owns: () => owner, release() {} }, read: async () => { reads++; return out9(); } });
  w.on("state", (x) => seen.push(x));
  await until(() => seen.length === 1, "a state");
  owner = false;
  await until(() => seen.length === 2, "null when the lock is lost");
  const r0 = reads;
  await sleep(40);
  assert.deepEqual([seen.length, seen[1], reads], [2, null, r0], "no reads and no more nulls while another process watches");
  owner = true;
  await until(() => seen.length === 3, "taken over");
  assert.equal(seen[2].title, "COLD");
  w.stop();
}
{
  // turned off: no reads, no lock, nothing sent, actions ignored
  let reads = 0, asked = 0;
  const calls = [];
  const seen = [];
  const w = watchSpotifyApp({ enabled: false, every: 3, lock: { owns: () => (asked++, true), release() {} }, read: async () => (reads++, out9()), run: async (a) => calls.push(a) });
  w.on("state", (x) => seen.push(x));
  await sleep(40);
  assert.equal(await w.act("toggle"), false);
  await w.raise();
  assert.deepEqual([reads, asked, seen.length, calls.length], [0, 0, 0, 0]);
  w.stop();
  // enabled as a function: turning it off gives the lock up and shows nothing
  let on = true, released = 0;
  const seen2 = [];
  const w2 = watchSpotifyApp({ enabled: () => on, every: 3, run: noop, lock: { owns: () => true, release: () => released++ }, read: async () => out9() });
  w2.on("state", (x) => seen2.push(x));
  await until(() => seen2.length === 1, "a state");
  on = false;
  await until(() => seen2.length === 2, "null when turned off");
  assert.deepEqual([seen2[1], released], [null, 1]);
  on = true;
  await until(() => seen2.length === 3, "back on");
  w2.stop();
  assert.equal(released, 2, "stop lets go too");
}
console.log("mpris-app: all checks passed");
